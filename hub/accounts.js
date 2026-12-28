// Join and sign-in. An account is a device public key, a generated name and a join date, nothing else.
import { isPublicKey, makeChallenge, makeToken, verifySignIn, isModerator } from './auth.js'
import { randomName } from './names.js'
import { reply, readCapped, d1 } from './http.js'

const MAX_BODY = 1024
const HOUR_MS = 3_600_000
const PER_ADDRESS_HOUR = 3
const JOINS_PER_DAY = 500
const NAME_TRIES = 8

// Joins per address in the current hour, in this isolate's memory only. Never written anywhere else.
const recent = new Map()

export function resetAddressLimits() {
  recent.clear()
}

function overAddressLimit(address, now) {
  for (const [key, entry] of recent) if (now - entry.since >= HOUR_MS) recent.delete(key)
  const entry = recent.get(address) ?? { since: now, count: 0 }
  entry.count += 1
  recent.set(address, entry)
  return entry.count > PER_ADDRESS_HOUR
}

const randomInt = n => crypto.getRandomValues(new Uint32Array(1))[0] % n
const dayOf = ms => new Date(ms).toISOString().slice(0, 10)
const isClash = (error, column) => String(error?.cause?.message ?? error?.message ?? error).includes(`UNIQUE constraint failed: accounts.${column}`)

async function readJson(request) {
  const body = await readCapped(request, MAX_BODY)
  if (body === null) return { status: 413 }
  try {
    const parsed = JSON.parse(body)
    return parsed && typeof parsed === 'object' ? { value: parsed } : { status: 400 }
  } catch {
    return { status: 400 }
  }
}

async function tellRoom(env, key, at) {
  try {
    const room = env.CHAT.get(env.CHAT.idFromName('global'))
    await room.fetch('https://room/joined', { method: 'POST', body: JSON.stringify({ key, at }) })
  } catch {
    // The account exists either way; the room only learns the join time for its new-account wait.
  }
}

export async function join(request, env, now = Date.now(), pick = randomInt) {
  const address = request.headers.get('cf-connecting-ip') ?? ''
  if (overAddressLimit(address, now)) return reply(429, { ok: false })
  const read = await readJson(request)
  if (!read.value) return reply(read.status, { ok: false })
  const key = read.value.publicKey
  if (!isPublicKey(key)) return reply(400, { ok: false })

  const today = dayOf(now)
  const joinedToday = await d1(() => env.DB.prepare('SELECT COUNT(*) AS n FROM accounts WHERE joined = ?').bind(today).first())
  if ((joinedToday?.n ?? 0) >= JOINS_PER_DAY) return reply(429, { ok: false })
  const existing = await d1(() => env.DB.prepare('SELECT key FROM accounts WHERE key = ?').bind(key).first())
  if (existing) return reply(409, { ok: false, reason: 'exists' })

  for (let attempt = 0; attempt < NAME_TRIES; attempt++) {
    const name = randomName(pick)
    try {
      await d1(() => env.DB.prepare('INSERT INTO accounts (key, name, joined) VALUES (?, ?, ?)').bind(key, name, today).run())
    } catch (error) {
      if (isClash(error, 'name')) continue
      if (isClash(error, 'key')) return reply(409, { ok: false, reason: 'exists' })
      throw error
    }
    await tellRoom(env, key, now)
    return reply(200, { name })
  }
  throw new Error('no free name')
}

export async function challenge(request, env, now = Date.now()) {
  const read = await readJson(request)
  if (!read.value) return reply(read.status, { ok: false })
  const key = read.value.publicKey
  if (!isPublicKey(key)) return reply(400, { ok: false })
  return reply(200, { challenge: await makeChallenge(env, key, now) })
}

export async function session(request, env, now = Date.now()) {
  const read = await readJson(request)
  if (!read.value) return reply(read.status, { ok: false })
  const { publicKey: key, challenge: given, signature } = read.value
  if (!(await verifySignIn(env, key, given, signature, now))) return reply(401, { ok: false })
  const account = await d1(() => env.DB.prepare('SELECT name, banned FROM accounts WHERE key = ?').bind(key).first())
  if (!account) return reply(401, { ok: false })
  const { token, expires } = await makeToken(env, key, now)
  return reply(200, { token, expires, name: account.name, moderator: isModerator(env, key), banned: account.banned === 1 })
}
