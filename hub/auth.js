// Device-key sign-in: public keys are 32-byte Ed25519 keys, signatures 64 bytes, both unpadded base64url.
// Challenges and tokens are stateless: an expiry plus an HMAC-SHA-256 under env.TOKEN_SECRET.

const CHALLENGE_MS = 120_000
const TOKEN_MS = 3_600_000
const MIN_SECRET_BYTES = 32
const SIGN_IN_PREFIX = 'larprtx-hub-signin\n'
const enc = new TextEncoder()

const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/
const NUMBER_PATTERN = /^\d{1,16}$/

export function fromBase64url(s) {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0))
}

export function toBase64url(bytes) {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// 43 characters decode to 32 bytes; the last character may only carry the two spare bits as zero.
export function isPublicKey(s) {
  return typeof s === 'string' && KEY_PATTERN.test(s) && toBase64url(fromBase64url(s)) === s
}

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

// A missing or short secret is a deployment mistake: say so instead of failing deep inside WebCrypto.
function secretBytes(env) {
  const bytes = typeof env.TOKEN_SECRET === 'string' ? enc.encode(env.TOKEN_SECRET) : new Uint8Array(0)
  if (bytes.length < MIN_SECRET_BYTES) throw new ConfigError('TOKEN_SECRET must be set to at least 32 bytes')
  return bytes
}

const hmacKey = (env, usage) =>
  crypto.subtle.importKey('raw', secretBytes(env), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])

async function mac(env, text) {
  const key = await hmacKey(env, 'sign')
  return toBase64url(await crypto.subtle.sign('HMAC', key, enc.encode(text)))
}

// Constant-time check of a MAC made by mac().
async function macMatches(env, text, given) {
  if (typeof given !== 'string' || !KEY_PATTERN.test(given)) return false
  const key = await hmacKey(env, 'verify')
  return crypto.subtle.verify('HMAC', key, fromBase64url(given), enc.encode(text))
}

const challengeText = (key, expiry) => `challenge\n${key}\n${expiry}`
const tokenText = (key, expiry) => `token\n${key}\n${expiry}`

export async function makeChallenge(env, key, nowMs) {
  const expiry = nowMs + CHALLENGE_MS
  return `${expiry}.${await mac(env, challengeText(key, expiry))}`
}

async function challengeIsLive(env, key, challenge, nowMs) {
  if (typeof challenge !== 'string') return false
  const parts = challenge.split('.')
  if (parts.length !== 2 || !NUMBER_PATTERN.test(parts[0])) return false
  const expiry = Number(parts[0])
  if (nowMs >= expiry) return false
  return macMatches(env, challengeText(key, parts[0]), parts[1])
}

export async function verifySignIn(env, key, challenge, signature, nowMs) {
  if (!isPublicKey(key) || typeof signature !== 'string' || !SIGNATURE_PATTERN.test(signature)) return false
  if (!(await challengeIsLive(env, key, challenge, nowMs))) return false
  try {
    const publicKey = await crypto.subtle.importKey('raw', fromBase64url(key), { name: 'Ed25519' }, false, ['verify'])
    return await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, fromBase64url(signature), enc.encode(SIGN_IN_PREFIX + challenge))
  } catch {
    return false
  }
}

export async function makeToken(env, key, nowMs) {
  const expires = nowMs + TOKEN_MS
  return { token: `${key}.${expires}.${await mac(env, tokenText(key, expires))}`, expires }
}

// Takes the Authorization header value and returns the account key, or null.
export async function checkToken(env, header, nowMs = Date.now()) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
  const parts = header.slice(7).split('.')
  if (parts.length !== 3) return null
  const [key, expiry, given] = parts
  if (!isPublicKey(key) || !NUMBER_PATTERN.test(expiry) || nowMs >= Number(expiry)) return null
  return (await macMatches(env, tokenText(key, expiry), given)) ? key : null
}

export function isModerator(env, key) {
  return String(env.MOD_KEYS ?? '').split(',').map(k => k.trim()).filter(Boolean).includes(key)
}
