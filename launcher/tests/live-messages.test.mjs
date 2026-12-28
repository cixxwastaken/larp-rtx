import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { modules } from './launcher-source.mjs'

const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
const liveFiles = () => modules.filter(file => file.fileName.startsWith('live/') || file.fileName === 'pages/news.ts')

test('the banner host sits directly before the notice', () => {
  assert.match(source('shell.ts'), /<div class="live-banners" id="live-banners"><\/div>\s*<div class="notice" id="notice"/)
  assert.match(source('shell.ts'), /id="live-toasts"[^>]*role="status"[^>]*aria-live="polite"/)
})

test('live code never imports the shell', () => {
  for (const file of liveFiles()) {
    for (const node of file.statements.filter(ts.isImportDeclaration)) {
      const from = node.moduleSpecifier.text
      assert.ok(!/(^|\/)(shell|main)(\.ts)?$/.test(from), file.fileName + ' imports ' + from)
    }
  }
})

test('the rules import nothing from the launcher', () => {
  const rules = modules.find(file => file.fileName === 'live/rules.ts')
  assert.equal(rules.statements.filter(ts.isImportDeclaration).length, 0)
})

test('all motion stops under reduced motion', () => {
  const css = source('live/live.css')
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  assert.ok(reduced.length < css.length, 'no reduced-motion block')
  for (const name of ['live-banner', 'live-toast', 'live-popup', 'nav-dot-news', 'live-highlight']) {
    assert.match(reduced, new RegExp('\\.' + name + '[^{]*\\{[^}]*animation: none'), name)
  }
})

test('motion follows the agreed timings', () => {
  const css = source('live/live.css')
  for (const ms of css.matchAll(/animation:[^;]*?(\d+)ms/g)) {
    const n = Number(ms[1])
    assert.ok((n >= 180 && n <= 220) || n === 1500 || n === 900, ms[0])
  }
  assert.match(css, /scale\(0\.98\)/)
  assert.match(css, /translateY\(8px\)/)
})

test('warning banners and posts show the warning edge the way error notices do', () => {
  const css = source('live/live.css')
  for (const name of ['live-banner', 'news-post']) {
    assert.match(css, new RegExp('\\.notice\\.' + name + '\\.tone-warning[^{]*\\{[^}]*box-shadow: inset calc\\(var\\(--inline-sign\\) \\* 3px\\) 0 0 var\\(--warn\\)'), name)
  }
})

test('long words wrap instead of widening the window', () => {
  const css = source('live/live.css')
  for (const name of ['live-banner', 'live-toast', 'live-popup', 'news-post']) {
    assert.match(css, new RegExp('\\.' + name + '[^{]*\\{[^}]*overflow-wrap: anywhere'), name)
  }
})

test('message text reaches the page only through formatText or esc', () => {
  const allowed = /^(esc|formatText|formatArticle|tx|renderSwitch)\(|^icons\.\w+$|Markup\(/
  // rules.ts is formatText and formatArticle itself: they build from escaped text (live-rules.test.mjs).
  for (const file of liveFiles().filter(file => file.fileName !== 'live/rules.ts')) {
    const visit = node => {
      if (ts.isTemplateExpression(node) && node.getText().includes('<')) {
        for (const span of node.templateSpans) {
          const text = span.expression.getText()
          assert.match(text, allowed, `${file.fileName}: \${${text}}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
})

test('at most two banners, one toast at a time, one popup per opening', () => {
  const text = source('live/messages.ts')
  assert.match(text, /export const MAX_BANNERS = 2\b/)
  assert.match(text, /export const TOAST_MS = 8000\b/)
  assert.match(text, /export const REFRESH_MS = 5 \* 60_000\b/)
  assert.match(text, /let popupShown = false/)
})

test('toasts wait until the launcher is visible and the game is not running', () => {
  const text = source('live/messages.ts')
  const show = text.slice(text.indexOf('function showNextLiveToast'), text.indexOf('function drawLiveToasts'))
  assert.match(show, /if \(document\.hidden \|\| isBusyProcess\(\)\) return/)
  assert.ok(show.indexOf('document.hidden') < show.indexOf('toastQueue.shift()'), 'checked before a toast is taken')
  assert.match(text, /document\.addEventListener\('visibilitychange', \(\) => \{ if \(!document\.hidden\) drawLiveMessages\(\) \}\)/)
})

test('the shell connects the live actions and the app starts them', () => {
  assert.match(source('shell.ts'), /connectLiveActions\(\{ selectTab, revealSetting, checkForUpdates: openUpdateMenu \}\)/)
  assert.match(source('shell.ts'), /function openUpdateMenu\(\): void \{[\s\S]*?showPopover\(\)[\s\S]*?checkForUpdates\(true\)/)
  assert.match(source('main.ts'), /import '\.\/live\/live\.css'/)
  assert.match(source('main.ts'), /startLiveMessages\(\)/)
})

test('the popup close button shows the message close label, or Close', () => {
  const text = source('live/messages.ts')
  const markup = text.slice(text.indexOf('function livePopupMarkup'), text.indexOf('function drawLivePopup'))
  assert.match(markup, /esc\(text\.dismiss \?\? t\('Close'\)\)/)
})

test('the lead news story drops the spaces of its markup (notices keep them)', () => {
  assert.match(source('live/live.css'), /\.notice\.news-post\.news-lead \{[^}]*white-space: normal/)
})
