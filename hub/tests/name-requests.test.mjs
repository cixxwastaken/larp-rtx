// Custom name requests: the 25-hour rule, replacing, the moderator queue, approve and decline. Real Worker, real SQLite.
import assert from 'node:assert/strict'
import test from 'node:test'
import { requestName, profile } from '../accounts.js'
import { listNameRequests, approveName, declineName } from '../moderation.js'
import { makeToken } from '../auth.js'
import { TOKEN_SECRET } from './fakes.mjs'
import { realEnvironment, member, call } from './real-db.mjs'

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)
const DAY_MS = 86_400_000
const nameOf = (db, key) => db.prepare('SELECT name FROM accounts WHERE key = ?').get(key)?.name
const at = async (key, now) => ({ authorization: 'Bearer ' + (await makeToken({ TOKEN_SECRET }, key, now)).token })
const ask = async (env, who, name, now = NOW) =>
  requestName(new Request('https://hub.test/v1/me/name-request', { method: 'POST', headers: await at(who.key, now), body: JSON.stringify({ name }) }), env, now)
const ownProfile = async (env, who, name, now = NOW) =>
  (await profile(new Request('https://hub.test/v1/profile/' + name, { headers: await at(who.key, now) }), env, now)).json()
const mod = async (env, handler, path, who, now = NOW, body) =>
  handler(new Request('https://hub.test' + path, { method: path.endsWith('/names') ? 'GET' : 'POST', headers: await at(who.key, now), body: body === undefined ? undefined : JSON.stringify(body) }), env, now)

test('the 25-hour rule uses the playtime the profile shares', async () => {
  const { db, env } = realEnvironment()
  const hidden = await member(db, 'QuietFalcon-482')
  const short = await member(db, 'BraveOtter-102', { playtime_hours: 24.9 })
  const enough = await member(db, 'CalmHeron-303', { playtime_hours: 25 })

  let response = await ask(env, hidden, 'Lamp')
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { ok: false, reason: 'hours' })
  response = await ask(env, short, 'Lamp')
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { ok: false, reason: 'hours' })

  response = await ask(env, enough, 'Lamp')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { nameRequest: { name: 'Lamp', status: 'open', day: '2026-12-28' } })
  assert.deepEqual((await ownProfile(env, enough, 'CalmHeron-303')).nameRequest, { name: 'Lamp', status: 'open', day: '2026-12-28' })
  // Nobody else sees it.
  assert.equal((await ownProfile(env, short, 'CalmHeron-303')).nameRequest, undefined)
})

test('a request is refused for bad, reserved, taken and banned', async () => {
  const { db, env } = realEnvironment()
  await member(db, 'Lamp')
  const player = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  const banned = await member(db, 'BadFox-666', { playtime_hours: 40, banned: 1 })
  for (const [name, status, reason] of [['no spaces', 400, 'bad'], ['Admin', 400, 'reserved'], ['lamp', 409, 'taken']]) {
    const response = await ask(env, player, name)
    assert.equal(response.status, status, name)
    assert.deepEqual(await response.json(), { ok: false, reason }, name)
  }
  const response = await ask(env, banned, 'Fox')
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { ok: false, reason: 'banned' })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM name_requests').get().n, 0)
})

test('a second request replaces the first', async () => {
  const { db, env } = realEnvironment()
  const player = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  assert.equal((await ask(env, player, 'Lamp')).status, 200)
  assert.equal((await ask(env, player, 'Torch')).status, 200)
  assert.deepEqual(db.prepare("SELECT name FROM name_requests WHERE status = 'open'").all().map(r => r.name), ['Torch'])
})

test('the moderator list shows the current name and shared hours, oldest first', async () => {
  const { db, env } = realEnvironment()
  const boss = await member(db, 'QuietFalcon-482')
  env.MOD_KEYS = boss.key
  const first = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  const second = await member(db, 'BraveOtter-102', { playtime_hours: 30 })
  await ask(env, first, 'Lamp')
  await ask(env, second, 'Torch')
  // Hours turned off after asking: the moderator sees that.
  db.prepare('UPDATE accounts SET playtime_hours = NULL WHERE key = ?').run(second.key)
  const response = await mod(env, listNameRequests, '/v1/mod/names', boss)
  assert.equal(response.status, 200)
  const { requests } = await response.json()
  assert.deepEqual(requests.map(({ id: _id, ...rest }) => rest), [
    { name: 'Lamp', currentName: 'CalmHeron-303', playtimeHours: 40, day: '2026-12-28' },
    { name: 'Torch', currentName: 'BraveOtter-102', playtimeHours: null, day: '2026-12-28' },
  ])
  assert.ok(requests.every(r => Number.isInteger(r.id)))
})

