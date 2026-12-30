// Join and sign-in. An account is a device public key, a generated name and a join date, nothing else.
import { isPublicKey, makeChallenge, makeToken, verifySignIn, isModerator, checkToken } from './auth.js'
import { checkHardware, PROFILE_FIELDS } from './hardware.js'
import { randomName, isRandomName, nameProblem } from './names.js'
import { reply, readCapped, d1 } from './http.js'
import { bumpBoards } from './cache.js'
import { withBadge } from './badges.js'

const MAX_BODY = 1024
const HOUR_MS = 3_600_000
const PER_ADDRESS_HOUR = 3
const JOINS_PER_DAY = 500
const NAME_TRIES = 8
const DELETED_NAME = 'deleted player'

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
const clashText = error => String(error?.cause?.message ?? error?.message ?? error)
// A name clash shows as the column's own UNIQUE or as the case-insensitive index on it.
const isClash = (error, column) =>
  clashText(error).includes(`UNIQUE constraint failed: accounts.${column}`) || (column === 'name' && clashText(error).includes('accounts_name_lower'))

export async function readJson(request, max = MAX_BODY) {
  const body = await readCapped(request, max)
  if (body === null) return { status: 413 }
  try {
    const parsed = JSON.parse(body)
    return parsed && typeof parsed === 'object' ? { value: parsed } : { status: 400 }
  } catch {
    return { status: 400 }
  }
}

