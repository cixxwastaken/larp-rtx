// Runs the real handlers and real SQL against real SQLite through a small D1-shaped adapter, so wrong SQL cannot hide behind the JS fake.
import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { postRun, browseRuns } from '../runs.js'
import { leaderboard, clearBoardMemory } from '../leaderboards.js'
import { makeToken } from '../auth.js'
import { listReports, closeReport, hideRun, logAction } from '../moderation.js'
import { TOKEN_SECRET, deviceKey } from './fakes.mjs'

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/run-post.json', import.meta.url), 'utf8'))

function realEnvironment() {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'))
  const make = (sql, args) => ({
    bind: (...more) => make(sql, more),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => {
      const r = db.prepare(sql).run(...args)
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }
    },
    all: async () => ({ results: db.prepare(sql).all(...args), success: true }),
  })
  const env = { DB: { prepare: sql => make(sql, []) }, TOKEN_SECRET, MOD_KEYS: '', CACHE: { match: async () => undefined, put: async () => {} } }
  return { db, env }
}

let n = 0
function addAccount(db, name, extra = {}) {
  n += 1
  const key = ('K' + n).padEnd(42, 'A') + 'A'
  const row = { key, name, joined: '2026-11-03', banned: 0, playtime_hours: null, ...extra }
  db.prepare('INSERT INTO accounts (key, name, joined, banned, playtime_hours) VALUES (?, ?, ?, ?, ?)').run(row.key, row.name, row.joined, row.banned, row.playtime_hours)
  return key
}

async function post(env, key, fps, changes = {}, runId) {
  const { token } = await makeToken(env, key, NOW)
  n += 1
  const body = { ...structuredClone(FIXTURE), runId: runId ?? 'run-' + n, ...changes }
  body.summary.fpsMean = fps
  return postRun(new Request('https://hub.test/v1/runs', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body) }), env, NOW)
}

function insertRun(db, key, fps, extra = {}) {
  n += 1
  const row = { gpu: 'RTX 5070', capped: 0, hidden: 0, day: '2026-12-01', board_group: 'g', ...extra }
  db.prepare("INSERT INTO runs (key, day, run_id, track, virage, track_hash, board_group, gpu, gpu_vendor, launcher, resolution, capped, fps_mean, hidden, body) VALUES (?, ?, ?, 't', 'v', 'h', ?, ?, 'nvidia', 'l', '1x1', ?, ?, ?, '{}')")
    .run(key, row.day, 'r' + n, row.board_group, row.gpu, row.capped, fps, row.hidden)
}

const board = (env, path) => leaderboard(new Request('https://hub.test' + path), env, NOW).then(r => r.json())

test.beforeEach(() => clearBoardMemory())

test('real SQL: fastest handles ties, null GPU, capped, hidden, banned and repeat runs', async () => {
  const { db, env } = realEnvironment()
  const ann = addAccount(db, 'AnnFox-101')
  const bob = addAccount(db, 'BobOwl-202')
  const bad = addAccount(db, 'BadFox-666', { banned: 1 })
  insertRun(db, ann, 80)
  insertRun(db, ann, 95, { day: '2026-12-02' })
  insertRun(db, ann, 200, { capped: 1 })
  insertRun(db, ann, 300, { hidden: 1 })
  insertRun(db, ann, 60, { gpu: null })
  insertRun(db, bob, 95)
  insertRun(db, bob, 50, { gpu: null })
  insertRun(db, bob, 999, { board_group: 'other' })
  insertRun(db, bad, 500)
  const { rows } = await board(env, '/v1/leaderboards/fastest?group=g')
  assert.deepEqual(rows, [
    { name: 'AnnFox-101', gpu: 'RTX 5070', fpsMean: 95, day: '2026-12-02' },
    { name: 'BobOwl-202', gpu: 'RTX 5070', fpsMean: 95, day: '2026-12-01' },
    { name: 'AnnFox-101', gpu: null, fpsMean: 60, day: '2026-12-01' },
    { name: 'BobOwl-202', gpu: null, fpsMean: 50, day: '2026-12-01' },
  ])
})

test('real SQL: groups, playtime and runs boards leave out banned accounts and hidden runs', async () => {
  const { db, env } = realEnvironment()
  const ann = addAccount(db, 'AnnFox-101', { playtime_hours: 5 })
  const bad = addAccount(db, 'BadFox-666', { banned: 1, playtime_hours: 900 })
  addAccount(db, 'CyDove-303')
  insertRun(db, ann, 90)
  insertRun(db, ann, 91, { hidden: 1 })
  insertRun(db, bad, 92)
  assert.deepEqual((await board(env, '/v1/leaderboards/groups')).groups, [{ boardGroup: 'g', runs: 1 }])
  assert.deepEqual((await board(env, '/v1/leaderboards/playtime')).rows, [{ name: 'AnnFox-101', playtimeHours: 5 }])
  assert.deepEqual((await board(env, '/v1/leaderboards/runs')).rows, [{ name: 'AnnFox-101', runsPosted: 1 }])
})

test('real SQL: the groups board is capped at 200', async () => {
  const { db, env } = realEnvironment()
  const ann = addAccount(db, 'AnnFox-101')
  for (let i = 0; i < 205; i++) insertRun(db, ann, 90, { board_group: 'group-' + String(i).padStart(3, '0') })
  assert.equal((await board(env, '/v1/leaderboards/groups')).groups.length, 200)
})

