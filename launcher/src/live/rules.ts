// Rules for live messages: which messages in the posted file are good, whom
// they are for, and how their text becomes page markup. Pure: imports
// nothing from the launcher, so the posting checker uses the same rules.

export type Kind = 'banner' | 'toast' | 'popup' | 'news'
export type Tone = 'info' | 'warning'
export type TabTarget = 'Settings' | 'Saves' | 'Mods' | 'System' | 'News' | 'Hub'
export type Action =
  | { go: 'tab'; target: TabTarget }
  | { go: 'setting'; target: string }
  | { go: 'link'; target: string }
  | { go: 'updates' }

export interface Translation { title?: string; text?: string; button?: string; dismiss?: string; tag?: string; summary?: string }

export interface LiveMessage {
  id: string
  kind: Kind
  tone: Tone
  title: string
  text: string
  date?: string
  /** A news post's label, such as "Hub"; "Known issue" or "News" when unset. */
  tag?: string
  /** A news post's one-line summary, shown under its headline. */
  summary?: string
  button?: { label: string; action: Action }
  /** A popup's close button, such as "Maybe later"; "Close" when unset. */
  dismiss?: string
  when: Record<string, unknown>
  translations: Record<string, Translation>
}

export interface Localized { title: string; text: string; button?: string; dismiss?: string; tag?: string; summary?: string }

export interface LiveContext {
  launcherVersion: string
  /** YYYY-MM-DD, local time. */
  today: string
  preset: string | null
  vramGb: number | null
  gpuVendor: string | null
  frameGeneration: string | null
  mods: boolean | null
}

export interface PopupBusy {
  processActive: boolean
  runtimeBusy: boolean
  modsBusy: boolean
  updateInstalling: boolean
  firstRunPending: boolean
}

export const MAX_MESSAGES = 50
export const LIMITS = { id: 64, title: 120, shortText: 280, longText: 2000, label: 32, tag: 24, summary: 200 } as const
export const APPROVED_PREFIXES: readonly string[] = [
  'https://github.com/cixxwastaken/',
  'https://fluxer.gg/',
  'https://discord.gg/',
  'https://discord.com/invite/',
  'https://www.nvidia.com/',
]

const KINDS: readonly Kind[] = ['banner', 'toast', 'popup', 'news']
const TABS: readonly TabTarget[] = ['Settings', 'Saves', 'Mods', 'System', 'News', 'Hub']
const ID = /^[a-z0-9._-]{1,64}$/
const SETTING_KEY = /^[A-Za-z0-9_-]{1,64}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
/** Characters an opened address may hold: no commas or brackets, which Explorer's command line reads as separators. */
const URL_CHARS = /^[A-Za-z0-9\-._~:/?#@!$&'()*+;=%]+$/

type Plain = Record<string, unknown>
const isPlain = (value: unknown): value is Plain =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textLimit = (kind: Kind) => (kind === 'news' || kind === 'popup' ? LIMITS.longText : LIMITS.shortText)
const fits = (value: unknown, most: number, least = 0): value is string =>
  typeof value === 'string' && value.length <= most && value.trim().length >= least

/** True for an `https` address on an approved site, with no user name, password or port. */
export function approvedUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && parsed.port === ''
    && URL_CHARS.test(parsed.href) && APPROVED_PREFIXES.some(prefix => parsed.href.startsWith(prefix))
}

function parseButton(raw: unknown, linkNames: readonly string[]): { label: string; action: Action } | string {
  if (!isPlain(raw)) return 'button is not an object'
  if (!fits(raw.label, LIMITS.label, 1)) return `button label must be 1 to ${LIMITS.label} characters`
  const label = raw.label
  const target = raw.target
  switch (raw.go) {
    case 'tab':
      return TABS.includes(target as TabTarget)
        ? { label, action: { go: 'tab', target: target as TabTarget } }
        : `unknown tab ${JSON.stringify(target)}`
    case 'setting':
      return typeof target === 'string' && SETTING_KEY.test(target)
        ? { label, action: { go: 'setting', target } }
        : `bad setting ${JSON.stringify(target)}`
    case 'link':
      if (typeof target === 'string' && (linkNames.includes(target) || approvedUrl(target)))
        return { label, action: { go: 'link', target } }
      return `unapproved link ${JSON.stringify(target)}`
    case 'updates':
      return { label, action: { go: 'updates' } }
    default:
      return `unknown button action ${JSON.stringify(raw.go)}`
  }
}

