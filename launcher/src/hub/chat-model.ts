// What the chat view shows, built from the frames the room sends (forwarded
// as they came) and the socket's own state events. Pure: the tests call it.

import { knownBadge, type Badge } from './badge'

export type ChatMessage = { id: string; from?: string; name: string; minute: string; text: string; badge?: Badge }

export type ChatConn = 'idle' | 'connecting' | 'open' | 'retrying' | 'busy' | 'closed'

export type Chat = {
  messages: ChatMessage[]
  slow: number
  locked: boolean
  mod: boolean
  you: string
  /** A moderator's own key (the room sends keys to moderators only). */
  youKey?: string
  conn: ChatConn
  retryIn?: number
  closedReason?: string
  signedOut: boolean
  /** The hub has no account for this key any more: offer Join again. */
  gone: boolean
  /** The last `{type:'error'}` code, shown as text. */
  error?: string
  /** Message ids this player has reported. */
  reported: string[]
}

/** The room keeps 500 messages. */
export const KEEP = 500

export function emptyChat(): Chat {
  return { messages: [], slow: 0, locked: false, mod: false, you: '', conn: 'idle', signedOut: false, gone: false, reported: [] }
}

const text = (value: unknown): value is string => typeof value === 'string'

function asMessage(value: unknown): ChatMessage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { id, from, name, minute, text: body, badge } = value as Record<string, unknown>
  if (!text(id) || !text(name) || !text(minute) || !text(body)) return undefined
  const message: ChatMessage = { id, from: text(from) ? from : undefined, name, minute, text: body }
  const known = knownBadge(badge)
  if (known) message.badge = known
  return message
}

/** `history` is sent again on every reconnect: it replaces the list, never adds to it. */
export function applyFrame(chat: Chat, frame: unknown): Chat {
  if (!frame || typeof frame !== 'object') return chat
  const f = frame as Record<string, unknown>
  switch (f.type) {
    case 'history': {
      const messages = (Array.isArray(f.messages) ? f.messages : []).map(asMessage).filter((m): m is ChatMessage => !!m)
      const you = f.you && typeof f.you === 'object' ? f.you as Record<string, unknown> : {}
      return {
        ...chat,
        messages: messages.slice(-KEEP),
        slow: typeof f.slow === 'number' ? f.slow : 0,
        locked: f.locked === true,
        mod: you.mod === true,
        you: text(you.name) ? you.name : chat.you,
        youKey: you.mod === true && text(you.key) ? you.key : undefined,
        error: undefined,
      }
    }
    case 'message': {
      const message = asMessage(f.message)
      if (!message || chat.messages.some(m => m.id === message.id)) return chat
      return { ...chat, messages: [...chat.messages, message].slice(-KEEP), error: undefined }
    }
    case 'deleted':
      return text(f.id) ? { ...chat, messages: chat.messages.filter(m => m.id !== f.id) } : chat
    case 'state':
      return { ...chat, slow: typeof f.slow === 'number' ? f.slow : chat.slow, locked: typeof f.locked === 'boolean' ? f.locked : chat.locked }
    case 'error':
      return text(f.code) ? { ...chat, error: f.code } : chat
    case 'reported':
      return text(f.id) && !chat.reported.includes(f.id) ? { ...chat, reported: [...chat.reported, f.id], error: undefined } : chat
    case 'renamed': {
      // `ids` names the renamed messages; `from` comes to moderators only (and not at all for a deleted player,
      // whose messages lose it); `you` means it is this player's own rename.
      if (!text(f.name)) return chat
      const name = f.name
      const ids = Array.isArray(f.ids) ? f.ids.filter(text) : undefined
      const from = text(f.from) ? f.from : undefined
      if (!ids && !from) return chat
      const hit = (m: ChatMessage): boolean => (ids ? ids.includes(m.id) : m.from === from)
      return {
        ...chat,
        messages: chat.messages.map(m => (hit(m) ? { ...m, name, from: ids ? from : m.from } : m)),
        you: f.you === true ? name : chat.you,
      }
    }
    default:
      return chat
  }
}

/** The Rust thread's own `hub-chat-state` events. */
export function applyConn(chat: Chat, event: unknown): Chat {
  if (!event || typeof event !== 'object') return chat
  const e = event as Record<string, unknown>
  switch (e.state) {
    case 'connecting': return { ...chat, conn: 'connecting', signedOut: false, gone: false, closedReason: undefined, retryIn: undefined }
    case 'open': return { ...chat, conn: 'open', retryIn: undefined }
    case 'retrying': return { ...chat, conn: 'retrying', retryIn: typeof e.retryIn === 'number' ? e.retryIn : undefined }
    case 'busy': return { ...chat, conn: 'busy' }
    case 'closed': {
      const error = e.error && typeof e.error === 'object' ? e.error as Record<string, unknown> : {}
      return {
        ...chat,
        conn: 'closed',
        signedOut: error.kind === 'refused' && error.status === 401,
        gone: error.kind === 'gone',
        closedReason: text(e.reason) ? e.reason : undefined,
      }
    }
    default: return chat
  }
}
