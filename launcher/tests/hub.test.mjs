import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { launcherScript, modules } from './launcher-source.mjs'

// Vite resolves extensionless imports, CSS and assets. Keep these tests independent of both.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default {}', shortCircuit: true }
    if (/\.(png|svg|woff2?)(\?.*)?$/.test(specifier)) return { url: 'data:text/javascript,export default ""', shortCircuit: true }
    const local = specifier.startsWith('.') && !context.parentURL?.includes('node_modules') && !/\.(ts|json)$/.test(specifier)
    return next(local ? specifier + '.ts' : specifier, context)
  },
})

// ---- a tiny DOM: enough to build a page with createElement and read it back ----
class FakeNode {
  constructor(tagName) {
    this.tagName = tagName
    this.children = []
    this.attributes = {}
    this.dataset = {}
    this.className = ''
    this.hidden = false
    this.disabled = false
  }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return this.attributes[name] ?? null }
  append(...items) { for (const item of items) this.children.push(typeof item === 'string' ? new FakeText(item) : item) }
  appendChild(item) { this.children.push(item); return item }
  replaceChildren(...items) { this.children = []; this.append(...items) }
  addEventListener() {}
  set textContent(value) { this.children = [new FakeText(String(value))] }
  get textContent() { return this.children.map(child => child.textContent).join('') }
  get scrollHeight() { return 0 }
  set scrollTop(_value) {}
}
class FakeText {
  constructor(text) { this.text = text }
  get textContent() { return this.text }
}
const escapeText = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
function html(node) {
  if (node instanceof FakeText) return escapeText(node.text)
  return `<${node.tagName}>` + node.children.map(html).join('') + `</${node.tagName}>`
}
function elements(node, found = []) {
  if (node instanceof FakeNode) {
    found.push(node)
    for (const child of node.children) elements(child, found)
  }
  return found
}
globalThis.window = globalThis
globalThis.document = {
  documentElement: {},
  hidden: false,
  createElement: tag => new FakeNode(tag),
  createTextNode: text => new FakeText(String(text)),
  addEventListener() {},
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
}

// ---- the Tauri bridge: every command the page sends is recorded ----
const sent = []
let answers = {}
globalThis.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (command, args) => {
    if (command.startsWith('plugin:')) return 1
    sent.push(command)
    const answer = answers[command]
    if (answer instanceof Error) throw answer.message
    return typeof answer === 'function' ? answer(args) : answer
  },
}
const reset = (next = {}) => { sent.length = 0; answers = next }
const refused = (error) => Object.assign(new Error(JSON.stringify(error)), {})

const { shouldConnectChat, showHubTab, canPost } = await import('../src/hub/gate.ts')
const { parseHubError, hubErrorText, chatErrorText } = await import('../src/hub/errors.ts')
const { emptyChat, applyFrame, applyConn } = await import('../src/hub/chat-model.ts')
const { state } = await import('../src/state.ts')
const { setLanguage } = await import('../src/i18n.ts')
await setLanguage('en', null)
const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')

const off = { hardware: false, playtime: false, runs: false }
const joined = { available: true, joined: 'yes', name: 'QuietFalcon-417', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }
const mine = (extra = {}) => { state.hub = { ...joined, ...extra }; return state.hub }

test('shouldConnectChat is true only on the Chat sub-tab while joined', () => {
  const base = { available: true, joined: true, tab: 'Hub', subTab: 'Chat' }
  assert.equal(shouldConnectChat(base), true)
  for (const change of [
    { available: false }, { joined: false }, { tab: 'Settings' }, { tab: 'News' },
    { subTab: 'Results' }, { subTab: 'Leaderboards' }, { subTab: 'Me' }, { subTab: '' },
  ]) assert.equal(shouldConnectChat({ ...base, ...change }), false, JSON.stringify(change))
  // A hidden window holds no socket.
  assert.equal(shouldConnectChat({ ...base, visible: false }), false)
  assert.equal(shouldConnectChat({ ...base, visible: true }), true)
})

