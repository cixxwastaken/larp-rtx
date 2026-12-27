import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import worker, { validate } from '../worker.js'

// A stand-in for D1 that keeps rows in memory and records every statement.
function database() {
  const rows = []
  const statements = []
  return {
    rows,
    statements,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              statements.push({ sql, args })
              if (/^SELECT COUNT\(\*\) AS n FROM reports WHERE install_id = \? AND day = \?$/.test(sql))
                return { n: rows.filter(r => r.install_id === args[0] && r.day === args[1]).length }
              throw new Error('unexpected query ' + sql)
            },
            async run() {
              statements.push({ sql, args })
              if (sql.startsWith('INSERT INTO reports')) {
                const [day, install_id, launcher, gpu, cpu, report] = args
                rows.push({ day, install_id, launcher, gpu, cpu, report })
              }
              return { success: true }
            },
          }
        },
        async run() {
          statements.push({ sql, args: [] })
          return { success: true }
        },
      }
    },
  }
}

let next = 0
const id = () => (++next).toString(16).padStart(32, '0')

function report(changes = {}) {
  return {
    schema: 1,
    installId: id(),
    launcher: '0.5.1',
    build: 'b123',
    hardware: {
      gpu: 'NVIDIA GeForce RTX 5070', gpuVendor: 'nvidia', vramMb: 12227, driver: '617.70',
      cpu: 'AMD Ryzen 9 7950X 16-Core Processor', logicalCores: 32, ramGb: 32, os: 'Windows 11 26100',
    },
    settings: {
      display: '2560x1440', console: 'series-x', resolution: 'auto', upscaler: 'dlss', upscalerMode: 'quality',
      rt: 'hardware', rayReconstruction: 'on', frameRate: '60', frameGeneration: 'off', vsync: false, asyncCompute: true,
    },
    session: {
      minutes: 42.5, fpsAvg: 58.1, low1pctEst: 41.3, frameMsMedian: 16.6, frameMsP95: 21.0, frameMsP99: 24.2,
      frameMsLongest: 88.0, vramPeakMb: 7940, cleanExit: true, mods: false,
    },
    ...changes,
  }
}

function send(env, body, { ip = '198.51.100.1', headers = {}, method = 'POST', path = '/v1/report' } = {}) {
  const request = new Request('https://reports.example.workers.dev' + path, {
    method,
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...headers },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  })
  return worker.fetch(request, env, {})
}

test('refuses requests from web pages', async () => {
  const env = { DB: database() }
  const reply = await send(env, report(), { ip: '198.51.100.2', headers: { origin: 'https://example.com' } })
  assert.equal(reply.status, 403)
  assert.equal(env.DB.rows.length, 0)
})

test('only POST /v1/report is served', async () => {
  const env = { DB: database() }
  assert.equal((await send(env, null, { ip: '198.51.100.3', method: 'GET' })).status, 404)
  assert.equal((await send(env, report(), { ip: '198.51.100.3', path: '/v1/other' })).status, 404)
})

test('refuses large bodies even with a small declared length', async () => {
  const env = { DB: database() }
  const body = JSON.stringify(report({ build: 'x'.repeat(9000) }))
  const reply = await send(env, body, { ip: '198.51.100.4', headers: { 'content-length': '10' } })
  assert.equal(reply.status, 413)
  assert.equal(env.DB.rows.length, 0)
})

test('refuses unknown keys and bad values', async () => {
  const env = { DB: database() }
  const bad = [
    report({ name: 'someone' }),
    report({ installId: 'xyz' }),
    report({ settings: { ...report().settings, upscaler: 'has spaces' } }),
    report({ session: { ...report().session, minutes: 2 } }),
    report({ hardware: { ...report().hardware, serial: '123' } }),
    report({ schema: 2 }),
  ]
  for (const body of bad) assert.equal((await send(env, body, { ip: '198.51.100.5' })).status, 400, JSON.stringify(body))
  assert.equal((await send(env, '{not json', { ip: '198.51.100.5' })).status, 400)
  assert.equal(env.DB.rows.length, 0)
})

test('stores the day only and never the IP', async () => {
  const env = { DB: database() }
  const reply = await send(env, report(), { ip: '203.0.113.7' })
  assert.equal(reply.status, 200)
  assert.deepEqual(await reply.json(), { ok: true })
  assert.equal(env.DB.rows.length, 1)
  const row = env.DB.rows[0]
  assert.match(row.day, /^\d{4}-\d{2}-\d{2}$/)
  const stored = JSON.stringify(env.DB.statements)
  assert.ok(!stored.includes('203.0.113.7'))
  assert.ok(!/T\d{2}:\d{2}/.test(JSON.stringify(row)))
  assert.equal(JSON.parse(row.report).session.fpsAvg, 58.1)
})

test('five a day per install', async () => {
  const env = { DB: database() }
  const same = report()
  for (let i = 0; i < 5; i++) assert.equal((await send(env, same, { ip: '198.51.100.6' })).status, 200)
  assert.equal((await send(env, same, { ip: '198.51.100.6' })).status, 429)
  assert.equal(env.DB.rows.length, 5)
})

test('ten an hour per address', async () => {
  const env = { DB: database() }
  for (let i = 0; i < 10; i++) assert.equal((await send(env, report(), { ip: '198.51.100.7' })).status, 200)
  assert.equal((await send(env, report(), { ip: '198.51.100.7' })).status, 429)
  assert.equal((await send(env, report(), { ip: '198.51.100.8' })).status, 200)
})

test('gpu text is cut to printable characters', () => {
  const checked = validate(report({ hardware: { ...report().hardware, gpu: 'A\u0007' + 'B'.repeat(199) } }))
  assert.equal(checked.ok, true)
  assert.equal(checked.clean.hardware.gpu, 'A' + 'B'.repeat(95))
})

test('scheduled deletes rows older than 180 days', async () => {
  const env = { DB: database() }
  await worker.scheduled({}, env, { waitUntil() {} })
  assert.ok(env.DB.statements.some(s => s.sql.includes("DELETE FROM reports WHERE day < date('now', '-180 days')")))
})

const full = JSON.parse(readFileSync(new URL('./fixtures/report-full.json', import.meta.url), 'utf8'))
const withSession = session => report({ session: { ...report().session, ...session } })

test('accepts the 0.5.1 shape and the full shape', () => {
  assert.ok(validate(report()).ok)
  const checked = validate(full)
  assert.ok(checked.ok, checked.reason)
  assert.deepEqual(checked.clean, full)
})

test('refuses bad frame generation and background values', () => {
  for (const session of [{ frameGenerationRan: 'turbo' }, { frameGenerationRan: 'DLSS' }, { frameGenerationMultiplier: 5 },
    { frameGenerationMultiplier: 1 }, { frameGenerationMultiplier: 1.5 }, { backgroundMinutes: -1 }, { backgroundMinutes: 1441 }])
    assert.equal(validate(withSession(session)).ok, false, JSON.stringify(session))
})
