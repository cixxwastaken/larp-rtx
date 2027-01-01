// The Hub → Chat sub-tab: one live room. The socket lives in Rust and exists
// only while this sub-tab is showing in a visible window; this file opens and
// closes it, shows what the room sends, and sends what the player types.

import {
  hubChatClose, hubChatMod, hubChatOpen, hubChatReport, hubChatSend, hubJoin, hubModCloseReport, hubModNameApprove, hubModNameDecline,
  hubModNameRequests, hubModReports, hubModSetName, hubOpen, listenChat,
  type NameRequest, type Report,
} from '../hub/api'
import { refreshHubStatus } from '../hub/account'
import { confirmAction } from '../confirm'
import { applyConn, applyFrame, emptyChat, type Chat, type ChatMessage } from '../hub/chat-model'
import { badgeTag } from '../hub/badge-tag'
import { button, fill, h } from '../hub/dom'
import { chatErrorText, hubErrorText, nameErrorText, parseHubError, type HubError } from '../hub/errors'
import { joinedConfirmed, shouldConnectChat } from '../hub/gate'
import { t } from '../i18n'
import { state } from '../state'
import { esc } from '../ui'

const MAX_CHARS = 300
const MUTES: [number, string][] = [[10, '10 min'], [60, '1 h'], [1440, '1 day']]

let chat: Chat = emptyChat()
/** Wanted or tried: one open per visit, however often the page redraws. */
let chatOpen = false
let openError: HubError | undefined
let queue: Promise<void> = Promise.resolve()
let initialised = false
let reports: Report[] | undefined
let reportsError: HubError | undefined
/** What the last moderator Unban did, shown in the moderator bar. */
let unbanNote = ''
/** Open custom-name requests once the moderator asked for them, and what the last name action did. */
let names: NameRequest[] | undefined
let namesError: HubError | undefined
let nameNote = ''

type View = { status: HTMLElement; actions: HTMLElement; list: HTMLElement; error: HTMLElement; mod: HTMLElement; box: HTMLElement; send(): void }
let view: View | undefined

export function chatState(): Chat {
  return chat
}

/** Opens the socket on Hub → Chat and closes it everywhere else, and while the window is hidden. */
export function syncChat(): Promise<void> {
  const want = shouldConnectChat({
    available: state.hub.available,
    joined: joinedConfirmed(state.hub),
    tab: state.tab,
    subTab: state.subTab,
    // No socket while the window is hidden or minimized, or while a game or benchmark runs.
    visible: !document.hidden && !state.starting && !state.process?.active && !state.benchmarkActive,
  })
  if (want && !chatOpen) {
    chatOpen = true
    openError = undefined
    chat = { ...emptyChat(), conn: 'connecting' }
    queue = queue.then(async () => {
      try {
        await hubChatOpen()
      } catch (error) {
        // No retry here: a failed open waits for the player to leave and come back, or press Try again.
        openError = parseHubError(error)
        chat = { ...chat, conn: 'closed' }
        refreshChat()
      }
    })
  } else if (!want && chatOpen) {
    chatOpen = false
    queue = queue.then(async () => {
      try {
        await hubChatClose()
      } catch {
        // The socket is already gone, or there never was one.
      }
    })
  }
  return queue
}

/** A frame the room sent, as it came. */
export function onChatFrame(frame: unknown): void {
  chat = applyFrame(chat, frame)
  // This player was renamed (an approved custom name, or a moderator naming themselves): the name shown follows.
  const f = frame as Record<string, unknown> | null
  if (f?.type === 'renamed' && f.you === true && typeof f.name === 'string' && f.name) state.hub = { ...state.hub, name: f.name }
  refreshChat()
}

/** The socket's own state event. */
export function onChatState(event: unknown): void {
  chat = applyConn(chat, event)
  refreshChat()
}

/** Starts the listeners once (the shell calls it at start-up). */
export function initChat(): void {
  if (initialised) return
  initialised = true
  document.addEventListener('visibilitychange', () => { void syncChat() })
  void listenChat(onChatFrame, onChatState).catch(() => {
    // Outside the launcher there are no events; the room just stays empty.
  })
}

async function restart(): Promise<void> {
  if (chatOpen) {
    chatOpen = false
    await syncChat()
  }
  await syncChat()
}

// ---- the messages ----

function minuteText(minute: string): string {
  return minute.slice(0, 16).replace('T', ' ')
}

type Shown = { mod: boolean; reported: string[]; you: string; youKey?: string }

