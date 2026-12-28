import assert from 'node:assert/strict'
import test from 'node:test'
import { isPublicKey, makeChallenge, verifySignIn, makeToken, checkToken, isModerator } from '../auth.js'
import { environment, deviceKey } from './fakes.mjs'

const NOW = 1_800_000_000_000

test('a signature made with the matching private key signs in', async () => {
  const env = environment()
  const device = await deviceKey()
  const challenge = await makeChallenge(env, device.publicKey, NOW)
  assert.match(challenge, /^\d+\.[A-Za-z0-9_-]{43}$/)
  assert.equal(challenge.split('.')[0], String(NOW + 120_000))
  assert.equal(await verifySignIn(env, device.publicKey, challenge, await device.signIn(challenge), NOW + 1000), true)
})

test("a challenge older than 120 s, a changed challenge or another key's signature fails", async () => {
  const env = environment()
  const device = await deviceKey()
  const other = await deviceKey()
  const challenge = await makeChallenge(env, device.publicKey, NOW)
  const signature = await device.signIn(challenge)
  assert.equal(await verifySignIn(env, device.publicKey, challenge, signature, NOW + 120_000), false)
  assert.equal(await verifySignIn(env, device.publicKey, challenge, signature, NOW + 119_999), true)

  const [expiry, mac] = challenge.split('.')
  const longer = `${Number(expiry) + 60_000}.${mac}`
  assert.equal(await verifySignIn(env, device.publicKey, longer, await device.signIn(longer), NOW), false)

  assert.equal(await verifySignIn(env, device.publicKey, challenge, await other.signIn(challenge), NOW), false)
  // A challenge made for another key does not sign in this key, even with this key's own signature.
  const forOther = await makeChallenge(env, other.publicKey, NOW)
  assert.equal(await verifySignIn(env, device.publicKey, forOther, await device.signIn(forOther), NOW), false)
  // The signature must cover the sign-in prefix.
  assert.equal(await verifySignIn(env, device.publicKey, challenge, await device.sign(challenge), NOW), false)
  // Junk never throws.
  assert.equal(await verifySignIn(env, device.publicKey, 'x', 'y', NOW), false)
  assert.equal(await verifySignIn(env, 'nope', challenge, signature, NOW), false)
})

test('tokens expire after 1 hour and fail when any part is changed', async () => {
  const env = environment()
  const device = await deviceKey()
  const { token, expires } = await makeToken(env, device.publicKey, NOW)
  assert.equal(expires, NOW + 3_600_000)
  const header = `Bearer ${token}`
  assert.equal(await checkToken(env, header, NOW + 3_599_999), device.publicKey)
  assert.equal(await checkToken(env, header, NOW + 3_600_000), null)

  const [key, expiry, mac] = token.split('.')
  const other = await deviceKey()
  const flipped = (mac[0] === 'A' ? 'B' : 'A') + mac.slice(1)
  for (const bad of [
    `${other.publicKey}.${expiry}.${mac}`,
    `${key}.${Number(expiry) + 1}.${mac}`,
    `${key}.${expiry}.${flipped}`,
    `${key}.${expiry}`,
    `${key}.${expiry}.${mac}.extra`,
  ])
    assert.equal(await checkToken(env, `Bearer ${bad}`, NOW), null, bad)
  assert.equal(await checkToken(env, token, NOW), null)
  assert.equal(await checkToken(env, null, NOW), null)
  assert.equal(await checkToken({ ...env, TOKEN_SECRET: 'another secret, long enough to be accepted' }, header, NOW), null)
})

test('isPublicKey accepts 43-char base64url only', async () => {
  const device = await deviceKey()
  assert.equal(isPublicKey(device.publicKey), true)
  assert.equal(device.publicKey.length, 43)
  for (const bad of ['', 'a'.repeat(42), 'a'.repeat(44), device.publicKey + '=', device.publicKey.slice(0, 42) + '+', device.publicKey.slice(0, 42) + '.', null, 5, undefined])
    assert.equal(isPublicKey(bad), false, String(bad))
  // 43 characters whose last character carries non-zero spare bits are not a canonical 32-byte key.
  assert.equal(isPublicKey('A'.repeat(42) + 'B'), false)
  assert.equal(isPublicKey('A'.repeat(43)), true)
})

test('isModerator reads the comma-separated MOD_KEYS', async () => {
  const device = await deviceKey()
  const other = await deviceKey()
  const env = environment({ MOD_KEYS: ` ${other.publicKey} , ${device.publicKey}` })
  assert.equal(isModerator(env, device.publicKey), true)
  assert.equal(isModerator(environment(), device.publicKey), false)
  assert.equal(isModerator({ ...env, MOD_KEYS: undefined }, device.publicKey), false)
})
