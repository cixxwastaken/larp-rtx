import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import worker from '../worker.js'
import { boardGroup, postRun, browseRuns, cachedBrowse, deleteRun } from '../runs.js'
import { clearBoardMemory } from '../leaderboards.js'
import { makeToken } from '../auth.js'
import { environment, database, deviceKey } from './fakes.mjs'

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/run-post.json', import.meta.url), 'utf8'))
const clone = value => structuredClone(value)

test.beforeEach(() => clearBoardMemory())

async function member(env, name = 'QuietFalcon-417', extra = {}) {
  const device = await deviceKey()
  env.DB.accounts.push({
    key: device.publicKey, name, joined: '2026-11-03', rerolled_on: null, free_reroll_used: 0, banned: 0, hardware: null, playtime_hours: null, show_runs: 0, ...extra,
  })
  const { token } = await makeToken(env, device.publicKey, NOW)
  return { key: device.publicKey, auth: { authorization: 'Bearer ' + token } }
}

const send = (method, path, body, headers) =>
  new Request('https://hub.test' + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
const posting = (env, who, body, now = NOW) => postRun(send('POST', '/v1/runs', body, who.auth), env, now)
const browsing = (env, who, query = '', now = NOW) => browseRuns(send('GET', '/v1/runs' + query, undefined, who.auth), env, now)

// A run varying only what a test cares about; run ids stay unique.
let counter = 0
function variant(changes = {}, hardware = {}) {
  const run = clone(FIXTURE)
  counter += 1
  run.runId = 'run-' + counter
  Object.assign(run, changes)
  Object.assign(run.hardware, hardware)
  return run
}
const fps = value => ({ summary: { fpsMean: value, frametimeP95Ms: 12, frametimeP99Ms: 15 } })

test('a valid run is stored with its board group', async () => {
  const env = environment()
  const who = await member(env)
  const response = await posting(env, who, FIXTURE)
  assert.equal(response.status, 200)
  const { id } = await response.json()
  assert.equal(env.DB.runs.length, 1)
  const row = env.DB.runs[0]
  assert.equal(row.id, id)
  assert.equal(row.key, who.key)
  assert.equal(row.day, '2026-12-28')
  assert.equal(row.board_group, 'atlantic|0.7.3|current|2560x1440|dlss|quality|high|on|off')
  assert.equal(row.board_group, boardGroup(FIXTURE))
  assert.equal(row.gpu, 'NVIDIA GeForce RTX 5070')
  assert.equal(row.gpu_vendor, 'nvidia')
  assert.equal(row.fps_mean, 92.4)
  assert.equal(row.capped, 0)
  const { runId: _runId, ...withoutRunId } = FIXTURE
  assert.deepEqual(JSON.parse(row.body), withoutRunId)
})

test('the run id (the launcher folder name) is never stored or returned', async () => {
  const env = environment()
  const who = await member(env)
  assert.equal((await posting(env, who, FIXTURE)).status, 200)
  assert.equal(env.DB.runs[0].run_id, createHash('sha256').update(FIXTURE.runId).digest('hex'))
  assert.ok(!JSON.stringify(env.DB.runs).includes(FIXTURE.runId))
  assert.ok(!JSON.stringify(env.DB.runs).includes('101500'))
  const listed = await (await browsing(env, who)).text()
  assert.ok(!listed.includes(FIXTURE.runId))
  assert.ok(!listed.includes('101500'))
  assert.equal((await posting(env, who, FIXTURE)).status, 409)
})

test('resolution "default" is refused', async () => {
  const env = environment()
  const who = await member(env)
  for (const resolution of ['default', '2560 x 1440', '2560x', '']) {
    assert.equal((await posting(env, who, variant({ resolution }))).status, 400, resolution)
  }
  assert.equal(env.DB.runs.length, 0)
})

test('unknown keys are refused', async () => {
  const env = environment()
  const who = await member(env)
  const refused = [
    { ...clone(FIXTURE), extra: 1 },
    variant({ track: 'nowhere' }),
    variant({ profile: 'series-z' }),
    variant({ trackHash: 'abc' }),
    variant({ runId: 'has space' }),
    variant({ schema: 2 }),
    variant({ capped: 'no' }),
    variant({ summary: { fpsMean: 90, frametimeP95Ms: 12, frametimeP99Ms: 15, extra: 1 } }),
    variant({ summary: { fpsMean: -1, frametimeP95Ms: 12, frametimeP99Ms: 15 } }),
    variant({ settings: { ...FIXTURE.settings, secret: 'x' } }),
    variant({ settings: { ...FIXTURE.settings, hdr: 'a|b' } }),
    variant({ hardware: { ...FIXTURE.hardware, serial: 'X' } }),
    variant({ hardware: { ...FIXTURE.hardware, gpu: 'Mystery Card', gpuVendor: 'nvidia' } }),
    variant({ upscaler: 'a|b' }),
    variant({ settings: { resolution: '2560x1440' } }),
  ]
  for (const body of refused) assert.equal((await posting(env, who, body)).status, 400, JSON.stringify(body).slice(0, 80))
  const missing = clone(FIXTURE)
  delete missing.hardware
  assert.equal((await posting(env, who, missing)).status, 400)
  const noBuild = clone(FIXTURE)
  delete noBuild.build
  assert.equal((await posting(env, who, noBuild)).status, 200)
  assert.equal(env.DB.runs.length, 1)
})

test('posting needs a live session and a body within the cap', async () => {
  const env = environment()
  const who = await member(env)
  assert.equal((await postRun(send('POST', '/v1/runs', FIXTURE), env, NOW)).status, 401)
  env.DB.accounts.length = 0
  assert.equal((await posting(env, who, FIXTURE)).status, 401)
  const again = await member(env)
  const huge = variant({ build: 'x'.repeat(20000) })
  assert.equal((await posting(env, again, huge)).status, 413)
})

test('the same run posted twice gets 409', async () => {
  const env = environment()
  const who = await member(env)
  assert.equal((await posting(env, who, FIXTURE)).status, 200)
  assert.equal((await posting(env, who, FIXTURE)).status, 409)
  assert.equal(env.DB.runs.length, 1)
  const other = await member(env, 'BraveOtter-102')
  assert.equal((await posting(env, other, FIXTURE)).status, 200)
})

test('the 21st post of a day gets 429', async () => {
  const env = environment()
  const who = await member(env)
  for (let i = 0; i < 20; i++) assert.equal((await posting(env, who, variant())).status, 200)
  assert.equal((await posting(env, who, variant())).status, 429)
  assert.equal(env.DB.runs.length, 20)
  const nextDay = NOW + 86_400_000
  const { token } = await makeToken(env, who.key, nextDay)
  const response = await postRun(send('POST', '/v1/runs', variant(), { authorization: 'Bearer ' + token }), env, nextDay)
  assert.equal(response.status, 200)
})

test('a banned account gets 403', async () => {
  const env = environment()
  const who = await member(env, 'QuietFalcon-417', { banned: 1 })
  assert.equal((await posting(env, who, FIXTURE)).status, 403)
  assert.equal(env.DB.runs.length, 0)
})

test('browse never mixes board groups when sorting by fps', async () => {
  const env = environment()
  const who = await member(env)
  for (const [resolution, value] of [['1920x1080', 150], ['2560x1440', 90], ['1920x1080', 120], ['2560x1440', 99], ['3840x2160', 40]]) {
    await posting(env, who, variant({ resolution, ...fps(value) }))
  }
  const { runs } = await (await browsing(env, who, '?sort=fps')).json()
  assert.equal(runs.length, 5)
  const seen = []
  for (const run of runs) if (seen.at(-1) !== run.boardGroup) seen.push(run.boardGroup)
  assert.equal(new Set(seen).size, seen.length, 'each group is one contiguous block')
  for (let i = 1; i < runs.length; i++) if (runs[i].boardGroup === runs[i - 1].boardGroup) assert.ok(runs[i - 1].fpsMean >= runs[i].fpsMean)
})

test('browse filters, sorts by newest and pages by 50', async () => {
  const env = environment()
  const who = await member(env)
  await posting(env, who, variant({ track: 'atlantic' }))
  await posting(env, who, variant({ track: 'virage-reference' }))
  await posting(env, who, variant({ resolution: '1920x1080' }, { gpu: 'AMD Radeon RX 9070', gpuVendor: 'amd' }))
  await posting(env, who, variant({ launcher: '0.5.2' }))
  const ids = async query => (await (await browsing(env, who, query)).json()).runs.map(r => r.id)
  assert.deepEqual(await ids('?sort=new'), [4, 3, 2, 1])
  assert.deepEqual(await ids('?track=virage-reference'), [2])
  assert.deepEqual(await ids('?vendor=amd'), [3])
  assert.deepEqual(await ids('?gpu=' + encodeURIComponent('AMD Radeon RX 9070')), [3])
  assert.deepEqual(await ids('?launcher=0.5.2'), [4])
  assert.deepEqual(await ids('?resolution=1920x1080'), [3])
  assert.deepEqual(await ids('?virage=9.9.9'), [])
  assert.equal((await browsing(env, who, '?sort=sideways')).status, 400)
  assert.equal((await browsing(env, who, '?page=0')).status, 400)

  for (let i = 0; i < 55; i++) env.DB.runs.push({ ...env.DB.runs[0], id: 100 + i, run_id: 'bulk-' + i })
  const first = await (await browsing(env, who, '?sort=new')).json()
  assert.equal(first.runs.length, 50)
  assert.equal(first.more, true)
  const second = await (await browsing(env, who, '?sort=new&page=2')).json()
  assert.equal(second.runs.length, 9)
  assert.equal(second.more, false)
})

test('capped runs are listed with capped:true and never marked unusual nor counted in the median', async () => {
  const env = environment()
  const who = await member(env)
  for (const value of [100, 100, 100, 250]) await posting(env, who, variant(fps(value)))
  // Counted, these would lift the median to 250 and clear the mark on the 250 run.
  for (const value of [900, 900, 900]) await posting(env, who, variant({ capped: true, ...fps(value) }))
  const { runs } = await (await browsing(env, who)).json()
  assert.equal(runs.length, 7)
  const capped = runs.filter(r => r.capped)
  assert.equal(capped.length, 3)
  assert.ok(capped.every(r => r.unusual === false))
  assert.deepEqual(runs.filter(r => r.unusual).map(r => r.fpsMean), [250])
})

test('the median leaves out runs by banned accounts, like the listing', async () => {
  const env = environment()
  const who = await member(env)
  const cheat = await member(env, 'BraveOtter-102')
  for (const value of [100, 100, 100, 250]) await posting(env, who, variant(fps(value)))
  for (const value of [900, 900, 900]) await posting(env, cheat, variant(fps(value)))
  env.DB.accounts.find(a => a.key === cheat.key).banned = 1
  const { runs } = await (await browsing(env, who)).json()
  assert.equal(runs.length, 4)
  assert.deepEqual(runs.filter(r => r.unusual).map(r => r.fpsMean), [250])
})

test('the median of an even count averages the two middle runs', async () => {
  const env = environment()
  const who = await member(env)
  for (const value of [10, 100, 200, 210]) await posting(env, who, variant(fps(value)))
  await posting(env, who, variant(fps(300)))
  const first = (await (await browsing(env, who)).json()).runs
  // Five runs now: median is 200, so nothing is over 400.
  assert.ok(first.every(r => !r.unusual))
  for (const value of [10, 10]) await posting(env, who, variant(fps(value)))
  // Seven runs [10,10,10,100,200,210,300]: median 100, so 210 and 300 are unusual.
  const second = (await (await browsing(env, who)).json()).runs
  assert.deepEqual(second.filter(r => r.unusual).map(r => r.fpsMean).sort((a, b) => a - b), [210, 300])
  await posting(env, who, variant(fps(10)))
  // Eight runs [10,10,10,10,100,200,210,300]: middles 10 and 100, median 55, so 200 and up are unusual too.
  const third = (await (await browsing(env, who)).json()).runs
  assert.deepEqual(third.filter(r => r.unusual).map(r => r.fpsMean).sort((a, b) => a - b), [200, 210, 300])
})

test('frame generation is part of the board group, so generated and native runs never share a median', async () => {
  const env = environment()
  const who = await member(env)
  const generated = fpsValue => variant({ ...fps(fpsValue), settings: { ...FIXTURE.settings, frame_generation: 'on' } })
  assert.notEqual(boardGroup(generated(100)), boardGroup(FIXTURE))
  for (const value of [100, 100, 100]) await posting(env, who, variant(fps(value)))
  for (const value of [250, 250, 250]) await posting(env, who, generated(value))
  const { runs } = await (await browsing(env, who)).json()
  assert.equal(runs.length, 6)
  assert.ok(runs.every(r => !r.unusual))
  assert.equal(new Set(runs.map(r => r.boardGroup)).size, 2)
})

test('a run over 2x its group median is unusual and still listed', async () => {
  const env = environment()
  const who = await member(env)
  for (const value of [100, 100, 100, 250]) await posting(env, who, variant(fps(value)))
  // Same group, other GPU: not part of this GPU's median.
  await posting(env, who, variant(fps(300), { gpu: 'NVIDIA GeForce RTX 5090' }))
  // Other group, alone: its own median is itself.
  await posting(env, who, variant({ resolution: '1920x1080', ...fps(500) }))
  const { runs } = await (await browsing(env, who)).json()
  assert.equal(runs.length, 6)
  const unusual = runs.filter(r => r.unusual).map(r => r.fpsMean)
  assert.deepEqual(unusual, [250])
  assert.equal(runs.find(r => r.fpsMean === 250).capped, false)
})

test('hidden runs and runs by banned accounts are not listed', async () => {
  const env = environment()
  const good = await member(env)
  const bad = await member(env, 'BraveOtter-102')
  await posting(env, good, variant())
  await posting(env, good, variant())
  await posting(env, bad, variant())
  env.DB.runs.find(r => r.key === good.key).hidden = 1
  assert.equal((await (await browsing(env, good)).json()).runs.length, 2)
  env.DB.accounts.find(a => a.key === bad.key).banned = 1
  const { runs } = await (await browsing(env, good)).json()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].name, 'QuietFalcon-417')
})

