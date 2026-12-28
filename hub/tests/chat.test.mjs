import assert from 'node:assert/strict'
import test from 'node:test'
import worker from '../worker.js'
import { ChatRoom } from '../chat.js'
import { environment, deviceKey, roomNamespace, freshAddress, post } from './fakes.mjs'

// Joins a device through the Worker and returns a session token.
async function signedUp(env) {
  const device = await deviceKey()
  const join = await worker.fetch(post('/v1/join', { publicKey: device.publicKey }, { 'cf-connecting-ip': freshAddress() }), env)
  const { name } = await join.json()
  const { challenge } = await (await worker.fetch(post('/v1/challenge', { publicKey: device.publicKey }), env)).json()
  const signature = await device.signIn(challenge)
  const { token } = await (await worker.fetch(post('/v1/session', { publicKey: device.publicKey, challenge, signature }), env)).json()
  return { device, name, token }
}

const connectRequest = (token, headers = {}) =>
  new Request('https://hub.test/v1/chat', { headers: { upgrade: 'websocket', authorization: `Bearer ${token}`, ...headers } })

// Connects straight to a room as the Worker would, with a made-up identity.
async function open(rig, key, name, { mod = '0', banned = '0' } = {}) {
  const response = await rig.room.fetch(new Request('https://room/connect', {
    headers: { upgrade: 'websocket', 'x-hub-key': key, 'x-hub-name': name, 'x-hub-mod': mod, 'x-hub-banned': banned },
  }))
  assert.equal(response.status, 101)
  return rig.server()
}

// Each line moves the injected clock on, so the room's 2-second rule never gets in the way of tests about other things.
const say = (rig, socket, text) => {
  rig.clock.now += 4000
  return rig.room.webSocketMessage(socket, JSON.stringify({ type: 'send', text }))
}

test('connecting sends history of at most 100 messages, the slow and locked state, and the sender\'s name', async () => {
  const rig = roomNamespace(ChatRoom)
  rig.ctx.storage.data.set('slow', 5)
  rig.ctx.storage.data.set('lockedAt', 123)
  for (let n = 1; n <= 150; n++) {
    rig.ctx.storage.data.set(`msg:${String(n).padStart(12, '0')}`, { id: String(n), from: 'k', name: 'Old', minute: '2026-12-28T10:00', text: `m${n}` })
  }
  rig.ctx.storage.data.set('seq', 150)
  const socket = await open(rig, 'K1', 'QuietFalcon-417', { mod: '1' })
  const [history] = socket.frames()
  assert.equal(history.type, 'history')
  assert.equal(history.messages.length, 100)
  assert.equal(history.messages[0].text, 'm51')
  assert.equal(history.messages[99].text, 'm150')
  assert.equal(history.slow, 5)
  assert.equal(history.locked, true)
  // A moderator is told its own key, so its own messages are known by key; players are not sent keys at all.
  assert.deepEqual(history.you, { name: 'QuietFalcon-417', mod: true, key: 'K1' })
  assert.deepEqual(socket.deserializeAttachment(), { key: 'K1', name: 'QuietFalcon-417', mod: true, banned: false })
})

test('a fresh room is not slow and not locked', async () => {
  const rig = roomNamespace(ChatRoom)
  const [history] = (await open(rig, 'K1', 'A-111')).frames()
  assert.deepEqual([history.messages, history.slow, history.locked], [[], 0, false])
})

test('a sent message is broadcast to every socket with the minute-precision time', async () => {
  const rig = roomNamespace(ChatRoom)
  rig.clock.now = Date.UTC(2026, 11, 28, 9, 5, 42, 123)
  const one = await open(rig, 'K1', 'QuietFalcon-417')
  const two = await open(rig, 'K2', 'BoldOtter-208', { mod: '1' })
  await say(rig, one, 'hello there')
  for (const socket of [one, two]) {
    const { type, message } = socket.frames().at(-1)
    assert.equal(type, 'message')
    assert.equal(message.text, 'hello there')
    assert.equal(message.name, 'QuietFalcon-417')
    assert.equal(message.minute, '2026-12-28T09:05')
    assert.match(message.id, /^[0-9a-f]{16}$/)
  }
  // The key goes to moderator sockets only.
  assert.equal(two.frames().at(-1).message.from, 'K1')
  assert.equal('from' in one.frames().at(-1).message, false)
})

