// The Hub page: join screen, then Chat, Results, Leaderboards and Me. The
// shell's section tabs pick the sub-tab. Nothing here calls the network on its
// own: the first call is the one the player causes (opening the page, pressing
// a button). Every string that came from another player reaches the page as a
// text node, never as markup.

import {
  hubDeleteRun, hubJoin, hubLeaderboard, hubModHideRun, hubOpen, hubProfile, hubRename, hubRequestName, hubRuns, hubSetSharing,
  type BoardRow, type HubRun, type Profile, type RunsQuery,
} from '../hub/api'
import { backupKey, copyId, deleteAccount, refreshHubStatus, restoreKey, startOver } from '../hub/account'
import { badgeTag } from '../hub/badge-tag'
import { boardGroupText, trackName } from '../hub/board-group'
import { button, fill, h } from '../hub/dom'
import { hubErrorText, nameErrorText, parseHubError, type HubError } from '../hub/errors'
import { customNameGate, isRandomName, joinedConfirmed } from '../hub/gate'
import { t } from '../i18n'
import { state } from '../state'
import type { HubStatus } from '../types'
import { views, type Page } from '../views'
import { chatClick, drawChat, initChat, syncChat } from './hub-chat'
import './hub.css'

type Sharing = HubStatus['sharing']

export const hubUi = {
  /** What the last call that failed said; cleared by the next success. */
  error: undefined as HubError | undefined,
  /** The result of the last action the player took (a rename, a post). */
  message: '',
  /** The sub-tab whose data was asked for. */
  loaded: '',
  /** Frame rate first, as the Sort by dropdown shows. */
  query: { sort: 'fps' } as RunsQuery,
  runs: undefined as HubRun[] | undefined,
  more: false,
  profile: undefined as Profile | undefined,
  groups: [] as { boardGroup: string; runs: number }[],
  group: '',
  fastest: [] as BoardRow[],
  playtime: [] as BoardRow[],
  mostRuns: [] as BoardRow[],
  mine: undefined as Profile | undefined,
  /** What the last custom-name request said when it failed. */
  nameNote: '',
  busy: false,
  /** The page has signed in this visit, so a sub-tab may ask for its data. */
  ready: false,
}

function redrawHub(): void {
  const root = document.getElementById('hub-root')
  if (root && state.tab === 'Hub') drawHub(root)
}

export { refreshHubStatus }

function failWith(error: unknown): void {
  hubUi.error = parseHubError(error)
}

/** Opening the Hub page: sign in (and send what is due), then ask for the sub-tab's data. */
export async function enterHub(): Promise<void> {
  hubUi.error = undefined
  hubUi.message = ''
  hubUi.loaded = ''
  hubUi.ready = false
  if (!joinedConfirmed(state.hub)) return
  hubUi.busy = true
  try {
    state.hub = await hubOpen()
  } catch (error) {
    // A busy or unreachable hub is not asked again until the player presses Try again.
    failWith(error)
    hubUi.busy = false
    redrawHub()
    return
  }
  hubUi.busy = false
  hubUi.ready = true
  redrawHub()
  await loadSub()
}

export async function joinHub(): Promise<void> {
  hubUi.busy = true
  hubUi.error = undefined
  redrawHub()
  try {
    state.hub = await hubJoin()
  } catch (error) {
    failWith(error)
    // Rust may have kept the key (an offline join): show what it says, not a guess.
    await refreshHubStatus()
  }
  hubUi.busy = false
  hubUi.loaded = ''
  if (state.hub.joined === 'yes' && !hubUi.error) {
    state.subTab = 'Chat'
    hubUi.ready = true
  }
  views?.renderPane()
  await loadSub()
}

export async function renameHub(): Promise<void> {
  try {
    state.hub = await hubRename()
    hubUi.message = t('Your new name is {0}.', state.hub.name ?? '')
  } catch (error) {
    hubUi.message = hubErrorText(parseHubError(error))
  }
  redrawHub()
}

/** Sends the typed name as a custom-name request; the answer shows in the Me tab. */
export async function requestCustomName(): Promise<void> {
  const name = fieldValue('hub-name-request')
  if (!name) return
  try {
    const { nameRequest } = await hubRequestName(name)
    hubUi.mine = { ...(hubUi.mine ?? { name: state.hub.name ?? '' }), nameRequest }
    hubUi.nameNote = ''
  } catch (error) {
    hubUi.nameNote = nameErrorText(parseHubError(error))
  }
  redrawHub()
}