test('approve renames, closes the request and tells the room', async () => {
  const { db, env } = realEnvironment()
  const boss = await member(db, 'QuietFalcon-482')
  env.MOD_KEYS = boss.key
  const player = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  await ask(env, player, 'Lamp')
  const [{ id }] = (await (await mod(env, listNameRequests, '/v1/mod/names', boss)).json()).requests

  const response = await mod(env, approveName, `/v1/mod/names/${id}/approve`, boss, NOW, { name: 'Lamp' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { name: 'Lamp' })
  assert.equal(nameOf(db, player.key), 'Lamp')
  assert.deepEqual(env.CHAT.calls.at(-1).body, { key: player.key, name: 'Lamp' })
  assert.deepEqual((await (await mod(env, listNameRequests, '/v1/mod/names', boss)).json()).requests, [])
  // An approved request is no longer shown to its owner.
  assert.equal((await ownProfile(env, player, 'Lamp')).nameRequest, undefined)
  assert.equal((await mod(env, approveName, `/v1/mod/names/${id}/approve`, boss, NOW, { name: 'Lamp' })).status, 404)
  assert.deepEqual(db.prepare('SELECT action, detail FROM modlog').all().map(r => [r.action, r.detail]), [['approve-name', 'Lamp']])
})

test('approve refuses a name taken since the request', async () => {
  const { db, env } = realEnvironment()
  const boss = await member(db, 'QuietFalcon-482')
  env.MOD_KEYS = boss.key
  const player = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  const other = await member(db, 'BraveOtter-102')
  await ask(env, player, 'lamp')
  assert.equal((await call(env, 'POST', '/v1/mod/name', { key: other.key, name: 'Lamp' }, boss.auth)).status, 200)
  const [{ id }] = (await (await mod(env, listNameRequests, '/v1/mod/names', boss)).json()).requests

  const response = await mod(env, approveName, `/v1/mod/names/${id}/approve`, boss, NOW, { name: 'lamp' })
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { ok: false, reason: 'taken' })
  assert.equal(nameOf(db, player.key), 'CalmHeron-303')
  assert.equal((await (await mod(env, listNameRequests, '/v1/mod/names', boss)).json()).requests.length, 1)
})

test('decline: the owner sees it, and may ask again from the next day', async () => {
  const { db, env } = realEnvironment()
  const boss = await member(db, 'QuietFalcon-482')
  env.MOD_KEYS = boss.key
  const player = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  await ask(env, player, 'Lamp')
  const [{ id }] = (await (await mod(env, listNameRequests, '/v1/mod/names', boss)).json()).requests

  let response = await mod(env, declineName, `/v1/mod/names/${id}/decline`, boss, NOW, { name: 'Lamp' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.equal((await mod(env, declineName, `/v1/mod/names/${id}/decline`, boss, NOW, { name: 'Lamp' })).status, 404)
  assert.deepEqual((await ownProfile(env, player, 'CalmHeron-303')).nameRequest, { name: 'Lamp', status: 'declined', day: '2026-12-28' })

  response = await ask(env, player, 'Torch')
  assert.equal(response.status, 429)
  assert.deepEqual(await response.json(), { ok: false, reason: 'wait', nextDay: '2026-12-29' })
  response = await ask(env, player, 'Torch', NOW + DAY_MS)
  assert.equal(response.status, 200)
  assert.deepEqual(db.prepare('SELECT action FROM modlog').all().map(r => r.action), ['decline-name'])
})

test('the moderator routes refuse players, and go through the Worker', async () => {
  const { db, env } = realEnvironment()
  const player = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  assert.equal((await call(env, 'POST', '/v1/me/name-request', { name: 'Lamp' }, player.auth)).status, 200)
  const id = db.prepare('SELECT id FROM name_requests').get().id
  for (const [method, path] of [['GET', '/v1/mod/names'], ['POST', `/v1/mod/names/${id}/approve`], ['POST', `/v1/mod/names/${id}/decline`]])
    assert.equal((await call(env, method, path, undefined, player.auth)).status, 403, path)
  assert.equal(nameOf(db, player.key), 'CalmHeron-303')
})

test('approve and decline refuse a request that changed since the moderator looked', async () => {
  const { db, env } = realEnvironment()
  const boss = await member(db, 'QuietFalcon-482')
  env.MOD_KEYS = boss.key
  const player = await member(db, 'CalmHeron-303', { playtime_hours: 40 })
  await ask(env, player, 'Lamp')
  const [{ id, name }] = (await (await mod(env, listNameRequests, '/v1/mod/names', boss)).json()).requests
  // The player swaps the name after the moderator's list was read.
  await ask(env, player, 'Swapped')
  for (const handler of [approveName, declineName]) {
    const path = `/v1/mod/names/${id}/${handler === approveName ? 'approve' : 'decline'}`
    const response = await mod(env, handler, path, boss, NOW, { name })
    assert.equal(response.status, 409, path)
    assert.deepEqual(await response.json(), { ok: false, reason: 'changed' }, path)
  }
  assert.equal(nameOf(db, player.key), 'CalmHeron-303')
  assert.deepEqual(env.CHAT.calls, [])
  assert.deepEqual(db.prepare("SELECT name, status FROM name_requests").all().map(r => ({ ...r })), [{ name: 'Swapped', status: 'open' }])
  // Without the name it saw, nothing is approved either.
  assert.equal((await mod(env, approveName, `/v1/mod/names/${id}/approve`, boss)).status, 400)
  assert.equal(nameOf(db, player.key), 'CalmHeron-303')
})
