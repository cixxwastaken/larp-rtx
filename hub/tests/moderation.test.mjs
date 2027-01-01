import assert from 'node:assert/strict'
import test from 'node:test'
import worker from '../worker.js'
import { ChatRoom } from '../chat.js'
import { makeToken } from '../auth.js'
import { browseRuns } from '../runs.js'
import { environment, deviceKey, roomNamespace } from './fakes.mjs'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)

// A room and a Worker environment that share one database, with a moderator whose key is in MOD_KEYS.
async function rig() {
  const mod = await deviceKey()
  const env = environment({ MOD_KEYS: mod.publicKey })
  const made = roomNamespace(ChatRoom, { DB: env.DB })
  made.clock.now = NOW
  env.CHAT = made.namespace
  return { ...made, env, mod: mod.publicKey }
}

async function open(r, key, name, { mod = false } = {}) {
  const response = await r.room.fetch(new Request('https://room/connect', {
    headers: { upgrade: 'websocket', 'x-hub-key': key, 'x-hub-name': name, 'x-hub-mod': mod ? '1' : '0', 'x-hub-banned': '0' },
  }))
  assert.equal(response.status, 101)
  return r.server()
}

const frame = (r, socket, body) => r.room.webSocketMessage(socket, JSON.stringify(body))
const say = (r, socket, text) => frame(r, socket, { type: 'send', text })
const lastCode = socket => (socket.frames().at(-1)?.type === 'error' ? socket.frames().at(-1).code : null)
const stored = r => r.ctx.storage.list({ prefix: 'msg:' }).then(found => [...found.values()])
const addAccount = (r, key, name) =>
  r.env.DB.accounts.push({ key, name, joined: '2026-11-03', rerolled_on: null, free_reroll_used: 0, banned: 0, hardware: null, playtime_hours: null, show_runs: 0 })

test("non-moderators' mod frames do nothing", async () => {
  const r = await rig()
  const plain = await open(r, 'KPLAIN', 'Plain-111')
  const other = await open(r, 'KOTHER', 'Other-222')
  r.clock.now += 11 * MINUTE
  await say(r, other, 'hello')
  const id = other.frames().at(-1).message.id
  const before = plain.sent.length
  for (const body of [
    { type: 'mod', action: 'delete', id },
    { type: 'mod', action: 'mute', key: 'KOTHER', minutes: 10 },
    { type: 'mod', action: 'ban', key: 'KOTHER' },
    { type: 'mod', action: 'slow', seconds: 30 },
    { type: 'mod', action: 'lock', on: true },
  ]) await frame(r, plain, body)
  assert.equal(plain.sent.length, before, 'no reply')
  assert.equal(other.closed, null)
  assert.equal((await stored(r)).length, 1)
  for (const name of ['ban:KOTHER', 'mute:KOTHER', 'slow', 'lockedAt']) assert.equal(r.ctx.storage.data.has(name), false, name)
  assert.equal(r.env.DB.modlog.length, 0)
  assert.equal(r.env.DB.statements.filter(s => /UPDATE/.test(s.sql)).length, 0)
})

test('the room trusts the connect-time moderator flag, not a claim in the frame', async () => {
  const r = await rig()
  const plain = await open(r, 'KPLAIN', 'Plain-111')
  await frame(r, plain, { type: 'mod', mod: true, moderator: true, action: 'slow', seconds: 5 })
  assert.equal(r.ctx.storage.data.has('slow'), false)
})

test('delete removes the message from storage and tells every socket', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  const talker = await open(r, 'KTALK', 'Talk-333')
  r.clock.now += 11 * MINUTE
  await say(r, talker, 'bad words')
  const id = talker.frames().at(-1).message.id
  await frame(r, mod, { type: 'mod', action: 'delete', id })
  assert.equal((await stored(r)).length, 0)
  assert.equal(r.ctx.storage.data.has('id:' + id), false)
  for (const socket of [mod, talker]) assert.deepEqual(socket.frames().at(-1), { type: 'deleted', id })
  // A later joiner does not get it in history.
  await open(r, 'KLATE', 'Late-444')
  assert.deepEqual(r.server().frames()[0].messages, [])
  await frame(r, mod, { type: 'mod', action: 'delete', id })
  assert.equal(lastCode(mod), 'gone')
  assert.equal(r.env.DB.modlog.length, 1)
})

