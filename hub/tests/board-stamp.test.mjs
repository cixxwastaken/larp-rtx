// The board stamp: a change of name, or an account leaving, shows on the cached boards at once, on every server copy.
// Real Worker over real SQLite; the in-memory board cache is the real one.
import assert from 'node:assert/strict'
import test from 'node:test'
import { clearBoardMemory } from '../leaderboards.js'
import { listNameRequests, approveName } from '../moderation.js'
import { requestName } from '../accounts.js'
import { makeToken } from '../auth.js'
import { TOKEN_SECRET } from './fakes.mjs'
import { realEnvironment, member, call } from './real-db.mjs'

test.beforeEach(() => clearBoardMemory())

const NOW = Date.now()
const board = async env => (await (await call(env, 'GET', '/v1/leaderboards/playtime')).json()).rows.map(r => r.name)
const stampOf = db => db.prepare('SELECT version FROM board_stamp WHERE id = 1').get()?.version ?? 0
const at = async key => ({ authorization: 'Bearer ' + (await makeToken({ TOKEN_SECRET }, key, NOW)).token })

test('a name a moderator sets shows on the playtime board at once', async () => {
  const { db, env } = realEnvironment()
  const boss = await member(db, 'QuietFalcon-482')
  const player = await member(db, 'AmberSparrow-322', { playtime_hours: 27 })
  env.MOD_KEYS = boss.key
  assert.deepEqual(await board(env), ['AmberSparrow-322'])

  assert.equal((await call(env, 'POST', '/v1/mod/name', { key: player.key, name: 'cykeenon' }, boss.auth)).status, 200)
  assert.deepEqual(await board(env), ['cykeenon'])
  // The stamp is in the database, so the other server copies drop their cached boards too.
  assert.equal(stampOf(db), 1)
})

test('an approved name request shows on the playtime board at once', async () => {
  const { db, env } = realEnvironment()
  const boss = await member(db, 'QuietFalcon-482')
  const player = await member(db, 'AmberSparrow-322', { playtime_hours: 27 })
  env.MOD_KEYS = boss.key
  assert.deepEqual(await board(env), ['AmberSparrow-322'])

  const asked = await requestName(new Request('https://hub.test/v1/me/name-request', { method: 'POST', headers: await at(player.key), body: JSON.stringify({ name: 'cykeenon' }) }), env, NOW)
  assert.equal(asked.status, 200)
  const listed = await (await listNameRequests(new Request('https://hub.test/v1/mod/names', { headers: await at(boss.key) }), env, NOW)).json()
  const id = listed.requests[0].id
  const approved = await approveName(
    new Request(`https://hub.test/v1/mod/names/${id}/approve`, { method: 'POST', headers: await at(boss.key), body: JSON.stringify({ name: 'cykeenon' }) }), env, NOW)
  assert.equal(approved.status, 200)
  assert.deepEqual(await board(env), ['cykeenon'])
  assert.equal(stampOf(db), 1)
})

test('a re-roll shows on the playtime board at once', async () => {
  const { db, env } = realEnvironment()
  const player = await member(db, 'AmberSparrow-322', { playtime_hours: 27 })
  assert.deepEqual(await board(env), ['AmberSparrow-322'])

  const response = await call(env, 'POST', '/v1/me/rename', {}, player.auth)
  assert.equal(response.status, 200)
  const { name } = await response.json()
  assert.deepEqual(await board(env), [name])
  assert.equal(stampOf(db), 1)
})

test('a deleted account leaves the playtime board at once', async () => {
  const { db, env } = realEnvironment()
  const player = await member(db, 'AmberSparrow-322', { playtime_hours: 27 })
  await member(db, 'BraveOtter-102', { playtime_hours: 3 })
  assert.deepEqual(await board(env), ['AmberSparrow-322', 'BraveOtter-102'])

  assert.equal((await call(env, 'DELETE', '/v1/me', undefined, player.auth)).status, 200)
  assert.deepEqual(await board(env), ['BraveOtter-102'])
  assert.equal(stampOf(db), 1)
})

test('without the stamp table the boards and names still work, as before it', async () => {
  const { db, env } = realEnvironment()
  db.exec('DROP TABLE board_stamp')
  const boss = await member(db, 'QuietFalcon-482')
  const player = await member(db, 'AmberSparrow-322', { playtime_hours: 27 })
  env.MOD_KEYS = boss.key
  assert.deepEqual(await board(env), ['AmberSparrow-322'])
  assert.equal((await call(env, 'POST', '/v1/mod/name', { key: player.key, name: 'cykeenon' }, boss.auth)).status, 200)
  // No stamp to read: the cached board stays until it runs out, as it did before the stamp.
  assert.deepEqual(await board(env), ['AmberSparrow-322'])
  clearBoardMemory()
  assert.deepEqual(await board(env), ['cykeenon'])
})
