// The results board: posted VIrage runs. Numbers are self-reported, so the shape is checked strictly and nothing unknown is stored.
import { checkHardware } from './hardware.js'
import { readJson, signedIn, liveAccount } from './accounts.js'
import { reply, d1 } from './http.js'

const MAX_BODY = 8192
const PER_DAY = 20
const PAGE_SIZE = 50
const MAX_PAGE = 1000
const MAX_FILTER = 64
const UNUSUAL_FACTOR = 2

const TRACKS = new Set(['virage-reference', 'atlantic', 'atlantic-day-night'])
const PROFILES = new Set(['current', 'series-s', 'series-x'])
// The settings the launcher snapshots with each run (benchmark.rs SNAPSHOT). Values are short plain strings.
const SNAPSHOT_KEYS = new Set([
  'resolution', 'upscaler', 'upscaler_mode', 'texture_detail', 'frame_generation', 'frame_rate',
  'frame_pacing', 'reflex', 'frame_generator', 'ray_reconstruction', 'hdr',
])

// No '|' so a board group can always be split again; shown publicly, so a fixed character set.
const TEXT = /^[A-Za-z0-9 ._+()-]{1,32}$/
const SETTING_TEXT = /^[A-Za-z0-9 ._+()-]{0,32}$/
const RUN_ID = /^[A-Za-z0-9._-]{1,64}$/
const TRACK_HASH = /^[0-9a-f]{64}$/
const RESOLUTION = /^[1-9]\d{2,4}x[1-9]\d{2,4}$/

const text = value => (typeof value === 'string' && TEXT.test(value) ? value : undefined)
const pattern = regex => value => (typeof value === 'string' && regex.test(value) ? value : undefined)
const member = set => value => (typeof value === 'string' && set.has(value) ? value : undefined)
const inRange = (low, high) => value => (typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high ? value : undefined)

// [checker, required]
const SHAPE = {
  schema: [value => (value === 1 ? value : undefined), true],
  runId: [pattern(RUN_ID), true],
  track: [member(TRACKS), true],
  virage: [text, true],
  trackHash: [pattern(TRACK_HASH), true],
  profile: [member(PROFILES), true],
  resolution: [pattern(RESOLUTION), true],
  upscaler: [text, true],
  upscalerMode: [text, true],
  textureDetail: [text, true],
  rayReconstruction: [text, true],
  capped: [value => (typeof value === 'boolean' ? value : undefined), true],
  launcher: [text, true],
  build: [text, false],
}

const object = value => value && typeof value === 'object' && !Array.isArray(value)

function checkSettings(value) {
  if (!object(value)) return undefined
  const clean = {}
  for (const [key, setting] of Object.entries(value)) {
    if (!SNAPSHOT_KEYS.has(key) || typeof setting !== 'string' || !SETTING_TEXT.test(setting)) return undefined
    clean[key] = setting
  }
  return clean
}

function checkSummary(value) {
  if (!object(value)) return undefined
  const fields = { fpsMean: inRange(0.01, 100000), frametimeP95Ms: inRange(0, 100000), frametimeP99Ms: inRange(0, 100000) }
  if (Object.keys(value).some(key => !Object.hasOwn(fields, key))) return undefined
  const clean = {}
  for (const [key, checker] of Object.entries(fields)) {
    const checked = checker(value[key])
    if (checked === undefined) return undefined
    clean[key] = checked
  }
  return clean
}

// Returns {clean} (only known, checked fields) or {reason}.
export function checkRun(body) {
  if (!object(body)) return { reason: 'not an object' }
  for (const key of Object.keys(body)) if (!Object.hasOwn(SHAPE, key) && !['settings', 'summary', 'hardware'].includes(key)) return { reason: 'unknown key ' + key }
  const clean = {}
  for (const [key, [checker, required]] of Object.entries(SHAPE)) {
    if (!Object.hasOwn(body, key)) {
      if (required) return { reason: 'missing ' + key }
      continue
    }
    const checked = checker(body[key])
    if (checked === undefined) return { reason: 'bad ' + key }
    clean[key] = checked
  }
  clean.settings = checkSettings(body.settings)
  if (clean.settings === undefined) return { reason: 'bad settings' }
  clean.summary = checkSummary(body.summary)
  if (clean.summary === undefined) return { reason: 'bad summary' }
  const hardware = checkHardware(body.hardware)
  if (!hardware.clean) return { reason: hardware.reason }
  clean.hardware = hardware.clean
  return { clean }
}

// Runs are only ever ranked and compared inside one board group.
export const boardGroup = run =>
  [run.track, run.virage, run.profile, run.resolution, run.upscaler, run.upscalerMode, run.textureDetail, run.rayReconstruction].join('|')

const dayOf = ms => new Date(ms).toISOString().slice(0, 10)
const isClash = error => String(error?.cause?.message ?? error?.message ?? error).includes('UNIQUE constraint failed: runs.')

