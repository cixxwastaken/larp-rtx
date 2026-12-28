import assert from 'node:assert/strict'
import test from 'node:test'
import {
  approvedUrl, canShowPopup, formatArticle, formatText, localized, matches, newsOrder, parseFeed, relativeDay, versionMatches,
} from '../src/live/rules.ts'

const LINKS = ['releases', 'fluxer']
const good = { id: 'tip-1', kind: 'banner', title: 'Tried the PS5 Pro preset yet?', text: 'Sharper picture.' }
const ctx = {
  launcherVersion: '0.5.2', today: '2026-12-28', preset: 'series-x', vramGb: 16, gpuVendor: 'nvidia',
  frameGeneration: 'off', mods: false,
}
const one = (message, links = LINKS) => parseFeed({ version: 1, messages: [message] }, links)
const msg = changes => one({ ...good, ...changes }).messages[0]

test('keeps good messages and names each dropped one', () => {
  const { messages, errors } = parseFeed({ version: 1, messages: [good, { ...good, id: 'Bad ID' }, { ...good, id: 'x2', kind: 'confetti' }] }, LINKS)
  assert.deepEqual(messages.map(m => m.id), [good.id])
  assert.equal(errors.length, 2)
  assert.match(errors.join('\n'), /id/)
  assert.match(errors.join('\n'), /unknown kind/)
})

test('a file that is not version 1 gives no messages', () => {
  for (const feed of [null, 'x', { version: 2, messages: [good] }, { version: 1 }]) {
    const { messages, errors } = parseFeed(feed, LINKS)
    assert.equal(messages.length, 0)
    assert.ok(errors.length > 0)
  }
})

test('reads at most 50 messages', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ ...good, id: 'm' + i }))
  const { messages, errors } = parseFeed({ version: 1, messages: many }, LINKS)
  assert.equal(messages.length, 50)
  assert.ok(errors.some(e => /50/.test(e)))
})

test('a repeated id keeps only the first', () => {
  const { messages, errors } = parseFeed({ version: 1, messages: [good, { ...good, title: 'again' }] }, LINKS)
  assert.equal(messages.length, 1)
  assert.equal(errors.length, 1)
})

test('enforces the length limits', () => {
  assert.equal(one({ ...good, title: 'x'.repeat(121) }).messages.length, 0)
  assert.equal(one({ ...good, title: 'x'.repeat(120) }).messages.length, 1)
  assert.equal(one({ ...good, text: 'x'.repeat(281) }).messages.length, 0)
  assert.equal(one({ ...good, kind: 'news', text: 'x'.repeat(2000) }).messages.length, 1)
  assert.equal(one({ ...good, kind: 'news', text: 'x'.repeat(2001) }).messages.length, 0)
  assert.equal(one({ ...good, id: 'a'.repeat(65) }).messages.length, 0)
  assert.equal(one({ ...good, id: 'a'.repeat(64) }).messages.length, 1)
  const label = n => one({ ...good, button: { label: 'x'.repeat(n), go: 'updates' } }).messages[0].button
  assert.equal(label(33), undefined)
  assert.ok(label(32))
  assert.equal(one({ ...good, title: '' }).messages.length, 0)
  assert.equal(one({ ...good, kind: 'news', text: undefined }).messages.length, 0)
  assert.equal(one({ ...good, text: undefined }).messages.length, 1)
})

test('tone defaults to info and only info or warning is kept', () => {
  assert.equal(msg({}).tone, 'info')
  assert.equal(msg({ tone: 'warning' }).tone, 'warning')
  assert.equal(one({ ...good, tone: 'shouting' }).messages.length, 0)
})

test('an unknown condition hides the message', () => {
  assert.equal(matches(msg({ when: { moonPhase: 'full' } }), ctx), false)
  assert.equal(matches(msg({}), ctx), true)
})

test('dates are inclusive in local time', () => {
  const m = msg({ when: { from: '2026-12-28', until: '2026-12-31' } })
  assert.equal(matches(m, { ...ctx, today: '2026-12-27' }), false)
  assert.equal(matches(m, { ...ctx, today: '2026-12-28' }), true)
  assert.equal(matches(m, { ...ctx, today: '2026-12-31' }), true)
  assert.equal(matches(m, { ...ctx, today: '2027-01-01' }), false)
  assert.equal(matches(msg({ when: { from: 'soon' } }), ctx), false)
})