/** Names and text arrive from other players: text nodes only, and links stay plain text. */
export function drawMessages(list: HTMLElement, messages: ChatMessage[], shown: Shown): void {
  const rows = messages.map(message => {
    // By key where the room sent one (moderators), else by name, which follows this player's own renames.
    const own = shown.youKey && message.from ? message.from === shown.youKey : shown.you !== '' && message.name === shown.you
    const done = shown.reported.includes(message.id)
    const actions: HTMLElement[] = []
    if (!own) {
      actions.push(button(done ? t('Reported') : t('Report'), { hubChat: 'report', id: message.id }, { class: 'btn sm ghost', disabled: done }))
    }
    if (shown.mod && !own) {
      actions.push(button(t('Delete'), { hubChat: 'delete', id: message.id }, { class: 'btn sm ghost' }))
    }
    // A deleted player's messages carry no key: nobody left to mute or ban.
    if (shown.mod && message.from && !own) {
      for (const [minutes, label] of MUTES) {
        actions.push(button(t('Mute {0}', t(label)), { hubChat: 'mute', key: message.from, minutes: String(minutes) }, { class: 'btn sm ghost' }))
      }
      actions.push(button(t('Ban'), { hubChat: 'ban', key: message.from, name: message.name }, { class: 'btn sm ghost' }))
    }
    return h('div', { class: 'hub-msg', data: { id: message.id } },
      h('span', { class: 'hub-msg-time' }, minuteText(message.minute)),
      h('span', { class: 'hub-msg-name' }, message.name, badgeTag(message.badge)),
      h('span', { class: 'hub-msg-text' }, message.text),
      actions.length ? h('span', { class: 'hub-msg-actions' }, ...actions) : null)
  })
  list.replaceChildren(...rows)
}

function connectionText(): string {
  if (openError) return hubErrorText(openError)
  if (chat.gone) return hubErrorText({ kind: 'gone' })
  if (chat.signedOut) return t('You were signed out of the hub.')
  switch (chat.conn) {
    case 'connecting': return t('Connecting…')
    case 'open': return chat.locked ? t('Connected. New accounts cannot chat right now.') : t('Connected')
    case 'retrying': return chat.retryIn ? t('Connection lost. Trying again in {0} s…', chat.retryIn) : t('Connection lost. Trying again…')
    case 'busy': return t('The hub is busy right now. Try again after midnight UTC.')
    case 'closed': return chat.closedReason === 'banned' ? t('You are banned from chat.') : t('Chat is closed.')
    default: return ''
  }
}

function stillShown(): View | undefined {
  // A redraw of the pane replaces the nodes; a stale view is dropped.
  return view && (view.box as { isConnected?: boolean }).isConnected !== false ? view : undefined
}

/** Sign in again / Try again follow the connection, so they appear without a full redraw. */
function drawActions(host: HTMLElement): void {
  fill(host,
    chat.gone ? button(t('Join again with the same key'), { hubChat: 'rejoin' }, { class: 'btn sm primary' }) : null,
    chat.signedOut ? button(t('Sign in again'), { hubChat: 'relogin' }, { class: 'btn sm primary' }) : null,
    openError || chat.conn === 'busy' ? button(t('Try again'), { hubChat: 'retry' }) : null)
}

/** Updates the parts that change while the player types, without touching the input. */
function refreshChat(): void {
  const v = stillShown()
  if (!v) return
  v.status.textContent = connectionText()
  drawActions(v.actions)
  v.error.textContent = chat.error ? chatErrorText(chat.error) : ''
  v.error.hidden = !chat.error
  drawMessages(v.list, chat.messages, { mod: chat.mod, reported: chat.reported, you: chat.you || state.hub.name || '', youKey: chat.youKey })
  v.list.scrollTop = v.list.scrollHeight
  drawMod(v.mod)
}

// ---- moderators ----