test('rows always carry the poster\'s name', async () => {
  const env = environment()
  const poster = await member(env, 'QuietFalcon-417', { show_runs: 0 })
  const sharer = await member(env, 'BraveOtter-102', { show_runs: 1 })
  const viewer = await member(env, 'CalmHeron-555')
  await posting(env, poster, FIXTURE)
  await posting(env, sharer, variant())
  const { runs, more } = await (await browsing(env, viewer)).json()
  assert.equal(more, false)
  const byName = Object.fromEntries(runs.map(r => [r.name, r]))
  assert.equal(byName['QuietFalcon-417'].profileLinked, false)
  assert.equal(byName['BraveOtter-102'].profileLinked, true)
  const row = byName['QuietFalcon-417']
  assert.deepEqual(Object.keys(row).sort(), ['boardGroup', 'body', 'capped', 'day', 'fpsMean', 'gpu', 'id', 'name', 'profileLinked', 'unusual'])
  assert.equal(row.day, '2026-12-28')
  const { runId: _runId, ...withoutRunId } = FIXTURE
  assert.deepEqual(row.body, withoutRunId)
})

test('browsing is public: no token needed', async () => {
  const env = environment()
  const who = await member(env)
  await posting(env, who, FIXTURE)
  const response = await browseRuns(send('GET', '/v1/runs'), env)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).runs.length, 1)
})

