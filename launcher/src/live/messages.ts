// Shows the live messages the LarpRTX team posts: banners above the page,
// toasts in a corner, one popup per opening, and the News tab's posts (see
// `pages/news.ts`). Rules live in `rules.ts`; the shell connects its
// navigation through `connectLiveActions`, so this never imports the shell.

import { invoke } from '@tauri-apps/api/core'
import { icons } from '../controls'
import { activeConsoleProfile } from '../graphics-presets'
import { getLanguage, t } from '../i18n'
import { isBusyProcess, settingValue } from '../render'
import { state } from '../state'
import type { LiveView } from '../types'
import { esc } from '../ui'
import { views } from '../views'
import {
  type Action, canShowPopup, formatText, type LiveContext, type LiveMessage, localized, matches, newestFirst, newsOrder,
  parseFeed,
} from './rules'

export const MAX_BANNERS = 2
export const TOAST_MS = 8000
export const REFRESH_MS = 5 * 60_000
/** How long a setting reached from a message stays highlighted. */
const HIGHLIGHT_MS = 1500
/** How often a waiting popup looks again for the launcher to be idle. */
const POPUP_RETRY_MS = 15_000
const LEAVE_MS = 200

export interface LiveActions {
  selectTab(tab: string): void
  revealSetting(key: string): void
  checkForUpdates(): void
}

let actions: LiveActions | undefined
let started = false
let popupShown = false
let popupRetry: number | undefined
const toastQueue: LiveMessage[] = []
const toastsSeen = new Set<string>()
let parsed: { feed: unknown; linkNames: string[]; messages: LiveMessage[] } | undefined
/** The last known "mods on", kept after the Mods tab lets go of its list. */
let modsOn: boolean | null = null

export function connectLiveActions(next: LiveActions): void {
  actions = next
}