test('players never get a key: history and messages carry from only for moderators', async () => {
  const rig = roomNamespace(ChatRoom)
  rig.ctx.storage.data.set('msg:000000000001', { id: 'a', from: 'K9', name: 'OldOwl-100', minute: '2026-12-28T10:00', text: 'x' })
  rig.ctx.storage.data.set('seq', 1)
  const mod = await open(rig, 'KM', 'ModFox-001', { mod: '1' })
  const player = await open(rig, 'KP', 'PlainEel-002')
  assert.equal(mod.frames()[0].messages[0].from, 'K9')
  assert.deepEqual(player.frames()[0].messages[0], { id: 'a', name: 'OldOwl-100', minute: '2026-12-28T10:00', text: 'x' })
  assert.deepEqual(player.frames()[0].you, { name: 'PlainEel-002', mod: false })
  await say(rig, player, 'hi')
  assert.equal(mod.frames().at(-1).message.from, 'KP')
  assert.equal('from' in player.frames().at(-1).message, false)
  // Stored messages keep the key, so moderators can still mute and ban.
  assert.equal((await rig.ctx.storage.get('msg:000000000002')).from, 'KP')
})

test('empty text is refused with an error to the sender only', async () => {
  const rig = roomNamespace(ChatRoom)
  const one = await open(rig, 'K1', 'A-111')
  const two = await open(rig, 'K2', 'B-222')
  await say(rig, one, '   ')
  assert.deepEqual(one.frames().at(-1), { type: 'error', code: 'empty' })
  assert.equal(two.frames().length, 1)
  await rig.room.webSocketMessage(one, 'not json')
  await rig.room.webSocketMessage(one, JSON.stringify({ type: 'send' }))
  assert.equal(one.frames().at(-1).code, 'empty')
})

test('a banned account cannot send', async () => {
  const rig = roomNamespace(ChatRoom)
  const socket = await open(rig, 'K1', 'A-111', { banned: '1' })
  assert.equal(rig.ctx.storage.data.get('ban:K1'), 1, 'a ban holds no time')
  await say(rig, socket, 'hi')
  assert.deepEqual(socket.frames().at(-1), { type: 'error', code: 'banned' })
})

test('only the latest 500 messages are kept', async () => {
  const rig = roomNamespace(ChatRoom)
  const socket = await open(rig, 'K1', 'A-111')
  for (let n = 1; n <= 505; n++) await say(rig, socket, `m${n}`)
  const kept = [...(await rig.ctx.storage.list({ prefix: 'msg:' })).values()]
  assert.equal(kept.length, 500)
  assert.equal(kept[0].text, 'm6')
  assert.equal(kept.at(-1).text, 'm505')
  const late = await open(rig, 'K2', 'B-222')
  assert.equal(late.frames()[0].messages.length, 100)
  assert.equal(late.frames()[0].messages.at(-1).text, 'm505')
})

test('x-hub headers sent by the client are replaced by the Worker\'s own', async () => {
  const rig = roomNamespace(ChatRoom)
  const env = environment({ CHAT: rig.namespace })
  const { device, name, token } = await signedUp(env)
  const response = await worker.fetch(connectRequest(token, {
    'x-hub-key': 'someone-else', 'x-hub-name': 'Forged-000', 'x-hub-mod': '1', 'x-hub-banned': '0',
  }), env)
  assert.equal(response.status, 101)
  const socket = rig.server()
  assert.deepEqual(socket.deserializeAttachment(), { key: device.publicKey, name, mod: false, banned: false })
  assert.deepEqual(socket.frames()[0].you, { name, mod: false })
})

