// Hardware fields as the launcher detects them. The same rules as the reports Worker's hardware shape,
// copied here because the hub shares no code with it. Task 3 uses this to check run hardware too.

const VENDORS = new Set(['nvidia', 'amd', 'intel', 'other'])

// Shown publicly, so no free text: a fixed character set, refused (never altered) when it does not fit.
const matching = pattern => value => (typeof value === 'string' && pattern.test(value) ? value : undefined)
const deviceName = matching(/^[A-Za-z0-9 .,+()/@_-]{1,64}$/)
const driverText = matching(/^[A-Za-z0-9 .()_-]{1,32}$/)

// A GPU name must name its vendor. 'other' has no word list.
const VENDOR_WORDS = {
  nvidia: /NVIDIA|GeForce|RTX|GTX|Quadro|TITAN/i,
  amd: /AMD|Radeon/i,
  intel: /Intel|Arc|UHD|Iris/i,
}

const number = (low, high) => value =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high ? value : undefined
const whole = (low, high) => value => (Number.isInteger(value) ? number(low, high)(value) : undefined)

// [checker, required]
const SHAPE = {
  gpu: [deviceName, false],
  gpuVendor: [value => (VENDORS.has(value) ? value : undefined), true],
  vramMb: [whole(0, 262144), false],
  driver: [driverText, false],
  cpu: [deviceName, false],
  logicalCores: [whole(1, 1024), true],
  ramGb: [whole(1, 4096), false],
  os: [matching(/^(Windows 1[01] \d{4,6}|Linux)$/), false],
}

// "Show my hardware" on a profile is GPU, VRAM, CPU, RAM and Windows build (the vendor is how the GPU name is checked).
// Driver and cores are only ever part of a posted run.
const PROFILE_SHAPE = Object.fromEntries(Object.entries(SHAPE).filter(([key]) => key !== 'driver' && key !== 'logicalCores'))
export const PROFILE_FIELDS = Object.keys(PROFILE_SHAPE)

// Returns {clean} with only the known, checked fields, or {reason}. path prefixes the reason, e.g. 'hardware.'.
// With { profile: true } only the profile's fields are accepted.
export function checkHardware(value, path = 'hardware.', { profile = false } = {}) {
  const shape = profile ? PROFILE_SHAPE : SHAPE
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { reason: path.replace(/\.$/, '') + ' is not an object' }
  for (const key of Object.keys(value)) if (!Object.hasOwn(shape, key)) return { reason: 'unknown key ' + path + key }
  const clean = {}
  for (const [key, [checker, required]] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) {
      if (required) return { reason: 'missing ' + path + key }
      continue
    }
    const checked = checker(value[key])
    if (checked === undefined) return { reason: 'bad ' + path + key }
    clean[key] = checked
  }
  const words = VENDOR_WORDS[clean.gpuVendor]
  if (clean.gpu !== undefined && words && !words.test(clean.gpu)) return { reason: 'bad ' + path + 'gpu' }
  return { clean }
}