/** Asks for what the current sub-tab shows, once per visit. */
export async function loadSub(): Promise<void> {
  const sub = state.subTab
  if (hubUi.loaded === sub || state.tab !== 'Hub') return
  if (state.hub.joined === 'unreadable') return
  hubUi.loaded = sub
  try {
    if (sub === 'Results') {
      const list = await hubRuns({ ...hubUi.query, page: 1 })
      hubUi.runs = list.runs
      hubUi.more = list.more
    } else if (sub === 'Leaderboards') {
      hubUi.groups = ((await hubLeaderboard('groups')).groups as typeof hubUi.groups | undefined) ?? []
      hubUi.group ||= hubUi.groups[0]?.boardGroup ?? ''
      hubUi.playtime = ((await hubLeaderboard('playtime')).rows as BoardRow[] | undefined) ?? []
      hubUi.mostRuns = ((await hubLeaderboard('runs')).rows as BoardRow[] | undefined) ?? []
      hubUi.fastest = hubUi.group ? ((await hubLeaderboard('fastest', hubUi.group)).rows as BoardRow[] | undefined) ?? [] : []
    } else if (sub === 'Me' && state.hub.joined === 'yes' && state.hub.name) {
      try {
        hubUi.mine = await hubProfile(state.hub.name)
      } catch (error) {
        // A moderator may have renamed this player since the Hub opened (an approved custom name):
        // sign in again, which gives the hub's current name, and ask once more.
        const failed = parseHubError(error)
        if (failed.kind !== 'refused' || failed.status !== 404) throw error
        state.hub = await hubOpen()
        hubUi.mine = await hubProfile(state.hub.name ?? '')
      }
    }
    hubUi.error = undefined
  } catch (error) {
    failWith(error)
  }
  redrawHub()
}

// ---- drawing ----

function hubNotice(error: HubError): HTMLElement {
  return h('div', { class: 'notice error hub-notice', attrs: { role: 'alert' } },
    h('div', { class: 'notice-body' }, h('span', {}, hubErrorText(error)), error.kind === 'busy' || error.kind === 'offline'
      ? button(t('Try again'), { hub: 'retry' }) : null))
}

function joinScreen(): HTMLElement {
  const kept = state.hub.joined === 'yes' && state.hub.joinUnconfirmed
  return h('section', { class: 'card hub-join' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('Join the hub'))),
    h('p', {}, t('The hub is a place for LarpRTX players to post benchmark results, compare them and chat.')),
    h('ul', { class: 'hub-rules' },
      h('li', {}, t('Your name is picked for you, and it is always shown on the runs you post and on the leaderboards.')),
      h('li', {}, t('Be kind in chat. Moderators can delete messages, mute and ban.')),
      h('li', {}, t('Your hardware and playtime are shared only if you turn them on.'))),
    h('p', {}, t('What is stored: a random name, a public key, and only what you choose to share.')),
    h('p', { class: 'setting-desc' }, t('The hub is never linked to performance reports.')),
    kept ? h('p', { class: 'setting-desc' }, t('This PC already has a key that the hub has not confirmed yet. Joining again is safe.')) : null,
    h('div', { class: 'hub-actions' },
      button(t('Join the hub'), { hub: 'join' }, { class: 'btn primary', disabled: hubUi.busy }),
      button(t('Restore a hub key'), { hub: 'restore' }, { class: 'btn ghost' })))
}

/** The key signs in but the hub has no account for it (deleted on another PC, or the hub was reset). */
function goneScreen(): HTMLElement {
  return h('section', { class: 'card hub-join' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('Your hub account is gone'))),
    h('p', {}, t('The hub no longer has an account for this key. It may have been deleted on another PC, or the hub was reset.')),
    h('p', { class: 'setting-desc' }, t('Joining again gives this key a new name.')),
    h('div', { class: 'hub-actions' },
      button(t('Join again with the same key'), { hub: 'join' }, { class: 'btn primary', disabled: hubUi.busy }),
      h('button', { type: 'button', class: 'btn ghost', data: { hubAccount: 'delete' } }, t('Delete my hub account'))))
}

