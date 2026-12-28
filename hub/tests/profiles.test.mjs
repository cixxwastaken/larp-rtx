import assert from 'node:assert/strict'
import test from 'node:test'
import worker from '../worker.js'
import { rename } from '../accounts.js'
import { makeToken } from '../auth.js'
import { checkHardware } from '../hardware.js'
import { environment, chatNamespace, deviceKey } from './fakes.mjs'

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)
const DAY_MS = 86_400_000
// "Show my hardware" is GPU, VRAM, CPU, RAM and Windows build (the vendor is how the GPU name is checked); driver and cores stay on posted runs.
const HARDWARE = { gpu: 'NVIDIA GeForce RTX 5070', gpuVendor: 'nvidia', vramMb: 12288, cpu: 'AMD Ryzen 9 7950X', ramGb: 64, os: 'Windows 11 26100' }

// An account row as join would make it, and a token for it minted at the test's fixed clock.
async function member(env, name = 'QuietFalcon-417', extra = {}) {
  const device = await deviceKey()
  env.DB.accounts.push({
    key: device.publicKey, name, joined: '2026-11-03', rerolled_on: null, free_reroll_used: 0, banned: 0, hardware: null, playtime_hours: null, show_runs: 0, ...extra,
  })
  const { token } = await makeToken(env, device.publicKey, Date.now())
  return { key: device.publicKey, token, auth: { authorization: 'Bearer ' + token } }
}

const call = (env, method, path, body, headers) =>
  worker.fetch(new Request('https://hub.test' + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env)

test('a profile shows only shared fields', async () => {
  const env = environment({ MOD_KEYS: '' })
  const owner = await member(env)
  const viewer = await member(env, 'BraveOtter-102')
  env.DB.runs.push({ id: 1, key: owner.key, day: '2026-12-01', board_group: 'g', gpu: 'RTX', fps_mean: 90, capped: 0, hidden: 0 })

  let response = await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, viewer.auth)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { name: 'QuietFalcon-417', joinedMonth: '2026-11', moderator: false, runsPosted: 1 })

  response = await call(env, 'PUT', '/v1/me/profile', { hardware: HARDWARE, playtimeHours: 120.5, showRuns: false }, owner.auth)
  assert.equal(response.status, 200)
  response = await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, viewer.auth)
  assert.deepEqual(await response.json(), { name: 'QuietFalcon-417', joinedMonth: '2026-11', moderator: false, runsPosted: 1, hardware: HARDWARE, playtimeHours: 120.5 })

  await call(env, 'PUT', '/v1/me/profile', { hardware: null, playtimeHours: null, showRuns: true }, owner.auth)
  response = await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, viewer.auth)
  assert.deepEqual(await response.json(), {
    name: 'QuietFalcon-417', joinedMonth: '2026-11', moderator: false, runsPosted: 1,
    runs: [{ id: 1, day: '2026-12-01', boardGroup: 'g', gpu: 'RTX', fpsMean: 90, capped: false }],
  })
})

test('the owner sees their own runs with showRuns off, another caller does not', async () => {
  const env = environment({ MOD_KEYS: '' })
  const owner = await member(env)
  const viewer = await member(env, 'BraveOtter-102')
  env.DB.runs.push({ id: 1, key: owner.key, day: '2026-12-01', board_group: 'g', gpu: 'RTX', fps_mean: 90, capped: 0, hidden: 0 })
  const own = await (await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, owner.auth)).json()
  assert.deepEqual(own.runs, [{ id: 1, day: '2026-12-01', boardGroup: 'g', gpu: 'RTX', fpsMean: 90, capped: false }])
  const other = await (await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, viewer.auth)).json()
  assert.equal('runs' in other, false)
})

test('the moderator badge follows MOD_KEYS', async () => {
  const env = environment()
  const mod = await member(env)
  env.MOD_KEYS = mod.key
  const response = await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, mod.auth)
  assert.equal((await response.json()).moderator, true)
})

