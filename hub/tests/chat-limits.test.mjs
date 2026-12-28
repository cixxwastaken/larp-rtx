import assert from 'node:assert/strict'
import test from 'node:test'
import { ChatRoom } from '../chat.js'
import { database, roomNamespace } from './fakes.mjs'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

function rig(env = {}) {
  const made = roomNamespace(ChatRoom, { DB: database(), ...env })
  made.clock.now = Date.UTC(2026, 11, 28, 12, 0, 0)
  return made
}

async function open(room, key, name = 'QuietFalcon-417', { mod = '0', banned = '0' } = {}) {
  const response = await room.room.fetch(new Request('https://room/connect', {
    headers: { upgrade: 'websocket', 'x-hub-key': key, 'x-hub-name': name, 'x-hub-mod': mod, 'x-hub-banned': banned },
  }))
  assert.equal(response.status, 101)
  return room.server()
}

const say = (room, socket, text) => room.room.webSocketMessage(socket, JSON.stringify({ type: 'send', text }))
const lastError = socket => {
  const frame = socket.frames().at(-1)
  return frame.type === 'error' ? frame.code : null
}
const messages = room => room.ctx.storage.list({ prefix: 'msg:' }).then(found => [...found.values()])

test('strips control characters and refuses empty text', async () => {
  const room = rig()
  const socket = await open(room, 'K1')
  await say(room, socket, '  he\u0000l\u001flo\u007f \u200bwor\u202eld\u2066!\u009f ')
  assert.equal(socket.frames().at(-1).message.text, 'hello world!')
  room.clock.now += 3 * SECOND
  await say(room, socket, '\u0000\u200b\u202e \u2069\u007f')
  assert.equal(lastError(socket), 'empty')
  assert.equal((await messages(room)).length, 1)
})

test('refuses over 300 characters, counting emoji as one', async () => {
  const room = rig()
  const socket = await open(room, 'K1')
  await say(room, socket, '\u{1F600}'.repeat(300))
  assert.equal(socket.frames().at(-1).type, 'message')
  room.clock.now += 3 * SECOND
  await say(room, socket, 'a'.repeat(301))
  assert.equal(lastError(socket), 'too-long')
  room.clock.now += 3 * SECOND
  await say(room, socket, '\u{1F600}'.repeat(301))
  assert.equal(lastError(socket), 'too-long')
  assert.equal((await messages(room)).length, 1)
})

test('a second message within 2 s and the 21st within a minute get rate', async () => {
  const room = rig()
  const socket = await open(room, 'K1')
  await say(room, socket, 'one')
  room.clock.now += 1999
  await say(room, socket, 'two')
  assert.equal(lastError(socket), 'rate')
  room.clock.now += 1
  await say(room, socket, 'two')
  assert.equal(socket.frames().at(-1).message.text, 'two')
  for (let n = 3; n <= 20; n++) {
    room.clock.now += 2 * SECOND
    await say(room, socket, 'm' + n)
    assert.equal(socket.frames().at(-1).type, 'message', 'message ' + n)
  }
  room.clock.now += 2 * SECOND
  await say(room, socket, 'm21')
  assert.equal(lastError(socket), 'rate')
  room.clock.now += 20 * SECOND
  await say(room, socket, 'later')
  assert.equal(socket.frames().at(-1).message.text, 'later')
  // Another account is not slowed by this one.
  const other = await open(room, 'K2', 'BoldOtter-208')
  await say(room, other, 'hi')
  assert.equal(other.frames().at(-1).type, 'message')
})

test('an account joined 9 minutes ago gets new, and one joined 11 minutes ago can post', async () => {
  const room = rig()
  const young = await open(room, 'K1')
  const older = await open(room, 'K2', 'BoldOtter-208')
  room.ctx.storage.data.set('joined:K1', room.clock.now - 9 * MINUTE)
  room.ctx.storage.data.set('joined:K2', room.clock.now - 11 * MINUTE)
  await say(room, young, 'hi')
  assert.equal(lastError(young), 'new')
  await say(room, older, 'hi')
  assert.equal(older.frames().at(-1).type, 'message')
  room.clock.now += 2 * MINUTE
  await say(room, young, 'hi again')
  assert.equal(young.frames().at(-1).type, 'message')
})

test('with the lock on, accounts joined 23 h before the lock or after it get locked, while one joined 25 h before can post', async () => {
  const room = rig()
  const lockedAt = room.clock.now
  room.ctx.storage.data.set('lockedAt', lockedAt)
  const joined = { K23: lockedAt - 23 * HOUR, K25: lockedAt - 25 * HOUR, KAFTER: lockedAt + HOUR, KNONE: undefined }
  room.clock.now += 2 * HOUR
  const got = {}
  for (const [key, at] of Object.entries(joined)) {
    if (at !== undefined) room.ctx.storage.data.set('joined:' + key, at)
    const socket = await open(room, key, key + '-111')
    await say(room, socket, 'hi')
    got[key] = lastError(socket) ?? 'ok'
  }
  assert.deepEqual(got, { K23: 'locked', K25: 'ok', KAFTER: 'locked', KNONE: 'ok' })
})