test('mute stops the account for the chosen time, and only 10, 60 or 1440 minutes are accepted', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  const talker = await open(r, 'KTALK', 'Talk-333')
  r.clock.now += 11 * MINUTE
  await frame(r, mod, { type: 'mod', action: 'mute', key: 'KTALK', minutes: 7 })
  assert.equal(lastCode(mod), 'bad')
  assert.equal(r.ctx.storage.data.has('mute:KTALK'), false)
  await frame(r, mod, { type: 'mod', action: 'mute', key: 'KTALK', minutes: 60 })
  assert.equal(r.ctx.storage.data.get('mute:KTALK'), r.clock.now + HOUR)
  await say(r, talker, 'hi')
  assert.equal(lastCode(talker), 'muted')
  r.clock.now += HOUR
  await say(r, talker, 'hi')
  assert.equal(talker.frames().at(-1).type, 'message')
  assert.equal(r.env.DB.modlog.length, 1)
  assert.equal(r.env.DB.modlog[0].detail, '60')
})

test('the alarm forgets mutes that have ended and keeps the ones still running', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  await frame(r, mod, { type: 'mod', action: 'mute', key: 'KSHORT', minutes: 10 })
  await frame(r, mod, { type: 'mod', action: 'mute', key: 'KLONG', minutes: 1440 })
  assert.equal(await r.ctx.storage.getAlarm(), r.clock.now + HOUR)
  r.clock.now += HOUR
  await r.ctx.storage.setAlarm(null)
  await r.room.alarm()
  assert.deepEqual([...(await r.ctx.storage.list({ prefix: 'mute:' })).keys()], ['mute:KLONG'])
  assert.equal(await r.ctx.storage.getAlarm(), r.clock.now + HOUR, 'a running mute keeps the alarm going')
  r.clock.now += 24 * HOUR
  await r.ctx.storage.setAlarm(null)
  await r.room.alarm()
  assert.equal((await r.ctx.storage.list({ prefix: 'mute:' })).size, 0)
  assert.equal(await r.ctx.storage.getAlarm(), null)
})

test("ban closes the key's sockets, sets banned in D1, and hides their profile and runs", async () => {
  const r = await rig()
  const viewer = await deviceKey()
  const badKey = (await deviceKey()).publicKey
  addAccount(r, viewer.publicKey, 'Viewer-100')
  addAccount(r, badKey, 'BadFox-666')
  r.env.DB.runs.push({ id: 1, key: badKey, day: '2026-12-01', run_id: 'x', track: 't', virage: 'v', track_hash: 'h', board_group: 'g', gpu: null, gpu_vendor: 'nvidia', launcher: 'l', resolution: '1x1', capped: 0, fps_mean: 90, hidden: 0, body: '{"hardware":{}}' })
  const look = async () => {
    const { token } = await makeToken(r.env, viewer.publicKey, Date.now())
    const profile = await worker.fetch(new Request('https://hub.test/v1/profile/BadFox-666', { headers: { authorization: 'Bearer ' + token } }), r.env)
    // The handler itself: the Worker's route caches browse answers for a minute.
    const runs = await (await browseRuns(new Request('https://hub.test/v1/runs'), r.env)).json()
    return { profile: profile.status, runs: runs.runs.length }
  }
  assert.deepEqual(await look(), { profile: 200, runs: 1 })

  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  const first = await open(r, badKey, 'BadFox-666')
  const second = await open(r, badKey, 'BadFox-666')
  const innocent = await open(r, 'KOK', 'Fine-555')
  await frame(r, mod, { type: 'mod', action: 'ban', key: badKey })
  // A ban holds no time.
  assert.equal(r.ctx.storage.data.get('ban:' + badKey), 1)
  assert.equal(r.env.DB.accounts.find(a => a.key === badKey).banned, 1)
  assert.equal(r.env.DB.stamp, 1, 'the boards drop the banned player at once')
  assert.ok(first.closed && second.closed)
  assert.equal(innocent.closed, null)
  assert.equal(mod.closed, null)
  assert.deepEqual(await look(), { profile: 404, runs: 0 })
  assert.equal(r.env.DB.modlog.length, 1)
})

