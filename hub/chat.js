// The chat room: one SQLite-backed Durable Object, reached only through the Worker's CHAT binding.
// Hibernation API only (acceptWebSocket), so an idle room costs nothing.
import { isModerator } from './auth.js'
import { signedIn } from './accounts.js'
import { reply, d1, DatabaseError } from './http.js'

const KEEP = 500
const SEND_ON_CONNECT = 100
const JOIN_KEEP_MS = 86_400_000
const ALARM_EVERY_MS = 3_600_000
const DELETED_NAME = 'deleted player'
const CLOSE_NORMAL = 1000
const MAX_CHARS = 300
const NEW_ACCOUNT_MS = 600_000
const LOCK_WINDOW_MS = 86_400_000
const MIN_GAP_MS = 2000
const PER_MINUTE = 20
const REPORTS_PER_DAY = 10
const SWEEP_AT = 1000
// Control characters, zero-width and direction-changing characters.
const UNWANTED = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g

// Messages live one per key, `msg:` plus a zero-padded counter, so a send writes one key and drops one
// instead of rewriting an array of 500. `seq` holds the last counter used.
const messageKey = n => 'msg:' + String(n).padStart(12, '0')
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('')
const minuteOf = ms => new Date(ms).toISOString().slice(0, 16)

// The one gate every message passes through; the rules run in this order. `room` is { storage, now, rates }:
// rates is the room's in-memory { last, stamps } per key (it resets when the room wakes, which is accepted).
// All storage reads happen first, then the rules run with no await, so two messages from one key can't both pass.
export async function check(message, sender, room) {
  const { storage, rates } = room
  const key = sender.key
  const [ban, mute, lockedAt, joined, slow, deleted] = await Promise.all(
    ['ban:' + key, 'mute:' + key, 'lockedAt', 'joined:' + key, 'slow', 'deleted:' + key].map(name => storage.get(name)),
  )
  const now = room.now()
  if (sender.banned || ban !== undefined || deleted !== undefined) return { ok: false, code: 'banned' }
  if (typeof mute === 'number' && mute > now) return { ok: false, code: 'muted' }
  if (typeof lockedAt === 'number' && typeof joined === 'number' && joined >= lockedAt - LOCK_WINDOW_MS) return { ok: false, code: 'locked' }
  if (typeof joined === 'number' && now - joined < NEW_ACCOUNT_MS) return { ok: false, code: 'new' }
  const text = typeof message?.text === 'string' ? message.text.trim().replace(UNWANTED, '').trim() : ''
  if (!text) return { ok: false, code: 'empty' }
  if ([...text].length > MAX_CHARS) return { ok: false, code: 'too-long' }
  const state = rates.get(key) ?? { last: null, stamps: [] }
  const stamps = state.stamps.filter(at => now - at < 60_000)
  if ((state.last !== null && now - state.last < MIN_GAP_MS) || stamps.length >= PER_MINUTE) return { ok: false, code: 'rate' }
  if (typeof slow === 'number' && slow > 0 && state.last !== null && now - state.last < slow * 1000) return { ok: false, code: 'slow' }
  stamps.push(now)
  rates.set(key, { last: now, stamps })
  if (rates.size > SWEEP_AT) for (const [other, { last }] of rates) if (now - last >= 60_000) rates.delete(other)
  return { ok: true, text }
}

// GET /v1/chat: the Worker's side. It vouches for the caller by building a fresh request to the room.
export async function connect(request, env, now = Date.now()) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return reply(426, { ok: false })
  const key = await signedIn(request, env, now)
  if (!key) return reply(401, { ok: false })
  const account = await d1(() => env.DB.prepare('SELECT name, banned FROM accounts WHERE key = ?').bind(key).first())
  if (!account) return reply(401, { ok: false })
  const room = env.CHAT.get(env.CHAT.idFromName('global'))
  return room.fetch(new Request('https://room/connect', {
    headers: {
      upgrade: 'websocket',
      'x-hub-key': key,
      'x-hub-name': account.name,
      'x-hub-mod': isModerator(env, key) ? '1' : '0',
      'x-hub-banned': account.banned === 1 ? '1' : '0',
    },
  }))
}