function drawMod(host: HTMLElement): void {
  host.hidden = !chat.mod
  if (!chat.mod) {
    host.replaceChildren()
    return
  }
  const slow = h('input', { type: 'number', id: 'hub-slow', class: 'hub-input', attrs: { min: '0', 'aria-label': t('Slow mode (seconds)') } })
  ;(slow as HTMLInputElement).value = String(chat.slow)
  // Rebuilt on every chat frame: keep what the moderator has typed or pasted so far.
  const typed = (document.getElementById('hub-unban') as HTMLInputElement | null)?.value ?? ''
  const unban = h('input', { type: 'text', id: 'hub-unban', class: 'hub-input', attrs: { autocomplete: 'off', 'aria-label': t('Hub ID to unban') } }) as HTMLInputElement
  unban.value = typed
  const queueRows = (reports ?? []).map(report => h('div', { class: 'hub-report' },
    h('span', { class: 'hub-msg-time' }, minuteText(report.minute)),
    h('span', { class: 'hub-msg-name' }, report.messageName),
    h('span', { class: 'hub-msg-text' }, report.text),
    report.messageFrom ? button(t('Mute {0}', t(MUTES[0][1])), { hubChat: 'mute', key: report.messageFrom, minutes: '10' }, { class: 'btn sm ghost' }) : null,
    report.messageFrom ? button(t('Ban'), { hubChat: 'ban', key: report.messageFrom, name: report.messageName }, { class: 'btn sm ghost' }) : null,
    button(t('Close report'), { hubChat: 'close-report', id: String(report.id) }, { class: 'btn sm' })))
  fill(host,
    h('div', { class: 'hub-mod-bar' },
      h('label', { class: 'hub-label', attrs: { for: 'hub-slow' } }, t('Slow mode (seconds)')),
      slow,
      button(t('Set'), { hubChat: 'slow' }),
      button(chat.locked ? t('Open to new accounts') : t('Lock new accounts'), { hubChat: 'lock', on: chat.locked ? 'false' : 'true' }),
      button(t('Reports'), { hubChat: 'reports' })),
    h('div', { class: 'hub-mod-bar' },
      h('label', { class: 'hub-label', attrs: { for: 'hub-unban' } }, t('Hub ID to unban')),
      unban,
      button(t('Unban'), { hubChat: 'unban' }),
      unbanNote ? h('span', { attrs: { role: 'status' } }, unbanNote) : null),
    reportsError ? h('p', { class: 'hub-error', attrs: { role: 'alert' } }, hubErrorText(reportsError)) : null,
    reports ? (queueRows.length ? h('div', { class: 'hub-reports' }, ...queueRows) : h('p', { class: 'setting-desc' }, t('No open reports.'))) : null,
    ...drawNameMod())
}

/** Name requests (with the player's profile one click away) and Set name by hub ID. */
function drawNameMod(): (HTMLElement | null)[] {
  const keep = (id: string, label: string): HTMLInputElement => {
    // Rebuilt on every chat frame: keep what the moderator has typed or pasted so far.
    const typed = (document.getElementById(id) as HTMLInputElement | null)?.value ?? ''
    const field = h('input', { type: 'text', id, class: 'hub-input', attrs: { autocomplete: 'off', 'aria-label': label } }) as HTMLInputElement
    field.value = typed
    return field
  }
  const rows = (names ?? []).map(asked => h('div', { class: 'hub-report' },
    h('span', { class: 'hub-msg-name' }, asked.name),
    h('button', { type: 'button', class: 'hub-link', data: { hub: 'profile', name: asked.currentName } }, asked.currentName),
    h('span', {}, asked.playtimeHours === null ? t('not shared') : t('{0} h', Math.floor(asked.playtimeHours))),
    // The name shown travels with the click, so a request the player replaced since is refused, never approved unseen.
    button(t('Approve'), { hubChat: 'approve-name', id: String(asked.id), name: asked.name }, { class: 'btn sm' }),
    button(t('Decline'), { hubChat: 'decline-name', id: String(asked.id), name: asked.name }, { class: 'btn sm ghost' })))
  return [
    h('div', { class: 'hub-mod-bar' },
      button(t('Name requests'), { hubChat: 'names' }),
      h('label', { class: 'hub-label', attrs: { for: 'hub-set-key' } }, t('Hub ID')),
      keep('hub-set-key', t('Hub ID')),
      h('label', { class: 'hub-label', attrs: { for: 'hub-set-name' } }, t('Name to set')),
      keep('hub-set-name', t('Name to set')),
      button(t('Set name'), { hubChat: 'set-name' }),
      nameNote ? h('span', { attrs: { role: 'status' } }, nameNote) : null),
    namesError ? h('p', { class: 'hub-error', attrs: { role: 'alert' } }, hubErrorText(namesError)) : null,
    names ? (rows.length ? h('div', { class: 'hub-reports' }, ...rows) : h('p', { class: 'setting-desc' }, t('No open name requests.'))) : null,
  ]
}

// ---- the sub-tab ----

export function drawChat(root: HTMLElement): void {
  const status = h('p', { class: 'hub-status', attrs: { role: 'status' } })
  const list = h('div', { class: 'hub-chat-list', attrs: { role: 'log', 'aria-live': 'polite' } })
  const error = h('p', { class: 'hub-error', attrs: { role: 'alert' }, hidden: true })
  const mod = h('div', { class: 'hub-mod' })
  const input = h('input', { type: 'text', id: 'hub-chat-input', class: 'hub-input', attrs: { maxlength: String(MAX_CHARS), autocomplete: 'off', 'aria-label': t('Message') } }) as HTMLInputElement
  const counter = h('span', { class: 'hub-counter', id: 'hub-chat-counter' }, `0 / ${MAX_CHARS}`)
  const send = (): void => {
    const text = input.value.trim()
    if (!text) return
    hubChatSend(text).then(() => { input.value = ''; counter.textContent = `0 / ${MAX_CHARS}` }, failure => {
      chat = { ...chat, error: undefined }
      error.textContent = hubErrorText(parseHubError(failure))
      error.hidden = false
    })
  }
  input.addEventListener('input', () => { counter.textContent = `${[...input.value].length} / ${MAX_CHARS}` })
  input.addEventListener('keydown', event => { if ((event as KeyboardEvent).key === 'Enter') send() })
  const actions = h('div', { class: 'hub-actions' })
  const box = h('div', { class: 'hub-chat' },
    status, actions, mod, list, error,
    h('div', { class: 'hub-composer' }, input, counter, button(t('Send'), { hubChat: 'send' }, { class: 'btn sm primary' })))
  fill(root, box)
  view = { status, actions, list, error, mod, box, send }
  refreshChat()
}