test('version ranges', () => {
  for (const [range, v, ok] of [['>=0.5.2', '0.5.2', true], ['>=0.5.2', '0.5.10', true], ['>=0.5.2 <0.6.0', '0.6.0', false],
    ['>=0.5.2 <0.6.0', '0.5.9', true], ['0.5.2', '0.5.2', true], ['0.5.2', '0.5.3', false], ['<0.5.2', '0.5.1', true],
    ['>0.5.2', '0.5.2', false], ['<=0.5.2', '0.5.2', true], ['nonsense', '0.5.2', false], ['', '0.5.2', false],
    ['>=0.5.2 <0.6.0 <0.7.0', '0.5.5', false]]) {
    assert.equal(versionMatches(range, v), ok, range + ' ' + v)
  }
  assert.equal(matches(msg({ when: { launcher: '>=0.5.3' } }), ctx), false)
  assert.equal(matches(msg({ when: { launcher: '>=0.5.2' } }), ctx), true)
})

test('unknown hardware never satisfies a hardware condition', () => {
  assert.equal(matches(msg({ when: { vramGbAtLeast: 12 } }), { ...ctx, vramGb: null }), false)
  assert.equal(matches(msg({ when: { vramGbAtLeast: 12 } }), { ...ctx, vramGb: 16 }), true)
  assert.equal(matches(msg({ when: { vramGbAtLeast: 12 } }), { ...ctx, vramGb: 8 }), false)
  assert.equal(matches(msg({ when: { vramGbBelow: 12 } }), { ...ctx, vramGb: 8 }), true)
  assert.equal(matches(msg({ when: { vramGbBelow: 12 } }), { ...ctx, vramGb: null }), false)
  assert.equal(matches(msg({ when: { gpuVendor: ['amd'] } }), { ...ctx, gpuVendor: null }), false)
  assert.equal(matches(msg({ when: { gpuVendor: ['amd', 'nvidia'] } }), ctx), true)
})

test('preset, frame generation and mods conditions', () => {
  assert.equal(matches(msg({ when: { preset: ['series-s', 'series-x'] } }), ctx), true)
  assert.equal(matches(msg({ when: { preset: ['ps5-pro'] } }), ctx), false)
  assert.equal(matches(msg({ when: { preset: ['ps5-pro'] } }), { ...ctx, preset: null }), false)
  assert.equal(matches(msg({ when: { frameGeneration: ['2x', '3x'] } }), ctx), false)
  assert.equal(matches(msg({ when: { frameGeneration: ['off'] } }), ctx), true)
  assert.equal(matches(msg({ when: { mods: true } }), ctx), false)
  assert.equal(matches(msg({ when: { mods: false } }), ctx), true)
  assert.equal(matches(msg({ when: { mods: false } }), { ...ctx, mods: null }), false)
  assert.equal(matches(msg({ when: { preset: 'series-x' } }), ctx), false)
})

test('text is escaped and only bold, breaks and approved links are built', () => {
  assert.equal(formatText('<b>x</b> **y**\n[GitHub](https://github.com/cixxwastaken/larp-rtx) [bad](https://evil.example)'),
    '&lt;b&gt;x&lt;/b&gt; <strong>y</strong><br><a href="#" data-live-link="https://github.com/cixxwastaken/larp-rtx">GitHub</a> bad')
  assert.equal(formatText('[x](https://fluxer.gg/a"onmouseover="alert(1))'), '<a href="#" data-live-link="https://fluxer.gg/a&quot;onmouseover=&quot;alert(1">x</a>)')
  assert.equal(formatText("it's & <ok>"), 'it&#39;s &amp; &lt;ok&gt;')
  assert.equal(formatText('**[x](javascript:alert(1))**'), '<strong>x)</strong>')
})

