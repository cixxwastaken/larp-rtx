import { SQL } from '../leaderboards.js'
import { MEDIAN_ROWS } from '../runs.js'
import { BOARD_STAMP_SQL } from '../cache.js'
import { PROFILE_ROW } from '../accounts.js'
import { ROOM_ACCOUNT } from '../chat.js'

// In-memory stand-ins for the Worker's bindings. Later tasks add Durable Object storage, sockets and cache here.

// A stand-in for D1. `accounts` rows live in memory and every statement is recorded.
// Options: failAll makes every statement throw; clashNames makes that many inserts fail on a taken name.
// The fake answers only the Worker's own statements; real SQL behaviour is checked in real-sql.test.mjs.
const { FASTEST, GROUPS, PLAYTIME, RUNS } = SQL

export function database({ failAll = false, clashNames = 0 } = {}) {
  const accounts = []
  const runs = []
  const queue = []
  const modlog = []
  const retired = []
  const statements = []
  let clashes = clashNames
  let stamp = 0

  function execute(sql, args, kind) {
    statements.push({ sql, args })
    if (failAll) throw new Error('D1 is unavailable')
    if (kind === 'first' && sql === BOARD_STAMP_SQL.READ) return stamp ? { version: stamp } : null
    if (kind === 'run' && sql === BOARD_STAMP_SQL.BUMP) {
      stamp += 1
      return { success: true, meta: { changes: 1 } }
    }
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
      // The fake keeps no badges; tests/badges.test.mjs covers them on real SQLite.
      if (sql === ROOM_ACCOUNT) {
        const row = accounts.find(a => a.key === args[0])
        return row ? { name: row.name, banned: row.banned, badge: null } : null
      }
    }
    if (kind === 'first') {
      if (sql === PROFILE_ROW) {
        const row = accounts.find(a => a.name === args[0])
        return row ? { ...row, badge: null } : null
      }
      if (sql === 'SELECT rerolled_on, name FROM accounts WHERE key = ?') {
        const row = accounts.find(a => a.key === args[0])
        return row ? { rerolled_on: row.rerolled_on, name: row.name } : null
      }
      // The fake keeps no name requests; tests/name-requests.test.mjs covers them on real SQLite.
      if (sql === 'SELECT name, status, day FROM name_requests WHERE key = ? ORDER BY id DESC LIMIT 1') return null
      if (sql === 'SELECT COUNT(*) AS n FROM runs WHERE key = ? AND hidden = 0')
        return { n: runs.filter(r => r.key === args[0] && !r.hidden).length }
    }
    if (sql.startsWith('INSERT INTO runs ')) {
      const [key, day, runId, track, virage, trackHash, group, gpu, vendor, launcher, resolution, capped, fps, body, limitKey, limitDay, limit] = args
      if (runs.some(r => r.key === key && r.run_id === runId && r.track_hash === trackHash)) throw new Error('D1_ERROR: UNIQUE constraint failed: runs.key, runs.run_id, runs.track_hash')
      if (runs.filter(r => r.key === limitKey && r.day === limitDay).length >= limit) return { success: true, meta: { changes: 0 } }
      const id = runs.reduce((top, r) => Math.max(top, r.id), 0) + 1
      runs.push({
        id, key, day, run_id: runId, track, virage, track_hash: trackHash, board_group: group, gpu, gpu_vendor: vendor, launcher, resolution, capped, fps_mean: fps, hidden: 0, body,
      })
      return { success: true, meta: { changes: 1, last_row_id: id } }
    }
    if (kind === 'run' && sql === 'INSERT INTO queue (day, minute, reporter, message_id, message_from, message_name, text) VALUES (?, ?, ?, ?, ?, ?, ?)') {
      const [day, minute, reporter, messageId, from, name, text] = args
      queue.push({ id: queue.length + 1, day, minute, reporter, message_id: messageId, message_from: from, message_name: name, text, closed: 0 })
      return { success: true, meta: { changes: 1 } }
    }
    if (kind === 'run' && sql === 'INSERT INTO modlog (day, moderator, action, target, detail) VALUES (?, ?, ?, ?, ?)') {
      const [day, moderator, action, target, detail] = args
      modlog.push({ id: modlog.length + 1, day, moderator, action, target, detail })
      return { success: true, meta: { changes: 1 } }
    }
    if (kind === 'run' && sql === 'UPDATE accounts SET banned = ? WHERE key = ?') {
      const row = accounts.find(a => a.key === args[1])
      if (row) row.banned = args[0]
      return { success: true, meta: { changes: row ? 1 : 0 } }
    }
    if (kind === 'all' && sql === 'SELECT id, day, minute, reporter, message_id, message_from, message_name, text FROM queue WHERE closed = 0 ORDER BY id LIMIT 200')
      return { results: queue.filter(q => !q.closed).slice(0, 200).map(({ closed: _closed, ...row }) => row) }
    if (kind === 'run' && sql === 'UPDATE queue SET closed = 1 WHERE id = ? AND closed = 0') {
      const row = queue.find(q => q.id === args[0] && !q.closed)
      if (row) row.closed = 1
      return { success: true, meta: { changes: row ? 1 : 0 } }
    }
    if (kind === 'run' && sql === 'UPDATE runs SET hidden = ? WHERE id = ?') {
      const row = runs.find(r => r.id === args[1])
      if (row) row.hidden = args[0]
      return { success: true, meta: { changes: row ? 1 : 0 } }
    }
    if (sql === 'DELETE FROM runs WHERE id = ? AND key = ?') {
      const at = runs.findIndex(r => r.id === args[0] && r.key === args[1])
      if (at >= 0) runs.splice(at, 1)
      return { success: true, meta: { changes: at >= 0 ? 1 : 0 } }
    }
    if (kind === 'all' && sql.startsWith('SELECT r.id, a.name, r.day')) {
      const [track, , virage, , vendor, , gpu, , launcher, , resolution, , limit, offset] = args
      const matches = (value, wanted) => wanted === null || value === wanted
      const listed = runs
        .map(r => ({ r, a: accounts.find(a => a.key === r.key) }))
        .filter(({ r, a }) => a && !r.hidden && !a.banned && matches(r.track, track) && matches(r.virage, virage) && matches(r.gpu_vendor, vendor) &&
          matches(r.gpu, gpu) && matches(r.launcher, launcher) && matches(r.resolution, resolution))
      const byFps = sql.includes('ORDER BY r.board_group')
      listed.sort((x, y) => byFps
        ? x.r.board_group.localeCompare(y.r.board_group) || x.r.capped - y.r.capped || y.r.fps_mean - x.r.fps_mean || y.r.id - x.r.id
        : y.r.id - x.r.id)
      return { results: listed.slice(offset, offset + limit).map(({ r, a }) => ({ ...r, name: a.name, show_runs: a.show_runs })) }
    }
    if (kind === 'all' && sql === FASTEST) {
      const best = new Map()
      for (const r of runs) {
        const a = accounts.find(x => x.key === r.key)
        if (r.board_group !== args[0] || r.capped || r.hidden || !a || a.banned) continue
        const id = JSON.stringify([r.key, r.gpu ?? null])
        const top = best.get(id)
        if (!top || r.fps_mean > top.fps_mean || (r.fps_mean === top.fps_mean && r.id > top.id)) best.set(id, r)
      }
      const rows = [...best.values()].map(r => ({ name: accounts.find(a => a.key === r.key).name, gpu: r.gpu ?? null, fps_mean: r.fps_mean, day: r.day }))
      rows.sort((x, y) => y.fps_mean - x.fps_mean || x.name.localeCompare(y.name))
      return { results: rows.slice(0, 100) }
    }
    if (kind === 'all' && (sql === GROUPS || sql === RUNS)) {
      const counts = new Map()
      for (const r of runs) {
        const a = accounts.find(x => x.key === r.key)
        if (r.hidden || !a || a.banned) continue
        const id = sql === GROUPS ? r.board_group : r.key
        counts.set(id, (counts.get(id) ?? 0) + 1)
      }
      if (sql === GROUPS) return { results: [...counts].map(([board_group, n]) => ({ board_group, n })).sort((x, y) => y.n - x.n || x.board_group.localeCompare(y.board_group)).slice(0, 200) }
      return { results: [...counts].map(([key, n]) => ({ name: accounts.find(a => a.key === key).name, runs_posted: n })).sort((x, y) => y.runs_posted - x.runs_posted || x.name.localeCompare(y.name)).slice(0, 100) }
    }
    if (kind === 'all' && sql === PLAYTIME)
      return { results: accounts.filter(a => a.playtime_hours !== null && !a.banned).map(a => ({ name: a.name, playtime_hours: a.playtime_hours })).sort((x, y) => y.playtime_hours - x.playtime_hours || x.name.localeCompare(y.name)).slice(0, 100) }
    if (kind === 'all' && sql === MEDIAN_ROWS) {
      // Re-implements the window-function statement: counted runs, partitioned by (board group, gpu), middle row(s) by fps.
      const pairs = JSON.parse(args[0])
      const counted = runs.filter(r => !r.capped && !r.hidden && accounts.some(a => a.key === r.key && !a.banned) &&
        pairs.some(([group, gpu]) => group === r.board_group && gpu === (r.gpu ?? null)))
      const partitions = new Map()
      for (const r of counted) {
        const id = JSON.stringify([r.board_group, r.gpu ?? null])
        if (!partitions.has(id)) partitions.set(id, [])
        partitions.get(id).push(r)
      }
      const results = []
      for (const part of partitions.values()) {
        part.sort((x, y) => x.fps_mean - y.fps_mean)
        const n = part.length
        part.forEach((r, at) => {
          const rn = at + 1
          if (rn === Math.floor((n + 1) / 2) || rn === Math.floor((n + 2) / 2)) results.push({ board_group: r.board_group, gpu: r.gpu ?? null, fps_mean: r.fps_mean })
        })
      }
      return { results }
    }
    if (kind === 'all' && sql === 'SELECT id, day, board_group, gpu, fps_mean, capped FROM runs WHERE key = ? AND hidden = 0 ORDER BY id DESC LIMIT 50')
      return { results: runs.filter(r => r.key === args[0] && !r.hidden).sort((a, b) => b.id - a.id).slice(0, 50) }
    if (kind === 'run') {
      if (sql === 'UPDATE accounts SET hardware = ?, playtime_hours = ?, show_runs = ? WHERE key = ?') {
        const row = accounts.find(a => a.key === args[3])
        if (row) Object.assign(row, { hardware: args[0], playtime_hours: args[1], show_runs: args[2] })
        return { success: true, meta: { changes: row ? 1 : 0 } }
      }
      if (sql === 'UPDATE accounts SET name = ?, rerolled_on = ?, free_reroll_used = 1 WHERE key = ? AND (rerolled_on IS NULL OR rerolled_on <= ?)') {
        const [name, day, key, cutoff] = args
        const row = accounts.find(a => a.key === key)
        if (!row || (row.rerolled_on !== null && row.rerolled_on > cutoff)) return { success: true, meta: { changes: 0 } }
        if (accounts.some(a => a.name === name && a.key !== key)) throw new Error('D1_ERROR: UNIQUE constraint failed: accounts.name')
        Object.assign(row, { name, rerolled_on: day, free_reroll_used: 1 })
        return { success: true, meta: { changes: 1 } }
      }
      if (sql === 'DELETE FROM runs WHERE key = ?') {
        const before = runs.length
        for (let i = runs.length - 1; i >= 0; i--) if (runs[i].key === args[0]) runs.splice(i, 1)
        return { success: true, meta: { changes: before - runs.length } }
      }
      if (sql === 'UPDATE queue SET message_from = ?, message_name = ? WHERE message_from = ?') {
        const rows = queue.filter(q => q.message_from === args[2])
        for (const q of rows) Object.assign(q, { message_from: args[0], message_name: args[1] })
        return { success: true, meta: { changes: rows.length } }
      }
      if (sql === 'UPDATE queue SET reporter = ? WHERE reporter = ?') {
        const rows = queue.filter(q => q.reporter === args[1])
        for (const q of rows) q.reporter = args[0]
        return { success: true, meta: { changes: rows.length } }
      }
      if (sql === 'INSERT OR IGNORE INTO retired_names (name_lower, day) VALUES (?, ?)') {
        if (retired.some(r => r.name_lower === args[0])) return { success: true, meta: { changes: 0 } }
        retired.push({ name_lower: args[0], day: args[1] })
        return { success: true, meta: { changes: 1 } }
      }
      if (sql === 'DELETE FROM name_requests WHERE key = ?') return { success: true, meta: { changes: 0 } }
      if (sql === 'DELETE FROM badges WHERE key = ?') return { success: true, meta: { changes: 0 } }
      if (sql === 'DELETE FROM accounts WHERE key = ?') {
        const at = accounts.findIndex(a => a.key === args[0])
        if (at >= 0) accounts.splice(at, 1)
        return { success: true, meta: { changes: at >= 0 ? 1 : 0 } }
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
    runs,
    queue,
    modlog,
    retired,
    statements,
    get stamp() {
      return stamp
    },
    set stamp(value) {
      stamp = value
    },
    prepare(sql) {
      return {
        bind: (...args) => ({
          first: async () => execute(sql, args, 'first'),
          run: async () => execute(sql, args, 'run'),
          all: async () => execute(sql, args, 'all'),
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

// A stand-in for caches.default: records every match and put, keyed by the full request URL.
export function cacheFake() {
  const stored = new Map()
  const calls = []
  return {
    calls,
    stored,
    match: async request => {
      calls.push({ op: 'match', url: request.url })
      const hit = stored.get(request.url)
      return hit ? hit.clone() : undefined
    },
    put: async (request, response) => {
      calls.push({ op: 'put', url: request.url, cacheControl: response.headers.get('cache-control'), status: response.status })
      stored.set(request.url, response)
    },
  }
}

export const TOKEN_SECRET = 'test-secret-test-secret-test-secret-0123'

export function environment(extra = {}) {
  return { DB: database(), CHAT: chatNamespace(), CACHE: cacheFake(), TOKEN_SECRET, MOD_KEYS: '', ...extra }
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

// ---- Chat room fakes ----

// The server half of a socket pair: records what the room sends and closes, and keeps the attachment.
export function fakeSocket() {
  let attachment = null
  return {
    sent: [],
    closed: null,
    send(text) {
      if (this.closed) throw new Error('socket closed')
      this.sent.push(text)
    },
    close(code, reason) {
      if (this.closed) throw new Error('socket already closed')
      this.closed = { code, reason }
    },
    serializeAttachment(value) {
      attachment = structuredClone(value)
    },
    deserializeAttachment: () => structuredClone(attachment),
    frames() {
      return this.sent.map(text => JSON.parse(text))
    },
  }
}

// A stand-in for a Durable Object's ctx: async KV storage with an alarm, and the hibernation socket list.
export function roomContext() {
  const data = new Map()
  const sockets = []
  let alarm = null
  // Every operation yields once before it touches the data, like real storage, so calls from two handlers really interleave.
  const hop = () => new Promise(resolve => setImmediate(resolve))
  const storage = {
    data,
    get: async key => (await hop(), structuredClone(data.get(key))),
    put: async (key, value) => (await hop(), void data.set(key, structuredClone(value))),
    delete: async key => (await hop(), data.delete(key)),
    list: async ({ prefix = '', reverse = false, limit } = {}) => {
      await hop()
      let keys = [...data.keys()].filter(k => k.startsWith(prefix)).sort()
      if (reverse) keys.reverse()
      if (limit) keys = keys.slice(0, limit)
      return new Map(keys.map(k => [k, structuredClone(data.get(k))]))
    },
    setAlarm: async at => void (alarm = at),
    getAlarm: async () => alarm,
  }
  return { storage, sockets, acceptWebSocket: ws => void sockets.push(ws), getWebSockets: () => [...sockets] }
}

// What `new WebSocketPair()` gives: a client half to hand back and a server half the room keeps.
export function pairFactory() {
  const made = []
  const Pair = function () {
    const pair = { 0: { client: true }, 1: fakeSocket() }
    made.push(pair)
    return pair
  }
  Pair.made = made
  return Pair
}

// Node's Response rejects status 101, so the room is told how to build the upgrade answer.
export const upgradeResponse = client => ({ status: 101, webSocket: client })

// A ChatRoom wired to the fakes, a clock the test moves, and a namespace the Worker can reach it through.
export function roomNamespace(ChatRoom, env = {}) {
  const ctx = roomContext()
  const Pair = pairFactory()
  const clock = { now: 1_800_000_000_000 }
  const room = new ChatRoom(ctx, { WEBSOCKET_PAIR: Pair, UPGRADE_RESPONSE: upgradeResponse, CLOCK: () => clock.now, ...env })
  const namespace = {
    idFromName: name => ({ name }),
    get: () => ({ fetch: (input, init) => room.fetch(input instanceof Request ? input : new Request(input, init)) }),
  }
  return { room, ctx, Pair, clock, namespace, server: () => Pair.made.at(-1)[1] }
}