test('the Hub tab, Post button and Settings row are hidden without a hub address', async () => {
  assert.equal(showHubTab(false), false)
  assert.equal(showHubTab(true), true)
  for (const joinedNow of [true, false]) for (const banned of [true, false]) for (const postable of [true, false]) {
    assert.equal(canPost({ available: false, joined: joinedNow, banned, postable }), false)
    assert.equal(canPost({ available: true, joined: joinedNow, banned, postable }), joinedNow && !banned && postable)
  }
  const { renderLauncherRows } = await import('../src/pages/settings-launcher-rows.ts')
  state.config = { rememberWindowState: true }
  state.hub = { available: false, joined: 'no', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }
  assert.doesNotMatch(renderLauncherRows(), /data-row-key="hubAccount"/)
  state.hub = { available: true, joined: 'yes', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }
  const rows = renderLauncherRows()
  assert.match(rows, /data-row-key="hubAccount"/)
  for (const label of ['Back up my hub key', 'Restore a hub key', 'Delete my hub account', 'Copy my hub ID', 'Anyone who has this file can use your hub name.']) {
    assert.ok(rows.includes(label), label)
  }
  // Before joining there is nothing to back up or delete; Restore stays.
  state.hub = { available: true, joined: 'no', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }
  const before = renderLauncherRows()
  assert.ok(before.includes('Restore a hub key'))
  assert.ok(!before.includes('Delete my hub account'))
  assert.match(source('shell.ts'), /showHubTab\(state\.hub\.available\)/)
})

test('hub errors are parsed from the Rust JSON and shown translated, never raw', () => {
  const busy = parseHubError('{"kind":"busy"}')
  assert.equal(busy.kind, 'busy')
  assert.equal(hubErrorText(busy), 'The hub is busy right now. Try again after midnight UTC.')
  assert.equal(parseHubError('{"kind":"offline"}').kind, 'offline')
  const wait = parseHubError('{"kind":"refused","status":429,"reason":"wait","nextDay":"2027-01-20"}')
  assert.deepEqual([wait.kind, wait.status, wait.nextDay], ['refused', 429, '2027-01-20'])
  assert.equal(hubErrorText(wait), 'You can rename again on 2027-01-20')
  assert.equal(parseHubError('{"kind":"unreadable"}').kind, 'unreadable')
  assert.equal(parseHubError('{"kind":"notJoined"}').kind, 'notJoined')
  assert.equal(parseHubError('{"kind":"unavailable"}').kind, 'unavailable')
  // Not JSON, or JSON of the wrong shape: a generic local failure that echoes nothing.
  for (const raw of ['boom <b>x</b>', '', '[1]', '{"kind":"nope"}', null, undefined, 42]) {
    const error = parseHubError(raw)
    assert.equal(error.kind, 'local', String(raw))
    assert.ok(!hubErrorText(error).includes('boom'), String(raw))
  }
  // A local reason (English text from Rust) is never shown as it came.
  assert.ok(!hubErrorText(parseHubError('{"kind":"local","reason":"secret path C:\\\\x"}')).includes('secret'))
  // A bad nextDay is dropped instead of shown.
  assert.doesNotMatch(hubErrorText(parseHubError('{"kind":"refused","status":429,"reason":"wait","nextDay":"<img>"}')), /img/)
  for (const status of [400, 401, 403, 404, 409, 429, 500]) {
    const text = hubErrorText(parseHubError(JSON.stringify({ kind: 'refused', status, reason: 'weird <reason>' })))
    assert.ok(text && !text.includes('weird'), String(status))
  }
  assert.ok(chatErrorText('muted').length > 0)
  assert.equal(chatErrorText('busy'), 'The hub is busy right now. Try again after midnight UTC.')
  assert.ok(!chatErrorText('<img src=x>').includes('<'))
})

