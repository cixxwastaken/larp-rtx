import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { shouldAskForReports } from '../src/reportsGate.ts'

const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
const ready = { available: true, answer: 'unasked', firstRunPending: false, processActive: false, dialogOpen: false }

test('asks only when available, unasked, first run done, idle and no dialog', () => {
  assert.equal(shouldAskForReports(ready), true)
  for (const change of [
    { available: false }, { answer: 'no' }, { answer: 'yes' },
    { firstRunPending: true }, { processActive: true }, { dialogOpen: true },
  ]) assert.equal(shouldAskForReports({ ...ready, ...change }), false, JSON.stringify(change))
})

test('the question uses the shared dialog with No thanks as the cancel', () => {
  const file = ts.createSourceFile('performance-reports.ts', source('performance-reports.ts'), ts.ScriptTarget.Latest, true)
  const calls = []
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'confirmAction') calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].arguments[3]?.getText(file), "t('No thanks')")
  assert.equal(calls[0].arguments[2]?.getText(file), "t('Yes, send reports')")
})

test('the question text names what is never sent', () => {
  const text = source('performance-reports.ts')
  assert.ok(text.includes('Names, folder paths, saves and your list of mods are never sent, and your network address is never stored.'))
  assert.ok(!text.includes('network addresses'))
  assert.ok(text.includes('You can change your answer at any time under Settings → Launcher.'))
})

test('the settings row is left out without a report address', () => {
  const text = source('pages/settings-launcher-rows.ts')
  assert.match(text, /performanceReports\??\.available \?/)
  assert.ok(text.includes('data-row-key="performanceReports"'))
})
