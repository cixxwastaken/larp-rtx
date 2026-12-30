// The results board: posted VIrage runs. Numbers are self-reported, so the shape is checked strictly and nothing unknown is stored.
import { checkHardware } from './hardware.js'
import { readJson, signedIn, liveAccount } from './accounts.js'
import { reply, d1 } from './http.js'
import { cached, bumpBoards } from './cache.js'
import { withBadge } from './badges.js'

const MAX_BODY = 8192
const PER_DAY = 20
const PAGE_SIZE = 50
const MAX_PAGE = 1000
const MAX_FILTER = 64
const UNUSUAL_FACTOR = 2
const BROWSE_CACHE_SECONDS = 60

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
  if (clean.settings === undefined || !Object.hasOwn(clean.settings, 'frame_generation')) return { reason: 'bad settings' }
  clean.summary = checkSummary(body.summary)
  if (clean.summary === undefined) return { reason: 'bad summary' }
  const hardware = checkHardware(body.hardware)
  if (!hardware.clean) return { reason: hardware.reason }
  clean.hardware = hardware.clean
  return { clean }
}

// Runs are only ever ranked and compared inside one board group. Frame generation is part of it, so generated and native runs never mix.
export const boardGroup = run =>
  [run.track, run.virage, run.profile, run.resolution, run.upscaler, run.upscalerMode, run.textureDetail, run.rayReconstruction, run.settings.frame_generation].join('|')

