import assert from 'node:assert/strict'
import test from 'node:test'
import worker from '../worker.js'
import { ADJECTIVES, NOUNS } from '../names.js'
import { environment, database, chatNamespace, deviceKey, freshAddress, post } from './fakes.mjs'

const today = () => new Date().toISOString().slice(0, 10)
const send = (env, path, body, headers = {}) =>
  worker.fetch(post(path, body, { 'cf-connecting-ip': freshAddress(), ...headers }), env)

test('the name lists hold 100 distinct plain words each', () => {
  for (const list of [ADJECTIVES, NOUNS]) {
    assert.equal(list.length, 100)
    assert.equal(new Set(list).size, 100)
    for (const word of list) assert.match(word, /^[A-Z][a-z]+$/)
  }
})

test('join stores key, name and date only and returns a name matching /^[A-Z][a-z]+[A-Z][a-z]+-\\d{3}$/', async () => {
  const env = environment()
  const device = await deviceKey()
  const response = await send(env, '/v1/join', { publicKey: device.publicKey })
  assert.equal(response.status, 200)
  const { name } = await response.json()
  assert.match(name, /^[A-Z][a-z]+[A-Z][a-z]+-\d{3}$/)
  assert.equal(env.DB.accounts.length, 1)
  const row = env.DB.accounts[0]
  assert.equal(row.key, device.publicKey)
  assert.equal(row.name, name)
  assert.match(row.joined, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(row.joined, today())
  assert.deepEqual(
    { ...row, key: null, name: null, joined: null },
    { key: null, name: null, joined: null, rerolled_on: null, free_reroll_used: 0, banned: 0, hardware: null, playtime_hours: null, show_runs: 0 },
  )
  const insert = env.DB.statements.find(s => s.sql.startsWith('INSERT'))
  assert.deepEqual(insert.args, [device.publicKey, name, today()])
})

test('joining twice with the same key gets 409 exists', async () => {
  const env = environment()
  const device = await deviceKey()
  assert.equal((await send(env, '/v1/join', { publicKey: device.publicKey })).status, 200)
  const again = await send(env, '/v1/join', { publicKey: device.publicKey })
  assert.equal(again.status, 409)
  assert.equal((await again.json()).reason, 'exists')
  assert.equal(env.DB.accounts.length, 1)
})

test('join refuses a bad body', async () => {
  const env = environment()
  assert.equal((await send(env, '/v1/join', { publicKey: 'short' })).status, 400)
  assert.equal((await send(env, '/v1/join', {})).status, 400)
  const notJson = new Request('https://hub.test/v1/join', { method: 'POST', body: 'nope', headers: { 'cf-connecting-ip': freshAddress() } })
  assert.equal((await worker.fetch(notJson, env)).status, 400)
  const big = new Request('https://hub.test/v1/join', { method: 'POST', body: 'x'.repeat(5000), headers: { 'cf-connecting-ip': freshAddress() } })
  assert.equal((await worker.fetch(big, env)).status, 413)
  assert.equal(env.DB.accounts.length, 0)
})

test('join retries on a name clash', async () => {
  const env = environment({ DB: database({ clashNames: 2 }) })
  const device = await deviceKey()
  const response = await send(env, '/v1/join', { publicKey: device.publicKey })
  assert.equal(response.status, 200)
  assert.equal(env.DB.statements.filter(s => s.sql.startsWith('INSERT')).length, 3)
  assert.equal(env.DB.accounts.length, 1)
})

test('a 4th join from one address within an hour gets 429, and the address is never written to D1', async () => {
  const env = environment()
  const address = freshAddress()
  const statuses = []
  for (let i = 0; i < 4; i++) {
    const device = await deviceKey()
    statuses.push((await worker.fetch(post('/v1/join', { publicKey: device.publicKey }, { 'cf-connecting-ip': address }), env)).status)
  }
  assert.deepEqual(statuses, [200, 200, 200, 429])
  assert.equal(env.DB.accounts.length, 3)
  assert.equal(JSON.stringify([env.DB.accounts, env.DB.statements]).includes(address), false)
})

test('the 501st join of a day gets 429', async () => {
  const env = environment()
  for (let i = 0; i < 500; i++)
    env.DB.accounts.push({ key: `k${i}`, name: `N${i}`, joined: today(), banned: 0 })
  const device = await deviceKey()
  assert.equal((await send(env, '/v1/join', { publicKey: device.publicKey })).status, 429)
  assert.equal(env.DB.accounts.length, 500)
  // Yesterday's joins do not count.
  const fresh = environment()
  for (let i = 0; i < 500; i++) fresh.DB.accounts.push({ key: `k${i}`, name: `N${i}`, joined: '2000-01-01', banned: 0 })
  assert.equal((await send(fresh, '/v1/join', { publicKey: device.publicKey })).status, 200)
})

test('join with an Origin header gets 403', async () => {
  const env = environment()
  const device = await deviceKey()
  const response = await send(env, '/v1/join', { publicKey: device.publicKey }, { origin: 'https://evil.example' })
  assert.equal(response.status, 403)
  assert.equal(env.DB.accounts.length, 0)
})

test('join tells the chat room the key and time', async () => {
  const env = environment()
  const device = await deviceKey()
  const before = Date.now()
  await send(env, '/v1/join', { publicKey: device.publicKey })
  assert.equal(env.CHAT.calls.length, 1)
  const call = env.CHAT.calls[0]
  assert.equal(call.room, 'global')
  assert.equal(call.url, 'https://room/joined')
  assert.equal(call.method, 'POST')
  assert.equal(call.body.key, device.publicKey)
  assert.ok(call.body.at >= before && call.body.at <= Date.now())
})

test('a room that is down does not undo a join', async () => {
  const env = environment({ CHAT: chatNamespace({ fails: true }) })
  const device = await deviceKey()
  assert.equal((await send(env, '/v1/join', { publicKey: device.publicKey })).status, 200)
  assert.equal(env.DB.accounts.length, 1)
})

async function signIn(env, device, headers = {}) {
  const { challenge } = await (await send(env, '/v1/challenge', { publicKey: device.publicKey })).json()
  return send(env, '/v1/session', { publicKey: device.publicKey, challenge, signature: await device.signIn(challenge) }, headers)
}

test('session returns token, name, moderator flag and banned flag', async () => {
  const device = await deviceKey()
  const env = environment({ MOD_KEYS: device.publicKey })
  const { name } = await (await send(env, '/v1/join', { publicKey: device.publicKey })).json()
  const response = await signIn(env, device)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.name, name)
  assert.equal(body.moderator, true)
  assert.equal(body.banned, false)
  assert.ok(Math.abs(body.expires - (Date.now() + 3_600_000)) < 5000)
  assert.match(body.token, new RegExp(`^${device.publicKey}\\.\\d+\\.[A-Za-z0-9_-]{43}$`))

  env.DB.accounts[0].banned = 1
  env.MOD_KEYS = ''
  const banned = await (await signIn(env, device)).json()
  assert.equal(banned.banned, true)
  assert.equal(banned.moderator, false)
})