test('muted until the future gets muted, and after the mute ends can post', async () => {
  const room = rig()
  const socket = await open(room, 'K1')
  room.ctx.storage.data.set('mute:K1', room.clock.now + 10 * MINUTE)
  await say(room, socket, 'hi')
  assert.equal(lastError(socket), 'muted')
  room.clock.now += 10 * MINUTE
  await say(room, socket, 'hi')
  assert.equal(socket.frames().at(-1).type, 'message')
})

test('slow mode at 30 s refuses a second message after 10 s', async () => {
  const room = rig()
  room.ctx.storage.data.set('slow', 30)
  const socket = await open(room, 'K1')
  await say(room, socket, 'one')
  assert.equal(socket.frames().at(-1).type, 'message')
  room.clock.now += 10 * SECOND
  await say(room, socket, 'two')
  assert.equal(lastError(socket), 'slow')
  room.clock.now += 20 * SECOND
  await say(room, socket, 'two')
  assert.equal(socket.frames().at(-1).message.text, 'two')
})

test('the rules apply in order: banned, muted, locked, new, text, rate, slow', async () => {
  const room = rig()
  const now = room.clock.now
  room.ctx.storage.data.set('lockedAt', now - HOUR)
  room.ctx.storage.data.set('joined:K1', now - 2 * MINUTE)
  room.ctx.storage.data.set('mute:K1', now + MINUTE)
  room.ctx.storage.data.set('ban:K1', now)
  const socket = await open(room, 'K1')
  const code = async text => {
    await say(room, socket, text)
    return lastError(socket)
  }
  assert.equal(await code(''), 'banned') // ban:<key> in storage counts even though the attachment says not banned
  room.ctx.storage.data.delete('ban:K1')
  assert.equal(await code(''), 'muted')
  room.ctx.storage.data.delete('mute:K1')
  assert.equal(await code(''), 'locked')
  room.ctx.storage.data.delete('lockedAt')
  assert.equal(await code(''), 'new')
  room.clock.now += 10 * MINUTE
  assert.equal(await code(''), 'empty')
  assert.equal(await code('a'.repeat(301)), 'too-long')
  assert.equal(await code('ok'), null)
  room.ctx.storage.data.set('slow', 30)
  room.clock.now += 5 * SECOND
  assert.equal(await code('again'), 'slow')
  room.clock.now += SECOND
  room.ctx.storage.data.set('slow', 0)
  room.clock.now -= 5 * SECOND
  assert.equal(await code('quick'), 'rate')
})

// ---- Reports ----

const report = (room, socket, id) => room.room.webSocketMessage(socket, JSON.stringify({ type: 'report', id }))

async function speak(room, socket, text) {
  room.clock.now += 3 * SECOND
  await say(room, socket, text)
  return socket.frames().at(-1).message
}

test('report writes the queue row, and the 11th report of the day is refused', async () => {
  const room = rig()
  const author = await open(room, 'AUTHOR', 'BoldOtter-208')
  const reporter = await open(room, 'REPORTER')
  const sent = []
  for (let n = 0; n < 11; n++) sent.push(await speak(room, author, 'spam ' + n))
  await report(room, reporter, sent[0].id)
  assert.deepEqual(reporter.frames().at(-1), { type: 'reported', id: sent[0].id })
  assert.deepEqual(room.room.env.DB.queue, [{
    id: 1, day: '2026-12-28', minute: '2026-12-28T12:00', reporter: 'REPORTER', message_id: sent[0].id, message_from: 'AUTHOR', message_name: 'BoldOtter-208', text: 'spam 0', closed: 0,
  }])
  for (let n = 1; n < 10; n++) await report(room, reporter, sent[n].id)
  assert.equal(room.room.env.DB.queue.length, 10)
  await report(room, reporter, sent[10].id)
  assert.deepEqual(reporter.frames().at(-1), { type: 'error', code: 'reports' })
  assert.equal(room.room.env.DB.queue.length, 10)
  // Another reporter is unaffected, and the next day the same reporter can report again.
  const other = await open(room, 'OTHER', 'CalmHeron-512')
  await report(room, other, sent[10].id)
  assert.equal(other.frames().at(-1).type, 'reported')
  room.clock.now += 24 * HOUR
  await report(room, reporter, sent[10].id)
  assert.equal(reporter.frames().at(-1).type, 'reported')
})

test('a report for a message that is gone is refused and not counted', async () => {
  const room = rig()
  const reporter = await open(room, 'REPORTER')
  await report(room, reporter, 'ffffffffffffffff')
  assert.deepEqual(reporter.frames().at(-1), { type: 'error', code: 'gone' })
  await report(room, reporter, 42)
  assert.equal(lastError(reporter), 'gone')
  assert.equal(room.room.env.DB.queue.length, 0)
  assert.equal([...room.ctx.storage.data.keys()].some(k => k.startsWith('reports:')), false)
})

