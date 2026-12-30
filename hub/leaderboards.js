// The public boards. No token; banned accounts and hidden runs never appear. Responses are cached for five minutes.
import { reply, d1 } from './http.js'
import { cached, clearBoardMemory, boardMemorySize } from './cache.js'
import { withBadge } from './badges.js'

export { clearBoardMemory, boardMemorySize }

const TOP = 100
const MAX_GROUP = 200
const CACHE_SECONDS = 300

// Each account's best counted run per GPU inside one board group (capped runs are never ranked).
const FASTEST =
  'SELECT name, badge, gpu, fps_mean, day FROM (' +
  'SELECT a.name AS name, b.badge AS badge, r.gpu AS gpu, r.fps_mean AS fps_mean, r.day AS day, ' +
  'ROW_NUMBER() OVER (PARTITION BY r.key, r.gpu ORDER BY r.fps_mean DESC, r.id DESC) AS rn ' +
  'FROM runs r JOIN accounts a ON a.key = r.key LEFT JOIN badges b ON b.key = r.key ' +
  'WHERE r.board_group = ? AND r.capped = 0 AND r.hidden = 0 AND a.banned = 0' +
  ') WHERE rn = 1 ORDER BY fps_mean DESC, name ASC LIMIT 100'
const GROUPS =
  'SELECT r.board_group AS board_group, COUNT(*) AS n FROM runs r JOIN accounts a ON a.key = r.key ' +
  'WHERE r.hidden = 0 AND a.banned = 0 GROUP BY r.board_group ORDER BY n DESC, r.board_group ASC LIMIT 200'
const PLAYTIME =
  'SELECT a.name AS name, b.badge AS badge, a.playtime_hours AS playtime_hours FROM accounts a LEFT JOIN badges b ON b.key = a.key ' +
  'WHERE a.playtime_hours IS NOT NULL AND a.banned = 0 ORDER BY a.playtime_hours DESC, a.name ASC LIMIT 100'
const RUNS =
  'SELECT a.name AS name, b.badge AS badge, COUNT(*) AS runs_posted FROM runs r JOIN accounts a ON a.key = r.key LEFT JOIN badges b ON b.key = a.key ' +
  'WHERE r.hidden = 0 AND a.banned = 0 GROUP BY a.key ORDER BY runs_posted DESC, a.name ASC LIMIT 100'
export const SQL = { FASTEST, GROUPS, PLAYTIME, RUNS }

const all = (env, sql, ...args) => d1(() => env.DB.prepare(sql).bind(...args).all())

async function fastest(request, env) {
  const group = new URL(request.url).searchParams.get('group')
  if (typeof group !== 'string' || group === '' || group.length >= MAX_GROUP) return reply(400, { ok: false })
  const { results } = await all(env, FASTEST, group)
  return reply(200, { rows: results.slice(0, TOP).map(r => withBadge({ name: r.name, gpu: r.gpu, fpsMean: r.fps_mean, day: r.day }, r.badge)) })
}

async function groups(_request, env) {
  const { results } = await all(env, GROUPS)
  return reply(200, { groups: results.map(r => ({ boardGroup: r.board_group, runs: r.n })) })
}

async function playtime(_request, env) {
  const { results } = await all(env, PLAYTIME)
  return reply(200, { rows: results.map(r => withBadge({ name: r.name, playtimeHours: r.playtime_hours }, r.badge)) })
}

async function runsPosted(_request, env) {
  const { results } = await all(env, RUNS)
  return reply(200, { rows: results.map(r => withBadge({ name: r.name, runsPosted: r.runs_posted }, r.badge)) })
}

const BOARDS = { '/v1/leaderboards/fastest': fastest, '/v1/leaderboards/groups': groups, '/v1/leaderboards/playtime': playtime, '/v1/leaderboards/runs': runsPosted }

// Only the path and the group matter, so an extra query parameter cannot bypass the cache.
function cacheKey(request) {
  const url = new URL(request.url)
  const key = new URL(url.origin + url.pathname)
  const group = url.searchParams.get('group')
  if (url.pathname.endsWith('/fastest') && group !== null) key.searchParams.set('group', group)
  return key.href
}

export async function leaderboard(request, env, now = Date.now()) {
  const board = BOARDS[new URL(request.url).pathname]
  if (!board) return reply(404, { ok: false })
  return cached(env, cacheKey(request), CACHE_SECONDS, now, () => board(request, env))
}