export function liveToday(): string {
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

const VENDORS: Record<number, string> = { 0x10de: 'nvidia', 0x1002: 'amd', 0x8086: 'intel' }

/** What the conditions are checked against, all on this PC; unknown is null. */
export function liveContext(): LiveContext {
  const hardware = state.hardwarePending ? undefined : state.hardware
  const vram = hardware?.vramBytes
  if (state.mods) modsOn = !state.config.launch.disableNativeMods && state.mods.mods.some(mod => mod.enabled)
  let preset: string | null = null
  try {
    preset = state.config ? activeConsoleProfile() : null
  } catch { /* settings not read yet */ }
  const frameGeneration = Object.keys(state.values).length ? settingValue('frame_generation') : null
  return {
    launcherVersion: state.boot?.appVersion ?? '0.0.0',
    today: liveToday(),
    preset,
    // Cards report a little under their nominal size (12 GB reads 11.9 GiB).
    vramGb: vram ? Math.round(vram / 2 ** 30) : null,
    gpuVendor: hardware?.vendorId != null ? VENDORS[hardware.vendorId] ?? null : null,
    frameGeneration: frameGeneration === 'default' ? 'off' : frameGeneration,
    mods: modsOn,
  }
}

function allLiveMessages(): LiveMessage[] {
  const live = state.live
  if (!live?.enabled) return []
  if (!parsed || parsed.feed !== live.feed || parsed.linkNames !== live.linkNames) {
    parsed = { feed: live.feed, linkNames: live.linkNames, messages: parseFeed(live.feed, live.linkNames).messages }
  }
  return parsed.messages
}

/** The messages for this PC now, newest first, without dismissed ones. */
export function currentMessages(): LiveMessage[] {
  const live = state.live
  if (!live) return []
  const context = liveContext()
  return newestFirst(allLiveMessages().filter(m => !live.dismissed.includes(m.id) && matches(m, context)), live.firstSeen)
}

/** Matched news posts not read yet. */
export function unreadNews(): LiveMessage[] {
  const read = state.live?.read ?? []
  return newsOrder(currentMessages(), state.live?.firstSeen ?? {}).filter(m => !read.includes(m.id))
}

function liveButtonMarkup(m: LiveMessage): string {
  const label = localized(m, getLanguage()).button
  return m.button && label ? `<button type="button" class="btn sm" data-live-button="${esc(m.id)}">${esc(label)}</button>` : ''
}

function liveTextMarkup(text: string): string {
  return text ? `<span class="live-text">${formatText(text)}</span>` : ''
}

function liveBodyMarkup(m: LiveMessage): string {
  const text = localized(m, getLanguage())
  return `<strong class="live-title">${esc(text.title)}</strong>
    ${liveTextMarkup(text.text)}`
}

function liveActionsMarkup(m: LiveMessage): string {
  return m.button ? `<div class="notice-actions">${liveButtonMarkup(m)}</div>` : ''
}

function liveBannerMarkup(m: LiveMessage): string {
  return `<div class="notice-body">${liveBodyMarkup(m)}
      ${liveActionsMarkup(m)}</div>
    <button type="button" class="live-close" data-live-dismiss="${esc(m.id)}" title="${esc(t('Dismiss'))}" aria-label="${esc(t('Dismiss'))}">${icons.close}</button>`
}

function drawLiveBanners(messages: LiveMessage[]): void {
  const host = document.getElementById('live-banners')
  if (!host) return
  const wanted = messages.filter(m => m.kind === 'banner').slice(0, MAX_BANNERS)
  const ids = wanted.map(m => m.id)
  const language = getLanguage()
  for (const child of [...host.children] as HTMLElement[]) {
    if (!ids.includes(child.dataset.liveId ?? '') || child.dataset.language !== language) child.remove()
  }
  const have = ([...host.children] as HTMLElement[]).map(child => child.dataset.liveId)
  if (have.join('\n') === ids.join('\n')) return
  const kept = new Map(([...host.children] as HTMLElement[]).map(child => [child.dataset.liveId, child]))
  host.replaceChildren(...wanted.map(m => kept.get(m.id) ?? liveElement('div', `notice live-banner tone-${m.tone}`, m, liveBannerMarkup(m))))
}

function liveElement(tag: string, className: string, m: LiveMessage, html: string): HTMLElement {
  const element = document.createElement(tag)
  element.className = className
  element.dataset.liveId = m.id
  element.dataset.language = getLanguage()
  element.setAttribute('role', 'status')
  element.innerHTML = html
  return element
}

function leaveLive(element: HTMLElement, then?: () => void): void {
  element.classList.add('leaving')
  window.setTimeout(() => {
    element.remove()
    then?.()
  }, LEAVE_MS)
}

function showNextLiveToast(): void {
  const host = document.getElementById('live-toasts')
  if (!host || host.querySelector('.live-toast:not(.leaving)')) return
  // A toast counts as seen once shown: never while the launcher is hidden or the game runs.
  if (document.hidden || isBusyProcess()) return
  const next = toastQueue.shift()
  if (!next) return
  const toast = liveElement('div', `live-toast tone-${next.tone}`, next, liveBannerMarkup(next))
  host.append(toast)
  void dismissLive(next.id, false)
  let timer = 0
  const start = () => { timer = window.setTimeout(() => leaveLive(toast, showNextLiveToast), TOAST_MS) }
  toast.addEventListener('mouseenter', () => window.clearTimeout(timer))
  toast.addEventListener('mouseleave', start)
  start()
}

function drawLiveToasts(messages: LiveMessage[]): void {
  for (const m of messages) {
    if (m.kind === 'toast' && !toastsSeen.has(m.id)) {
      toastsSeen.add(m.id)
      toastQueue.push(m)
    }
  }
  showNextLiveToast()
}

function livePopupBusy(): boolean {
  return !canShowPopup({
    processActive: isBusyProcess(),
    runtimeBusy: state.runtimeBusy,
    modsBusy: state.modsBusy,
    updateInstalling: state.updateInstalling,
    firstRunPending: state.firstRunPending,
  })
}

function livePopupButtonMarkup(label: string | undefined): string {
  return label ? `<button class="btn sm primary" value="go">${esc(label)}</button>` : ''
}

function livePopupMarkup(m: LiveMessage): string {
  const text = localized(m, getLanguage())
  return `<h2 id="live-popup-title">${esc(text.title)}</h2>
    <div id="live-popup-text" class="live-text">${formatText(text.text)}</div>
    <form method="dialog" class="version-actions">
      <button class="btn sm" value="close" autofocus>${esc(text.dismiss ?? t('Close'))}</button>
      ${livePopupButtonMarkup(m.button && text.button)}
    </form>`
}

function drawLivePopup(messages: LiveMessage[]): void {
  const popup = messages.find(m => m.kind === 'popup')
  if (popupShown || !popup) return
  if (livePopupBusy() || document.querySelector('dialog[open]')) {
    window.clearTimeout(popupRetry)
    popupRetry = window.setTimeout(drawLiveMessages, POPUP_RETRY_MS)
    return
  }
  popupShown = true
  const dialog = document.createElement('dialog')
  dialog.className = `live-popup tone-${popup.tone}`
  dialog.setAttribute('aria-labelledby', 'live-popup-title')
  dialog.setAttribute('aria-describedby', 'live-popup-text')
  dialog.innerHTML = livePopupMarkup(popup)
  document.body.append(dialog)
  dialog.addEventListener('close', () => {
    dialog.remove()
    if (dialog.returnValue === 'go' && popup.button) runLiveAction(popup.button.action)
  }, { once: true })
  dialog.showModal()
  void dismissLive(popup.id, false)
}

/** The News tab's dot: shown while a matched news post is unread. */
export function updateNewsDot(): void {
  const dot = document.getElementById('nav-dot-news')
  if (dot) dot.hidden = unreadNews().length === 0
}

/** Draws banners, queues toasts, shows a waiting popup and updates the News dot. */
export function drawLiveMessages(): void {
  const messages = state.live?.enabled ? currentMessages() : []
  drawLiveBanners(messages)
  if (state.live?.enabled) {
    drawLiveToasts(messages)
    drawLivePopup(messages)
  } else {
    toastQueue.length = 0
    document.getElementById('live-toasts')?.replaceChildren()
  }
  updateNewsDot()
}

async function dismissLive(id: string, redraw = true): Promise<void> {
  const live = state.live
  if (live && !live.dismissed.includes(id)) live.dismissed = [...live.dismissed, id]
  if (redraw) drawLiveMessages()
  try {
    await invoke('live_mark', { ids: [id], read: false })
  } catch { /* kept for this opening */ }
}

/** Marks news posts read (opening the News tab). */
export async function markRead(ids: string[]): Promise<void> {
  const live = state.live
  if (!live) return
  const fresh = ids.filter(id => !live.read.includes(id))
  if (!fresh.length) return
  live.read = [...live.read, ...fresh]
  updateNewsDot()
  try {
    await invoke('live_mark', { ids: fresh, read: true })
  } catch { /* kept for this opening */ }
}

function highlightLiveRow(key: string): void {
  const row = document.getElementById('row-' + key)
  if (!row) return
  row.classList.remove('live-highlight')
  void row.offsetWidth
  row.classList.add('live-highlight')
  window.setTimeout(() => row.classList.remove('live-highlight'), HIGHLIGHT_MS + 100)
}

async function openLiveLink(target: string): Promise<void> {
  try {
    if (state.live?.linkNames.includes(target)) await invoke('open_link', { name: target })
    else await invoke('open_message_link', { url: target })
  } catch { /* the Rust side refuses anything not approved */ }
}

/** Runs a message's button. */
export function runLiveAction(action: Action): void {
  switch (action.go) {
    case 'tab':
      actions?.selectTab(action.target)
      break
    case 'setting':
      actions?.selectTab('Settings')
      actions?.revealSetting(action.target)
      highlightLiveRow(action.target)
      break
    case 'link':
      void openLiveLink(action.target)
      break
    case 'updates':
      actions?.checkForUpdates()
      break
  }
}

function liveMessageById(id: string | undefined): LiveMessage | undefined {
  return id ? allLiveMessages().find(m => m.id === id) : undefined
}

function onLiveClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  const link = target?.closest<HTMLElement>('[data-live-link]')
  if (link) {
    event.preventDefault()
    void openLiveLink(link.dataset.liveLink ?? '')
    return
  }
  const close = target?.closest<HTMLElement>('[data-live-dismiss]')
  if (close) {
    const element = close.closest<HTMLElement>('.live-banner, .live-toast')
    const id = close.dataset.liveDismiss ?? ''
    // Toasts count as dismissed once shown; a banner is dismissed as it leaves.
    if (element?.classList.contains('live-toast')) leaveLive(element, showNextLiveToast)
    else if (element) leaveLive(element, () => void dismissLive(id))
    else void dismissLive(id)
    return
  }
  const button = target?.closest<HTMLElement>('[data-live-button]')
  const m = liveMessageById(button?.dataset.liveButton)
  if (!button || !m?.button) return
  const element = button.closest<HTMLElement>('.live-banner, .live-toast')
  if (element?.classList.contains('live-toast')) leaveLive(element, showNextLiveToast)
  else if (element) leaveLive(element, () => void dismissLive(m.id))
  runLiveAction(m.button.action)
}

