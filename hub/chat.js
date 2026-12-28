// The chat room: one SQLite-backed Durable Object, reached only through the Worker's CHAT binding.
// Hibernation API only (acceptWebSocket), so an idle room costs nothing.
import { isModerator } from './auth.js'
import { signedIn } from './accounts.js'
import { reply, d1 } from './http.js'

const KEEP = 500
const SEND_ON_CONNECT = 100
const JOIN_KEEP_MS = 86_400_000
const ALARM_EVERY_MS = 3_600_000
const DELETED_NAME = 'deleted player'
const CLOSE_NORMAL = 1000

// Messages live one per key, `msg:` plus a zero-padded counter, so a send writes one key and drops one
// instead of rewriting an array of 500. `seq` holds the last counter used.
const messageKey = n => 'msg:' + String(n).padStart(12, '0')
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('')
const minuteOf = ms => new Date(ms).toISOString().slice(0, 16)

// The one gate every message passes through. Auto-mod rules (length, rate, mutes, new accounts, slow mode)
// are added here and nowhere else.
export function check(message, sender) {
  if (sender.banned) return { ok: false, code: 'banned' }
  const text = typeof message?.text === 'string' ? message.text.trim() : ''
  if (!text) return { ok: false, code: 'empty' }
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
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment(sender)
    const storage = this.ctx.storage
    const recent = await storage.list({ prefix: 'msg:', reverse: true, limit: SEND_ON_CONNECT })
    server.send(JSON.stringify({
      type: 'history',
      messages: [...recent.values()].reverse(),
      slow: (await storage.get('slow')) ?? 0,
      locked: (await storage.get('lockedAt')) !== undefined,
      you: { name, mod: sender.mod },
    }))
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
    // 'report' and 'mod' frames arrive with the moderation tasks.
  }

  async send(ws, frame) {
    const sender = ws.deserializeAttachment()
    const verdict = check(frame, sender)
    if (!verdict.ok) {
      ws.send(JSON.stringify({ type: 'error', code: verdict.code }))
      return
    }
    const storage = this.ctx.storage
    if ((await storage.get('deleted:' + sender.key)) !== undefined) {
      ws.send(JSON.stringify({ type: 'error', code: 'banned' }))
      return
    }
    const at = ((await storage.get('seq')) ?? 0) + 1
    const message = { id: randomId(), from: sender.key, name: sender.name, minute: minuteOf(this.now()), text: verdict.text }
    await storage.put(messageKey(at), message)
    await storage.put('seq', at)
    if (at > KEEP) await storage.delete(messageKey(at - KEEP))
    this.broadcast({ type: 'message', message })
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
    if (left > 0) await storage.setAlarm(this.now() + ALARM_EVERY_MS)
  }
}
