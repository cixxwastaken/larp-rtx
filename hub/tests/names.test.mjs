// Custom names: the rules, the moderator's Set name, retired names and the re-roll refusal.
// Runs the real Worker over real SQLite (as real-sql.test.mjs does), so the new statements and indexes are checked for real.
import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import worker from '../worker.js'
import { nameProblem, isRandomName } from '../names.js'
import { makeToken } from '../auth.js'
import { TOKEN_SECRET, chatNamespace, deviceKey } from './fakes.mjs'

export function realEnvironment(extra = {}) {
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
  const env = { DB: { prepare: sql => make(sql, []) }, CHAT: chatNamespace(), TOKEN_SECRET, MOD_KEYS: '', CACHE: { match: async () => undefined, put: async () => {} }, ...extra }
  return { db, env }
}

// An account as join would make it, plus a token for it.
export async function member(db, name, extra = {}) {
  const { publicKey: key } = await deviceKey()
  const row = { joined: '2026-11-03', banned: 0, playtime_hours: null, ...extra }
  db.prepare('INSERT INTO accounts (key, name, joined, banned, playtime_hours) VALUES (?, ?, ?, ?, ?)').run(key, name, row.joined, row.banned, row.playtime_hours)
  const { token } = await makeToken({ TOKEN_SECRET }, key, Date.now())
  return { key, auth: { authorization: 'Bearer ' + token } }
}

export const call = (env, method, path, body, headers) =>
  worker.fetch(new Request('https://hub.test' + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env)

const nameOf = (db, key) => db.prepare('SELECT name FROM accounts WHERE key = ?').get(key)?.name

test('nameProblem', () => {
  for (const good of ['Lamp', 'cixx_99', 'A-b_c', 'abc', 'a'.repeat(20)]) assert.equal(nameProblem(good), null, good)
  for (const bad of ['ab', 'a'.repeat(21), '9lives', 'has space', 'é-name', '_lead', '-lead', 'QuietFalcon-482', 'quietfalcon-482', 'Lamp-123', '', null, 42])
    assert.equal(nameProblem(bad), 'bad', String(bad))
  for (const reserved of ['ADMIN', 'Mod', 'Deleted-Player', 'deleted_player', 'moderator', 'LarpRTX', 'system', 'hub', 'deleted'])
    assert.equal(nameProblem(reserved), 'reserved', reserved)
  assert.equal(isRandomName('QuietFalcon-482'), true)
  assert.equal(isRandomName('Cixx'), false)
})

test('Set name: only a moderator, and a moderator can name themselves', async () => {
  const { db, env } = realEnvironment()
  const mod = await member(db, 'QuietFalcon-482')
  const player = await member(db, 'BraveOtter-102')
  env.MOD_KEYS = mod.key

  let response = await call(env, 'POST', '/v1/mod/name', { key: player.key, name: 'Sneaky' }, player.auth)
  assert.equal(response.status, 403)
  assert.equal(nameOf(db, player.key), 'BraveOtter-102')

  response = await call(env, 'POST', '/v1/mod/name', { key: mod.key, name: 'Cixx' }, mod.auth)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { name: 'Cixx' })
  assert.equal(nameOf(db, mod.key), 'Cixx')

  response = await call(env, 'GET', '/v1/profile/Cixx', undefined, player.auth)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).name, 'Cixx')

  const log = db.prepare('SELECT day, moderator, action, target, detail FROM modlog').all().map(r => ({ ...r }))
  assert.equal(log.length, 1)
  assert.match(log[0].day, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual({ ...log[0], day: undefined }, { day: undefined, moderator: mod.key, action: 'set-name', target: mod.key, detail: 'Cixx' })
  assert.deepEqual(env.CHAT.calls.map(c => [c.url, c.body]), [['https://room/renamed', { key: mod.key, name: 'Cixx' }]])
})

test('Set name refuses bad, reserved and unknown', async () => {
  const { db, env } = realEnvironment()
  const mod = await member(db, 'QuietFalcon-482')
  env.MOD_KEYS = mod.key
  const set = body => call(env, 'POST', '/v1/mod/name', body, mod.auth)

  let response = await set({ key: mod.key, name: 'no spaces' })
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { ok: false, reason: 'bad' })
  response = await set({ key: mod.key, name: 'Admin' })
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { ok: false, reason: 'reserved' })
  const { publicKey: stranger } = await deviceKey()
  assert.equal((await set({ key: stranger, name: 'Ghost' })).status, 404)
  assert.equal((await set({ key: 7, name: 'Ghost' })).status, 404)
  assert.equal(nameOf(db, mod.key), 'QuietFalcon-482')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM modlog').get().n, 0)
})