test('clearing hardware with null removes it', async () => {
  const env = environment()
  const owner = await member(env)
  await call(env, 'PUT', '/v1/me/profile', { hardware: HARDWARE, playtimeHours: 5, showRuns: false }, owner.auth)
  assert.ok(env.DB.accounts[0].hardware)
  const response = await call(env, 'PUT', '/v1/me/profile', { hardware: null, playtimeHours: null, showRuns: false }, owner.auth)
  assert.equal(response.status, 200)
  assert.equal(env.DB.accounts[0].hardware, null)
  assert.equal(env.DB.accounts[0].playtime_hours, null)
  assert.equal(env.DB.accounts[0].show_runs, 0)
})

test('a banned account\'s profile is 404, and so is an unknown name', async () => {
  const env = environment()
  const viewer = await member(env, 'BraveOtter-102')
  await member(env, 'QuietFalcon-417', { banned: 1 })
  assert.equal((await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, viewer.auth)).status, 404)
  assert.equal((await call(env, 'GET', '/v1/profile/NobodyHere-000', undefined, viewer.auth)).status, 404)
  assert.equal((await call(env, 'GET', '/v1/profile/%E0%A4%A', undefined, viewer.auth)).status, 404)
})

test('the first reroll is free, the second within 30 days is refused with nextDay, and allowed on day 30', async () => {
  const env = environment()
  const owner = await member(env)
  const at = days => NOW + days * DAY_MS
  const ask = async now => {
    const token = (await makeToken(env, owner.key, now)).token
    return rename(new Request('https://hub.test/v1/me/rename', { method: 'POST', headers: { authorization: 'Bearer ' + token } }), env, now)
  }

  let response = await ask(at(0))
  assert.equal(response.status, 200)
  const { name } = await response.json()
  assert.match(name, /^[A-Z][a-z]+[A-Z][a-z]+-\d{3}$/)
  assert.equal(env.DB.accounts[0].name, name)
  assert.equal(env.DB.accounts[0].rerolled_on, '2026-12-28')

  response = await ask(at(29))
  assert.equal(response.status, 429)
  assert.deepEqual(await response.json(), { ok: false, reason: 'wait', nextDay: '2027-01-27' })
  assert.equal(env.DB.accounts[0].name, name)

  response = await ask(at(30))
  assert.equal(response.status, 200)
  assert.equal(env.DB.accounts[0].rerolled_on, '2027-01-27')
})

test('rename retries a name clash', async () => {
  const env = environment()
  const owner = await member(env)
  await member(env, 'QuietFalcon-000')
  const token = (await makeToken(env, owner.key, NOW)).token
  const values = [0, 0, 0, 1, 1, 1]
  const response = await rename(new Request('https://hub.test/v1/me/rename', { method: 'POST', headers: { authorization: 'Bearer ' + token } }), env, NOW, () => values.shift())
  assert.equal(response.status, 200)
  assert.equal((await response.json()).name, 'BraveOtter-001')
})

test('rename tells the chat room', async () => {
  const env = environment()
  const owner = await member(env)
  const response = await call(env, 'POST', '/v1/me/rename', undefined, owner.auth)
  const { name } = await response.json()
  assert.deepEqual(env.CHAT.calls, [{ room: 'global', url: 'https://room/renamed', method: 'POST', body: { key: owner.key, name } }])
  // A room that is down does not undo the rename.
  const quiet = environment({ CHAT: chatNamespace({ fails: true }) })
  const other = await member(quiet)
  assert.equal((await call(quiet, 'POST', '/v1/me/rename', undefined, other.auth)).status, 200)
})

test('delete removes the account and runs and tells the room', async () => {
  const env = environment()
  const owner = await member(env)
  const other = await member(env, 'BraveOtter-102')
  env.DB.runs.push({ id: 1, key: owner.key, hidden: 0 }, { id: 2, key: other.key, hidden: 0 })
  const response = await call(env, 'DELETE', '/v1/me', undefined, owner.auth)
  assert.equal(response.status, 200)
  assert.deepEqual(env.DB.accounts.map(a => a.key), [other.key])
  assert.deepEqual(env.DB.runs.map(r => r.id), [2])
  assert.deepEqual(env.CHAT.calls, [{ room: 'global', url: 'https://room/deleted', method: 'POST', body: { key: owner.key } }])
})