function storeLive(view: LiveView): void {
  // A dismissal or read made while a check ran is kept, never undone by its answer.
  const before = state.live
  if (before) {
    const ids = new Set(parseFeed(view.feed, view.linkNames).messages.map(m => m.id))
    const merge = (mine: string[], theirs: string[]) => [...new Set([...theirs, ...mine.filter(id => ids.has(id))])]
    view = { ...view, dismissed: merge(before.dismissed, view.dismissed), read: merge(before.read, view.read) }
  }
  state.live = view
  drawLiveMessages()
  if (state.tab === 'News') views.renderPane()
}

async function refreshLive(): Promise<void> {
  if (!state.live?.enabled) return
  try {
    storeLive(await invoke<LiveView>('live_refresh'))
  } catch { /* the saved copy stays */ }
}

/** Turns the News and messages switch on or off. */
export async function setLiveEnabled(enabled: boolean): Promise<void> {
  storeLive(await invoke<LiveView>('live_set_enabled', { enabled }))
  if (enabled) await refreshLive()
}

/** Reads the saved copy, then checks GitHub now and every five minutes while turned on. */
export async function startLiveMessages(): Promise<void> {
  if (started) return
  started = true
  document.addEventListener('click', onLiveClick)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) drawLiveMessages() })
  try {
    storeLive(await invoke<LiveView>('live_status'))
  } catch {
    return
  }
  await refreshLive()
  window.setInterval(() => void refreshLive(), REFRESH_MS)
}
