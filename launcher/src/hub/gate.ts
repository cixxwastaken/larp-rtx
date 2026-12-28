// Pure rules for the hub. No imports, so the tests can call them directly.

export type ChatGate = {
  available: boolean
  joined: boolean
  tab: string
  subTab: string
  /** False while the window is hidden. */
  visible?: boolean
}

/** The chat socket exists only on Hub → Chat, joined, with the window showing. */
export function shouldConnectChat({ available, joined, tab, subTab, visible = true }: ChatGate): boolean {
  return available && joined && visible && tab === 'Hub' && subTab === 'Chat'
}

/** Joined, and the hub has confirmed the join: a kept key whose answer was never seen still shows Join. */
export function joinedConfirmed(hub: { joined: string; joinUnconfirmed: boolean }): boolean {
  return hub.joined === 'yes' && !hub.joinUnconfirmed
}

/** A build without a hub address has no Hub tab. */
export function showHubTab(available: boolean): boolean {
  return available
}

export type PostGate = { available: boolean; joined: boolean; banned: boolean; postable: boolean }

/** "Post to hub" shows only for a joined, unbanned player on a run that can be posted. */
export function canPost({ available, joined, banned, postable }: PostGate): boolean {
  return available && joined && !banned && postable
}

/** The shape every generated name has; any other name was given by a moderator. Same rule as the hub. */
export function isRandomName(name: string): boolean {
  return /^[A-Z][a-z]+[A-Z][a-z]+-\d{3}$/.test(name)
}

/** Hours needed before a player may ask for a custom name, counted from the playtime their profile shares. */
export const CUSTOM_NAME_HOURS = 25

export function customNameGate(hours: number | undefined): 'ok' | 'unshared' | 'short' {
  if (hours === undefined) return 'unshared'
  return hours >= CUSTOM_NAME_HOURS ? 'ok' : 'short'
}
