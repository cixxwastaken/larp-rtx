// The HTTP side of moderation: the reports queue, hiding runs, and the mod log both sides write to.
// The room side (delete, mute, ban, slow, lock) lives in chat.js because it acts on the room's own storage.
import { isModerator, isPublicKey } from './auth.js'
import { signedIn, readJson, nameTaken, applyName } from './accounts.js'
import { nameProblem } from './names.js'
import { reply, d1 } from './http.js'
import { bumpBoards } from './cache.js'

const MAX_BODY = 200
const LIST_LIMIT = 200

export const dayOf = ms => new Date(ms).toISOString().slice(0, 10)

// One row per moderator action. Day only, so the log can't be used to place anyone in time of day.
export const logAction = (env, day, moderator, action, target, detail = '') =>
  d1(() => env.DB.prepare('INSERT INTO modlog (day, moderator, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(day, moderator, action, String(target), String(detail)).run())

// The moderator's key, or the response to send instead: 401 without a good token, 403 for anyone who isn't a moderator.
async function moderator(request, env, now) {
  const key = await signedIn(request, env, now)
  if (!key) return { refused: reply(401, { ok: false }) }
  if (!isModerator(env, key)) return { refused: reply(403, { ok: false }) }
  return { key }
}

const idAt = (request, after, before) => {
  const parts = new URL(request.url).pathname.slice(after.length).split('/')
  return parts.length === 2 && parts[1] === before && /^\d{1,15}$/.test(parts[0]) ? Number(parts[0]) : null
}

export async function listReports(request, env, now = Date.now()) {
  const who = await moderator(request, env, now)
  if (who.refused) return who.refused
  const rows = await d1(() =>
    env.DB.prepare(`SELECT id, day, minute, reporter, message_id, message_from, message_name, text FROM queue WHERE closed = 0 ORDER BY id LIMIT ${LIST_LIMIT}`).bind().all())
  return reply(200, {
    reports: rows.results.map(r => ({
      id: r.id, day: r.day, minute: r.minute, reporter: r.reporter, messageId: r.message_id, messageFrom: r.message_from, messageName: r.message_name, text: r.text,
    })),
  })
}

export async function closeReport(request, env, now = Date.now()) {
  const who = await moderator(request, env, now)
  if (who.refused) return who.refused
  const id = idAt(request, '/v1/mod/reports/', 'close')
  if (id === null) return reply(404, { ok: false })
  const result = await d1(() => env.DB.prepare('UPDATE queue SET closed = 1 WHERE id = ? AND closed = 0').bind(id).run())
  if (result.meta.changes === 0) return reply(404, { ok: false })
  await logAction(env, dayOf(now), who.key, 'close-report', id)
  return reply(200, { ok: true })
}

export async function hideRun(request, env, now = Date.now()) {
  const who = await moderator(request, env, now)
  if (who.refused) return who.refused
  const id = idAt(request, '/v1/mod/runs/', 'hide')
  if (id === null) return reply(404, { ok: false })
  const read = await readJson(request, MAX_BODY)
  if (!read.value) return reply(read.status, { ok: false })
  if (typeof read.value.hidden !== 'boolean') return reply(400, { ok: false })
  const hidden = read.value.hidden
  const result = await d1(() => env.DB.prepare('UPDATE runs SET hidden = ? WHERE id = ?').bind(hidden ? 1 : 0, id).run())
  if (result.meta.changes === 0) return reply(404, { ok: false })
  await bumpBoards(env)
  await logAction(env, dayOf(now), who.key, hidden ? 'hide-run' : 'unhide-run', id)
  return reply(200, { ok: true })
}

// Gives any account a custom name, the moderator's own included. No playtime check: the moderator decides.
export async function setName(request, env, now = Date.now()) {
  const who = await moderator(request, env, now)
  if (who.refused) return who.refused
  const read = await readJson(request, MAX_BODY)
  if (!read.value) return reply(read.status, { ok: false })
  const { key, name } = read.value
  if (!isPublicKey(key)) return reply(404, { ok: false })
  const problem = nameProblem(name)
  if (problem) return reply(400, { ok: false, reason: problem })
  if (await nameTaken(env, name, key)) return reply(409, { ok: false, reason: 'taken' })
  const day = dayOf(now)
  const done = await applyName(env, key, name, day)
  if (done.missing) return reply(404, { ok: false })
  if (done.taken) return reply(409, { ok: false, reason: 'taken' })
  await logAction(env, day, who.key, 'set-name', key, name)
  return reply(200, { name: done.name })
}

// Open custom-name requests, oldest first, with the player's current name and shared playtime (null when not shared).
export async function listNameRequests(request, env, now = Date.now()) {
  const who = await moderator(request, env, now)
  if (who.refused) return who.refused
  const rows = await d1(() =>
    env.DB.prepare(`SELECT q.id, q.name, q.day, a.name AS current_name, a.playtime_hours FROM name_requests q JOIN accounts a ON a.key = q.key WHERE q.status = 'open' ORDER BY q.id LIMIT ${LIST_LIMIT}`).bind().all())
  return reply(200, { requests: rows.results.map(r => ({ id: r.id, name: r.name, currentName: r.current_name, playtimeHours: r.playtime_hours, day: r.day })) })
}

// The name the moderator saw. A player can replace an open request, so approve and decline act only if it is still that name.
async function seenName(request) {
  const read = await readJson(request, MAX_BODY)
  if (!read.value) return { refused: reply(read.status, { ok: false }) }
  return typeof read.value.name === 'string' && read.value.name ? { name: read.value.name } : { refused: reply(400, { ok: false }) }
}

export async function approveName(request, env, now = Date.now()) {
  const who = await moderator(request, env, now)
  if (who.refused) return who.refused
  const id = idAt(request, '/v1/mod/names/', 'approve')
  if (id === null) return reply(404, { ok: false })
  const seen = await seenName(request)
  if (seen.refused) return seen.refused
  const asked = await d1(() => env.DB.prepare("SELECT key, name FROM name_requests WHERE id = ? AND status = 'open'").bind(id).first())
  if (!asked) return reply(404, { ok: false })
  if (asked.name !== seen.name) return reply(409, { ok: false, reason: 'changed' })
  // Someone may have taken the name since it was asked for; the request stays open for the moderator to decline.
  if (await nameTaken(env, asked.name, asked.key)) return reply(409, { ok: false, reason: 'taken' })
  const day = dayOf(now)
  const done = await applyName(env, asked.key, asked.name, day)
  if (done.missing) return reply(404, { ok: false })
  if (done.taken) return reply(409, { ok: false, reason: 'taken' })
  await logAction(env, day, who.key, 'approve-name', asked.key, asked.name)
  return reply(200, { name: done.name })
}

export async function declineName(request, env, now = Date.now()) {
  const who = await moderator(request, env, now)
  if (who.refused) return who.refused
  const id = idAt(request, '/v1/mod/names/', 'decline')
  if (id === null) return reply(404, { ok: false })
  const seen = await seenName(request)
  if (seen.refused) return seen.refused
  const day = dayOf(now)
  // The decline day is kept: the player may ask again from the next day. The name test is in the statement, so a swap can't slip in.
  const result = await d1(() =>
    env.DB.prepare("UPDATE name_requests SET status = 'declined', day = ? WHERE id = ? AND status = 'open' AND name = ?").bind(day, id, seen.name).run())
  if (result.meta.changes === 0) {
    const open = await d1(() => env.DB.prepare("SELECT name FROM name_requests WHERE id = ? AND status = 'open'").bind(id).first())
    return open ? reply(409, { ok: false, reason: 'changed' }) : reply(404, { ok: false })
  }
  await logAction(env, day, who.key, 'decline-name', id)
  return reply(200, { ok: true })
}
