import assert from 'node:assert/strict'
import test from 'node:test'
import worker from '../worker.js'
import { environment, database } from './fakes.mjs'
import { BOARD_STAMP_SQL } from '../cache.js'
import { clearBoardMemory, boardMemorySize, leaderboard } from '../leaderboards.js'

test.beforeEach(() => clearBoardMemory())

const GROUP = 'atlantic|0.7.3|current|2560x1440|dlss|quality|high|on|off'
const OTHER = 'atlantic|0.7.3|current|1920x1080|dlss|quality|high|on|off'
// D1 queries for the boards themselves; the board stamp read is counted apart.
const boardQueries = env => env.DB.statements.filter(s => s.sql !== BOARD_STAMP_SQL.READ).length
const get = (env, path, headers) => worker.fetch(new Request('https://hub.test' + path, { headers }), env)

let next = 0
function account(env, name, extra = {}) {
  const key = 'key-' + name
  env.DB.accounts.push({ key, name, joined: '2026-11-03', rerolled_on: null, free_reroll_used: 0, banned: 0, hardware: null, playtime_hours: null, show_runs: 0, ...extra })
  return key
}
function run(env, key, extra = {}) {
  next += 1
  env.DB.runs.push({
    id: next, key, day: '2026-12-27', run_id: 'r' + next, track: 'atlantic', virage: '0.7.3', track_hash: 'h', board_group: GROUP, gpu: 'RTX 5070', gpu_vendor: 'nvidia',
    launcher: '0.5.2', resolution: '2560x1440', capped: 0, fps_mean: 90, hidden: 0, body: '{}', ...extra,
  })
}

test('fastest keeps one best run per account per GPU and leaves out capped and hidden runs', async () => {
  const env = environment()
  const ann = account(env, 'AnnFox-101')
  const bob = account(env, 'BobOwl-202')
  run(env, ann, { fps_mean: 80, day: '2026-12-01' })
  run(env, ann, { fps_mean: 95, day: '2026-12-02' })
  run(env, ann, { fps_mean: 120, capped: 1 })
  run(env, ann, { fps_mean: 130, hidden: 1 })
  run(env, ann, { fps_mean: 70, gpu: 'RTX 4060' })
  run(env, bob, { fps_mean: 99 })
  run(env, bob, { fps_mean: 500, board_group: OTHER })
  const response = await get(env, '/v1/leaderboards/fastest?group=' + encodeURIComponent(GROUP))
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).rows, [
    { name: 'BobOwl-202', gpu: 'RTX 5070', fpsMean: 99, day: '2026-12-27' },
    { name: 'AnnFox-101', gpu: 'RTX 5070', fpsMean: 95, day: '2026-12-02' },
    { name: 'AnnFox-101', gpu: 'RTX 4060', fpsMean: 70, day: '2026-12-27' },
  ])
})

test('fastest refuses a missing, empty or overlong group', async () => {
  const env = environment()
  for (const query of ['', '?group=', '?group=' + 'x'.repeat(200)]) {
    assert.equal((await get(env, '/v1/leaderboards/fastest' + query)).status, 400, query)
  }
  assert.equal(boardQueries(env), 0)
  assert.equal(env.CACHE.calls.filter(c => c.op === 'put').length, 0)
})

test('an unknown group is an empty board', async () => {
  const env = environment()
  const response = await get(env, '/v1/leaderboards/fastest?group=nothing')
  assert.deepEqual(await response.json(), { rows: [] })
})

test('groups lists the board groups with counts', async () => {
  const env = environment()
  const ann = account(env, 'AnnFox-101')
  run(env, ann)
  run(env, ann, { fps_mean: 91 })
  run(env, ann, { board_group: OTHER })
  run(env, ann, { hidden: 1 })
  const { groups } = await (await get(env, '/v1/leaderboards/groups')).json()
  assert.deepEqual(groups, [{ boardGroup: GROUP, runs: 2 }, { boardGroup: OTHER, runs: 1 }])
})

test('playtime lists only accounts that share it', async () => {
  const env = environment()
  account(env, 'AnnFox-101', { playtime_hours: 12.5 })
  account(env, 'BobOwl-202', { playtime_hours: 40 })
  account(env, 'CyDove-303')
  const { rows } = await (await get(env, '/v1/leaderboards/playtime')).json()
  assert.deepEqual(rows, [{ name: 'BobOwl-202', playtimeHours: 40 }, { name: 'AnnFox-101', playtimeHours: 12.5 }])
})

test('runs ranks accounts by unhidden runs', async () => {
  const env = environment()
  const ann = account(env, 'AnnFox-101')
  const bob = account(env, 'BobOwl-202')
  run(env, ann)
  run(env, bob)
  run(env, bob, { fps_mean: 91 })
  run(env, bob, { hidden: 1 })
  const { rows } = await (await get(env, '/v1/leaderboards/runs')).json()
  assert.deepEqual(rows, [{ name: 'BobOwl-202', runsPosted: 2 }, { name: 'AnnFox-101', runsPosted: 1 }])
})

test('banned accounts are left out of every board', async () => {
  const env = environment()
  const bad = account(env, 'BadFox-666', { banned: 1, playtime_hours: 999 })
  const good = account(env, 'GoodOwl-777', { playtime_hours: 1 })
  run(env, bad, { fps_mean: 300 })
  run(env, good)
  const fastest = await (await get(env, '/v1/leaderboards/fastest?group=' + encodeURIComponent(GROUP))).json()
  assert.deepEqual(fastest.rows.map(r => r.name), ['GoodOwl-777'])
  assert.deepEqual((await (await get(env, '/v1/leaderboards/groups')).json()).groups, [{ boardGroup: GROUP, runs: 1 }])
  assert.deepEqual((await (await get(env, '/v1/leaderboards/playtime')).json()).rows.map(r => r.name), ['GoodOwl-777'])
  assert.deepEqual((await (await get(env, '/v1/leaderboards/runs')).json()).rows.map(r => r.name), ['GoodOwl-777'])
})