test('delete works only for the owner', async () => {
  const env = environment()
  const owner = await member(env)
  const other = await member(env, 'BraveOtter-102')
  const { id } = await (await posting(env, owner, FIXTURE)).json()
  const remove = (who, target) => deleteRun(send('DELETE', '/v1/runs/' + target, undefined, who.auth), env, NOW)
  assert.equal((await remove(other, id)).status, 404)
  assert.equal(env.DB.runs.length, 1)
  assert.equal((await remove(owner, 'abc')).status, 404)
  assert.equal((await remove(owner, id)).status, 200)
  assert.equal(env.DB.runs.length, 0)
  assert.equal(env.DB.stamp, 1, 'a deleted run leaves the boards at once')
  assert.equal((await remove(owner, id)).status, 404)
  assert.equal((await deleteRun(send('DELETE', '/v1/runs/' + id), env, NOW)).status, 401)
})

test('the worker routes the runs endpoints and maps database failure to busy', async () => {
  const env = environment()
  const who = await member(env)
  const live = Date.now()
  const { token } = await makeToken(env, who.key, live)
  const auth = { authorization: 'Bearer ' + token }
  const posted = await worker.fetch(send('POST', '/v1/runs', FIXTURE, auth), env)
  assert.equal(posted.status, 200)
  const { id } = await posted.json()
  const listed = await worker.fetch(send('GET', '/v1/runs?sort=new', undefined, auth), env)
  assert.equal((await listed.json()).runs.length, 1)
  assert.equal((await worker.fetch(send('DELETE', '/v1/runs/' + id, undefined, auth), env)).status, 200)
  clearBoardMemory()
  const broken = environment({ DB: database({ failAll: true }) })
  assert.equal((await worker.fetch(send('GET', '/v1/runs', undefined, auth), broken)).status, 503)
})

