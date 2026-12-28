// The HTTP side of moderation: the reports queue, hiding runs, and the mod log both sides write to.
// The room side (delete, mute, ban, slow, lock) lives in chat.js because it acts on the room's own storage.
import { isModerator, isPublicKey } from './auth.js'
import { signedIn, readJson, nameTaken, applyName } from './accounts.js'
import { nameProblem } from './names.js'
import { reply, d1 } from './http.js'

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