function unreadableScreen(): HTMLElement {
  return h('section', { class: 'card hub-join' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('Your hub key can not be read'))),
    h('p', {}, t("The hub key on this PC can't be read. Restore it from a backup.")),
    h('p', { class: 'setting-desc' }, t('This can happen after copying the launcher data to another PC or Windows user. Nothing was deleted.')),
    h('div', { class: 'hub-actions' },
      button(t('Restore a hub key'), { hub: 'restore' }, { class: 'btn primary' }),
      button(t('Start over'), { hub: 'start-over' }, { class: 'btn ghost' })))
}

function labelled(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'hub-field' }, h('span', { class: 'hub-label' }, label), control)
}

function textField(id: string, value: string, label: string): HTMLInputElement {
  const node = h('input', { type: 'text', id, class: 'hub-input', attrs: { 'aria-label': label } }) as HTMLInputElement
  node.value = value
  return node
}

function selectField(id: string, options: [string, string][], value: string): HTMLSelectElement {
  const node = h('select', { id, class: 'select-native' }, ...options.map(([v, label]) => h('option', { attrs: { value: v } }, label))) as HTMLSelectElement
  node.value = value
  return node
}

const fps = (value: number): string => (Number.isFinite(value) ? value.toFixed(1) : '—')

/** Posted runs. Names, GPU names and board groups are other players' text. */
export function drawRunRows(host: HTMLElement, runs: HubRun[]): void {
  if (!runs.length) {
    host.replaceChildren(h('p', { class: 'setting-desc' }, t('No runs match.')))
    return
  }
  host.replaceChildren(h('table', { class: 'bench-table hub-table' },
    h('thead', {}, h('tr', {}, ...[t('Name'), t('Graphics card'), t('Board group'), 'FPS', t('Date'), ''].map(label => h('th', {}, label)))),
    h('tbody', {}, ...runs.map(run => h('tr', {},
      h('td', {}, run.profileLinked
        ? h('button', { type: 'button', class: 'hub-link', data: { hub: 'profile', name: run.name } }, run.name)
        : h('span', {}, run.name),
        badgeTag(run.badge)),
      h('td', {}, run.gpu ?? '—'),
      h('td', {}, boardGroupText(run.boardGroup)),
      h('td', {}, fps(run.fpsMean),
        run.capped ? h('span', { class: 'hub-tag' }, t('capped')) : null,
        run.unusual ? h('span', { class: 'hub-tag warn' }, t('unusual')) : null),
      h('td', {}, run.day),
      h('td', {}, state.hub.moderator ? button(t('Hide'), { hub: 'hide-run', id: String(run.id) }, { class: 'btn sm ghost' }) : null))))))
}

// "Show my hardware": GPU, VRAM, CPU, RAM and Windows build. Anything else in the answer is not shown.
const HARDWARE: [string, string][] = [['gpu', 'Graphics card'], ['cpu', 'Processor'], ['vramMb', 'Video memory (MB)'], ['ramGb', 'Memory (GB)'], ['os', 'Windows']]

function profileCard(profile: Profile): HTMLElement {
  const hardware = profile.hardware ?? {}
  return h('section', { class: 'card hub-profile' },
    h('div', { class: 'card-head' },
      h('h2', { class: 'card-title' }, profile.name, badgeTag(profile.badge)),
      button(t('Close'), { hub: 'close-profile' }, { class: 'btn sm ghost' })),
    profile.moderator ? h('p', { class: 'hub-tag' }, t('Moderator')) : null,
    profile.joinedMonth ? h('p', {}, t('Joined {0}', profile.joinedMonth)) : null,
    h('p', {}, t('Runs posted: {0}', profile.runsPosted ?? 0)),
    profile.playtimeHours !== undefined ? h('p', {}, t('Playtime: {0} h', profile.playtimeHours)) : null,
    h('dl', { class: 'bench-facts' }, ...HARDWARE.filter(([key]) => hardware[key] !== undefined).flatMap(([key, label]) => [
      h('dt', {}, t(label)), h('dd', {}, String(hardware[key])),
    ])),
    profile.runs?.length ? h('table', { class: 'bench-table hub-table' },
      h('tbody', {}, ...profile.runs.map(run => h('tr', {},
        h('td', {}, boardGroupText(run.boardGroup)), h('td', {}, run.gpu ?? '—'), h('td', {}, fps(run.fpsMean)), h('td', {}, run.day))))) : null)
}