test('the chat model replaces its list on history and applies each frame', () => {
  let chat = emptyChat()
  const a = { id: 'a1', from: 'k1', name: 'QuietFalcon-417', minute: '2026-12-28T10:00', text: 'one' }
  const b = { id: 'b2', from: 'k2', name: 'BoldOtter-100', minute: '2026-12-28T10:01', text: 'two' }
  chat = applyFrame(chat, { type: 'history', messages: [a, b], slow: 5, locked: false, you: { name: 'QuietFalcon-417', mod: true } })
  assert.deepEqual(chat.messages.map(m => m.id), ['a1', 'b2'])
  assert.deepEqual([chat.slow, chat.locked, chat.mod, chat.you], [5, false, true, 'QuietFalcon-417'])
  chat = applyFrame(chat, { type: 'message', message: { id: 'c3', from: 'k1', name: 'x', minute: 'm', text: 'three' } })
  assert.deepEqual(chat.messages.map(m => m.id), ['a1', 'b2', 'c3'])
  // A reconnect sends the history again: replaced, never appended or doubled.
  chat = applyFrame(chat, { type: 'history', messages: [b], slow: 0, locked: true, you: { name: 'QuietFalcon-417', mod: false } })
  assert.deepEqual(chat.messages.map(m => m.id), ['b2'])
  assert.deepEqual([chat.slow, chat.locked, chat.mod], [0, true, false])
  // The same message twice is shown once.
  chat = applyFrame(applyFrame(chat, { type: 'message', message: a }), { type: 'message', message: a })
  assert.deepEqual(chat.messages.map(m => m.id), ['b2', 'a1'])
  chat = applyFrame(chat, { type: 'deleted', id: 'b2' })
  assert.deepEqual(chat.messages.map(m => m.id), ['a1'])
  chat = applyFrame(chat, { type: 'state', slow: 30, locked: false })
  assert.deepEqual([chat.slow, chat.locked], [30, false])
  chat = applyFrame(chat, { type: 'error', code: 'rate' })
  assert.equal(chat.error, 'rate')
  chat = applyFrame(chat, { type: 'reported', id: 'a1' })
  assert.ok(chat.reported.includes('a1'))
  chat = applyFrame(chat, { type: 'renamed', from: 'k1', name: 'NewName-123' })
  assert.equal(chat.messages[0].name, 'NewName-123')
  // Unknown frames and junk change nothing.
  assert.equal(applyFrame(chat, { type: 'surprise' }), chat)
  assert.equal(applyFrame(chat, null), chat)
  // At most 500 are kept.
  let many = emptyChat()
  for (let i = 0; i < 520; i++) many = applyFrame(many, { type: 'message', message: { id: 'm' + i, from: 'k', name: 'n', minute: 'm', text: 't' } })
  assert.equal(many.messages.length, 500)
  assert.equal(many.messages.at(-1).id, 'm519')
})

test('the socket states show as connection states, and a 401 means signed out', () => {
  let chat = emptyChat()
  chat = applyConn(chat, { state: 'connecting' })
  assert.equal(chat.conn, 'connecting')
  chat = applyConn(chat, { state: 'open' })
  assert.equal(chat.conn, 'open')
  chat = applyConn(chat, { state: 'retrying', retryIn: 5 })
  assert.deepEqual([chat.conn, chat.retryIn], ['retrying', 5])
  chat = applyConn(chat, { state: 'busy' })
  assert.equal(chat.conn, 'busy')
  chat = applyConn(chat, { state: 'closed', error: { kind: 'refused', status: 401 } })
  assert.deepEqual([chat.conn, chat.signedOut], ['closed', true])
  chat = applyConn(emptyChat(), { state: 'closed', reason: 'banned' })
  assert.deepEqual([chat.conn, chat.signedOut, chat.closedReason], ['closed', false, 'banned'])
  chat = applyConn(emptyChat(), { state: 'closed', error: { kind: 'notJoined' } })
  assert.equal(chat.signedOut, false)
  // Opening again clears a sign-out.
  chat = applyConn(applyConn(emptyChat(), { state: 'closed', error: { kind: 'refused', status: 401 } }), { state: 'connecting' })
  assert.equal(chat.signedOut, false)
})