test('delete leaves no link from the reports queue to the deleted key or its old name', async () => {
  const env = environment()
  const owner = await member(env)
  const other = await member(env, 'BraveOtter-102')
  const row = (id, from, name, reporter) => ({ id, day: '2026-12-28', minute: '2026-12-28T10:00', reporter, message_id: 'm' + id, message_from: from, message_name: name, text: 't', closed: 0 })
  env.DB.queue.push(row(1, owner.key, 'QuietFalcon-417', other.key), row(2, other.key, 'BraveOtter-102', owner.key))
  assert.equal((await call(env, 'DELETE', '/v1/me', undefined, owner.auth)).status, 200)
  assert.deepEqual(env.DB.queue.map(q => [q.message_from, q.message_name, q.reporter]), [
    ['', 'deleted player', other.key],
    [other.key, 'BraveOtter-102', ''],
  ])
  assert.ok(!JSON.stringify(env.DB.queue).includes(owner.key))
  assert.ok(!JSON.stringify(env.DB.queue).includes('QuietFalcon-417'))
})

test('bad hardware fields are refused with 400 and a reason', async () => {
  const env = environment()
  const owner = await member(env)
  const put = body => call(env, 'PUT', '/v1/me/profile', body, owner.auth)
  const cases = [
    [{ hardware: { ...HARDWARE, extra: 1 }, playtimeHours: null, showRuns: false }, 'unknown key hardware.extra'],
    [{ hardware: { gpu: 'NVIDIA GeForce RTX 5070' }, playtimeHours: null, showRuns: false }, 'missing hardware.gpuVendor'],
    [{ hardware: { ...HARDWARE, gpuVendor: 'matrox' }, playtimeHours: null, showRuns: false }, 'bad hardware.gpuVendor'],
    [{ hardware: { ...HARDWARE, logicalCores: 32 }, playtimeHours: null, showRuns: false }, 'unknown key hardware.logicalCores'],
    [{ hardware: { ...HARDWARE, driver: '576.80' }, playtimeHours: null, showRuns: false }, 'unknown key hardware.driver'],
    [{ hardware: { ...HARDWARE, os: 'Windows 11 <script>' }, playtimeHours: null, showRuns: false }, 'bad hardware.os'],
    [{ hardware: [], playtimeHours: null, showRuns: false }, 'hardware is not an object'],
    [{ hardware: null, playtimeHours: -1, showRuns: false }, 'bad playtimeHours'],
    [{ hardware: null, playtimeHours: 100001, showRuns: false }, 'bad playtimeHours'],
    [{ hardware: null, playtimeHours: '5', showRuns: false }, 'bad playtimeHours'],
    [{ hardware: null, playtimeHours: null, showRuns: 1 }, 'bad showRuns'],
    [{ hardware: null, playtimeHours: null }, 'missing showRuns'],
    [{ playtimeHours: null, showRuns: false }, 'missing hardware'],
  ]
  for (const [body, reason] of cases) {
    const response = await put(body)
    assert.equal(response.status, 400, reason)
    assert.deepEqual(await response.json(), { ok: false, reason })
  }
  assert.equal(env.DB.accounts[0].hardware, null)
  assert.equal((await put({ hardware: null, playtimeHours: 100000, showRuns: false })).status, 200)
  assert.equal((await put({ hardware: null, playtimeHours: 0, showRuns: false })).status, 200)
})