function parseTranslations(raw: unknown, kind: Kind): Record<string, Translation> {
  const out: Record<string, Translation> = {}
  if (!isPlain(raw)) return out
  for (const [code, value] of Object.entries(raw)) {
    if (!isPlain(value)) continue
    const entry: Translation = {}
    if (fits(value.title, LIMITS.title, 1)) entry.title = value.title
    if (fits(value.text, textLimit(kind))) entry.text = value.text
    if (fits(value.button, LIMITS.label, 1)) entry.button = value.button
    if (kind === 'popup' && fits(value.dismiss, LIMITS.label, 1)) entry.dismiss = value.dismiss
    if (kind === 'news' && fits(value.tag, LIMITS.tag, 1)) entry.tag = value.tag
    if (kind === 'news' && fits(value.summary, LIMITS.summary, 1)) entry.summary = value.summary
    out[code] = entry
  }
  return out
}

/** The good messages of a posted file, and one line for each problem. */
export function parseFeed(feed: unknown, linkNames: readonly string[]): { messages: LiveMessage[]; errors: string[] } {
  const messages: LiveMessage[] = []
  const errors: string[] = []
  if (!isPlain(feed) || feed.version !== 1 || !Array.isArray(feed.messages)) {
    return { messages, errors: ['the file must be {"version": 1, "messages": [...]}'] }
  }
  if (feed.messages.length > MAX_MESSAGES) {
    errors.push(`only the first ${MAX_MESSAGES} messages are read (${feed.messages.length} in the file)`)
  }
  const seen = new Set<string>()
  feed.messages.slice(0, MAX_MESSAGES).forEach((raw: unknown, index: number) => {
    const where = `message ${index + 1}`
    if (!isPlain(raw)) return errors.push(`${where}: not an object`)
    const id = raw.id
    if (typeof id !== 'string' || !ID.test(id)) {
      return errors.push(`${where}: bad id ${JSON.stringify(id)} (1 to 64 of a-z 0-9 - _ .)`)
    }
    const named = `${where} (${id})`
    if (seen.has(id)) return errors.push(`${named}: the id is used twice`)
    seen.add(id)
    const kind = raw.kind as Kind
    if (!KINDS.includes(kind)) return errors.push(`${named}: unknown kind ${JSON.stringify(raw.kind)}`)
    const tone = raw.tone ?? 'info'
    if (tone !== 'info' && tone !== 'warning') return errors.push(`${named}: tone must be info or warning`)
    if (!fits(raw.title, LIMITS.title, 1)) return errors.push(`${named}: title must be 1 to ${LIMITS.title} characters`)
    const long = kind === 'news' || kind === 'popup'
    if (raw.text === undefined ? long : !fits(raw.text, textLimit(kind), long ? 1 : 0)) {
      return errors.push(`${named}: text must be ${long ? '1' : '0'} to ${textLimit(kind)} characters for a ${kind}`)
    }
    if (raw.date !== undefined && !(typeof raw.date === 'string' && DATE.test(raw.date))) {
      return errors.push(`${named}: date must be YYYY-MM-DD`)
    }
    if (raw.when !== undefined && !isPlain(raw.when)) return errors.push(`${named}: when must be an object`)
    const message: LiveMessage = {
      id,
      kind,
      tone,
      title: raw.title,
      text: typeof raw.text === 'string' ? raw.text : '',
      when: raw.when ?? {},
      translations: parseTranslations(raw.translations, kind),
    }
    if (typeof raw.date === 'string') message.date = raw.date
    for (const [field, limit] of [['tag', LIMITS.tag], ['summary', LIMITS.summary]] as const) {
      const value = raw[field]
      if (value === undefined) continue
      if (kind !== 'news') errors.push(`${named}: only a news post has a ${field}; it is left out`)
      else if (!fits(value, limit, 1)) errors.push(`${named}: ${field} must be 1 to ${limit} characters; it is left out`)
      else message[field] = value
    }
    if (raw.button !== undefined) {
      const button = parseButton(raw.button, linkNames)
      if (typeof button === 'string') errors.push(`${named}: ${button}; the button is left out`)
      else message.button = button
    }
    if (raw.dismiss !== undefined) {
      if (kind !== 'popup') errors.push(`${named}: only a popup has a close label; it is left out`)
      else if (!fits(raw.dismiss, LIMITS.label, 1)) {
        errors.push(`${named}: close label must be 1 to ${LIMITS.label} characters; "Close" is shown`)
      } else message.dismiss = raw.dismiss
    }
    messages.push(message)
  })
  return { messages, errors }
}

