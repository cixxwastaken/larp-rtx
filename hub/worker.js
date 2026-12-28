import { reply, busy, DatabaseError } from './http.js'
import { join, challenge, session, updateProfile, profile, rename, deleteAccount, requestName } from './accounts.js'
import { postRun, cachedBrowse, deleteRun } from './runs.js'
import { leaderboard } from './leaderboards.js'
import { connect } from './chat.js'
import { listReports, closeReport, hideRun, setName, listNameRequests, approveName, declineName } from './moderation.js'

export { ChatRoom } from './chat.js'

const routes = {
  'POST /v1/join': join,
  'POST /v1/challenge': challenge,
  'POST /v1/session': session,
  'PUT /v1/me/profile': updateProfile,
  'POST /v1/me/rename': rename,
  'POST /v1/me/name-request': requestName,
  'DELETE /v1/me': deleteAccount,
  'POST /v1/runs': postRun,
  'GET /v1/runs': cachedBrowse,
  'GET /v1/chat': connect,
  'GET /v1/mod/reports': listReports,
  'POST /v1/mod/name': setName,
  'GET /v1/mod/names': listNameRequests,
  'GET /v1/leaderboards/fastest': leaderboard,
  'GET /v1/leaderboards/groups': leaderboard,
  'GET /v1/leaderboards/playtime': leaderboard,
  'GET /v1/leaderboards/runs': leaderboard,
}

export default {
  async fetch(request, env) {
    // Browsers always send Origin on a cross-site POST: no web page may act for its visitors.
    if (request.headers.has('origin')) return reply(403, { ok: false })
    const path = new URL(request.url).pathname
    let handler = routes[`${request.method} ${path}`]
    if (request.method === 'GET' && path.startsWith('/v1/profile/')) handler = profile
    if (request.method === 'DELETE' && path.startsWith('/v1/runs/')) handler = deleteRun
    if (request.method === 'POST' && /^\/v1\/mod\/reports\/[^/]+\/close$/.test(path)) handler = closeReport
    if (request.method === 'POST' && /^\/v1\/mod\/runs\/[^/]+\/hide$/.test(path)) handler = hideRun
    if (request.method === 'POST' && /^\/v1\/mod\/names\/[^/]+\/approve$/.test(path)) handler = approveName
    if (request.method === 'POST' && /^\/v1\/mod\/names\/[^/]+\/decline$/.test(path)) handler = declineName
    if (!handler) return reply(404, { ok: false })
    try {
      return await handler(request, env)
    } catch (error) {
      // Out of free plan or the database is down: say so. Anything else is a bug or a bad deploy: a plain 500.
      // Nothing is logged either way.
      return error instanceof DatabaseError ? busy() : reply(500, { ok: false })
    }
  },
}