function drawResults(host: HTMLElement): void {
  const q = hubUi.query
  const list = h('div', { class: 'hub-results', id: 'hub-results' })
  if (hubUi.runs) drawRunRows(list, hubUi.runs)
  else list.replaceChildren(h('p', { class: 'setting-desc' }, t('Loading…')))
  fill(host,
    h('section', { class: 'card hub-filters' },
      labelled(t('Track'), selectField('hub-f-track', [['', t('Any')], ...['virage-reference', 'atlantic', 'atlantic-day-night'].map((v): [string, string] => [v, trackName(v)])], q.track ?? '')),
      // Each VIrage update starts new board groups; the old ones stay browsable under their version.
      labelled(t('VIrage version'), textField('hub-f-virage', q.virage ?? '', t('VIrage version'))),
      labelled(t('Graphics vendor'), selectField('hub-f-vendor', [['', t('Any')], ['nvidia', 'NVIDIA'], ['amd', 'AMD'], ['intel', 'Intel'], ['other', t('Other')]], q.vendor ?? '')),
      labelled(t('Graphics card'), textField('hub-f-gpu', q.gpu ?? '', t('Graphics card'))),
      labelled(t('Launcher version'), textField('hub-f-launcher', q.launcher ?? '', t('Launcher version'))),
      labelled(t('Resolution'), textField('hub-f-resolution', q.resolution ?? '', t('Resolution'))),
      labelled(t('Sort by'), selectField('hub-f-sort', [['fps', t('Frame rate')], ['new', t('Newest')]], q.sort ?? 'fps')),
      button(t('Show'), { hub: 'search' }, { class: 'btn sm primary' })),
    hubUi.profile ? profileCard(hubUi.profile) : null,
    list,
    hubUi.more ? button(t('Show more'), { hub: 'more' }) : null)
}

function boardCard(title: string, rows: BoardRow[], value: (row: BoardRow) => string): HTMLElement {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, title)),
    rows.length
      ? h('ol', { class: 'hub-board' }, ...rows.map(row => h('li', {}, h('span', { class: 'hub-msg-name' }, row.name, badgeTag(row.badge)), h('span', {}, value(row)))))
      : h('p', { class: 'setting-desc' }, t('Nothing here yet.')))
}

function drawBoards(host: HTMLElement): void {
  const picker = selectField('hub-group', hubUi.groups.map((g): [string, string] => [g.boardGroup, boardGroupText(g.boardGroup)]), hubUi.group)
  host.replaceChildren(
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('Fastest')),
        hubUi.groups.length ? labelled(t('Board group'), picker) : null),
      hubUi.fastest.length
        ? h('ol', { class: 'hub-board' }, ...hubUi.fastest.map(row => h('li', {},
          h('span', { class: 'hub-msg-name' }, row.name, badgeTag(row.badge)), h('span', {}, row.gpu ?? '—'), h('span', {}, fps(row.fpsMean ?? NaN)))))
        : h('p', { class: 'setting-desc' }, t('Nothing here yet.'))),
    boardCard(t('Playtime, for fun'), hubUi.playtime, row => t('{0} h', row.playtimeHours ?? 0)),
    boardCard(t('Most runs posted'), hubUi.mostRuns, row => String(row.runsPosted ?? 0)))
}

function shareSwitch(key: keyof Sharing, label: string): HTMLElement {
  const box = h('input', { type: 'checkbox', attrs: { role: 'switch', 'aria-label': label }, data: { hubShare: key } }) as HTMLInputElement
  box.checked = state.hub.sharing[key]
  return h('label', { class: 'hub-share' },
    h('span', { class: 'switch' }, box, h('span', { class: 'switch-track', attrs: { 'aria-hidden': 'true' } })),
    h('span', {}, label))
}