export async function tellRoom(env, event, payload) {
  try {
    const room = env.CHAT.get(env.CHAT.idFromName('global'))
    await room.fetch('https://room/' + event, { method: 'POST', body: JSON.stringify(payload) })
  } catch {
    // The database change stands either way; the room catches up on the next event.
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
    await tellRoom(env, 'joined', { key, at: now })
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
  // The key proved itself but the hub has no account for it (deleted on another PC, or the database was reset):
  // a distinct answer, so the launcher can offer to join again with the same key.
  if (!account) return reply(401, { ok: false, reason: 'unknown' })
  const { token, expires } = await makeToken(env, key, now)
  return reply(200, { token, expires, name: account.name, moderator: isModerator(env, key), banned: account.banned === 1 })
}

// ---- Profiles, rename and delete. Every route needs a session token. ----

const MAX_PROFILE_BODY = 2048
const MAX_PLAYTIME_HOURS = 100000
const REROLL_WAIT_DAYS = 30
const DAY_MS = 86_400_000

const addDays = (day, days) => dayOf(Date.parse(day + 'T00:00:00Z') + days * DAY_MS)
export const signedIn = (request, env, now) => checkToken(env, request.headers.get('authorization'), now)
// A token is only good while its account exists.
export async function liveAccount(env, key) {
  return d1(() => env.DB.prepare('SELECT key FROM accounts WHERE key = ?').bind(key).first())
}
const refuse = reason => reply(400, { ok: false, reason })

export async function updateProfile(request, env, now = Date.now()) {
  const key = await signedIn(request, env, now)
  if (!key) return reply(401, { ok: false })
  const read = await readJson(request, MAX_PROFILE_BODY)
  if (!read.value) return reply(read.status, { ok: false })
  const body = read.value
  for (const field of ['hardware', 'playtimeHours', 'showRuns']) if (!Object.hasOwn(body, field)) return refuse('missing ' + field)

  let hardware = null
  if (body.hardware !== null) {
    const checked = checkHardware(body.hardware, 'hardware.', { profile: true })
    if (!checked.clean) return refuse(checked.reason)
    hardware = JSON.stringify(checked.clean)
  }
  const hours = body.playtimeHours
  if (hours !== null && !(typeof hours === 'number' && Number.isFinite(hours) && hours >= 0 && hours <= MAX_PLAYTIME_HOURS)) return refuse('bad playtimeHours')
  if (typeof body.showRuns !== 'boolean') return refuse('bad showRuns')

  const result = await d1(() =>
    env.DB.prepare('UPDATE accounts SET hardware = ?, playtime_hours = ?, show_runs = ? WHERE key = ?').bind(hardware, hours, body.showRuns ? 1 : 0, key).run())
  return result.meta.changes === 0 ? reply(401, { ok: false }) : reply(200, { ok: true })
}

export const PROFILE_ROW =
  'SELECT a.key AS key, a.name AS name, a.joined AS joined, a.banned AS banned, a.hardware AS hardware, a.playtime_hours AS playtime_hours, ' +
  'a.show_runs AS show_runs, b.badge AS badge FROM accounts a LEFT JOIN badges b ON b.key = a.key WHERE a.name = ?'

export async function profile(request, env, now = Date.now()) {
  const caller = await signedIn(request, env, now)
  if (!caller || !(await liveAccount(env, caller))) return reply(401, { ok: false })
  let name
  try {
    name = decodeURIComponent(new URL(request.url).pathname.slice('/v1/profile/'.length))
  } catch {
    return reply(404, { ok: false })
  }
  if (!isRandomName(name) && nameProblem(name) !== null) return reply(404, { ok: false })
  const row = await d1(() =>
    env.DB.prepare(PROFILE_ROW).bind(name).first())
  if (!row || row.banned === 1) return reply(404, { ok: false })
  const count = await d1(() => env.DB.prepare('SELECT COUNT(*) AS n FROM runs WHERE key = ? AND hidden = 0').bind(row.key).first())
  const shown = withBadge({ name: row.name, joinedMonth: row.joined.slice(0, 7), moderator: isModerator(env, row.key), runsPosted: count?.n ?? 0 }, row.badge)
  if (row.hardware !== null) {
    const stored = JSON.parse(row.hardware)
    shown.hardware = Object.fromEntries(PROFILE_FIELDS.filter(field => Object.hasOwn(stored, field)).map(field => [field, stored[field]]))
  }
  if (row.playtime_hours !== null) shown.playtimeHours = row.playtime_hours
  if (row.key === caller) {
    // The owner's own request, while it is open or after a decline. Nobody else sees it.
    const asked = await d1(() => env.DB.prepare('SELECT name, status, day FROM name_requests WHERE key = ? ORDER BY id DESC LIMIT 1').bind(row.key).first())
    if (asked && asked.status !== 'approved') shown.nameRequest = { name: asked.name, status: asked.status, day: asked.day }
  }
  if (row.show_runs === 1 || row.key === caller) {
    const listed = await d1(() =>
      env.DB.prepare('SELECT id, day, board_group, gpu, fps_mean, capped FROM runs WHERE key = ? AND hidden = 0 ORDER BY id DESC LIMIT 50').bind(row.key).all())
    shown.runs = listed.results.map(r => ({ id: r.id, day: r.day, boardGroup: r.board_group, gpu: r.gpu, fpsMean: r.fps_mean, capped: Boolean(r.capped) }))
  }
  return reply(200, shown)
}

export async function rename(request, env, now = Date.now(), pick = randomInt) {
  const key = await signedIn(request, env, now)
  if (!key) return reply(401, { ok: false })
  const today = dayOf(now)
  const cutoff = addDays(today, -REROLL_WAIT_DAYS)
  const wait = async () => {
    const row = await d1(() => env.DB.prepare('SELECT rerolled_on, name FROM accounts WHERE key = ?').bind(key).first())
    if (!row) return reply(401, { ok: false })
    // A custom name was given by a moderator; a re-roll would throw it away.
    if (!isRandomName(row.name)) return reply(409, { ok: false, reason: 'custom' })
    if (row.rerolled_on !== null && row.rerolled_on > cutoff) return reply(429, { ok: false, reason: 'wait', nextDay: addDays(row.rerolled_on, REROLL_WAIT_DAYS) })
    return null
  }
  const early = await wait()
  if (early) return early

  for (let attempt = 0; attempt < NAME_TRIES; attempt++) {
    const name = randomName(pick)
    let result
    try {
      // The date test is repeated in the statement so two quick requests cannot both pass.
      result = await d1(() =>
        env.DB.prepare('UPDATE accounts SET name = ?, rerolled_on = ?, free_reroll_used = 1 WHERE key = ? AND (rerolled_on IS NULL OR rerolled_on <= ?)')
          .bind(name, today, key, cutoff).run())
    } catch (error) {
      if (isClash(error, 'name')) continue
      throw error
    }
    if (result.meta.changes === 0) return (await wait()) ?? reply(401, { ok: false })
    await bumpBoards(env)
    await tellRoom(env, 'renamed', { key, name })
    return reply(200, { name })
  }
  throw new Error('no free name')
}

export async function deleteAccount(request, env, now = Date.now()) {
  const key = await signedIn(request, env, now)
  if (!key) return reply(401, { ok: false })
  const account = await d1(() => env.DB.prepare('SELECT name, banned FROM accounts WHERE key = ?').bind(key).first())
  if (!account) return reply(401, { ok: false })
  // A custom name goes with its owner and is never given to anyone else.
  if (!isRandomName(account.name)) await retire(env, account.name, dayOf(now))
  await d1(() => env.DB.prepare('DELETE FROM name_requests WHERE key = ?').bind(key).run())
  await d1(() => env.DB.prepare('DELETE FROM runs WHERE key = ?').bind(key).run())
  await d1(() => env.DB.prepare('DELETE FROM badges WHERE key = ?').bind(key).run())
  // Reports about this player's messages stay for moderators, with no link to the key or the old name.
  await d1(() => env.DB.prepare('UPDATE queue SET message_from = ?, message_name = ? WHERE message_from = ?').bind('', DELETED_NAME, key).run())
  await d1(() => env.DB.prepare('UPDATE queue SET reporter = ? WHERE reporter = ?').bind('', key).run())
  await d1(() => env.DB.prepare('DELETE FROM accounts WHERE key = ?').bind(key).run())
  await bumpBoards(env)
  await tellRoom(env, 'deleted', { key })
  return reply(200, { ok: true })
}

// ---- Custom names, given by a moderator. ----

const retire = (env, name, day) =>
  d1(() => env.DB.prepare('INSERT OR IGNORE INTO retired_names (name_lower, day) VALUES (?, ?)').bind(name.toLowerCase(), day).run())

// Whether another account has this name in any case, or it was retired.
export async function nameTaken(env, name, exceptKey = '') {
  const lower = name.toLowerCase()
  const row = await d1(() =>
    env.DB.prepare('SELECT 1 AS n FROM accounts WHERE lower(name) = ? AND key != ? UNION ALL SELECT 1 FROM retired_names WHERE name_lower = ? LIMIT 1')
      .bind(lower, exceptKey, lower).first())
  return row !== null
}

// Gives the account a custom name: {name}, or {missing} for no such account, or {taken}.
// The old name is retired if it was custom, any open request of theirs is closed as approved, and chat is told.
export async function applyName(env, key, name, day) {
  const row = await d1(() => env.DB.prepare('SELECT name, banned FROM accounts WHERE key = ?').bind(key).first())
  if (!row) return { missing: true }
  const lower = name.toLowerCase()
  let result
  try {
    // The retired test is in the statement so it can't be passed by a name retired a moment ago.
    result = await d1(() =>
      env.DB.prepare('UPDATE accounts SET name = ? WHERE key = ? AND NOT EXISTS (SELECT 1 FROM retired_names WHERE name_lower = ?)').bind(name, key, lower).run())
  } catch (error) {
    if (isClash(error, 'name')) return { taken: true }
    throw error
  }
  if (result.meta.changes === 0) return { taken: true }
  if (!isRandomName(row.name) && row.name.toLowerCase() !== lower) await retire(env, row.name, day)
  await d1(() => env.DB.prepare("UPDATE name_requests SET status = 'approved' WHERE key = ? AND status = 'open'").bind(key).run())
  await bumpBoards(env)
  await tellRoom(env, 'renamed', { key, name })
  return { name }
}

const NAME_HOURS = 25
const MAX_NAME_BODY = 200

// A player asks for a custom name. Needs 25 hours of playtime shared on their profile; a moderator decides.
// Asking again replaces the open request. After a decline, the next request is allowed from the next day.
export async function requestName(request, env, now = Date.now()) {
  const key = await signedIn(request, env, now)
  if (!key) return reply(401, { ok: false })
  const read = await readJson(request, MAX_NAME_BODY)
  if (!read.value) return reply(read.status, { ok: false })
  const name = read.value.name
  const problem = nameProblem(name)
  if (problem) return reply(400, { ok: false, reason: problem })
  const account = await d1(() => env.DB.prepare('SELECT banned, playtime_hours FROM accounts WHERE key = ?').bind(key).first())
  if (!account) return reply(401, { ok: false })
  if (account.banned === 1) return reply(403, { ok: false, reason: 'banned' })
  if (account.playtime_hours === null || account.playtime_hours < NAME_HOURS) return reply(403, { ok: false, reason: 'hours' })
  const today = dayOf(now)
  const last = await d1(() => env.DB.prepare('SELECT status, day FROM name_requests WHERE key = ? ORDER BY id DESC LIMIT 1').bind(key).first())
  if (last?.status === 'declined' && last.day >= today) return reply(429, { ok: false, reason: 'wait', nextDay: addDays(last.day, 1) })
  if (await nameTaken(env, name, key)) return reply(409, { ok: false, reason: 'taken' })
  // One open request per player, kept by a partial unique index: a second ask updates it in place.
  await d1(() =>
    env.DB.prepare("INSERT INTO name_requests (key, name, day) VALUES (?, ?, ?) ON CONFLICT (key) WHERE status = 'open' DO UPDATE SET name = excluded.name, day = excluded.day")
      .bind(key, name, today).run())
  return reply(200, { nameRequest: { name, status: 'open', day: today } })
}