test('the Worker serves browse answers from cache for 60 s, keyed by the checked query only', async () => {
  const env = environment()
  const who = await member(env)
  await posting(env, who, FIXTURE)
  const browse = (query, now = NOW) => cachedBrowse(send('GET', '/v1/runs' + query), env, now)
  const reads = () => env.DB.statements.filter(s => s.sql.startsWith('SELECT r.id')).length
  const first = await browse('?sort=fps&track=atlantic')
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('cache-control'), 'max-age=60')
  assert.equal((await first.json()).runs.length, 1)
  assert.equal(reads(), 1)
  // The same query reordered, with an unknown parameter or a default spelled out, is the same entry.
  for (const query of ['?track=atlantic&sort=fps', '?sort=fps&track=atlantic&x=1', '?sort=fps&track=atlantic&page=1']) {
    assert.equal((await (await browse(query)).json()).runs.length, 1, query)
  }
  assert.equal(reads(), 1)
  // Kept at the edge too, under the normalised key.
  assert.deepEqual(env.CACHE.calls.filter(c => c.op === 'put').map(c => c.url), ['https://hub.test/v1/runs?track=atlantic&sort=fps&page=1'])
  // Another query is its own entry; after 60 s memory asks again (the edge copy answers first, like the boards).
  await browse('?sort=new')
  assert.equal(reads(), 2)
  env.CACHE.stored.clear()
  await browse('?sort=fps&track=atlantic', NOW + 61_000)
  assert.equal(reads(), 3)
})

test('a refused or failed browse is never cached', async () => {
  const env = environment()
  assert.equal((await cachedBrowse(send('GET', '/v1/runs?sort=up'), env, NOW)).status, 400)
  const broken = environment({ DB: database({ failAll: true }) })
  await assert.rejects(cachedBrowse(send('GET', '/v1/runs'), broken, NOW))
  assert.equal(env.CACHE.calls.filter(c => c.op === 'put').length + broken.CACHE.calls.filter(c => c.op === 'put').length, 0)
})