test('a second request within 300 s is served from cache without a board query', async () => {
  const env = environment()
  account(env, 'AnnFox-101', { playtime_hours: 3 })
  const first = await get(env, '/v1/leaderboards/playtime')
  assert.equal(first.status, 200)
  const queries = boardQueries(env)
  assert.equal(queries, 1)
  const puts = env.CACHE.calls.filter(c => c.op === 'put')
  assert.equal(puts.length, 1)
  assert.equal(puts[0].url, 'https://hub.test/v1/leaderboards/playtime')
  assert.equal(puts[0].cacheControl, 'max-age=300')
  const second = await get(env, '/v1/leaderboards/playtime')
  assert.deepEqual(await second.json(), await first.json())
  assert.equal(boardQueries(env), queries)
  assert.equal(env.CACHE.calls.filter(c => c.op === 'put').length, 1)
})

test('each group has its own cache entry', async () => {
  const env = environment()
  const ann = account(env, 'AnnFox-101')
  run(env, ann)
  const a = await (await get(env, '/v1/leaderboards/fastest?group=' + encodeURIComponent(GROUP))).json()
  const b = await (await get(env, '/v1/leaderboards/fastest?group=' + encodeURIComponent(OTHER))).json()
  assert.equal(a.rows.length, 1)
  assert.equal(b.rows.length, 0)
})

test('a repeat request is served from memory even when the injected cache never hits', async () => {
  const env = environment()
  env.CACHE = { match: async () => undefined, put: async () => {} }
  account(env, 'AnnFox-101', { playtime_hours: 3 })
  await get(env, '/v1/leaderboards/playtime')
  const queries = boardQueries(env)
  const again = await get(env, '/v1/leaderboards/playtime')
  assert.equal(again.status, 200)
  assert.equal((await again.json()).rows.length, 1)
  assert.equal(boardQueries(env), queries)
})

test('memory entries expire after 300 s', async () => {
  const { leaderboard } = await import('../leaderboards.js')
  const env = environment()
  env.CACHE = { match: async () => undefined, put: async () => {} }
  const ask = now => leaderboard(new Request('https://hub.test/v1/leaderboards/runs'), env, now)
  await ask(1_000)
  await ask(300_000)
  assert.equal(boardQueries(env), 1)
  await ask(301_001)
  assert.equal(boardQueries(env), 2)
})

test('an extra query parameter hits the same entry', async () => {
  const env = environment()
  const path = '/v1/leaderboards/fastest?group=' + encodeURIComponent(GROUP)
  await get(env, path)
  await get(env, path + '&x=1')
  await get(env, '/v1/leaderboards/groups')
  await get(env, '/v1/leaderboards/groups?x=1&y=2')
  assert.equal(boardQueries(env), 2)
})

test('errors are not cached', async () => {
  const env = environment()
  await get(env, '/v1/leaderboards/fastest')
  assert.equal(env.CACHE.calls.filter(c => c.op === 'put').length, 0)
})

test('a database failure is busy and is not cached', async () => {
  const env = environment({ DB: database({ failAll: true }) })
  const response = await get(env, '/v1/leaderboards/groups')
  assert.equal(response.status, 503)
  assert.equal((await response.json()).busy, true)
  assert.equal(env.CACHE.calls.filter(c => c.op === 'put').length, 0)
})

test('boards are public GETs, refuse an Origin header, and unknown boards are 404', async () => {
  const env = environment()
  assert.equal((await get(env, '/v1/leaderboards/runs', { origin: 'https://evil.test' })).status, 403)
  assert.equal((await get(env, '/v1/leaderboards/other')).status, 404)
  const post = await worker.fetch(new Request('https://hub.test/v1/leaderboards/runs', { method: 'POST' }), env)
  assert.equal(post.status, 404)
})

test('the memory cache is capped at 500 entries and evicts the oldest first', async () => {
  const env = environment()
  env.CACHE = { match: async () => undefined, put: async () => {} }
  const ask = group => leaderboard(new Request('https://hub.test/v1/leaderboards/fastest?group=g' + group), env, 1_000)
  for (let i = 0; i < 500; i++) await ask(i)
  assert.equal(boardMemorySize(), 500)
  const queries = boardQueries(env)
  await ask(500)
  assert.equal(boardMemorySize(), 500)
  await ask(1)
  assert.equal(boardQueries(env), queries + 1, 'the newest entries are still cached')
  await ask(0)
  assert.equal(boardQueries(env), queries + 2, 'the oldest was evicted, so it queries again')
})

test('a change on another server copy shows at once: a new board stamp skips the cached board', async () => {
  const env = environment()
  env.CACHE = { match: async () => undefined, put: async () => {} }
  const key = account(env, 'AmberSparrow-322', { playtime_hours: 27 })
  const names = async () => (await (await get(env, '/v1/leaderboards/playtime')).json()).rows.map(r => r.name)
  assert.deepEqual(await names(), ['AmberSparrow-322'])
  // What a rename handled by another copy leaves behind: the new name and a new stamp in D1, and this copy's memory untouched.
  env.DB.accounts.find(a => a.key === key).name = 'cykeenon'
  env.DB.stamp += 1
  assert.deepEqual(await names(), ['cykeenon'])
  assert.equal(boardQueries(env), 2)
  assert.deepEqual(await names(), ['cykeenon'])
  assert.equal(boardQueries(env), 2, 'the new board is cached under the new stamp')
})