export async function postRun(request, env, now = Date.now()) {
  const key = await signedIn(request, env, now)
  if (!key) return reply(401, { ok: false })
  // Doubles as the live-account check: a deleted account's token finds no row.
  const account = await d1(() => env.DB.prepare('SELECT name, banned FROM accounts WHERE key = ?').bind(key).first())
  if (!account) return reply(401, { ok: false })
  if (account.banned === 1) return reply(403, { ok: false })
  const read = await readJson(request, MAX_BODY)
  if (!read.value) return reply(read.status, { ok: false })
  const checked = checkRun(read.value)
  if (!checked.clean) return reply(400, { ok: false, reason: checked.reason })
  const run = checked.clean

  let result
  try {
    // The daily limit is inside the statement so two quick posts cannot both pass it.
    result = await d1(() =>
      env.DB.prepare(
        'INSERT INTO runs (key, day, run_id, track, virage, track_hash, board_group, gpu, gpu_vendor, launcher, resolution, capped, fps_mean, body) ' +
        'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM runs WHERE key = ? AND day = ?) < ?')
        .bind(
          key, dayOf(now), run.runId, run.track, run.virage, run.trackHash, boardGroup(run), run.hardware.gpu ?? null, run.hardware.gpuVendor,
          run.launcher, run.resolution, run.capped ? 1 : 0, run.summary.fpsMean, JSON.stringify(run),
          key, dayOf(now), PER_DAY)
        .run())
  } catch (error) {
    if (isClash(error)) return reply(409, { ok: false, reason: 'posted' })
    throw error
  }
  if (result.meta.changes === 0) return reply(429, { ok: false })
  return reply(200, { id: result.meta.last_row_id })
}

export async function deleteRun(request, env, now = Date.now()) {
  const key = await signedIn(request, env, now)
  if (!key || !(await liveAccount(env, key))) return reply(401, { ok: false })
  const id = new URL(request.url).pathname.slice('/v1/runs/'.length)
  if (!/^\d{1,15}$/.test(id)) return reply(404, { ok: false })
  const result = await d1(() => env.DB.prepare('DELETE FROM runs WHERE id = ? AND key = ?').bind(Number(id), key).run())
  return result.meta.changes === 0 ? reply(404, { ok: false }) : reply(200, { ok: true })
}

// Both orders keep board groups in one block; uncapped runs rank above capped ones, which are never ranked.
const BROWSE_SELECT =
  'SELECT r.id, a.name, r.day, r.board_group, r.gpu, r.fps_mean, r.capped, a.show_runs, r.body FROM runs r JOIN accounts a ON a.key = r.key ' +
  'WHERE r.hidden = 0 AND a.banned = 0 AND (? IS NULL OR r.track = ?) AND (? IS NULL OR r.virage = ?) AND (? IS NULL OR r.gpu_vendor = ?) ' +
  'AND (? IS NULL OR r.gpu = ?) AND (? IS NULL OR r.launcher = ?) AND (? IS NULL OR r.resolution = ?) '
const BROWSE_BY_FPS = BROWSE_SELECT + 'ORDER BY r.board_group ASC, r.capped ASC, r.fps_mean DESC, r.id DESC LIMIT ? OFFSET ?'
const BROWSE_BY_NEW = BROWSE_SELECT + 'ORDER BY r.id DESC LIMIT ? OFFSET ?'
// Every counted run of the given board groups, for the median.
const MEDIAN_SOURCE = 'SELECT board_group, gpu, fps_mean FROM runs WHERE capped = 0 AND hidden = 0 AND board_group IN (SELECT value FROM json_each(?))'

const FILTERS = ['track', 'virage', 'vendor', 'gpu', 'launcher', 'resolution']

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export async function browseRuns(request, env, now = Date.now()) {
  const caller = await signedIn(request, env, now)
  if (!caller || !(await liveAccount(env, caller))) return reply(401, { ok: false })
  const query = new URL(request.url).searchParams
  const filters = []
  for (const name of FILTERS) {
    const value = query.get(name)
    if (value !== null && (value === '' || value.length > MAX_FILTER)) return reply(400, { ok: false })
    filters.push(value, value)
  }
  const sort = query.get('sort') ?? 'new'
  if (sort !== 'new' && sort !== 'fps') return reply(400, { ok: false })
  const pageText = query.get('page') ?? '1'
  const page = /^\d{1,4}$/.test(pageText) ? Number(pageText) : 0
  if (page < 1 || page > MAX_PAGE) return reply(400, { ok: false })

  // One extra row says whether another page exists.
  const listed = await d1(() =>
    env.DB.prepare(sort === 'fps' ? BROWSE_BY_FPS : BROWSE_BY_NEW).bind(...filters, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all())
  const rows = listed.results.slice(0, PAGE_SIZE)

  const groups = [...new Set(rows.filter(r => !r.capped).map(r => r.board_group))]
  const medians = new Map()
  if (groups.length > 0) {
    const counted = await d1(() => env.DB.prepare(MEDIAN_SOURCE).bind(JSON.stringify(groups)).all())
    const byGroupAndGpu = new Map()
    for (const r of counted.results) {
      const id = r.board_group + '\n' + (r.gpu ?? '')
      byGroupAndGpu.set(id, [...(byGroupAndGpu.get(id) ?? []), r.fps_mean])
    }
    for (const [id, values] of byGroupAndGpu) medians.set(id, median(values))
  }

  return reply(200, {
    runs: rows.map(r => {
      const capped = Boolean(r.capped)
      const typical = medians.get(r.board_group + '\n' + (r.gpu ?? ''))
      return {
        id: r.id,
        name: r.name,
        day: r.day,
        boardGroup: r.board_group,
        gpu: r.gpu,
        fpsMean: r.fps_mean,
        capped,
        unusual: !capped && typical !== undefined && r.fps_mean > UNUSUAL_FACTOR * typical,
        profileLinked: r.show_runs === 1,
        body: JSON.parse(r.body),
      }
    }),
    more: listed.results.length > PAGE_SIZE,
  })
}