export class ChatRoom {
  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
    this.now = env?.CLOCK ?? Date.now
    this.rates = new Map()
    this.tail = Promise.resolve()
  }

  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/connect') return this.connect(request)
    if (request.method === 'POST' && ['/joined', '/renamed', '/deleted'].includes(path)) return this.event(path.slice(1), request)
    return reply(404, { ok: false })
  }

  async connect(request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return reply(426, { ok: false })
    const key = request.headers.get('x-hub-key')
    const name = request.headers.get('x-hub-name')
    if (!key || !name) return reply(400, { ok: false })
    const Pair = this.env?.WEBSOCKET_PAIR ?? globalThis.WebSocketPair
    const pair = new Pair()
    const [client, server] = [pair[0], pair[1]]
    const sender = { key, name, mod: request.headers.get('x-hub-mod') === '1', banned: request.headers.get('x-hub-banned') === '1' }
    const storage = this.ctx.storage
    const recent = await storage.list({ prefix: 'msg:', reverse: true, limit: SEND_ON_CONNECT })
    // Built before the socket is accepted, so a failure here can't leave an accepted socket behind.
    const history = JSON.stringify({
      type: 'history',
      messages: [...recent.values()].reverse(),
      slow: (await storage.get('slow')) ?? 0,
      locked: (await storage.get('lockedAt')) !== undefined,
      you: { name, mod: sender.mod },
    })
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment(sender)
    server.send(history)
    const upgrade = this.env?.UPGRADE_RESPONSE ?? (socket => new Response(null, { status: 101, webSocket: socket }))
    return upgrade(client)
  }

  broadcast(frame) {
    const text = JSON.stringify(frame)
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text)
      } catch {
        // A socket that is already gone is dropped by its own close event.
      }
    }
  }

  async webSocketMessage(ws, data) {
    let frame
    try {
      frame = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data))
    } catch {
      return
    }
    if (frame?.type === 'send') await this.send(ws, frame)
    else if (frame?.type === 'report') await this.report(ws, frame)
    // 'mod' frames arrive with the moderation task.
  }

  async send(ws, frame) {
    const sender = ws.deserializeAttachment()
    const storage = this.ctx.storage
    const verdict = await check(frame, sender, { storage, now: this.now, rates: this.rates })
    if (!verdict.ok) {
      ws.send(JSON.stringify({ type: 'error', code: verdict.code }))
      return
    }
    // Only storage awaits from here to the last put, so the input gate keeps seq and the writes together.
    const at = ((await storage.get('seq')) ?? 0) + 1
    const message = { id: randomId(), from: sender.key, name: sender.name, minute: minuteOf(this.now()), text: verdict.text }
    await storage.put(messageKey(at), message)
    await storage.put('id:' + message.id, messageKey(at))
    await storage.put('seq', at)
    if (at > KEEP) {
      const old = await storage.get(messageKey(at - KEEP))
      await storage.delete(messageKey(at - KEEP))
      if (old) await storage.delete('id:' + old.id)
    }
    this.broadcast({ type: 'message', message })
  }

  // Runs fn after every earlier exclusive call has finished, so a read-then-write on storage can't interleave with another.
  exclusive(fn) {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => {})
    return run
  }

  // A report is its own handler: the D1 insert never sits between a send's reads and writes.
  // The daily count lives in room storage (cheaper than counting D1 rows, and it needs no query).
  async report(ws, frame) {
    const sender = ws.deserializeAttachment()
    const storage = this.ctx.storage
    const fail = code => ws.send(JSON.stringify({ type: 'error', code }))
    const at = typeof frame.id === 'string' ? await storage.get('id:' + frame.id) : undefined
    const message = at === undefined ? undefined : await storage.get(at)
    if (!message) return fail('gone')
    const minute = minuteOf(this.now())
    const counter = `reports:${sender.key}:${minute.slice(0, 10)}`
    // Reserved before the insert, and under the lock, so parallel reports can't pass the limit together.
    const reserved = await this.exclusive(async () => {
      const used = (await storage.get(counter)) ?? 0
      if (used >= REPORTS_PER_DAY) return false
      await storage.put(counter, used + 1)
      return true
    })
    if (!reserved) return fail('reports')
    await this.armAlarm()
    try {
      await d1(() => this.env.DB.prepare('INSERT INTO queue (day, minute, reporter, message_id, message_from, message_name, text) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(minute.slice(0, 10), minute, sender.key, message.id, message.from, message.name, message.text).run())
    } catch (error) {
      if (!(error instanceof DatabaseError)) throw error
      await storage.put(counter, Math.max(0, ((await storage.get(counter)) ?? 1) - 1))
      return fail('reports')
    }
    ws.send(JSON.stringify({ type: 'reported', id: message.id }))
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code && code !== 1005 && code !== 1006 ? code : CLOSE_NORMAL, 'closed')
    } catch {
      // Already closed.
    }
  }

  async event(kind, request) {
    let body
    try {
      body = await request.json()
    } catch {
      return reply(400, { ok: false })
    }
    if (typeof body?.key !== 'string' || !body.key) return reply(400, { ok: false })
    if (kind === 'joined') {
      if (!Number.isFinite(body.at)) return reply(400, { ok: false })
      await this.ctx.storage.put('joined:' + body.key, body.at)
      await this.armAlarm()
    } else if (kind === 'renamed') {
      if (typeof body.name !== 'string' || !body.name) return reply(400, { ok: false })
      await this.rename(body.key, body.name)
    } else {
      await this.rename(body.key, DELETED_NAME)
      await this.ctx.storage.delete('joined:' + body.key)
      // Refuses any message from this key even if a socket survives; the alarm forgets the marker with the join records.
      await this.ctx.storage.put('deleted:' + body.key, this.now())
      await this.armAlarm()
      for (const ws of this.ctx.getWebSockets()) {
        try {
          if (ws.deserializeAttachment()?.key === body.key) ws.close(CLOSE_NORMAL, 'deleted')
        } catch {
          // A socket already closing must not stop the rest being closed.
        }
      }
    }
    return reply(200, { ok: true })
  }

  async armAlarm() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(this.now() + ALARM_EVERY_MS)
  }

  async rename(key, name) {
    const storage = this.ctx.storage
    for (const [at, message] of await storage.list({ prefix: 'msg:' })) {
      if (message.from === key && message.name !== name) await storage.put(at, { ...message, name })
    }
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const sender = ws.deserializeAttachment()
        if (sender?.key === key) ws.serializeAttachment({ ...sender, name })
      } catch {
        // A socket that is going away keeps its old attachment.
      }
    }
    this.broadcast({ type: 'renamed', from: key, name })
  }

  async alarm() {
    const storage = this.ctx.storage
    const cutoff = this.now() - JOIN_KEEP_MS
    let left = 0
    for (const prefix of ['joined:', 'deleted:']) {
      for (const [at, since] of await storage.list({ prefix })) {
        if (since < cutoff) await storage.delete(at)
        else left += 1
      }
    }
    // Report counters are per day; the ones from earlier days are done with.
    const today = minuteOf(this.now()).slice(0, 10)
    for (const at of (await storage.list({ prefix: 'reports:' })).keys()) {
      if (at.endsWith(':' + today)) left += 1
      else await storage.delete(at)
    }
    if (left > 0) await storage.setAlarm(this.now() + ALARM_EVERY_MS)
  }
}