function versionParts(version: string): number[] | null {
  const match = /^(\d+(?:\.\d+)*)(?:-[0-9A-Za-z.-]+)?$/.exec(version.trim())
  return match ? match[1].split('.').map(Number) : null
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** `>=0.5.2`, `<0.6.0`, `0.5.2`, or two of them joined by a space. */
export function versionMatches(range: string, version: string): boolean {
  const have = versionParts(version)
  const clauses = range.trim().split(/\s+/).filter(Boolean)
  if (!have || clauses.length < 1 || clauses.length > 2) return false
  return clauses.every(clause => {
    const match = /^(>=|<=|>|<)?(\d+(?:\.\d+)*)$/.exec(clause)
    if (!match) return false
    const d = compareVersions(have, match[2].split('.').map(Number))
    switch (match[1]) {
      case '>=': return d >= 0
      case '<=': return d <= 0
      case '>': return d > 0
      case '<': return d < 0
      default: return d === 0
    }
  })
}

function realDate(value: unknown): boolean {
  if (typeof value !== 'string' || !DATE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

const VERSION_RANGE = /^(>=|<=|>|<)?\d+(\.\d+)*( (>=|<=|>|<)?\d+(\.\d+)*)?$/
const stringList = (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'string')

/** Mistakes in a message's conditions that would hide it from everyone (for the posting checker). */
export function whenProblems(when: Record<string, unknown>): string[] {
  const problems: string[] = []
  for (const [name, value] of Object.entries(when)) {
    switch (name) {
      case 'from':
      case 'until':
        if (!realDate(value)) problems.push(`${name} must be a real date as YYYY-MM-DD`)
        break
      case 'launcher':
        if (typeof value !== 'string' || !VERSION_RANGE.test(value.trim())) {
          problems.push('launcher must be a version range such as ">=0.5.2" or ">=0.5.2 <0.6.0"')
        }
        break
      case 'preset':
      case 'gpuVendor':
      case 'frameGeneration':
        if (!stringList(value)) problems.push(`${name} must be a list of words, such as ["series-x"]`)
        break
      case 'vramGbAtLeast':
      case 'vramGbBelow':
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) problems.push(`${name} must be a number of GB`)
        break
      case 'mods':
        if (typeof value !== 'boolean') problems.push('mods must be true or false')
        break
      default:
        problems.push(`unknown condition ${JSON.stringify(name)}: the message would show to no one`)
    }
  }
  if (realDate(when.from) && realDate(when.until) && (when.until as string) < (when.from as string)) {
    problems.push('until is before from: the message would show to no one')
  }
  return problems
}

const listHas = (list: unknown, value: string | null) =>
  Array.isArray(list) && value !== null && list.includes(value)

/** True when every condition holds; an unknown condition, or an unknown value on this PC, never holds. */
export function matches(message: LiveMessage, context: LiveContext): boolean {
  return Object.entries(message.when).every(([name, value]) => {
    switch (name) {
      case 'from': return typeof value === 'string' && DATE.test(value) && context.today >= value
      case 'until': return typeof value === 'string' && DATE.test(value) && context.today <= value
      case 'launcher': return typeof value === 'string' && versionMatches(value, context.launcherVersion)
      case 'preset': return listHas(value, context.preset)
      case 'gpuVendor': return listHas(value, context.gpuVendor)
      case 'frameGeneration': return listHas(value, context.frameGeneration)
      case 'vramGbAtLeast': return typeof value === 'number' && context.vramGb !== null && context.vramGb >= value
      case 'vramGbBelow': return typeof value === 'number' && context.vramGb !== null && context.vramGb < value
      case 'mods': return typeof value === 'boolean' && context.mods !== null && context.mods === value
      default: return false
    }
  })
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
}

function unescapeHtml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) =>
    ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name]!)
}

