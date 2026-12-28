import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

// Vite resolves extensionless imports, CSS and assets. Keep these tests independent of both.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default {}', shortCircuit: true }
    if (/\.(png|svg|woff2?)(\?.*)?$/.test(specifier)) return { url: 'data:text/javascript,export default ""', shortCircuit: true }
    const local = specifier.startsWith('.') && !context.parentURL?.includes('node_modules') && !/\.(ts|json)$/.test(specifier)
    return next(local ? specifier + '.ts' : specifier, context)
  },
})

globalThis.window = globalThis
globalThis.document = {
  documentElement: {},
  hidden: false,
  body: { append() {} },
  addEventListener() {},
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
}
globalThis.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async () => undefined }

const { state } = await import('../src/state.ts')
const { newsPage } = await import('../src/pages/news.ts')

const day = offset => {
  const d = new Date()
  d.setDate(d.getDate() - offset)
  const two = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}
const posts = [
  { id: 'older', kind: 'news', tone: 'warning', date: day(5), title: 'Known issue: saves', text: 'Your save is fine.\n\n- Close the game\n- Open it again',
    button: { label: 'Report a problem', go: 'link', target: 'report-issue' } },
  { id: 'hub', kind: 'news', date: day(0), tag: 'Hub', summary: 'Share runs and chat.', title: 'The Hub is open', text: 'A new **Hub** tab.\n\n- One\n- Two',
    button: { label: 'Open the Hub', go: 'tab', target: 'Hub' } },
  { id: 'amd', kind: 'news', date: day(1), title: 'AMD support', text: 'Radeon works.' },
  { id: 'banner', kind: 'banner', title: 'Not news', text: '' },
]
function show(read = [], extra = []) {
  state.boot = { appVersion: '0.5.4' }
  state.live = { enabled: true, feed: { version: 1, messages: [...posts, ...extra] }, dismissed: [], read, firstSeen: {}, failed: false, linkNames: ['report-issue'] }
  return newsPage.render()
}
const between = (html, from, to) => html.slice(html.indexOf(from), to ? html.indexOf(to, html.indexOf(from)) : undefined)

test('the page has a masthead, the newest post as the lead and the rest under Earlier', () => {
  const html = show()
  assert.match(html, /<header class="news-mast"><h1>News<\/h1><p>From the LarpRTX team<\/p><\/header>/)
  const lead = between(html, 'news-lead', 'news-section')
  assert.match(lead, /data-live-id="hub"/)
  assert.match(lead, /<h2 class="news-headline">The Hub is open<\/h2>/)
  assert.match(lead, /<p class="news-dek">Share runs and chat\.<\/p>/)
  assert.match(lead, /LarpRTX team · Today/)
  assert.match(lead, /<p>A new <strong>Hub<\/strong> tab\.<\/p><ul><li>One<\/li><li>Two<\/li><\/ul>/)
  assert.match(lead, /data-live-button="hub">Open the Hub</)
  const earlier = between(html, 'news-section')
  assert.match(earlier, /^news-section">Earlier</)
  assert.ok(earlier.indexOf('data-live-id="amd"') < earlier.indexOf('data-live-id="older"'), 'newest first')
  assert.ok(!html.includes('Not news'))
})

test('the label is the post tag, or Known issue for a warning and News otherwise', () => {
  const html = show()
  assert.match(between(html, 'data-live-id="hub"'), /<div class="news-kicker"><span>Hub<\/span>/)
  assert.match(between(html, 'data-live-id="amd"'), /<div class="news-kicker"><span>News<\/span>/)
  assert.match(between(html, 'data-live-id="older"'), /<div class="news-kicker"><span>Known issue<\/span>/)
  assert.match(html, /class="news-post news-item tone-warning" data-live-id="older"/)
})

test('older posts open in place, with their button inside', () => {
  const older = between(show(), 'data-live-id="older"', '</article>')
  assert.match(older, /<details class="news-more"><summary><span class="news-open">Read more<\/span><span class="news-close">Show less<\/span><\/summary>/)
  const body = between(older, '<details')
  assert.match(body, /<div class="news-body"><p>Your save is fine\.<\/p><ul><li>Close the game<\/li><li>Open it again<\/li><\/ul>/)
  assert.match(body, /data-live-button="older">Report a problem</)
  assert.match(between(show(), 'data-live-id="amd"', '</article>'), /Yesterday/)
})

test('posts unread when News opens are marked New, and stay marked while it is open', () => {
  const readBefore = { id: 'read-before', kind: 'news', date: day(2), title: 'Read before', text: 'Seen.' }
  let html = show(['read-before'], [readBefore])
  assert.match(between(html, 'data-live-id="hub"', '</h2>'), /<span class="news-new">New<\/span>/)
  assert.ok(!between(html, 'data-live-id="read-before"', '</h3>').includes('news-new'))
  html = show(['read-before', 'amd', 'hub', 'older'], [readBefore])
  assert.match(between(html, 'data-live-id="hub"', '</h2>'), /news-new/, 'still New after being marked read')
})
