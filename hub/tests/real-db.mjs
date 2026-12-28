// The real Worker over real SQLite, for the custom-name tests: a D1-shaped adapter, a member with a token, and a call helper.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import worker from '../worker.js'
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