// The run id is the launcher's own folder name for the run; only its hash is kept (as the dedup key), the body never carries it.
const sha256Hex = async value =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(b => b.toString(16).padStart(2, '0')).join('')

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
  const runKey = await sha256Hex(run.runId)
  const { runId: _dropped, ...stored } = run

  let result
  try {
    // The daily limit is inside the statement so two quick posts cannot both pass it.
    result = await d1(() =>
      env.DB.prepare(
        'INSERT INTO runs (key, day, run_id, track, virage, track_hash, board_group, gpu, gpu_vendor, launcher, resolution, capped, fps_mean, body) ' +
        'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM runs WHERE key = ? AND day = ?) < ?')
        .bind(
          key, dayOf(now), runKey, run.track, run.virage, run.trackHash, boardGroup(run), run.hardware.gpu ?? null, run.hardware.gpuVendor,
          run.launcher, run.resolution, run.capped ? 1 : 0, run.summary.fpsMean, JSON.stringify(stored),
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
  if (result.meta.changes === 0) return reply(404, { ok: false })
  await bumpBoards(env)
  return reply(200, { ok: true })
}

// Both orders keep board groups in one block; uncapped runs rank above capped ones, which are never ranked.
// Runs are walked in the page's own order (runs_fps, or the row id for newest), so LIMIT ends the walk early. Accounts are a
// LEFT JOIN with the ban test on the joined row: one key lookup per run, never a scan of accounts for a Bloom filter.
const BROWSE_SELECT =
  'SELECT r.id, a.name, r.day, r.board_group, r.gpu, r.fps_mean, r.capped, a.show_runs, r.body, b.badge FROM runs r LEFT JOIN accounts a ON a.key = r.key LEFT JOIN badges b ON b.key = r.key ' +
  'WHERE r.hidden = 0 AND ifnull(a.banned, 1) = 0 AND (? IS NULL OR r.track = ?) AND (? IS NULL OR r.virage = ?) AND (? IS NULL OR r.gpu_vendor = ?) ' +
  'AND (? IS NULL OR r.gpu = ?) AND (? IS NULL OR r.launcher = ?) AND (? IS NULL OR r.resolution = ?) '
export const BROWSE_BY_FPS = BROWSE_SELECT + 'ORDER BY r.board_group ASC, r.capped ASC, r.fps_mean DESC, r.id DESC LIMIT ? OFFSET ?'
export const BROWSE_BY_NEW = BROWSE_SELECT + 'ORDER BY r.id DESC LIMIT ? OFFSET ?'
// The middle row (or two) of each (board group, GPU) pair on the page, over runs that count: uncapped, not hidden, poster not banned.
// ?1 is a JSON array of [board_group, gpu] pairs; a missing GPU is null and matches null. The pairs drive the query (CROSS JOIN
// keeps them outside), and runs_median finds each pair's runs, so the rows read grow with the page's groups, not with all runs.
export const MEDIAN_ROWS =
  'SELECT board_group, gpu, fps_mean FROM (' +
  'SELECT r.board_group AS board_group, r.gpu AS gpu, r.fps_mean AS fps_mean, ' +
  'ROW_NUMBER() OVER (PARTITION BY r.board_group, r.gpu ORDER BY r.fps_mean) AS rn, ' +
  'COUNT(*) OVER (PARTITION BY r.board_group, r.gpu) AS n ' +
  "FROM json_each(?) j CROSS JOIN runs r ON r.board_group = json_extract(j.value, '$[0]') AND r.gpu IS json_extract(j.value, '$[1]') AND r.capped = 0 AND r.hidden = 0 " +
  'LEFT JOIN accounts a ON a.key = r.key WHERE ifnull(a.banned, 1) = 0' +
  ') WHERE rn IN ((n + 1) / 2, (n + 2) / 2)'

const FILTERS = ['track', 'virage', 'vendor', 'gpu', 'launcher', 'resolution']

// The browse query, checked. Returns { query } with every filter filled in (null when unset), or { refused }.
function browseQuery(request) {
  const params = new URL(request.url).searchParams
  const query = {}
  for (const name of FILTERS) {
    const value = params.get(name)
    if (value !== null && (value === '' || value.length > MAX_FILTER)) return { refused: reply(400, { ok: false }) }
    query[name] = value
  }
  query.sort = params.get('sort') ?? 'new'
  if (query.sort !== 'new' && query.sort !== 'fps') return { refused: reply(400, { ok: false }) }
  const pageText = params.get('page') ?? '1'
  query.page = /^\d{1,4}$/.test(pageText) ? Number(pageText) : 0
  if (query.page < 1 || query.page > MAX_PAGE) return { refused: reply(400, { ok: false }) }
  return { query }
}

// The Worker's GET /v1/runs: public and cached like the leaderboards (60 s, so a new post shows soon). The key holds only
// the checked query in a fixed order, so extra or reordered parameters land on the same entry.
export async function cachedBrowse(request, env, now = Date.now()) {
  const { query, refused } = browseQuery(request)
  if (refused) return refused
  const url = new URL(request.url)
  const key = new URL(url.origin + url.pathname)
  for (const [name, value] of Object.entries(query)) if (value !== null) key.searchParams.set(name, String(value))
  return cached(env, key.href, BROWSE_CACHE_SECONDS, now, () => listRuns(env, query))
}

// Public, like the leaderboards: no token needed. Uncached (the Worker's route goes through cachedBrowse).
export async function browseRuns(request, env) {
  const { query, refused } = browseQuery(request)
  return refused ?? listRuns(env, query)
}

async function listRuns(env, query) {
  const filters = FILTERS.flatMap(name => [query[name], query[name]])
  const { sort, page } = query
  // One extra row says whether another page exists.
  const listed = await d1(() =>
    env.DB.prepare(sort === 'fps' ? BROWSE_BY_FPS : BROWSE_BY_NEW).bind(...filters, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all())
  const rows = listed.results.slice(0, PAGE_SIZE)

  const pairId = (group, gpu) => group + '\n' + (gpu ?? '')
  const pairs = new Map()
  for (const r of rows) if (!r.capped) pairs.set(pairId(r.board_group, r.gpu), [r.board_group, r.gpu ?? null])
  const medians = new Map()
  if (pairs.size > 0) {
    const middles = await d1(() => env.DB.prepare(MEDIAN_ROWS).bind(JSON.stringify([...pairs.values()])).all())
    // One middle row, or two to average.
    const sums = new Map()
    for (const r of middles.results) {
      const sum = sums.get(pairId(r.board_group, r.gpu)) ?? { total: 0, count: 0 }
      sum.total += r.fps_mean
      sum.count += 1
      sums.set(pairId(r.board_group, r.gpu), sum)
    }
    for (const [id, sum] of sums) medians.set(id, sum.total / sum.count)
  }

  return reply(200, {
    runs: rows.map(r => {
      const capped = Boolean(r.capped)
      const typical = medians.get(pairId(r.board_group, r.gpu))
      return withBadge({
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
      }, r.badge)
    }),
    more: listed.results.length > PAGE_SIZE,
  })
}