test('real SQL: browse median ignores capped runs', async () => {
  const { db, env } = realEnvironment()
  const accounts = Array.from({ length: 7 }, (_, i) => addAccount(db, 'Player' + i + '-10' + i))
  for (const [i, fps] of [100, 100, 100, 250].entries()) assert.equal((await post(env, accounts[i], fps)).status, 200)
  for (let i = 4; i < 7; i++) assert.equal((await post(env, accounts[i], 900, { capped: true })).status, 200)
  const page = await (await browseRuns(new Request('https://hub.test/v1/runs?sort=fps'), env)).json()
  assert.deepEqual(page.runs.filter(r => r.unusual).map(r => r.fpsMean), [250])
})

test('real SQL: reposting a run id is 409 and no run id is stored', async () => {
  const { db, env } = realEnvironment()
  const ann = addAccount(db, 'AnnFox-101')
  assert.equal((await post(env, ann, 90, {}, FIXTURE.runId)).status, 200)
  assert.equal((await post(env, ann, 90, {}, FIXTURE.runId)).status, 409)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM runs').get().n, 1)
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM runs').all()).includes(FIXTURE.runId))
})

test('real SQL: the daily limit holds at 20', async () => {
  const { db, env } = realEnvironment()
  const ann = addAccount(db, 'AnnFox-101')
  let last
  for (let i = 0; i < 23; i++) last = (await post(env, ann, 100 + i)).status
  assert.equal(last, 429)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM runs WHERE key = ?').get(ann).n, 20)
})

test('real SQL: the chat report insert fits the queue table', async () => {
  const { db, env } = realEnvironment()
  await env.DB.prepare('INSERT INTO queue (day, minute, reporter, message_id, message_from, message_name, text) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('2026-12-28', '2026-12-28T12:00', 'REPORTER', '0123456789abcdef', 'AUTHOR', 'BoldOtter-208', 'spam').run()
  assert.deepEqual({ ...db.prepare('SELECT * FROM queue').get() }, {
    id: 1, day: '2026-12-28', minute: '2026-12-28T12:00', reporter: 'REPORTER', message_id: '0123456789abcdef', message_from: 'AUTHOR', message_name: 'BoldOtter-208', text: 'spam', closed: 0,
  })
})

test('real SQL: the mod log insert fits the modlog table, with a date and no time', async () => {
  const { db, env } = realEnvironment()
  await logAction(env, '2026-12-28', 'MODKEY', 'ban', 'TARGETKEY', '')
  await logAction(env, '2026-12-28', 'MODKEY', 'mute', 'TARGETKEY', '60')
  assert.deepEqual(db.prepare('SELECT * FROM modlog ORDER BY id').all().map(r => ({ ...r })), [
    { id: 1, day: '2026-12-28', moderator: 'MODKEY', action: 'ban', target: 'TARGETKEY', detail: '' },
    { id: 2, day: '2026-12-28', moderator: 'MODKEY', action: 'mute', target: 'TARGETKEY', detail: '60' },
  ])
})

test('real SQL: the reports queue lists open rows oldest first and closing is once only', async () => {
  const { db, env } = realEnvironment()
  const mod = await deviceKey()
  env.MOD_KEYS = mod.publicKey
  const insert = db.prepare('INSERT INTO queue (day, minute, reporter, message_id, message_from, message_name, text, closed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  insert.run('2026-12-28', '2026-12-28T10:00', 'R', 'm1', 'A', 'AnnFox-101', 'first', 0)
  insert.run('2026-12-28', '2026-12-28T10:05', 'R', 'm2', 'B', 'BobOwl-202', 'closed already', 1)
  insert.run('2026-12-28', '2026-12-28T10:10', 'R', 'm3', 'C', 'CyDove-303', 'third', 0)
  const { token } = await makeToken(env, mod.publicKey, NOW)
  const headers = { authorization: 'Bearer ' + token }
  const listed = await (await listReports(new Request('https://hub.test/v1/mod/reports', { headers }), env, NOW)).json()
  assert.deepEqual(listed.reports.map(r => [r.id, r.messageName, r.text]), [[1, 'AnnFox-101', 'first'], [3, 'CyDove-303', 'third']])
  const close = id => closeReport(new Request(`https://hub.test/v1/mod/reports/${id}/close`, { method: 'POST', headers }), env, NOW)
  assert.equal((await close(1)).status, 200)
  assert.equal((await close(1)).status, 404)
  assert.equal((await close(2)).status, 404)
  assert.deepEqual((await (await listReports(new Request('https://hub.test/v1/mod/reports', { headers }), env, NOW)).json()).reports.map(r => r.id), [3])
  assert.deepEqual(db.prepare('SELECT action, target, day FROM modlog').all().map(r => ({ ...r })), [{ action: 'close-report', target: '1', day: '2026-12-28' }])
})

test('real SQL: hiding a run takes it off the browse list and unhiding brings it back', async () => {
  const { db, env } = realEnvironment()
  const mod = await deviceKey()
  env.MOD_KEYS = mod.publicKey
  const ann = addAccount(db, 'AnnFox-101')
  insertRun(db, ann, 90)
  const id = db.prepare('SELECT id FROM runs').get().id
  const { token } = await makeToken(env, mod.publicKey, NOW)
  const hide = hidden => hideRun(new Request(`https://hub.test/v1/mod/runs/${id}/hide`, {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ hidden }),
  }), env, NOW)
  const shown = async () => (await (await browseRuns(new Request('https://hub.test/v1/runs'), env)).json()).runs.length
  assert.equal(await shown(), 1)
  assert.equal((await hide(true)).status, 200)
  assert.equal(await shown(), 0)
  assert.equal((await hide(false)).status, 200)
  assert.equal(await shown(), 1)
  assert.deepEqual(db.prepare('SELECT action, day FROM modlog ORDER BY id').all().map(r => ({ ...r })), [{ action: 'hide-run', day: '2026-12-28' }, { action: 'unhide-run', day: '2026-12-28' }])
})