function customNameCard(): HTMLElement {
  const hours = hubUi.mine?.playtimeHours
  const gate = customNameGate(hours)
  const asked = hubUi.mine?.nameRequest
  const off = gate !== 'ok'
  const field = h('input', { type: 'text', id: 'hub-name-request', class: 'hub-input', disabled: off, attrs: { maxlength: '20', autocomplete: 'off', 'aria-label': t('Name you want') } })
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('Custom name'))),
    h('p', { class: 'setting-desc' }, t('Players with 25 hours or more of shared playtime can ask for a name of their own. A moderator checks it first.')),
    gate === 'unshared' ? h('p', { class: 'setting-desc' }, t('Share your playtime on your profile; you need 25 hours.')) : null,
    gate === 'short' ? h('p', { class: 'setting-desc' }, t('You have {0} hours; you need 25.', String(Math.floor(hours ?? 0)))) : null,
    asked?.status === 'open' ? h('p', { attrs: { role: 'status' } }, t('Requested: {0}, waiting for a moderator.', asked.name)) : null,
    asked?.status === 'declined' ? h('p', { attrs: { role: 'status' } }, t('Your request for {0} was declined.', asked.name)) : null,
    hubUi.nameNote ? h('p', { class: 'hub-error', attrs: { role: 'alert' } }, hubUi.nameNote) : null,
    h('div', { class: 'hub-actions' }, field, button(t('Ask for this name'), { hub: 'request-name' }, { disabled: off })))
}

function drawMe(host: HTMLElement): void {
  const runs = hubUi.mine?.runs
  const name = state.hub.name ?? ''
  host.replaceChildren(
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, name, badgeTag(hubUi.mine?.badge))),
      hubUi.message ? h('p', { attrs: { role: 'status' } }, hubUi.message) : null,
      // A re-roll would throw a moderator-given name away, and the hub refuses it.
      isRandomName(name)
        ? h('div', { class: 'hub-actions' }, button(t('New name'), { hub: 'rename' }))
        : h('p', { class: 'setting-desc' }, t("Your name was given by a moderator, so it can't be re-rolled."))),
    customNameCard(),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('What you share'))),
      h('p', { class: 'setting-desc' }, t('Your name is always shown on the runs you post. These are off until you turn them on.')),
      state.hub.sharingPending
        ? h('p', { class: 'setting-desc', attrs: { role: 'status' } }, t('Your latest sharing choices have not reached the hub yet. They are sent the next time you open the Hub.'))
        : null,
      shareSwitch('hardware', t('Share my PC hardware on my profile')),
      shareSwitch('playtime', t('Share my total playtime')),
      shareSwitch('runs', t('Show my runs on my profile'))),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, t('My runs'))),
      runs?.length
        ? h('table', { class: 'bench-table hub-table' }, h('tbody', {}, ...runs.map(run => h('tr', {},
          h('td', {}, boardGroupText(run.boardGroup)), h('td', {}, run.gpu ?? '—'), h('td', {}, fps(run.fpsMean)), h('td', {}, run.day),
          h('td', {}, button(t('Delete'), { hub: 'delete-run', id: String(run.id) }, { class: 'btn sm ghost' }))))))
        : h('p', { class: 'setting-desc' }, t('No runs posted yet.'))))
}

export function drawHub(root: HTMLElement): void {
  const joined = state.hub.joined
  const unconfirmed = joined === 'yes' && state.hub.joinUnconfirmed
  if (joined === 'unreadable') {
    root.replaceChildren(unreadableScreen())
    return
  }
  if (joined === 'no' || unconfirmed) {
    fill(root, hubUi.error ? hubNotice(hubUi.error) : null, joinScreen())
    return
  }
  if (hubUi.error?.kind === 'gone') {
    root.replaceChildren(goneScreen())
    return
  }
  const body = h('div', { class: 'hub-body' })
  if (state.subTab === 'Results') drawResults(body)
  else if (state.subTab === 'Leaderboards') drawBoards(body)
  else if (state.subTab === 'Me') drawMe(body)
  else drawChat(body)
  fill(root,
    hubUi.error ? hubNotice(hubUi.error) : null,
    // Results shows the profile next to its list; Chat shows one a moderator opened from a name request on top.
    state.subTab === 'Chat' && hubUi.profile ? profileCard(hubUi.profile) : null,
    state.hub.banned ? h('p', { class: 'hub-error', attrs: { role: 'alert' } }, t('Your account is banned.')) : null,
    body)
}

// ---- actions ----