test('a ban set in the room beats the attachment snapshot, and unban reverses it in room and D1', async () => {
  const r = await rig()
  addAccount(r, 'KTALK', 'Talk-333')
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  const talker = await open(r, 'KTALK', 'Talk-333')
  r.clock.now += 11 * MINUTE
  await frame(r, mod, { type: 'mod', action: 'ban', key: 'KTALK' })
  // The same account reconnects (its token is still good) and still cannot talk.
  const again = await open(r, 'KTALK', 'Talk-333')
  await say(r, again, 'let me in')
  assert.equal(lastCode(again), 'banned')
  await frame(r, mod, { type: 'mod', action: 'unban', key: 'KTALK' })
  assert.equal(r.ctx.storage.data.has('ban:KTALK'), false)
  assert.equal(r.env.DB.accounts[0].banned, 0)
  assert.equal(r.env.DB.stamp, 2, 'and bring them back at once')
  await say(r, again, 'thanks')
  assert.equal(again.frames().at(-1).type, 'message')
  assert.ok(talker.closed)
  assert.deepEqual(r.env.DB.modlog.map(row => row.action), ['ban', 'unban'])
})

test('lock and slow broadcast the new state', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  const talker = await open(r, 'KTALK', 'Talk-333')
  await frame(r, mod, { type: 'mod', action: 'slow', seconds: 30 })
  for (const socket of [mod, talker]) assert.deepEqual(socket.frames().at(-1), { type: 'state', slow: 30, locked: false })
  await frame(r, mod, { type: 'mod', action: 'lock', on: true })
  for (const socket of [mod, talker]) assert.deepEqual(socket.frames().at(-1), { type: 'state', slow: 30, locked: true })
  assert.equal(r.ctx.storage.data.get('lockedAt'), NOW)
  await frame(r, mod, { type: 'mod', action: 'lock', on: false })
  await frame(r, mod, { type: 'mod', action: 'slow', seconds: 0 })
  assert.deepEqual(talker.frames().at(-1), { type: 'state', slow: 0, locked: false })
  assert.equal(r.ctx.storage.data.has('lockedAt'), false)
  const before = talker.sent.length
  for (const seconds of [-1, 301, 1.5, '5']) await frame(r, mod, { type: 'mod', action: 'slow', seconds })
  await frame(r, mod, { type: 'mod', action: 'lock', on: 'yes' })
  assert.equal(talker.sent.length, before)
  assert.equal(lastCode(mod), 'bad')
  assert.equal(r.env.DB.modlog.length, 4)
})

test('an account joined 23 h before the lock stays locked after its join record is purged', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  r.ctx.storage.data.set('joined:K23', NOW - 23 * HOUR)
  r.ctx.storage.data.set('joined:K25', NOW - 25 * HOUR)
  const k23 = await open(r, 'K23', 'Old-123')
  const k25 = await open(r, 'K25', 'Older-125')
  await frame(r, mod, { type: 'mod', action: 'lock', on: true })
  assert.equal(r.ctx.storage.data.get('held:K23'), 1)
  assert.equal(r.ctx.storage.data.has('held:K25'), false)
  r.clock.now += 2 * HOUR
  await r.room.alarm()
  assert.equal(r.ctx.storage.data.has('joined:K23'), false, 'the alarm purged the join record')
  await say(r, k23, 'let me talk')
  assert.equal(lastCode(k23), 'locked')
  await say(r, k25, 'fine')
  assert.equal(k25.frames().at(-1).type, 'message')
})