test('approvedUrl matches the Rust list', () => {
  for (const ok of ['https://github.com/cixxwastaken/larp-rtx/releases', 'https://fluxer.gg/pyn9buDF', 'https://discord.gg/abc',
    'https://discord.com/invite/abc', 'https://www.nvidia.com/en-us/geforce/drivers/', 'https://fluxer.gg:443/x']) {
    assert.ok(approvedUrl(ok), ok)
  }
  for (const bad of ['http://github.com/cixxwastaken/', 'https://github.com/someoneelse/x', 'https://github.com/cixxwastaken.evil.com/',
    'https://user:pw@fluxer.gg/x', 'https://user@fluxer.gg/x', 'https://fluxer.gg:8443/x', 'https://discord.com/channels/1',
    'https://fluxer.gg.evil.com/x', 'https://github.com/cixxwastaken/a,C:/Windows/System32/calc.exe', 'https://github.com/cixxwastaken/a,b',
    'https://github.com/cixxwastaken/[x]', 'javascript:alert(1)', '']) {
    assert.ok(!approvedUrl(bad), bad)
  }
})

test('a button to an unapproved link or unknown tab is dropped, the message kept', () => {
  for (const button of [{ label: 'Go', go: 'link', target: 'https://evil.example/' }, { label: 'Go', go: 'link', target: 'nope' },
    { label: 'Go', go: 'tab', target: 'Play' }, { label: 'Go', go: 'teleport' }, { label: 'Go', go: 'setting', target: 'Bad Key!' },
    { label: '', go: 'updates' }]) {
    const { messages, errors } = one({ ...good, button })
    assert.equal(messages.length, 1, JSON.stringify(button))
    assert.equal(messages[0].button, undefined, JSON.stringify(button))
    assert.equal(errors.length, 1, JSON.stringify(button))
  }
  assert.deepEqual(msg({ button: { label: 'Go', go: 'link', target: 'releases' } }).button, { label: 'Go', action: { go: 'link', target: 'releases' } })
  assert.deepEqual(msg({ button: { label: 'Go', go: 'link', target: 'https://fluxer.gg/x' } }).button.action, { go: 'link', target: 'https://fluxer.gg/x' })
  assert.deepEqual(msg({ button: { label: 'Show me', go: 'setting', target: 'preset' } }).button.action, { go: 'setting', target: 'preset' })
  assert.deepEqual(msg({ button: { label: 'Read', go: 'tab', target: 'News' } }).button.action, { go: 'tab', target: 'News' })
  assert.deepEqual(msg({ button: { label: 'Update', go: 'updates' } }).button.action, { go: 'updates' })
})

test('translations fall back to English', () => {
  const m = msg({ button: { label: 'Show me', go: 'updates' }, translations: { de: { title: 'Schon probiert?' }, fr: 'bad' } })
  assert.deepEqual(localized(m, 'de'), { title: 'Schon probiert?', text: 'Sharper picture.', button: 'Show me' })
  assert.deepEqual(localized(m, 'fr'), { title: good.title, text: 'Sharper picture.', button: 'Show me' })
  assert.deepEqual(localized(m, 'en'), { title: good.title, text: 'Sharper picture.', button: 'Show me' })
  const long = msg({ translations: { de: { title: 'x'.repeat(121), text: 'y'.repeat(281) } } })
  assert.equal(localized(long, 'de').title, good.title)
  assert.equal(localized(long, 'de').text, 'Sharper picture.')
})

test('news is ordered newest first by date, then from, then first seen', () => {
  const { messages } = parseFeed({ version: 1, messages: [
    { ...good, id: 'a', kind: 'news', date: '2026-12-20' },
    { ...good, id: 'b', kind: 'news', when: { from: '2026-12-25' } },
    { ...good, id: 'c', kind: 'news' },
    { ...good, id: 'd', kind: 'banner', date: '2027-01-01' },
    { ...good, id: 'e', kind: 'news', date: '2026-12-27' },
  ] }, LINKS)
  assert.deepEqual(newsOrder(messages, { c: '2026-12-22' }).map(m => m.id), ['e', 'b', 'c', 'a'])
})

test('popups wait for play, installs, updates and first run', () => {
  const idle = { processActive: false, runtimeBusy: false, modsBusy: false, updateInstalling: false, firstRunPending: false }
  assert.equal(canShowPopup(idle), true)
  for (const k of Object.keys(idle)) assert.equal(canShowPopup({ ...idle, [k]: true }), false, k)
})

