import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const checker = fileURLToPath(new URL('../../scripts/check-live.mjs', import.meta.url))
const fixture = name => fileURLToPath(new URL('./fixtures/' + name, import.meta.url))
const run = file => spawnSync(process.execPath, [checker, file], { encoding: 'utf8' })
const temp = (name, text) => {
  const path = join(mkdtempSync(join(tmpdir(), 'live-')), name)
  writeFileSync(path, text)
  return path
}

test('a good file passes', () => {
  const r = run(fixture('live-good.json'))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^ok: 2 messages/)
})

test('a bad file names every problem', () => {
  const r = run(fixture('live-bad.json'))
  assert.equal(r.status, 1)
  for (const s of ['unapproved link', 'unknown kind', 'bad id', 'text link to an unapproved site']) assert.match(r.stderr, new RegExp(s))
})

test('size, JSON and version are checked first', () => {
  for (const [text, why] of [['x'.repeat(65_537), /64 KiB/], ['not json', /not JSON/], ['{"version":2,"messages":[]}', /version/]]) {
    const r = run(temp('live.json', text))
    assert.equal(r.status, 1)
    assert.match(r.stderr, why)
  }
  assert.equal(run(join(tmpdir(), 'no-such-live.json')).status, 1)
})

test('the first messages pass', () => {
  const spec = readFileSync(new URL('./fixtures/live-first.json', import.meta.url), 'utf8')
  const r = run(temp('live.json', spec))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^ok: 2 messages/)
})
