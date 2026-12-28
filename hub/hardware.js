// Hardware fields as the launcher detects them. The same rules as the reports Worker's hardware shape,
// copied here because the hub shares no code with it. Task 3 uses this to check run hardware too.

const VENDORS = new Set(['nvidia', 'amd', 'intel', 'other'])

const text = value => {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[^\x20-\x7e]/g, '').slice(0, 96).trim()
  return clean || undefined
}
const number = (low, high) => value =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high ? value : undefined
const whole = (low, high) => value => (Number.isInteger(value) ? number(low, high)(value) : undefined)
const matching = pattern => value => (typeof value === 'string' && pattern.test(value) ? value : undefined)

// [checker, required]
const SHAPE = {
  gpu: [text, false],
  gpuVendor: [value => (VENDORS.has(value) ? value : undefined), true],
  vramMb: [whole(0, 262144), false],
  driver: [text, false],
  cpu: [text, false],
  logicalCores: [whole(1, 1024), true],
  ramGb: [whole(1, 4096), false],
  os: [matching(/^(Windows 1[01] \d{4,6}|Linux)$/), false],
}

// Returns {clean} with only the known, checked fields, or {reason}. path prefixes the reason, e.g. 'hardware.'.
export function checkHardware(value, path = 'hardware.') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { reason: path.replace(/\.$/, '') + ' is not an object' }
  for (const key of Object.keys(value)) if (!Object.hasOwn(SHAPE, key)) return { reason: 'unknown key ' + path + key }
  const clean = {}
  for (const [key, [checker, required]] of Object.entries(SHAPE)) {
    if (!Object.hasOwn(value, key)) {
      if (required) return { reason: 'missing ' + path + key }
      continue
    }
    const checked = checker(value[key])
    if (checked === undefined) return { reason: 'bad ' + path + key }
    clean[key] = checked
  }
  return { clean }
}
