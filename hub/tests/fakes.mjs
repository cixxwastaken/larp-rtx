// In-memory stand-ins for the Worker's bindings. Later tasks add Durable Object storage, sockets and cache here.

// A stand-in for D1. `accounts` rows live in memory and every statement is recorded.
// Options: failAll makes every statement throw; clashNames makes that many inserts fail on a taken name.
export function database({ failAll = false, clashNames = 0 } = {}) {
  const accounts = []
  const statements = []
  let clashes = clashNames

  function execute(sql, args, kind) {
    statements.push({ sql, args })
    if (failAll) throw new Error('D1 is unavailable')
    if (kind === 'first') {
      if (sql === 'SELECT COUNT(*) AS n FROM accounts WHERE joined = ?')
        return { n: accounts.filter(a => a.joined === args[0]).length }
      if (sql === 'SELECT key FROM accounts WHERE key = ?') {
        const row = accounts.find(a => a.key === args[0])
        return row ? { key: row.key } : null
      }
      if (sql === 'SELECT name, banned FROM accounts WHERE key = ?') {
        const row = accounts.find(a => a.key === args[0])
        return row ? { name: row.name, banned: row.banned } : null
      }
    }
    if (kind === 'run' && sql === 'INSERT INTO accounts (key, name, joined) VALUES (?, ?, ?)') {
      const [key, name, joined] = args
      if (clashes > 0) {
        clashes -= 1
        throw new Error('D1_ERROR: UNIQUE constraint failed: accounts.name')
      }
      if (accounts.some(a => a.name === name)) throw new Error('D1_ERROR: UNIQUE constraint failed: accounts.name')
      if (accounts.some(a => a.key === key)) throw new Error('D1_ERROR: UNIQUE constraint failed: accounts.key')
      accounts.push({
        key, name, joined, rerolled_on: null, free_reroll_used: 0, banned: 0, hardware: null, playtime_hours: null, show_runs: 0,
      })
      return { success: true }
    }
    throw new Error('unexpected query ' + sql)
  }

  return {
    accounts,
    statements,
    prepare(sql) {
      return {
        bind: (...args) => ({
          first: async () => execute(sql, args, 'first'),
          run: async () => execute(sql, args, 'run'),
        }),
      }
    },
  }
}

// A stand-in for the CHAT Durable Object namespace that records what the Worker sends the room.
export function chatNamespace({ fails = false } = {}) {
  const calls = []
  return {
    calls,
    idFromName: name => ({ name }),
    get: id => ({
      fetch: async (url, init) => {
        if (fails) throw new Error('room unavailable')
        calls.push({ room: id.name, url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null })
        return new Response('{}')
      },
    }),
  }
}

export const TOKEN_SECRET = 'test-secret-test-secret-test-secret-0123'

export function environment(extra = {}) {
  return { DB: database(), CHAT: chatNamespace(), TOKEN_SECRET, MOD_KEYS: '', ...extra }
}

const base64url = bytes => {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// A device key pair as the launcher would hold it: wire-format public key and a signer.
export async function deviceKey() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const publicKey = base64url(await crypto.subtle.exportKey('raw', pair.publicKey))
  const sign = async text => base64url(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(text)))
  return { publicKey, sign, signIn: challenge => sign('larprtx-hub-signin\n' + challenge) }
}

let address = 0
// A fresh address per call so the per-address join limit never leaks between tests.
export const freshAddress = () => `203.0.113.${++address}`

export function post(path, body, headers = {}) {
  return new Request('https://hub.test' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}