/**
 * Message text as markup: everything escaped first, then only `**bold**`,
 * line breaks and `[words](url)` links to approved sites are built (other
 * links become their words).
 */
export function formatText(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, words: string, url: string) =>
      approvedUrl(unescapeHtml(url)) ? `<a href="#" data-live-link="${url}">${words}</a>` : words)
    .replace(/\r?\n/g, '<br>')
}

/** The message in `language` where translated, English otherwise. */
export function localized(
  message: LiveMessage,
  language: string,
): Localized {
  const t = message.translations[language] ?? message.translations[language.split('-')[0]] ?? {}
  const out: Localized = {
    title: t.title ?? message.title,
    text: t.text ?? message.text,
  }
  if (message.button) out.button = t.button ?? message.button.label
  if (message.dismiss) out.dismiss = t.dismiss ?? message.dismiss
  if (message.tag) out.tag = t.tag ?? message.tag
  if (message.summary) out.summary = t.summary ?? message.summary
  return out
}

/**
 * A news post's text as an article: blank lines start a paragraph, a run of
 * lines that all start with "- " is a list, and each line is built as
 * `formatText` builds it (escaped; bold, line breaks and approved links).
 * A paragraph whose last lines are a list keeps its first lines as a paragraph.
 */
export function formatArticle(text: string): string {
  return text.trim().split(/(?:\r?\n)[ \t]*(?:\r?\n)+/).map(block => {
    const lines = block.split(/\r?\n/)
    const first = lines.findIndex(line => line.startsWith('- '))
    const listed = first >= 0 && lines.slice(first).every(line => line.startsWith('- '))
    const words = listed ? lines.slice(0, first) : lines
    const paragraph = words.length && words.join('').trim() ? `<p>${formatText(words.join('\n'))}</p>` : ''
    const list = listed ? `<ul>${lines.slice(first).map(line => `<li>${formatText(line.slice(2))}</li>`).join('')}</ul>` : ''
    return paragraph + list
  }).join('')
}

/** 'today' or 'yesterday' for a YYYY-MM-DD day seen on `today`, otherwise nothing. */
export function relativeDay(day: string, today: string): 'today' | 'yesterday' | undefined {
  if (!DATE.test(day) || !DATE.test(today)) return undefined
  if (day === today) return 'today'
  const [y, m, d] = today.split('-').map(Number)
  const before = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
  return day === before ? 'yesterday' : undefined
}

/** Newest first: by `date`, then `when.from`, then the day first seen; file order breaks ties. */
export function newestFirst(messages: LiveMessage[], firstSeen: Record<string, string>): LiveMessage[] {
  const day = (m: LiveMessage) => {
    const from = m.when.from
    return m.date ?? (typeof from === 'string' && DATE.test(from) ? from : undefined) ?? firstSeen[m.id] ?? ''
  }
  return messages
    .map((m, index) => ({ m, index, day: day(m) }))
    .sort((a, b) => (a.day === b.day ? a.index - b.index : a.day < b.day ? 1 : -1))
    .map(({ m }) => m)
}

/** News posts only, newest first (see `newestFirst`). */
export function newsOrder(messages: LiveMessage[], firstSeen: Record<string, string>): LiveMessage[] {
  return newestFirst(messages.filter(m => m.kind === 'news'), firstSeen)
}

/** Popups wait while the game runs, something installs or updates, or first run is open. */
export function canShowPopup(busy: PopupBusy): boolean {
  return !busy.processActive && !busy.runtimeBusy && !busy.modsBusy && !busy.updateInstalling && !busy.firstRunPending
}
