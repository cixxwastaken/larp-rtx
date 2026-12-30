// The tag the hub sends next to a name. Only 'dev' is known; any other value shows nothing. Pure: the chat model uses it.

export type Badge = 'dev'

export const knownBadge = (value: unknown): Badge | undefined => (value === 'dev' ? 'dev' : undefined)