/** A click on a `data-hub-chat` button. */
export async function chatClick(target: HTMLElement): Promise<void> {
  const { hubChat, id, key, minutes, on, name } = target.dataset
  const fail = (error: unknown): void => {
    const v = stillShown()
    if (v) {
      v.error.textContent = hubErrorText(parseHubError(error))
      v.error.hidden = false
    }
  }
  try {
    switch (hubChat) {
      case 'send':
        stillShown()?.send()
        break
      case 'report': if (id) await hubChatReport(id); break
      case 'delete': if (id) await hubChatMod({ action: 'delete', id }); break
      case 'mute': if (key) await hubChatMod({ action: 'mute', key, minutes: Number(minutes) }); break
      case 'ban': {
        if (!key) break
        // Next to "Mute 1 day": a slip would ban, so it asks first.
        const confirmed = await confirmAction(t('Ban {0}?', name ?? ''),
          `<p>${esc(t('They can no longer chat or post runs, and their profile and runs are hidden until a moderator unbans them.'))}</p>`,
          t('Ban'))
        if (confirmed) await hubChatMod({ action: 'ban', key })
        break
      }
      case 'unban': {
        const field = document.getElementById('hub-unban') as HTMLInputElement | null
        const typed = field?.value.trim() ?? ''
        if (!typed) break
        await hubChatMod({ action: 'unban', key: typed })
        if (field) field.value = ''
        unbanNote = t('Unban sent.')
        refreshChat()
        break
      }
      case 'slow': {
        const seconds = Number((document.getElementById('hub-slow') as HTMLInputElement | null)?.value)
        if (Number.isInteger(seconds)) await hubChatMod({ action: 'slow', seconds })
        break
      }
      case 'lock': await hubChatMod({ action: 'lock', on: on === 'true' }); break
      case 'reports':
        reportsError = undefined
        try {
          reports = (await hubModReports()).reports
        } catch (error) {
          reportsError = parseHubError(error)
        }
        refreshChat()
        break
      case 'names':
        namesError = undefined
        try {
          names = (await hubModNameRequests()).requests
        } catch (error) {
          namesError = parseHubError(error)
        }
        refreshChat()
        break
      case 'approve-name':
      case 'decline-name':
        if (!id || !name) break
        try {
          if (hubChat === 'approve-name') nameNote = t('Name set: {0}.', (await hubModNameApprove(Number(id), name)).name)
          else {
            await hubModNameDecline(Number(id), name)
            nameNote = t('Request declined.')
          }
          names = names?.filter(asked => String(asked.id) !== id)
        } catch (error) {
          nameNote = nameErrorText(parseHubError(error))
        }
        refreshChat()
        break
      case 'set-name': {
        const keyField = document.getElementById('hub-set-key') as HTMLInputElement | null
        const nameField = document.getElementById('hub-set-name') as HTMLInputElement | null
        const typedKey = keyField?.value.trim() ?? ''
        const typedName = nameField?.value.trim() ?? ''
        if (!typedKey || !typedName) break
        try {
          nameNote = t('Name set: {0}.', (await hubModSetName(typedKey, typedName)).name)
          if (keyField) keyField.value = ''
          if (nameField) nameField.value = ''
          // The moderator's own key renames this launcher too: Rust already knows, the page asks.
          await refreshHubStatus()
        } catch (error) {
          nameNote = nameErrorText(parseHubError(error))
        }
        refreshChat()
        break
      }
      case 'close-report':
        if (id) {
          await hubModCloseReport(Number(id))
          reports = reports?.filter(report => String(report.id) !== id)
          refreshChat()
        }
        break
      case 'relogin':
        state.hub = await hubOpen()
        await restart()
        refreshChat()
        break
      case 'rejoin':
        // The hub has no account for this key: join again with it, then reconnect.
        state.hub = await hubJoin()
        await restart()
        refreshChat()
        break
      case 'retry':
        await restart()
        break
    }
  } catch (error) {
    fail(error)
  }
}