test('an account that joins while locked stays locked after 25 h, and both can post after unlock', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  r.ctx.storage.data.set('joined:K23', NOW - 23 * HOUR)
  const k23 = await open(r, 'K23', 'Old-123')
  await frame(r, mod, { type: 'mod', action: 'lock', on: true })
  r.clock.now += HOUR
  const response = await r.room.fetch(new Request('https://room/joined', { method: 'POST', body: JSON.stringify({ key: 'KNEW', at: r.clock.now }) }))
  assert.equal(response.status, 200)
  assert.equal(r.ctx.storage.data.get('held:KNEW'), 1)
  const knew = await open(r, 'KNEW', 'New-999')
  r.clock.now += 25 * HOUR
  await r.room.alarm()
  assert.equal(r.ctx.storage.data.has('joined:KNEW'), false)
  await say(r, knew, 'hello')
  assert.equal(lastCode(knew), 'locked')
  await say(r, k23, 'hello')
  assert.equal(lastCode(k23), 'locked')
  assert.equal([...r.ctx.storage.data.keys()].filter(k => k.startsWith('held:')).every(k => r.ctx.storage.data.get(k) === 1), true, 'held: never stores a time')
  await frame(r, mod, { type: 'mod', action: 'lock', on: false })
  assert.equal([...r.ctx.storage.data.keys()].some(k => k.startsWith('held:')), false)
  await say(r, knew, 'hello again')
  assert.equal(knew.frames().at(-1).type, 'message')
  r.clock.now += 3 * SECOND
  await say(r, k23, 'me too')
  assert.equal(k23.frames().at(-1).type, 'message')
})

const call = async (r, method, path, key, body) => {
  const headers = {}
  if (key) headers.authorization = 'Bearer ' + (await makeToken(r.env, key, Date.now())).token
  const init = { method, headers }
  if (body !== undefined) init.body = JSON.stringify(body)
  return worker.fetch(new Request('https://hub.test' + path, init), r.env)
}

test('the reports queue lists open rows to moderators only', async () => {
  const r = await rig()
  const stranger = (await deviceKey()).publicKey
  r.env.DB.queue.push(
    { id: 1, day: '2026-12-28', minute: '2026-12-28T11:59', reporter: 'KR', message_id: 'abc', message_from: 'KA', message_name: 'BoldOtter-208', text: 'spam', closed: 0 },
    { id: 2, day: '2026-12-28', minute: '2026-12-28T11:58', reporter: 'KR', message_id: 'def', message_from: 'KB', message_name: 'CalmFox-100', text: 'old', closed: 1 },
  )
  assert.equal((await call(r, 'GET', '/v1/mod/reports', null)).status, 401)
  assert.equal((await call(r, 'GET', '/v1/mod/reports', stranger)).status, 403)
  const listed = await call(r, 'GET', '/v1/mod/reports', r.mod)
  assert.equal(listed.status, 200)
  assert.deepEqual((await listed.json()).reports, [
    { id: 1, day: '2026-12-28', minute: '2026-12-28T11:59', reporter: 'KR', messageId: 'abc', messageFrom: 'KA', messageName: 'BoldOtter-208', text: 'spam' },
  ])
  assert.equal(r.env.DB.modlog.length, 0, 'reading is not an action')
})