test('the Worker passes on the account\'s moderator and banned flags', async () => {
  const rig = roomNamespace(ChatRoom)
  const env = environment({ CHAT: rig.namespace })
  const { device, token } = await signedUp(env)
  env.MOD_KEYS = device.publicKey
  env.DB.accounts[0].banned = 1
  assert.equal((await worker.fetch(connectRequest(token), env)).status, 101)
  assert.deepEqual(rig.server().deserializeAttachment().mod, true)
  assert.deepEqual(rig.server().deserializeAttachment().banned, true)
})

test('GET /v1/chat refuses without an upgrade, without a token, and for a deleted account', async () => {
  const rig = roomNamespace(ChatRoom)
  const env = environment({ CHAT: rig.namespace })
  const { token } = await signedUp(env)
  const plain = new Request('https://hub.test/v1/chat', { headers: { authorization: `Bearer ${token}` } })
  assert.equal((await worker.fetch(plain, env)).status, 426)
  assert.equal((await worker.fetch(connectRequest('garbage'), env)).status, 401)
  env.DB.accounts.length = 0
  assert.equal((await worker.fetch(connectRequest(token), env)).status, 401)
  assert.equal(rig.Pair.made.length, 0)
})

test('the room only upgrades on /connect and only takes events by POST', async () => {
  const rig = roomNamespace(ChatRoom)
  const upgrade = { upgrade: 'websocket', 'x-hub-key': 'K', 'x-hub-name': 'A-111' }
  assert.equal((await rig.room.fetch(new Request('https://room/other', { headers: upgrade }))).status, 404)
  assert.equal((await rig.room.fetch(new Request('https://room/connect'))).status, 426)
  assert.equal((await rig.room.fetch(new Request('https://room/connect', { headers: { upgrade: 'websocket' } }))).status, 400)
  assert.equal((await rig.room.fetch(new Request('https://room/joined'))).status, 404)
  assert.equal(rig.Pair.made.length, 0)
})

test('the room accepts the socket through the hibernation API', async () => {
  const rig = roomNamespace(ChatRoom)
  await open(rig, 'K1', 'A-111')
  assert.equal(rig.ctx.sockets.length, 1)
})

test('renamed and deleted rewrite stored names, and deleted closes the key\'s sockets', async () => {
  const rig = roomNamespace(ChatRoom)
  const one = await open(rig, 'K1', 'QuietFalcon-417')
  const one2 = await open(rig, 'K1', 'QuietFalcon-417')
  const two = await open(rig, 'K2', 'BoldOtter-208')
  const mod = await open(rig, 'KM', 'ModFox-001', { mod: '1' })
  await say(rig, one, 'a')
  const a = one.frames().at(-1).message.id
  await say(rig, two, 'b')
  const event = (path, body) => rig.room.fetch(new Request('https://room/' + path, { method: 'POST', body: JSON.stringify(body) }))
  const stored = async () => [...(await rig.ctx.storage.list({ prefix: 'msg:' })).values()]
  const names = async () => (await stored()).map(m => m.name)

  assert.equal((await event('renamed', { key: 'K1', name: 'NewName-999' })).status, 200)
  assert.deepEqual(await names(), ['NewName-999', 'BoldOtter-208'])
  // Players learn which messages changed, not whose key; the renamed player's own sockets are told it is them.
  assert.deepEqual(two.frames().at(-1), { type: 'renamed', ids: [a], name: 'NewName-999' })
  assert.deepEqual(mod.frames().at(-1), { type: 'renamed', ids: [a], name: 'NewName-999', from: 'K1' })
  assert.deepEqual(one.frames().at(-1), { type: 'renamed', ids: [a], name: 'NewName-999', you: true })
  assert.equal(one.deserializeAttachment().name, 'NewName-999')
  await say(rig, one, 'c')
  const c = one.frames().at(-1).message.id
  assert.equal(two.frames().at(-1).message.name, 'NewName-999')

  assert.equal((await event('deleted', { key: 'K1' })).status, 200)
  assert.deepEqual(await names(), ['deleted player', 'BoldOtter-208', 'deleted player'])
  // No link back: the stored messages lose the key, and not even moderators are told it.
  assert.deepEqual((await stored()).map(m => 'from' in m), [false, true, false])
  assert.deepEqual(two.frames().at(-1), { type: 'renamed', ids: [a, c], name: 'deleted player' })
  assert.deepEqual(mod.frames().at(-1), { type: 'renamed', ids: [a, c], name: 'deleted player' })
  const late = await open(rig, 'KM2', 'ModEel-002', { mod: '1' })
  assert.deepEqual(late.frames()[0].messages.map(m => m.from), [undefined, 'K2', undefined])
  assert.notEqual(one.closed, null)
  assert.notEqual(one2.closed, null)
  assert.equal(two.closed, null)
})