test('chat text is escaped: a message is literal text, never an element', async () => {
  const { drawMessages } = await import('../src/pages/hub-chat.ts')
  const attack = '<img src=x onerror=alert(1)>'
  const list = new FakeNode('div')
  drawMessages(list, [
    { id: 'a1', from: 'k1', name: '<b>EvilName-1</b>', minute: '2026-12-28T10:00', text: attack },
    { id: 'b2', from: 'k2', name: 'BoldOtter-100', minute: '2026-12-28T10:01', text: 'https://example.com/x' },
  ], { mod: true, reported: [], you: 'BoldOtter-100' })
  const out = html(list)
  assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'), out)
  assert.ok(out.includes('&lt;b&gt;EvilName-1&lt;/b&gt;'), out)
  assert.deepEqual(elements(list).filter(node => ['img', 'b', 'a', 'script'].includes(node.tagName)), [])
  // Links stay plain text.
  assert.ok(out.includes('https://example.com/x'))
  assert.ok(!elements(list).some(node => node.tagName === 'a'))
  // The same goes for the profile and run rows of the other tabs.
  const { drawRunRows } = await import('../src/pages/hub.ts')
  const runs = new FakeNode('div')
  drawRunRows(runs, [{ id: 1, name: attack, day: '2026-12-28', boardGroup: attack, gpu: attack, fpsMean: 60, capped: false, unusual: true, profileLinked: true, body: {} }])
  assert.ok(html(runs).includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.deepEqual(elements(runs).filter(node => node.tagName === 'img'), [])
})

test('no hub file builds markup from a string', () => {
  const files = readdirSync(new URL('../src/', import.meta.url), { recursive: true })
    .map(path => path.replaceAll('\\', '/'))
    .filter(path => /^(hub\/[^/]+|pages\/hub[^/]*)\.ts$/.test(path))
  assert.ok(files.length >= 6, files.join())
  for (const file of files) assert.doesNotMatch(source(file), /innerHTML|insertAdjacentHTML|outerHTML|document\.write/, file)
  const conf = readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')
  assert.match(conf, /connect-src ipc: http:\/\/ipc\.localhost"/)
  assert.doesNotMatch(conf, /"csp": "[^"]*(https:|wss?:)/)
})

test('the hub page makes no invoke other than hub_status before Join is pressed', async () => {
  const hub = await import('../src/pages/hub.ts')
  reset({ hub_status: { available: true, joined: 'no', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }, hub_runs: { runs: [], more: false } })
  state.hub = { available: true, joined: 'no', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }
  state.tab = 'Hub'
  state.subTab = 'Chat'
  const root = new FakeNode('div')
  await hub.enterHub()
  hub.drawHub(root)
  await hub.refreshHubStatus()
  const out = html(root)
  assert.ok(out.includes('Join the hub'), out)
  assert.ok(out.includes('a random name, a public key, and only what you choose to share'))
  assert.ok(out.includes('The hub is never linked to performance reports.'))
  assert.deepEqual([...new Set(sent)].filter(command => command !== 'hub_status'), [])
  // Chat does not connect either.
  const chat = await import('../src/pages/hub-chat.ts')
  await chat.syncChat()
  assert.deepEqual([...new Set(sent)].filter(command => command !== 'hub_status'), [])
  // Join sends exactly the join.
  answers.hub_join = { ...joined }
  await hub.joinHub()
  assert.ok(sent.includes('hub_join'))
  assert.equal(state.hub.joined, 'yes')
})

test('an unreadable key offers Restore and a confirmed Start over', async () => {
  const hub = await import('../src/pages/hub.ts')
  state.hub = { available: true, joined: 'unreadable', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }
  const root = new FakeNode('div')
  hub.drawHub(root)
  const out = html(root)
  assert.ok(out.includes('Restore a hub key') && out.includes('Start over'), out)
  assert.ok(!out.includes('Join the hub'))
  assert.match(source('hub/account.ts'), /confirmAction\([\s\S]*hub_start_over|startOver[\s\S]*confirmAction/)
})

test('leaving the Hub page, the Chat sub-tab or hiding the window closes chat', async () => {
  const chat = await import('../src/pages/hub-chat.ts')
  reset({ hub_chat_open: undefined, hub_chat_close: undefined })
  mine()
  state.tab = 'Hub'
  state.subTab = 'Chat'
  document.hidden = false
  await chat.syncChat()
  await chat.syncChat()
  assert.deepEqual(sent, ['hub_chat_open'], 'one open however often the page redraws')
  state.subTab = 'Results'
  await chat.syncChat()
  assert.deepEqual(sent, ['hub_chat_open', 'hub_chat_close'])
  state.subTab = 'Chat'
  await chat.syncChat()
  state.tab = 'Settings'
  await chat.syncChat()
  assert.deepEqual(sent.slice(2), ['hub_chat_open', 'hub_chat_close'])
  state.tab = 'Hub'
  await chat.syncChat()
  document.hidden = true
  await chat.syncChat()
  assert.deepEqual(sent.slice(4), ['hub_chat_open', 'hub_chat_close'])
  document.hidden = false
  await chat.syncChat()
  assert.equal(sent.at(-1), 'hub_chat_open')
  // Leaving without a redraw in between (the shell calls this on every tab change).
  state.tab = 'Logs'
  await chat.syncChat()
  assert.equal(sent.at(-1), 'hub_chat_close')
  await chat.syncChat()
  assert.equal(sent.filter(command => command === 'hub_chat_close').length, 4, 'closing twice sends one close')
  // The shell syncs on every pane draw, and the window's visibility is watched.
  assert.match(source('shell.ts'), /syncChat\(\)/)
  assert.match(source('pages/hub-chat.ts'), /visibilitychange/)
})

test('hub page shows the busy notice and keeps other tabs working', async () => {
  const hub = await import('../src/pages/hub.ts')
  reset({ hub_open: new Error(JSON.stringify({ kind: 'busy' })) })
  mine()
  state.tab = 'Hub'
  state.subTab = 'Results'
  const root = new FakeNode('div')
  await hub.enterHub()
  hub.drawHub(root)
  hub.drawHub(root)
  hub.drawHub(root)
  assert.ok(html(root).includes('The hub is busy right now. Try again after midnight UTC.'), html(root))
  // Drawing again does not retry, and nothing loops on a timer.
  assert.equal(sent.filter(command => command === 'hub_open').length, 1)
  // Other tabs do not look at the hub at all.
  state.tab = 'News'
  const { newsPage } = await import('../src/pages/news.ts')
  assert.doesNotThrow(() => newsPage.render())
  // The explicit Try again button asks once more.
  state.tab = 'Hub'
  answers.hub_open = { ...joined }
  await hub.enterHub(true)
  assert.equal(sent.filter(command => command === 'hub_open').length, 2)
  hub.drawHub(root)
  assert.ok(!html(root).includes('The hub is busy'))
})

test('Join again is offered from the joinUnconfirmed flag alone', async () => {
  const hub = await import('../src/pages/hub.ts')
  state.tab = 'Hub'
  state.subTab = 'Results'
  // A failed sign-in without the flag is only an error: no Join screen.
  reset({ hub_open: new Error(JSON.stringify({ kind: 'refused', status: 401 })) })
  mine({ name: undefined })
  const plain = new FakeNode('div')
  await hub.enterHub()
  hub.drawHub(plain)
  assert.ok(!html(plain).includes('Join the hub'), html(plain))
  // With the flag, Join shows even when sign-in worked.
  reset({ hub_open: { ...joined, joinUnconfirmed: true }, hub_runs: { runs: [], more: false } })
  mine({ joinUnconfirmed: true })
  const kept = new FakeNode('div')
  await hub.enterHub()
  state.hub = { ...joined, joinUnconfirmed: true }
  hub.drawHub(kept)
  assert.ok(html(kept).includes('Join the hub'))
})

test('the share switches render from the status and nothing uses localStorage', async () => {
  const hub = await import('../src/pages/hub.ts')
  mine({ sharing: { hardware: true, playtime: false, runs: true } })
  state.subTab = 'Me'
  const root = new FakeNode('div')
  hub.drawHub(root)
  const boxes = elements(root).filter(node => node.dataset.hubShare)
  assert.deepEqual(boxes.map(box => [box.dataset.hubShare, box.checked]), [['hardware', true], ['playtime', false], ['runs', true]])
  mine()
  hub.drawHub(root)
  assert.deepEqual(elements(root).filter(node => node.dataset.hubShare).map(box => box.checked), [false, false, false])
  // A change goes through hub_set_sharing and the answer is the new truth.
  reset({ hub_set_sharing: { ...joined, sharing: { hardware: true, playtime: false, runs: false } }, hub_profile: { name: 'QuietFalcon-417' } })
  state.tab = 'Hub'
  await hub.shareChanged('hardware', true)
  assert.ok(sent.includes('hub_set_sharing'))
  assert.equal(state.hub.sharing.hardware, true)
  for (const file of ['pages/hub.ts', 'pages/hub-chat.ts', 'hub/api.ts', 'hub/account.ts']) assert.doesNotMatch(source(file), /localStorage|sessionStorage/, file)
})

test('a kept key that was never confirmed still offers Join, with no sub-tabs, chat, Post or sign-in behind it', async () => {
  const hub = await import('../src/pages/hub.ts')
  const chat = await import('../src/pages/hub-chat.ts')
  const { joinedConfirmed } = await import('../src/hub/gate.ts')
  reset({ hub_open: { ...joined } })
  mine({ name: undefined, joinUnconfirmed: true })
  state.tab = 'Hub'
  state.subTab = 'Chat'
  document.hidden = false
  state.starting = false
  assert.equal(joinedConfirmed(state.hub), false)
  await chat.syncChat()
  await hub.enterHub()
  const root = new FakeNode('div')
  hub.drawHub(root)
  assert.ok(html(root).includes('Join the hub'), html(root))
  assert.deepEqual(sent, [], 'no hub_chat_open, no hub_open')
  assert.match(source('shell.ts'), /joinedConfirmed\(state\.hub\) \? \['Chat'/)
  const post = benchmarkDetail(state.hub, { id: 'run-1', started: 1, passes: [], track: 'atlantic', variant: 0, settings: {}, postable: true, adapter: null, vodka: '1', virage: '0.7.3', duration: null, message: null })
  assert.doesNotMatch(post, /data-bench-post/)
  answers.hub_join = { ...joined }
  await hub.joinHub()
  assert.ok(sent.includes('hub_join'))
  assert.equal(joinedConfirmed(state.hub), true)
})

test('Sign in again and Try again appear when the socket state changes, without a redraw', async () => {
  const chat = await import('../src/pages/hub-chat.ts')
  reset({ hub_chat_open: undefined, hub_chat_close: undefined })
  mine()
  state.tab = 'Hub'
  state.subTab = 'Chat'
  document.hidden = false
  state.starting = false
  const root = new FakeNode('div')
  chat.drawChat(root)
  const labels = () => elements(root).filter(node => node.tagName === 'button').map(node => node.textContent)
  assert.ok(!labels().includes('Sign in again') && !labels().includes('Try again'))
  chat.onChatState({ state: 'closed', error: { kind: 'refused', status: 401 } })
  assert.ok(labels().includes('Sign in again'), labels().join())
  chat.onChatState({ state: 'connecting' })
  assert.ok(!labels().includes('Sign in again'))
  chat.onChatState({ state: 'busy' })
  assert.ok(labels().includes('Try again'))
  chat.onChatState({ state: 'open' })
  assert.ok(!labels().includes('Try again'))
})

test('a launch closes the chat, and chat stays closed while a game or benchmark runs', async () => {
  const chat = await import('../src/pages/hub-chat.ts')
  reset({ hub_chat_open: undefined, hub_chat_close: undefined })
  mine()
  state.tab = 'Hub'
  state.subTab = 'Chat'
  document.hidden = false
  state.starting = false
  state.process = undefined
  state.benchmarkActive = false
  await chat.syncChat()
  assert.equal(sent.at(-1), 'hub_chat_open')
  // The window may not report hidden on minimize: the launch itself closes it.
  state.starting = true
  await chat.syncChat()
  assert.equal(sent.at(-1), 'hub_chat_close')
  // A redraw while the game runs does not reopen it.
  state.starting = false
  state.process = { active: true }
  await chat.syncChat()
  state.benchmarkActive = true
  state.process = undefined
  await chat.syncChat()
  assert.deepEqual(sent, ['hub_chat_open', 'hub_chat_close'])
  state.benchmarkActive = false
  await chat.syncChat()
  assert.equal(sent.at(-1), 'hub_chat_open')
  assert.match(source('shell.ts'), /function updateChrome\(\): void \{[^}]*syncChat\(\)/)
  state.tab = 'Settings'
  await chat.syncChat()
})

test('a rename wait names the day it works again', async () => {
  const hub = await import('../src/pages/hub.ts')
  reset({ hub_rename: new Error(JSON.stringify({ kind: 'refused', status: 429, reason: 'wait', nextDay: '2027-01-20' })) })
  mine()
  await hub.renameHub()
  assert.equal(hub.hubUi.message, 'You can rename again on 2027-01-20')
})

// ---- the Benchmark page's Post button, through the page's own source ----
function benchmarkDetail(hubState, run) {
  const api = runInNewContext(launcherScript(
    modules.find(module => module.fileName === 'pages/benchmark.ts').statements
      .filter(node => !ts.isImportDeclaration(node))
      .map(node => node.getText().replace(/^export /, '')).join('\n') + '\n;({ renderDetail })'),
  {
    esc: String, t: (text, ...args) => text.replace(/\{(\d)\}/g, (_, i) => args[i]), tx: (text, ...args) => text.replace(/\{(\d)\}/g, (_, i) => args[i]),
    getLanguage: () => 'en', icons: {}, virageIcon: '', backendText: String, canPost, joinedConfirmed: hub => hub.joined === 'yes' && !hub.joinUnconfirmed, hub: hubState,
    isBusyProcess: () => false, shadersReady: () => true, resolutionOptions: () => [], formatChoiceLabel: String,
    config: { paths: {}, launch: {} }, values: {}, definitions: new Map(), updateChrome() {},
  })
  return api.renderDetail(run)
}

test('Post to hub shows the exact copy and is hidden for unpostable runs', () => {
  const run = { id: 'run-1', started: 1, passes: [], track: 'atlantic', variant: 0, settings: {}, postable: true, adapter: null, vodka: '1', virage: '0.7.3', duration: null, message: null }
  const on = { available: true, joined: 'yes', moderator: false, banned: false, sharing: off, joinUnconfirmed: false }
  const shown = benchmarkDetail(on, run)
  assert.match(shown, /data-bench-post="run-1"/)
  assert.ok(shown.includes("Posts this run with your PC's hardware under your hub name."))
  assert.match(shown, />Post to hub</)
  for (const [hubState, change] of [
    [on, { postable: false }],
    [{ ...on, joined: 'no' }, {}],
    [{ ...on, joined: 'unreadable' }, {}],
    [{ ...on, banned: true }, {}],
    [{ ...on, available: false }, {}],
  ]) {
    const hidden = benchmarkDetail(hubState, { ...run, ...change })
    assert.doesNotMatch(hidden, /data-bench-post/)
    assert.ok(!hidden.includes('Posts this run'))
  }
})