test('session is 401 for a bad signature, a stale challenge or an unknown account', async () => {
  const env = environment()
  const device = await deviceKey()
  const stranger = await deviceKey()
  await send(env, '/v1/join', { publicKey: device.publicKey })
  const { challenge } = await (await send(env, '/v1/challenge', { publicKey: device.publicKey })).json()
  const bad = await send(env, '/v1/session', { publicKey: device.publicKey, challenge, signature: await stranger.signIn(challenge) })
  assert.equal(bad.status, 401)
  const missing = await send(env, '/v1/session', { publicKey: device.publicKey })
  assert.equal(missing.status, 401)
  // Signed correctly but never joined.
  assert.equal((await signIn(env, stranger)).status, 401)
  assert.equal((await signIn(env, device, { origin: 'https://evil.example' })).status, 403)
})

test('challenge needs a valid key', async () => {
  const env = environment()
  assert.equal((await send(env, '/v1/challenge', { publicKey: 'x' })).status, 400)
})

test('a D1 error becomes 503 busy', async () => {
  const env = environment({ DB: database({ failAll: true }) })
  const device = await deviceKey()
  const response = await send(env, '/v1/join', { publicKey: device.publicKey })
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { ok: false, busy: true })
})

test('unknown routes and methods get 404', async () => {
  const env = environment()
  assert.equal((await send(env, '/v1/nothing', {})).status, 404)
  const get = new Request('https://hub.test/v1/join', { method: 'GET' })
  assert.equal((await worker.fetch(get, env)).status, 404)
})