test('a database failure on a report answers reports and does not count', async () => {
  const room = rig({ DB: database({ failAll: true }) })
  const author = await open(room, 'AUTHOR', 'BoldOtter-208')
  const reporter = await open(room, 'REPORTER')
  const { id } = await speak(room, author, 'hi')
  for (let n = 0; n < 12; n++) {
    await report(room, reporter, id)
    assert.deepEqual(reporter.frames().at(-1), { type: 'error', code: 'reports' })
  }
  room.room.env.DB = database()
  await report(room, reporter, id)
  assert.equal(reporter.frames().at(-1).type, 'reported')
})

test('messages can be found by id until they fall out of the last 500', async () => {
  const room = rig()
  const socket = await open(room, 'K1')
  const first = await speak(room, socket, 'first')
  const key = await room.ctx.storage.get('id:' + first.id)
  assert.equal(key, 'msg:000000000001')
  for (let n = 2; n <= 501; n++) await speak(room, socket, 'm' + n)
  assert.equal(await room.ctx.storage.get('id:' + first.id), undefined)
  const ids = [...room.ctx.storage.data.keys()].filter(k => k.startsWith('id:'))
  assert.equal(ids.length, 500)
})

test('old report counters are removed by the alarm', async () => {
  const room = rig()
  const author = await open(room, 'AUTHOR', 'BoldOtter-208')
  const reporter = await open(room, 'REPORTER')
  const { id } = await speak(room, author, 'hi')
  await report(room, reporter, id)
  assert.deepEqual([...(await room.ctx.storage.list({ prefix: 'reports:' })).keys()], ['reports:REPORTER:2026-12-28'])
  room.clock.now += 24 * HOUR
  await room.ctx.storage.setAlarm(null)
  await room.room.alarm()
  assert.equal((await room.ctx.storage.list({ prefix: 'reports:' })).size, 0)
})

test('connect builds the history before accepting the socket', async () => {
  const room = rig()
  room.ctx.storage.get = async () => {
    throw new Error('storage down')
  }
  await assert.rejects(open(room, 'K1'))
  assert.equal(room.ctx.sockets.length, 0)
})

test('two sends from one key fired together store one message and refuse the other with rate', async () => {
  const room = rig()
  const socket = await open(room, 'K1')
  await Promise.all([say(room, socket, 'a'), say(room, socket, 'b')])
  assert.equal((await messages(room)).length, 1)
  assert.deepEqual(socket.frames().filter(f => f.type === 'error'), [{ type: 'error', code: 'rate' }])
  assert.equal(socket.frames().filter(f => f.type === 'message').length, 1)
})

test('two reports fired together at 9 of 10 used make one queue row and one reports error', async () => {
  const room = rig()
  const author = await open(room, 'AUTHOR', 'BoldOtter-208')
  const reporter = await open(room, 'REPORTER')
  const { id } = await speak(room, author, 'hi')
  room.ctx.storage.data.set('reports:REPORTER:2026-12-28', 9)
  await Promise.all([report(room, reporter, id), report(room, reporter, id)])
  assert.equal(room.room.env.DB.queue.length, 1)
  assert.deepEqual(reporter.frames().filter(f => f.type === 'error'), [{ type: 'error', code: 'reports' }])
  assert.equal(room.ctx.storage.data.get('reports:REPORTER:2026-12-28'), 10)
})

test('a report keeps the message\'s own minute, not the time it was reported', async () => {
  const room = rig()
  const author = await open(room, 'AUTHOR', 'BoldOtter-208')
  const reporter = await open(room, 'REPORTER')
  const { id, minute } = await speak(room, author, 'hi')
  room.clock.now += 2 * HOUR + 17 * MINUTE
  await report(room, reporter, id)
  assert.equal(reporter.frames().at(-1).type, 'reported')
  assert.equal(minute, '2026-12-28T12:00')
  assert.deepEqual([room.room.env.DB.queue[0].day, room.room.env.DB.queue[0].minute], ['2026-12-28', minute])
})

test('storage failures on a report or a mod action answer busy', async () => {
  const room = rig()
  const author = await open(room, 'AUTHOR', 'BoldOtter-208')
  const reporter = await open(room, 'REPORTER')
  const mod = await open(room, 'MOD', 'ModFox-001', { mod: '1' })
  const { id } = await speak(room, author, 'hi')
  room.ctx.storage.put = async () => { throw new Error('storage limit exceeded') }
  await report(room, reporter, id)
  assert.deepEqual(reporter.frames().at(-1), { type: 'error', code: 'busy' })
  await room.room.webSocketMessage(mod, JSON.stringify({ type: 'mod', action: 'mute', key: 'AUTHOR', minutes: 10 }))
  assert.deepEqual(mod.frames().at(-1), { type: 'error', code: 'busy' })
})
