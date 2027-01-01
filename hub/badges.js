// Tags shown next to a name: only 'dev' for now. Rows in the badges table are added by hand in D1; nothing in the Worker writes them.
// Every place that sends a name joins badges and passes the value through withBadge, so an unknown value is never sent.
const KNOWN = new Set(['dev'])

export const knownBadge = value => (typeof value === 'string' && KNOWN.has(value) ? value : undefined)

// shown with badge: <value> added when the value is known; shown as it was otherwise.
export function withBadge(shown, value) {
  const badge = knownBadge(value)
  return badge ? { ...shown, badge } : shown
}