test('a joined event for a key with a bad body is refused', async () => {
  const rig = roomNamespace(ChatRoom)
  const bad = await rig.room.fetch(new Request('https://room/joined', { method: 'POST', body: '{}' }))
  assert.equal(bad.status, 400)
  assert.equal(rig.ctx.storage.data.size, 0)
})

test('join records older than 24 h are removed by the alarm', async () => {
  const rig = roomNamespace(ChatRoom)
  const hour = 3_600_000
  const joined = (key, at) => rig.room.fetch(new Request('https://room/joined', { method: 'POST', body: JSON.stringify({ key, at }) }))
  await joined('OLD', rig.clock.now)
  assert.equal(await rig.ctx.storage.getAlarm(), rig.clock.now + hour)
  rig.clock.now += 20 * hour
  await joined('NEW', rig.clock.now)
  rig.clock.now += 5 * hour
  await rig.ctx.storage.setAlarm(null) // a fired alarm is cleared
  await rig.room.alarm()
  assert.deepEqual([...(await rig.ctx.storage.list({ prefix: 'joined:' })).keys()], ['joined:NEW'])
  assert.equal(await rig.ctx.storage.getAlarm(), rig.clock.now + hour)
  rig.clock.now += 20 * hour
  await rig.ctx.storage.setAlarm(null)
  await rig.room.alarm()
  assert.equal((await rig.ctx.storage.list({ prefix: 'joined:' })).size, 0)
  assert.equal(await rig.ctx.storage.getAlarm(), null)
})

test('webSocketClose just lets the socket go', async () => {
  const rig = roomNamespace(ChatRoom)
  const socket = await open(rig, 'K1', 'A-111')
  await rig.room.webSocketClose(socket, 1001, 'bye', true)
  assert.equal(socket.closed.code, 1001)
})

test('deleted still closes the key\'s other sockets when one is already closing, and refuses later messages', async () => {
  const rig = roomNamespace(ChatRoom)
  const first = await open(rig, 'K1', 'A-111')
  const second = await open(rig, 'K1', 'A-111')
  first.close(1001, 'client left') // closing, webSocketClose not run yet
  const response = await rig.room.fetch(new Request('https://room/deleted', { method: 'POST', body: JSON.stringify({ key: 'K1' }) }))
  assert.equal(response.status, 200)
  assert.equal(second.closed.reason, 'deleted')
  const survivor = await open(rig, 'K1', 'A-111') // a socket that got past the sweep
  await say(rig, survivor, 'still here')
  assert.deepEqual(survivor.frames().at(-1), { type: 'error', code: 'banned' })
  assert.equal((await rig.ctx.storage.list({ prefix: 'msg:' })).size, 0)
})

test('a storage failure (a free-plan limit) on send answers busy instead of losing the message silently', async () => {
  const rig = roomNamespace(ChatRoom)
  const socket = await open(rig, 'K1', 'A-111')
  rig.ctx.storage.put = async () => { throw new Error('storage limit exceeded') }
  await say(rig, socket, 'hello')
  assert.deepEqual(socket.frames().at(-1), { type: 'error', code: 'busy' })
})