test('closing a report and hiding a run need a moderator and each write one modlog row', async () => {
  const r = await rig()
  const stranger = (await deviceKey()).publicKey
  r.env.DB.queue.push({ id: 1, day: '2026-12-28', minute: '2026-12-28T11:59', reporter: 'KR', message_id: 'abc', message_from: 'KA', message_name: 'BoldOtter-208', text: 'spam', closed: 0 })
  r.env.DB.runs.push({ id: 7, key: 'KA', day: '2026-12-01', run_id: 'x', track: 't', virage: 'v', track_hash: 'h', board_group: 'g', gpu: null, gpu_vendor: 'n', launcher: 'l', resolution: '1x1', capped: 0, fps_mean: 90, hidden: 0, body: '{}' })
  assert.equal((await call(r, 'POST', '/v1/mod/reports/1/close', stranger)).status, 403)
  assert.equal((await call(r, 'POST', '/v1/mod/runs/7/hide', stranger, { hidden: true })).status, 403)
  assert.equal(r.env.DB.queue[0].closed, 0)
  assert.equal(r.env.DB.runs[0].hidden, 0)

  assert.equal((await call(r, 'POST', '/v1/mod/reports/1/close', r.mod)).status, 200)
  assert.equal(r.env.DB.queue[0].closed, 1)
  assert.equal((await call(r, 'POST', '/v1/mod/reports/1/close', r.mod)).status, 404)
  assert.equal((await call(r, 'POST', '/v1/mod/reports/99/close', r.mod)).status, 404)
  assert.equal((await call(r, 'POST', '/v1/mod/runs/7/hide', r.mod, { hidden: 'yes' })).status, 400)
  assert.equal((await call(r, 'POST', '/v1/mod/runs/7/hide', r.mod, { hidden: true })).status, 200)
  assert.equal(r.env.DB.runs[0].hidden, 1)
  assert.equal(r.env.DB.stamp, 1, 'a hidden run leaves the boards at once')
  assert.equal((await call(r, 'POST', '/v1/mod/runs/7/hide', r.mod, { hidden: false })).status, 200)
  assert.equal(r.env.DB.runs[0].hidden, 0)
  assert.equal((await call(r, 'POST', '/v1/mod/runs/8/hide', r.mod, { hidden: true })).status, 404)
  assert.deepEqual(r.env.DB.modlog.map(row => [row.action, row.target]), [['close-report', '1'], ['hide-run', '7'], ['unhide-run', '7']])
})

test('every action writes one modlog row with a date and the moderator, and no time of day', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  const talker = await open(r, 'KTALK', 'Talk-333')
  r.clock.now += 11 * MINUTE
  await say(r, talker, 'hi')
  const id = talker.frames().at(-1).message.id
  const actions = [
    { action: 'delete', id }, { action: 'mute', key: 'KTALK', minutes: 10 }, { action: 'ban', key: 'KTALK' },
    { action: 'unban', key: 'KTALK' }, { action: 'slow', seconds: 5 }, { action: 'lock', on: true },
  ]
  for (const [at, body] of actions.entries()) {
    await frame(r, mod, { type: 'mod', ...body })
    assert.equal(r.env.DB.modlog.length, at + 1, body.action)
  }
  assert.deepEqual(r.env.DB.modlog.map(row => row.action), ['delete', 'mute', 'ban', 'unban', 'slow', 'lock'])
  for (const row of r.env.DB.modlog) {
    assert.equal(row.day, '2026-12-28')
    assert.equal(row.moderator, r.mod)
    assert.doesNotMatch(JSON.stringify(row), /\d{2}:\d{2}/)
  }
})

test('a database failure on a mod action tells the moderator the hub is busy and the room still holds', async () => {
  const r = await rig()
  const mod = await open(r, r.mod, 'Mod-001', { mod: true })
  const talker = await open(r, 'KTALK', 'Talk-333')
  r.env.DB.statements.length = 0
  const original = r.env.DB.prepare
  r.env.DB.prepare = () => { throw new Error('D1 is unavailable') }
  await frame(r, mod, { type: 'mod', action: 'ban', key: 'KTALK' })
  r.env.DB.prepare = original
  assert.equal(lastCode(mod), 'busy')
  assert.equal(r.ctx.storage.data.has('ban:KTALK'), true)
  assert.ok(talker.closed)
})
