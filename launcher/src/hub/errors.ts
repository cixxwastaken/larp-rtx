// Every hub command fails with the JSON of the Rust `HubError`:
// {kind, status?, reason?, nextDay?}. Parse it and show text by kind. The raw
// string, and any English reason from the hub or Rust, is never shown.

import { t } from '../i18n'

export type HubErrorKind = 'busy' | 'offline' | 'notJoined' | 'unreadable' | 'gone' | 'unavailable' | 'refused' | 'local'

export type HubError = { kind: HubErrorKind; status?: number; reason?: string; nextDay?: string }

const KINDS: readonly string[] = ['busy', 'offline', 'notJoined', 'unreadable', 'gone', 'unavailable', 'refused', 'local']

export function parseHubError(raw: unknown): HubError {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return { kind: 'local' }
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'local' }
  const { kind, status, reason, nextDay } = value as Record<string, unknown>
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return { kind: 'local' }
  const error: HubError = { kind: kind as HubErrorKind }
  if (typeof status === 'number') error.status = status
  if (typeof reason === 'string') error.reason = reason
  if (typeof nextDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nextDay)) error.nextDay = nextDay
  return error
}

function refusedText({ status, reason, nextDay }: HubError): string {
  switch (status) {
    case 401: return t('You were signed out of the hub. Try again.')
    case 403: return t('The hub refused this: your account is banned or locked.')
    case 409:
      if (reason === 'posted') return t('This run is already posted.')
      if (reason === 'custom') return t("Your name was given by a moderator, so it can't be re-rolled.")
      return t('The hub already knows this.')
    case 429:
      if (nextDay) return t('You can rename again on {0}', nextDay)
      return t('Too many requests. Try again later.')
    case 400: return t('The hub did not accept this.')
    default: return t('The hub refused this request.')
  }
}

export function hubErrorText(error: HubError): string {
  switch (error.kind) {
    case 'busy': return t('The hub is busy right now. Try again after midnight UTC.')
    case 'offline': return t("Can't reach the hub. Check your connection and try again.")
    case 'notJoined': return t('You have not joined the hub.')
    case 'unreadable': return t("The hub key on this PC can't be read. Restore it from a backup.")
    case 'gone': return t('The hub no longer has an account for this key. It may have been deleted on another PC, or the hub was reset.')
    case 'unavailable': return t('The hub is not built into this launcher.')
    case 'refused': return refusedText(error)
    case 'local': return localText(error.reason)
  }
}

/** A custom-name request or a moderator's Set name: the hub's reasons first, then the usual text. */
export function nameErrorText(error: HubError): string {
  if (error.kind === 'refused') {
    switch (error.reason) {
      case 'bad': return t("A name has 3 to 20 letters, digits, _ or -, starts with a letter, and must not look like a generated name.")
      case 'reserved': return t('That name is reserved.')
      case 'taken': return t('That name is taken.')
      case 'changed': return t('The player changed this request since you looked. Open Name requests again.')
      case 'hours': return t('You need 25 hours of shared playtime to ask for a name.')
      case 'wait': if (error.nextDay) return t('You can ask again on {0}.', error.nextDay); break
    }
    if (error.status === 404) return t('No account has that hub ID.')
  }
  return hubErrorText(error)
}

/** Rust's known local failures come as codes; any other reason (English, maybe a path) is never shown. */
function localText(reason: string | undefined): string {
  switch (reason) {
    case 'notBackup': return t('That file is not a hub key backup.')
    case 'unpostable': return t("This run can't be posted. Only a finished, warmed-up run with its hardware saved can be posted.")
    default: return t('Something went wrong on this PC.')
  }
}

/** The room's `{type:'error', code}` frames. */
export function chatErrorText(code: string): string {
  switch (code) {
    case 'banned': return t('You are banned from chat.')
    case 'muted': return t('A moderator has muted you for now.')
    case 'locked': return t('Chat is closed to new accounts right now.')
    case 'new': return t('New accounts can chat 10 minutes after joining.')
    case 'empty': return t('Type a message first.')
    case 'too-long': return t('That message is too long. The limit is 300 characters.')
    case 'rate': return t('You are sending too fast. Wait a moment.')
    case 'slow': return t('Slow mode is on. Wait a little before sending again.')
    case 'gone': return t('That message is gone.')
    case 'bad': return t('The hub did not understand that.')
    case 'busy': return t('The hub is busy right now. Try again after midnight UTC.')
    case 'reports': return t('You have used all your reports for today.')
    default: return t('Chat could not do that.')
  }
}
