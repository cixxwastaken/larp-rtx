import { reply, busy, DatabaseError } from './http.js'
import { join, challenge, session, updateProfile, profile, rename, deleteAccount } from './accounts.js'

const routes = {
  'POST /v1/join': join,
  'POST /v1/challenge': challenge,
  'POST /v1/session': session,
  'PUT /v1/me/profile': updateProfile,
  'POST /v1/me/rename': rename,
  'DELETE /v1/me': deleteAccount,
}

export default {
  async fetch(request, env) {
    // Browsers always send Origin on a cross-site POST: no web page may act for its visitors.
    if (request.headers.has('origin')) return reply(403, { ok: false })
    const path = new URL(request.url).pathname
    const handler = request.method === 'GET' && path.startsWith('/v1/profile/') ? profile : routes[`${request.method} ${path}`]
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