test('a popup can name its close button, translated, and only a popup', () => {
  const popup = { ...good, kind: 'popup', dismiss: 'Maybe later', translations: { de: { dismiss: 'Vielleicht später' } } }
  const m = one(popup).messages[0]
  assert.equal(m.dismiss, 'Maybe later')
  assert.equal(localized(m, 'de').dismiss, 'Vielleicht später')
  assert.equal(localized(m, 'fr').dismiss, 'Maybe later')
  assert.equal(localized(msg({ kind: 'popup' }), 'en').dismiss, undefined)
  const long = one({ ...popup, dismiss: 'x'.repeat(33) })
  assert.equal(long.messages[0].dismiss, undefined)
  assert.match(long.errors.join('\n'), /close label must be 1 to 32 characters; "Close" is shown/)
  const banner = one({ ...good, dismiss: 'Maybe later' })
  assert.equal(banner.messages[0].dismiss, undefined)
  assert.match(banner.errors.join('\n'), /only a popup has a close label/)
})

test('a news post keeps its tag and summary, translated, within their limits', () => {
  const post = { ...good, kind: 'news', tag: 'Hub', summary: 'Share runs and chat.' }
  const m = msg(post)
  assert.equal(m.tag, 'Hub')
  assert.equal(m.summary, 'Share runs and chat.')
  const de = msg({ ...post, translations: { de: { tag: 'Treffpunkt', summary: 'Läufe teilen.' } } })
  assert.deepEqual(localized(de, 'de'), { title: good.title, text: 'Sharper picture.', tag: 'Treffpunkt', summary: 'Läufe teilen.' })
  assert.deepEqual(localized(de, 'fr'), { title: good.title, text: 'Sharper picture.', tag: 'Hub', summary: 'Share runs and chat.' })
  for (const bad of [{ tag: '' }, { tag: 'x'.repeat(25) }, { summary: '' }, { summary: 'y'.repeat(201) }, { tag: 3 }]) {
    const { messages, errors } = one({ ...good, kind: 'news', ...bad })
    assert.equal(messages.length, 1, JSON.stringify(bad))
    assert.equal(messages[0].tag, undefined, JSON.stringify(bad))
    assert.equal(messages[0].summary, undefined, JSON.stringify(bad))
    assert.equal(errors.length, 1, JSON.stringify(bad))
  }
  assert.equal(msg({ ...good, kind: 'news', tag: 'x'.repeat(24), summary: 'y'.repeat(200) }).summary.length, 200)
})

test('only a news post has a tag or summary', () => {
  const { messages, errors } = one({ ...good, tag: 'Hub', summary: 'No.' })
  assert.equal(messages[0].tag, undefined)
  assert.equal(messages[0].summary, undefined)
  assert.equal(errors.length, 2)
  assert.match(errors.join('\n'), /only a news post/)
})

test('a button can open the Hub tab', () => {
  assert.deepEqual(msg({ button: { label: 'Open the Hub', go: 'tab', target: 'Hub' } }).button.action, { go: 'tab', target: 'Hub' })
})

test('an article gets paragraphs and lists, escaped like formatText', () => {
  assert.equal(formatArticle('First **one**.\nSame paragraph.\n\n- a <b>\n- **b**\n\nLast [GitHub](https://github.com/cixxwastaken/larp-rtx) [bad](https://evil.example)'),
    '<p>First <strong>one</strong>.<br>Same paragraph.</p><ul><li>a &lt;b&gt;</li><li><strong>b</strong></li></ul>' +
    '<p>Last <a href="#" data-live-link="https://github.com/cixxwastaken/larp-rtx">GitHub</a> bad</p>')
  assert.equal(formatArticle('Intro:\n- one\n- two'), '<p>Intro:</p><ul><li>one</li><li>two</li></ul>')
  assert.equal(formatArticle('a\r\n\r\n\r\nb'), '<p>a</p><p>b</p>')
  assert.equal(formatArticle('  '), '')
})

test('relativeDay names today and yesterday only', () => {
  assert.equal(relativeDay('2026-12-28', '2026-12-28'), 'today')
  assert.equal(relativeDay('2026-12-27', '2026-12-28'), 'yesterday')
  assert.equal(relativeDay('2026-12-31', '2027-01-01'), 'yesterday')
  assert.equal(relativeDay('2026-02-28', '2026-03-01'), 'yesterday')
  assert.equal(relativeDay('2026-12-26', '2026-12-28'), undefined)
  assert.equal(relativeDay('2026-12-29', '2026-12-28'), undefined)
  assert.equal(relativeDay('bad', '2026-12-28'), undefined)
})