test('taken ignores case and covers retired names', async () => {
  const { db, env } = realEnvironment()
  const mod = await member(db, 'QuietFalcon-482')
  const bob = await member(db, 'BraveOtter-102')
  const other = await member(db, 'CalmHeron-303')
  env.MOD_KEYS = mod.key
  const set = (key, name) => call(env, 'POST', '/v1/mod/name', { key, name }, mod.auth)

  assert.equal((await set(bob.key, 'Bob')).status, 200)
  let response = await set(other.key, 'bob')
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { ok: false, reason: 'taken' })

  // Bob deletes his account: the custom name is retired, never given out again.
  assert.equal((await call(env, 'DELETE', '/v1/me', undefined, bob.auth)).status, 200)
  response = await set(other.key, 'BOB')
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { ok: false, reason: 'taken' })
  assert.equal(nameOf(db, other.key), 'CalmHeron-303')

  // A random name is never retired.
  assert.equal((await call(env, 'DELETE', '/v1/me', undefined, other.auth)).status, 200)
  assert.deepEqual(db.prepare('SELECT name_lower FROM retired_names').all().map(r => r.name_lower), ['bob'])
})

test('the case-insensitive index holds even past the check', () => {
  const { db } = realEnvironment()
  db.prepare("INSERT INTO accounts (key, name, joined) VALUES ('k1', 'Lamp', '2026-12-01')").run()
  assert.throws(() => db.prepare("INSERT INTO accounts (key, name, joined) VALUES ('k2', 'LAMP', '2026-12-01')").run(), /UNIQUE/)
})

test('set name retires the old custom name and tells the room', async () => {
  const { db, env } = realEnvironment()
  const mod = await member(db, 'QuietFalcon-482')
  const other = await member(db, 'CalmHeron-303')
  env.MOD_KEYS = mod.key
  const set = (key, name) => call(env, 'POST', '/v1/mod/name', { key, name }, mod.auth)

  assert.equal((await set(mod.key, 'Cixx')).status, 200)
  assert.equal((await set(mod.key, 'CixxRTX')).status, 200)
  assert.equal(nameOf(db, mod.key), 'CixxRTX')
  assert.equal((await set(other.key, 'cixx')).status, 409)
  assert.deepEqual(env.CHAT.calls.at(-1).body, { key: mod.key, name: 'CixxRTX' })
  // Only the custom name was retired, not the first random one.
  assert.deepEqual(db.prepare('SELECT name_lower FROM retired_names').all().map(r => r.name_lower), ['cixx'])
  // Changing only the case keeps the name usable by its holder.
  assert.equal((await set(mod.key, 'cixxrtx')).status, 200)
  assert.equal(nameOf(db, mod.key), 'cixxrtx')
})

test('re-roll is refused while holding a custom name', async () => {
  const { db, env } = realEnvironment()
  const mod = await member(db, 'QuietFalcon-482')
  env.MOD_KEYS = mod.key
  assert.equal((await call(env, 'POST', '/v1/mod/name', { key: mod.key, name: 'Cixx' }, mod.auth)).status, 200)
  const response = await call(env, 'POST', '/v1/me/rename', undefined, mod.auth)
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { ok: false, reason: 'custom' })
  assert.equal(nameOf(db, mod.key), 'Cixx')
})

test('profile lookup takes custom names and refuses names that are neither kind', async () => {
  const { db, env } = realEnvironment()
  const viewer = await member(db, 'QuietFalcon-482')
  await member(db, 'cixx_99')
  assert.equal((await call(env, 'GET', '/v1/profile/cixx_99', undefined, viewer.auth)).status, 200)
  assert.equal((await call(env, 'GET', '/v1/profile/has%20space', undefined, viewer.auth)).status, 404)
  assert.equal((await call(env, 'GET', '/v1/profile/ab', undefined, viewer.auth)).status, 404)
})

test('a clash the check missed (a race) is still taken, not an error', async () => {
  const { applyName } = await import('../accounts.js')
  const { db, env } = realEnvironment()
  await member(db, 'Lamp')
  const other = await member(db, 'CalmHeron-303')
  assert.deepEqual(await applyName(env, other.key, 'LAMP', '2026-12-28'), { taken: true })
  assert.equal(nameOf(db, other.key), 'CalmHeron-303')
  assert.deepEqual(env.CHAT.calls, [])
})