test('GPU, CPU and driver text is limited to plain device names', () => {
  const ok = (gpuVendor, gpu) => checkHardware({ gpuVendor, gpu, logicalCores: 8 }).clean?.gpu === gpu
  assert.ok(ok('nvidia', 'NVIDIA GeForce RTX 5070'))
  assert.ok(ok('amd', 'AMD Radeon RX 9070 XT'))
  assert.ok(ok('intel', 'Intel(R) Arc(TM) B580'.replace(/\((R|TM)\)/g, '')))
  assert.ok(ok('intel', 'Intel(R) Arc B580'))
  assert.ok(ok('other', 'Some Future Card'))
  for (const gpu of ['visit http://evil.example', 'NVIDIA <b>RTX</b>', 'NVIDIA RTX \u2122', 'NVIDIA ' + 'x'.repeat(60), '']) {
    assert.deepEqual(checkHardware({ gpuVendor: 'nvidia', gpu, logicalCores: 8 }), { reason: 'bad hardware.gpu' }, gpu)
  }
  assert.deepEqual(checkHardware({ gpuVendor: 'nvidia', gpu: 'Buy cheap pills', logicalCores: 8 }), { reason: 'bad hardware.gpu' })
  assert.deepEqual(checkHardware({ gpuVendor: 'amd', gpu: 'NVIDIA RTX 5070', logicalCores: 8 }), { reason: 'bad hardware.gpu' })
  assert.deepEqual(checkHardware({ gpuVendor: 'amd', cpu: 'AMD: <3', logicalCores: 8 }), { reason: 'bad hardware.cpu' })
  assert.deepEqual(checkHardware({ gpuVendor: 'amd', driver: '32.0.15.6094 / x', logicalCores: 8 }), { reason: 'bad hardware.driver' })
  assert.deepEqual(checkHardware({ gpuVendor: 'amd', driver: '32.0.15.6094', cpu: 'AMD Ryzen 9 7950X', logicalCores: 8 }).clean, { gpuVendor: 'amd', driver: '32.0.15.6094', cpu: 'AMD Ryzen 9 7950X', logicalCores: 8 })
})

test('a profile is refused (400) for a gpu without its vendor word', async () => {
  const env = environment()
  const owner = await member(env)
  const response = await call(env, 'PUT', '/v1/me/profile', { hardware: { ...HARDWARE, gpu: 'Buy cheap pills' }, playtimeHours: null, showRuns: false }, owner.auth)
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { ok: false, reason: 'bad hardware.gpu' })
})

test('requests without a valid token get 401', async () => {
  const env = environment()
  const owner = await member(env)
  const expired = (await makeToken(env, owner.key, Date.now() - 2 * 3_600_000)).token
  const body = { hardware: null, playtimeHours: null, showRuns: false }
  const routes = [['PUT', '/v1/me/profile', body], ['GET', '/v1/profile/QuietFalcon-417'], ['POST', '/v1/me/rename'], ['DELETE', '/v1/me']]
  for (const [method, path, payload] of routes) {
    for (const headers of [{}, { authorization: 'Bearer nonsense' }, { authorization: 'Bearer ' + expired }]) {
      assert.equal((await call(env, method, path, payload, headers)).status, 401, `${method} ${path}`)
    }
  }
  assert.equal(env.DB.accounts.length, 1)
  assert.equal(env.CHAT.calls.length, 0)
})

test('a valid token for a deleted account gets 401', async () => {
  const env = environment()
  const owner = await member(env)
  env.DB.accounts.length = 0
  assert.equal((await call(env, 'POST', '/v1/me/rename', undefined, owner.auth)).status, 401)
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { hardware: null, playtimeHours: null, showRuns: false }, owner.auth)).status, 401)
  assert.equal((await call(env, 'DELETE', '/v1/me', undefined, owner.auth)).status, 401)
  assert.equal(env.CHAT.calls.length, 0)
})

test('a deleted account\'s token cannot read profiles, and a banned one still can', async () => {
  const env = environment()
  const reader = await member(env, 'BraveOtter-102')
  await member(env, 'QuietFalcon-417')
  assert.equal((await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, reader.auth)).status, 200)
  const banned = env.DB.accounts[1]
  banned.banned = 1
  assert.equal((await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, reader.auth)).status, 404)
  const bannedAuth = { authorization: 'Bearer ' + (await makeToken(env, banned.key, Date.now())).token }
  assert.equal((await call(env, 'GET', '/v1/profile/BraveOtter-102', undefined, bannedAuth)).status, 200)
  env.DB.accounts.splice(0, 1)
  assert.equal((await call(env, 'GET', '/v1/profile/QuietFalcon-417', undefined, reader.auth)).status, 401)
})