function fieldValue(id: string): string {
  return (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? ''
}

export async function searchRuns(more = false): Promise<void> {
  const query: RunsQuery = more ? hubUi.query : {
    track: fieldValue('hub-f-track') || undefined,
    virage: fieldValue('hub-f-virage') || undefined,
    vendor: fieldValue('hub-f-vendor') || undefined,
    gpu: fieldValue('hub-f-gpu') || undefined,
    launcher: fieldValue('hub-f-launcher') || undefined,
    resolution: fieldValue('hub-f-resolution') || undefined,
    sort: fieldValue('hub-f-sort') === 'new' ? 'new' : 'fps',
  }
  const page = more ? (query.page ?? 1) + 1 : 1
  try {
    const list = await hubRuns({ ...query, page })
    hubUi.query = { ...query, page }
    hubUi.runs = more ? [...(hubUi.runs ?? []), ...list.runs] : list.runs
    hubUi.more = list.more
    hubUi.error = undefined
  } catch (error) {
    failWith(error)
  }
  redrawHub()
}

async function showProfile(name: string): Promise<void> {
  try {
    hubUi.profile = await hubProfile(name)
    hubUi.error = undefined
  } catch (error) {
    failWith(error)
  }
  redrawHub()
}

export async function shareChanged(key: keyof Sharing, on: boolean): Promise<void> {
  const next: Sharing = { ...state.hub.sharing, [key]: on }
  try {
    state.hub = await hubSetSharing(next.hardware, next.playtime, next.runs)
    hubUi.mine = undefined
    hubUi.loaded = ''
  } catch (error) {
    hubUi.message = hubErrorText(parseHubError(error))
  }
  redrawHub()
  await loadSub()
}

async function runHubAction(action: string, data: DOMStringMap): Promise<void> {
  try {
    switch (action) {
      case 'join': await joinHub(); break
      case 'restore':
        await restoreKey()
        if (state.hub.joined === 'yes') {
          state.subTab = 'Chat'
          await enterHub()
          views?.renderPane()
        }
        break
      case 'start-over': await startOver(); break
      case 'retry': await enterHub(); break
      case 'search': await searchRuns(); break
      case 'more': await searchRuns(true); break
      case 'profile': if (data.name) await showProfile(data.name); break
      case 'close-profile': hubUi.profile = undefined; redrawHub(); break
      case 'rename': await renameHub(); break
      case 'request-name': await requestCustomName(); break
      case 'delete-run':
        if (data.id) {
          await hubDeleteRun(Number(data.id))
          hubUi.loaded = ''
          await loadSub()
        }
        break
      case 'hide-run':
        if (data.id) {
          await hubModHideRun(Number(data.id), true)
          hubUi.runs = hubUi.runs?.filter(r => String(r.id) !== data.id)
          redrawHub()
        }
        break
    }
  } catch (error) {
    failWith(error)
    redrawHub()
  }
}

/** The Settings → Hub account row and the Hub page share one click handler. */
export function initHub(): void {
  initChat()
  document.addEventListener('click', event => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-hub], [data-hub-chat], [data-hub-account]')
    if (!target) return
    if (target.dataset.hubChat) void chatClick(target)
    else if (target.dataset.hub) void runHubAction(target.dataset.hub, target.dataset)
    else if (target.dataset.hubAccount) void accountAction(target.dataset.hubAccount)
  })
  document.addEventListener('change', event => {
    const target = event.target as HTMLInputElement | null
    if (target?.dataset?.hubShare) void shareChanged(target.dataset.hubShare as keyof Sharing, target.checked)
    else if (target?.id === 'hub-group') {
      hubUi.group = target.value
      hubUi.loaded = ''
      void loadSub()
    }
  })
}

async function accountAction(action: string): Promise<void> {
  if (action === 'backup') await backupKey()
  else if (action === 'restore') await restoreKey()
  else if (action === 'copy') await copyId()
  else if (action === 'delete') {
    await deleteAccount()
    // A gone account deleted from its own screen: the join screen follows, without the old notice.
    if (state.hub.joined !== 'yes' && hubUi.error?.kind === 'gone') {
      hubUi.error = undefined
      redrawHub()
    }
  }
}

export const hubPage: Page = {
  render: () => '<div class="hub-page" id="hub-root"></div>',
  mounted() {
    const root = document.getElementById('hub-root')
    if (!root) return
    drawHub(root)
    void syncChat()
    // A sub-tab not asked for yet is asked for now, once.
    if (hubUi.ready && hubUi.loaded !== state.subTab && joinedConfirmed(state.hub)) void loadSub()
  },
}
