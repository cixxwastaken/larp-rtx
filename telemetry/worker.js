// LarpRTX performance reports: accepts one checked report per request and
// stores it in D1 with the date only. The sender's address is used in
// memory to limit how often it can send, and is never written or logged.
//
// SPDX-License-Identifier: GPL-3.0-or-later

const MAX_BODY = 8192
const PER_ADDRESS_HOUR = 10
const PER_INSTALL_DAY = 5
const HOUR_MS = 60 * 60 * 1000

const PLAIN = /^[a-z0-9][a-z0-9._x-]{0,23}$/
const VENDORS = new Set(['nvidia', 'amd', 'intel', 'other'])

// Each key's checker returns the clean value, or undefined to refuse.
const text = value => {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[^\x20-\x7e]/g, '').slice(0, 96).trim()
  return clean || undefined
}
const plain = value => (typeof value === 'string' && PLAIN.test(value) ? value : undefined)
const flag = value => (typeof value === 'boolean' ? value : undefined)
const number = (low, high) => value =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high ? value : undefined
const whole = (low, high) => value => (Number.isInteger(value) ? number(low, high)(value) : undefined)
const matching = pattern => value => (typeof value === 'string' && pattern.test(value) ? value : undefined)

const frameMs = number(0, 60000)
const fps = number(0, 2000)

// [checker, required]
const SHAPE = {
  schema: [value => (value === 1 ? 1 : undefined), true],
  installId: [matching(/^[0-9a-f]{32}$/), true],
  launcher: [matching(/^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/), true],
  build: [matching(/^[A-Za-z0-9._-]{1,64}$/), false],
  hardware: [{
    gpu: [text, false],
    gpuVendor: [value => (VENDORS.has(value) ? value : undefined), true],
    vramMb: [whole(0, 262144), false],
    driver: [text, false],
    cpu: [text, false],
    logicalCores: [whole(1, 1024), true],
    ramGb: [whole(1, 4096), false],
    os: [matching(/^(Windows 1[01] \d{4,6}|Linux)$/), false],
  }, true],
  settings: [{
    display: [plain, false],
    console: [plain, false],
    resolution: [plain, false],
    upscaler: [plain, false],
    upscalerMode: [plain, false],
    rt: [plain, false],
    rayReconstruction: [plain, false],
    frameRate: [plain, false],
    frameGeneration: [plain, false],
    vsync: [flag, true],
    asyncCompute: [flag, true],
  }, true],
  session: [{
    minutes: [number(5, 1440), true],
    fpsAvg: [fps, true],
    low1pctEst: [fps, true],
    frameMsMedian: [frameMs, true],
    frameMsP95: [frameMs, true],
    frameMsP99: [frameMs, true],
    frameMsLongest: [frameMs, true],
    frameGenerationRan: [matching(/^(off|dlss|fsr|xess|unknown)$/), false],
    frameGenerationMultiplier: [whole(2, 4), false],
    backgroundMinutes: [number(0, 1440), false],
    vramPeakMb: [whole(0, 262144), false],
    cleanExit: [flag, true],
    mods: [flag, true],
  }, true],
}

function check(shape, value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { reason: path + ' is not an object' }
  for (const key of Object.keys(value)) if (!Object.hasOwn(shape, key)) return { reason: 'unknown key ' + path + key }
  const clean = {}
  for (const [key, [checker, required]] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) {
      if (required) return { reason: 'missing ' + path + key }
      continue
    }
    if (typeof checker === 'object') {
      const inner = check(checker, value[key], path + key + '.')
      if (inner.reason) return inner
      clean[key] = inner.clean
      continue
    }
    const checked = checker(value[key])
    if (checked === undefined) return { reason: 'bad ' + path + key }
    clean[key] = checked
  }
  return { clean }
}

// The report rebuilt from its checked fields only.
export function validate(report) {
  const { clean, reason } = check(SHAPE, report, '')
  return clean ? { ok: true, clean } : { ok: false, reason }
}

// Sends per address in the current hour, in this isolate's memory only.
const recent = new Map()

function overAddressLimit(address, now) {
  for (const [key, entry] of recent) if (now - entry.since >= HOUR_MS) recent.delete(key)
  const entry = recent.get(address) ?? { since: now, count: 0 }
  entry.count += 1
  recent.set(address, entry)
  return entry.count > PER_ADDRESS_HOUR
}

async function readCapped(request) {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

const reply = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method !== 'POST' || url.pathname !== '/v1/report') return reply(404, { ok: false })
    // Browsers always send Origin on a cross-site POST: no web page may send reports for its visitors.
    if (request.headers.has('origin')) return reply(403, { ok: false })
    const address = request.headers.get('cf-connecting-ip') ?? ''
    if (overAddressLimit(address, Date.now())) return reply(429, { ok: false })
    const body = await readCapped(request)
    if (body === null) return reply(413, { ok: false })
    let parsed
    try {
      parsed = JSON.parse(body)
    } catch {
      return reply(400, { ok: false })
    }
    const checked = validate(parsed)
    if (!checked.ok) return reply(400, { ok: false, reason: checked.reason })
    const report = checked.clean
    const day = new Date().toISOString().slice(0, 10)
    const stored = await env.DB
      .prepare('SELECT COUNT(*) AS n FROM reports WHERE install_id = ? AND day = ?')
      .bind(report.installId, day)
      .first()
    if ((stored?.n ?? 0) >= PER_INSTALL_DAY) return reply(429, { ok: false })
    await env.DB
      .prepare('INSERT INTO reports (day, install_id, launcher, gpu, cpu, report) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(day, report.installId, report.launcher, report.hardware.gpu ?? null, report.hardware.cpu ?? null, JSON.stringify(report))
      .run()
    return reply(200, { ok: true })
  },

  async scheduled(_event, env) {
    await env.DB.prepare("DELETE FROM reports WHERE day < date('now', '-180 days')").run()
  },
}
