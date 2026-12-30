// The Dev tag: a row in `badges` puts badge: 'dev' next to that player's name on the boards, the run list, their profile and
// their chat messages. Rows are added by hand in D1. Real Worker over real SQLite, plus the chat room on its own.
import assert from 'node:assert/strict'
import test from 'node:test'
import { clearBoardMemory } from '../leaderboards.js'
import { ChatRoom } from '../chat.js'
import { roomNamespace } from './fakes.mjs'
import { realEnvironment, member, call } from './real-db.mjs'

test.beforeEach(() => clearBoardMemory())

const tag = (db, key, badge = 'dev') => db.prepare('INSERT INTO badges (key, badge) VALUES (?, ?)').run(key, badge)
const addRun = (db, key, fps) =>
  db.prepare('INSERT INTO runs (key, day, run_id, track, virage, track_hash, board_group, gpu, gpu_vendor, launcher, resolution, capped, fps_mean, body) ' +
    "VALUES (?, '2026-12-30', ?, 't', 'v', 'h', 'g', 'RTX 5070', 'nvidia', 'l', '1080p', 0, ?, '{}')").run(key, 'run-' + fps, fps)
const rows = async (env, path) => (await (await call(env, 'GET', path)).json())

test('the boards carry the dev badge for a tagged player and nothing for the others', async () => {
  const { db, env } = realEnvironment()
  const dev = await member(db, 'cixx', { playtime_hours: 40 })
  const other = await member(db, 'QuietFalcon-482', { playtime_hours: 30 })
  tag(db, dev.key)
  addRun(db, dev.key, 60)
  addRun(db, other.key, 50)

  const playtime = (await rows(env, '/v1/leaderboards/playtime')).rows
  assert.deepEqual(playtime, [{ name: 'cixx', playtimeHours: 40, badge: 'dev' }, { name: 'QuietFalcon-482', playtimeHours: 30 }])
  const posted = (await rows(env, '/v1/leaderboards/runs')).rows
  // Both posted one run, so the tie goes by name.
  assert.deepEqual(posted.map(r => [r.name, r.badge]), [['QuietFalcon-482', undefined], ['cixx', 'dev']])
  const fastest = (await rows(env, '/v1/leaderboards/fastest?group=g')).rows
  assert.deepEqual(fastest.map(r => [r.name, r.badge]), [['cixx', 'dev'], ['QuietFalcon-482', undefined]])
})

test('the run list carries the badge', async () => {
  const { db, env } = realEnvironment()
  const dev = await member(db, 'cixx')
  const other = await member(db, 'QuietFalcon-482')
  tag(db, dev.key)
  addRun(db, dev.key, 60)
  addRun(db, other.key, 50)
  const { runs } = await rows(env, '/v1/runs?sort=fps')
  assert.deepEqual(runs.map(r => [r.name, r.badge]), [['cixx', 'dev'], ['QuietFalcon-482', undefined]])
})

test('a profile carries the badge, and an untagged one does not', async () => {
  const { db, env } = realEnvironment()
  const dev = await member(db, 'cixx')
  const other = await member(db, 'QuietFalcon-482')
  tag(db, dev.key)
  assert.equal((await (await call(env, 'GET', '/v1/profile/cixx', undefined, other.auth)).json()).badge, 'dev')
  assert.equal('badge' in (await (await call(env, 'GET', '/v1/profile/QuietFalcon-482', undefined, dev.auth)).json()), false)
})

test('a badge the launcher does not know is never sent', async () => {
  const { db, env } = realEnvironment()
  const odd = await member(db, 'QuietFalcon-482', { playtime_hours: 30 })
  // The table refuses anything but dev, so this goes around the check the way an old table might.
  db.exec('DROP TABLE badges; CREATE TABLE badges (key TEXT PRIMARY KEY, badge TEXT NOT NULL)')
  tag(db, odd.key, 'owner')
  assert.equal('badge' in (await rows(env, '/v1/leaderboards/playtime')).rows[0], false)
})

test('the table only takes dev', async () => {
  const { db } = realEnvironment()
  const someone = await member(db, 'QuietFalcon-482')
  assert.throws(() => tag(db, someone.key, 'owner'), /CHECK constraint failed/)
})

test('the Worker tells the room about the badge when a tagged player connects', async () => {
  const { db, env } = realEnvironment()
  const dev = await member(db, 'cixx')
  const other = await member(db, 'QuietFalcon-482')
  tag(db, dev.key)
  const connect = auth => call(env, 'GET', '/v1/chat', undefined, { upgrade: 'websocket', ...auth })
  await connect(dev.auth)
  await connect(other.auth)
  const sent = env.CHAT.calls.map(c => c.url.headers.get('x-hub-badge'))
  assert.deepEqual(sent, ['dev', null])
})

// Connects straight to a room as the Worker would.
async function open(rig, key, name, badge) {
  const headers = { upgrade: 'websocket', 'x-hub-key': key, 'x-hub-name': name, 'x-hub-mod': '0', 'x-hub-banned': '0' }
  if (badge !== undefined) headers['x-hub-badge'] = badge
  assert.equal((await rig.room.fetch(new Request('https://room/connect', { headers }))).status, 101)
  return rig.server()
}

test('a tagged player\'s chat messages carry the badge, in the live frame and in history', async () => {
  const rig = roomNamespace(ChatRoom)
  const dev = await open(rig, 'K1', 'cixx', 'dev')
  const other = await open(rig, 'K2', 'QuietFalcon-482')
  rig.clock.now += 4000
  await rig.room.webSocketMessage(dev, JSON.stringify({ type: 'send', text: 'hello' }))
  rig.clock.now += 4000
  await rig.room.webSocketMessage(other, JSON.stringify({ type: 'send', text: 'hi' }))
  const live = other.frames().filter(f => f.type === 'message').map(f => [f.message.name, f.message.badge])
  assert.deepEqual(live, [['cixx', 'dev'], ['QuietFalcon-482', undefined]])

  const later = await open(rig, 'K3', 'BraveOtter-102')
  const [history] = later.frames()
  assert.deepEqual(history.messages.map(m => m.badge), ['dev', undefined])
})

test('a badge header the room does not know is dropped', async () => {
  const rig = roomNamespace(ChatRoom)
  const odd = await open(rig, 'K1', 'cixx', 'owner')
  assert.equal('badge' in odd.deserializeAttachment(), false)
})

test('a deleted player\'s messages lose the badge with the name', async () => {
  const rig = roomNamespace(ChatRoom)
  const dev = await open(rig, 'K1', 'cixx', 'dev')
  rig.clock.now += 4000
  await rig.room.webSocketMessage(dev, JSON.stringify({ type: 'send', text: 'hello' }))
  const deleted = await rig.room.fetch(new Request('https://room/deleted', { method: 'POST', body: JSON.stringify({ key: 'K1' }) }))
  assert.equal(deleted.status, 200)
  const later = await open(rig, 'K3', 'BraveOtter-102')
  assert.equal('badge' in later.frames()[0].messages[0], false)
})

test('deleting an account removes its badge row', async () => {
  const { db, env } = realEnvironment()
  const dev = await member(db, 'cixx')
  tag(db, dev.key)
  assert.equal((await call(env, 'DELETE', '/v1/me', undefined, dev.auth)).status, 200)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM badges').get().n, 0)
})
