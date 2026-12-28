// The public boards. No token; banned accounts and hidden runs never appear. Responses are cached for five minutes.
import { reply, d1 } from './http.js'

const TOP = 100
const MAX_GROUP = 200
const CACHE_SECONDS = 300

// Each account's best counted run per GPU inside one board group (capped runs are never ranked).
const FASTEST =
  'SELECT name, gpu, fps_mean, day FROM (' +
  'SELECT a.name AS name, r.gpu AS gpu, r.fps_mean AS fps_mean, r.day AS day, ' +
  'ROW_NUMBER() OVER (PARTITION BY r.key, r.gpu ORDER BY r.fps_mean DESC, r.id DESC) AS rn ' +
  'FROM runs r JOIN accounts a ON a.key = r.key ' +
  'WHERE r.board_group = ? AND r.capped = 0 AND r.hidden = 0 AND a.banned = 0' +
  ') WHERE rn = 1 ORDER BY fps_mean DESC, name ASC LIMIT 100'
const GROUPS =
  'SELECT r.board_group AS board_group, COUNT(*) AS n FROM runs r JOIN accounts a ON a.key = r.key ' +
  'WHERE r.hidden = 0 AND a.banned = 0 GROUP BY r.board_group ORDER BY n DESC, r.board_group ASC LIMIT 200'
const PLAYTIME =
  'SELECT name, playtime_hours FROM accounts WHERE playtime_hours IS NOT NULL AND banned = 0 ORDER BY playtime_hours DESC, name ASC LIMIT 100'
const RUNS =
  'SELECT a.name AS name, COUNT(*) AS runs_posted FROM runs r JOIN accounts a ON a.key = r.key ' +
  'WHERE r.hidden = 0 AND a.banned = 0 GROUP BY a.key ORDER BY runs_posted DESC, a.name ASC LIMIT 100'
export const SQL = { FASTEST, GROUPS, PLAYTIME, RUNS }

const all = (env, sql, ...args) => d1(() => env.DB.prepare(sql).bind(...args).all())

async function fastest(request, env) {
  const group = new URL(request.url).searchParams.get('group')
  if (typeof group !== 'string' || group === '' || group.length >= MAX_GROUP) return reply(400, { ok: false })
  const { results } = await all(env, FASTEST, group)
  return reply(200, { rows: results.slice(0, TOP).map(r => ({ name: r.name, gpu: r.gpu, fpsMean: r.fps_mean, day: r.day })) })
}

async function groups(_request, env) {
  const { results } = await all(env, GROUPS)
  return reply(200, { groups: results.map(r => ({ boardGroup: r.board_group, runs: r.n })) })
}

async function playtime(_request, env) {
  const { results } = await all(env, PLAYTIME)
  return reply(200, { rows: results.map(r => ({ name: r.name, playtimeHours: r.playtime_hours })) })
}

async function runsPosted(_request, env) {
  const { results } = await all(env, RUNS)
  return reply(200, { rows: results.map(r => ({ name: r.name, runsPosted: r.runs_posted })) })
}

const BOARDS = { '/v1/leaderboards/fastest': fastest, '/v1/leaderboards/groups': groups, '/v1/leaderboards/playtime': playtime, '/v1/leaderboards/runs': runsPosted }

// caches.default does nothing on *.workers.dev, so each isolate also keeps answers in memory for the same 300 s.
const memory = new Map()
export const clearBoardMemory = () => memory.clear()
export const boardMemorySize = () => memory.size
const MEMORY_LIMIT = 500

// At the cap, expired entries go first, then the oldest (Map keeps insertion order).
function remember(key, text, now) {
  memory.delete(key)
  if (memory.size >= MEMORY_LIMIT) {
    for (const [at, entry] of memory) if (entry.expires <= now) memory.delete(at)
    for (const at of memory.keys()) {
      if (memory.size < MEMORY_LIMIT) break
      memory.delete(at)
    }
  }
  memory.set(key, { text, expires: now + CACHE_SECONDS * 1000 })
}

// Only the path and the group matter, so an extra query parameter cannot bypass the cache.
function cacheKey(request) {
  const url = new URL(request.url)
  const key = new URL(url.origin + url.pathname)
  const group = url.searchParams.get('group')
  if (url.pathname.endsWith('/fastest') && group !== null) key.searchParams.set('group', group)
  return key.href
}

const answer = (status, text) => new Response(text, { status, headers: { 'content-type': 'application/json', 'cache-control': `max-age=${CACHE_SECONDS}` } })

// env.CACHE is for tests; in the Worker it is the default cache. Only 200 responses are stored.
export async function leaderboard(request, env, now = Date.now()) {
  const board = BOARDS[new URL(request.url).pathname]
  if (!board) return reply(404, { ok: false })
  const key = cacheKey(request)
  const remembered = memory.get(key)
  if (remembered && remembered.expires <= now) memory.delete(key)
  else if (remembered) return answer(200, remembered.text)
  const cache = env.CACHE ?? caches.default
  const keyed = new Request(key)
  const hit = await cache.match(keyed)
  if (hit) {
    remember(key, await hit.clone().text(), now)
    return hit
  }
  const response = await board(request, env)
  if (response.status !== 200) return response
  const text = await response.text()
  remember(key, text, now)
  const stored = answer(200, text)
  await cache.put(keyed, stored.clone())
  return stored
}
