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
  addEventListener(type, listener) { (this.listeners ??= {})[type] = listener }
  querySelector() { return null }
  remove() {}
  // The confirm dialog: answered by the test through `confirmAnswer`, and kept in `dialogs` to read its text.
  showModal() {
    dialogs.push(this)
    this.returnValue = confirmAnswer ? 'confirm' : 'cancel'
    queueMicrotask(() => this.listeners?.close?.())
  }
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
const dialogs = []
let confirmAnswer = false
// Elements a test puts "on the page" for code that reads them by id.
const byId = new Map()
globalThis.window = globalThis
globalThis.document = {
  documentElement: {},
  hidden: false,
  body: { append() {} },
  createElement: tag => new FakeNode(tag),
  createTextNode: text => new FakeText(String(text)),
  addEventListener() {},
  getElementById: id => byId.get(id) ?? null,
  querySelector: () => null,
  querySelectorAll: () => [],
}

// ---- the Tauri bridge: every command the page sends is recorded ----
const sent = []
const sentArgs = []
const plugins = []
let answers = {}
globalThis.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (command, args) => {
    if (command.startsWith('plugin:')) {
      plugins.push(command)
      return command === 'plugin:dialog|open' ? (answers['plugin:dialog|open'] ?? null) : 1
    }
    sent.push(command)
    sentArgs.push({ command, args })
    const answer = answers[command]
    if (answer instanceof Error) throw answer.message
    return typeof answer === 'function' ? answer(args) : answer
  },
}
const reset = (next = {}) => { sent.length = 0; sentArgs.length = 0; plugins.length = 0; dialogs.length = 0; byId.clear(); confirmAnswer = false; answers = next }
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

// ---- the final review's fix wave ----

const buttons = root => elements(root).filter(node => node.tagName === 'button')
const labelsOf = root => buttons(root).map(node => node.textContent)

test('a key whose account is gone offers Join again with the same key, and joining clears it', async () => {
  const hub = await import('../src/pages/hub.ts')
  const gone = parseHubError('{"kind":"gone"}')
  assert.equal(gone.kind, 'gone')
  assert.ok(!/Something went wrong|signed out/.test(hubErrorText(gone)), hubErrorText(gone))
  reset({ hub_open: new Error(JSON.stringify({ kind: 'gone' })) })
  mine()
  state.tab = 'Hub'
  state.subTab = 'Chat'
  await hub.enterHub()
  const root = new FakeNode('div')
  hub.drawHub(root)
  assert.ok(html(root).includes('Your hub account is gone'), html(root))
  const join = buttons(root).find(node => node.textContent === 'Join again with the same key')
  assert.equal(join?.dataset.hub, 'join')
  // Delete stays possible from here (it forgets the key when the hub has no account).
  assert.ok(buttons(root).some(node => node.dataset.hubAccount === 'delete'))
  answers.hub_join = { ...joined }
  await hub.joinHub()
  assert.ok(sent.includes('hub_join'))
  hub.drawHub(root)
  assert.ok(!html(root).includes('Your hub account is gone'))
})

test('a failed join and a delete take the status from Rust instead of patching it', async () => {
  const hub = await import('../src/pages/hub.ts')
  const { deleteAccount } = await import('../src/hub/account.ts')
  state.tab = 'Hub'
  state.subTab = 'Chat'
  // Offline: Rust kept the key and marked it unconfirmed; the page shows what Rust says.
  reset({ hub_join: new Error(JSON.stringify({ kind: 'offline' })), hub_status: { ...joined, joinUnconfirmed: true } })
  state.hub = { ...joined, joined: 'no' }
  await hub.joinHub()
  assert.deepEqual(sent.slice(0, 2), ['hub_join', 'hub_status'])
  assert.equal(state.hub.joined, 'yes')
  assert.equal(state.hub.joinUnconfirmed, true)
  // Delete: the fresh status (sharing reset too), not a hand-made one.
  reset({ hub_delete_account: undefined, hub_status: { ...joined, joined: 'no', name: undefined, sharing: off } })
  mine({ sharing: { hardware: true, playtime: true, runs: true } })
  confirmAnswer = true
  await deleteAccount()
  assert.deepEqual(sent, ['hub_delete_account', 'hub_status'])
  assert.equal(state.hub.joined, 'no')
  assert.deepEqual(state.hub.sharing, off)
})

test('chat closed because the account is gone offers Join again, which rejoins and reconnects', async () => {
  const chat = await import('../src/pages/hub-chat.ts')
  reset({ hub_chat_open: undefined, hub_chat_close: undefined })
  mine()
  state.tab = 'Hub'
  state.subTab = 'Chat'
  document.hidden = false
  state.starting = false
  const root = new FakeNode('div')
  chat.drawChat(root)
  chat.onChatState({ state: 'closed', error: { kind: 'gone' } })
  const rejoin = buttons(root).find(node => node.textContent === 'Join again with the same key')
  assert.ok(rejoin, labelsOf(root).join())
  assert.ok(!labelsOf(root).includes('Sign in again'))
  answers.hub_join = { ...joined }
  await chat.chatClick(rejoin)
  assert.ok(sent.includes('hub_join'))
  assert.equal(sent.at(-1), 'hub_chat_open')
  chat.onChatState({ state: 'connecting' })
  assert.ok(!labelsOf(root).includes('Join again with the same key'))
})

test('Restore asks first when this PC already has a key, and not before joining', async () => {
  const { restoreKey } = await import('../src/hub/account.ts')
  reset({ hub_import_key: { ...joined } })
  mine()
  confirmAnswer = false
  await restoreKey()
  assert.equal(dialogs.length, 1)
  assert.ok(String(dialogs[0].innerHTML).includes('This replaces the hub key on this PC. Back up the current one first.'), dialogs[0].innerHTML)
  assert.deepEqual(plugins, [], 'no file dialog after Cancel')
  assert.deepEqual(sent, [])
  // Confirmed: the file dialog opens, and the pick is imported.
  confirmAnswer = true
  answers['plugin:dialog|open'] = 'C:/backup.json'
  await restoreKey()
  assert.ok(plugins.includes('plugin:dialog|open'))
  assert.deepEqual(sent, ['hub_import_key'])
  // Not joined: nothing to lose, no question.
  reset({ hub_import_key: { ...joined } })
  state.hub = { ...joined, joined: 'no' }
  await restoreKey()
  assert.equal(dialogs.length, 0)
  assert.ok(plugins.includes('plugin:dialog|open'))
})

test('Ban asks first, and moderators can unban by hub ID', async () => {
  const chat = await import('../src/pages/hub-chat.ts')
  reset({ hub_chat_mod: undefined })
  const ban = new FakeNode('button')
  Object.assign(ban.dataset, { hubChat: 'ban', key: 'KBAD', name: 'BadFox-666' })
  confirmAnswer = false
  await chat.chatClick(ban)
  assert.equal(dialogs.length, 1)
  assert.ok(String(dialogs[0].innerHTML).includes('BadFox-666'))
  assert.deepEqual(sent, [], 'cancelled: nothing sent')
  confirmAnswer = true
  await chat.chatClick(ban)
  assert.deepEqual(sentArgs.map(c => c.args.frame), [{ type: 'mod', action: 'ban', key: 'KBAD' }])
  // The moderator bar has an Unban control.
  chat.onChatFrame({ type: 'history', messages: [], slow: 0, locked: false, you: { name: 'ModFox-001', mod: true, key: 'KMOD' } })
  const root = new FakeNode('div')
  chat.drawChat(root)
  const unban = buttons(root).find(node => node.textContent === 'Unban')
  assert.equal(unban?.dataset.hubChat, 'unban')
  const field = new FakeNode('input')
  field.value = '  KBAD  '
  byId.set('hub-unban', field)
  await chat.chatClick(unban)
  assert.deepEqual(sentArgs.at(-1).args.frame, { type: 'mod', action: 'unban', key: 'KBAD' })
  assert.equal(dialogs.length, 2, 'unban needs no question')
})

test('own messages stay own after a rename, by key for moderators and by the new name for players', async () => {
  const { drawMessages } = await import('../src/pages/hub-chat.ts')
  const reportButtons = list => buttons(list).filter(node => node.dataset.hubChat === 'report').map(node => node.dataset.id)
  // A player: the room sends no keys, and tells the renamed player's own socket it is them.
  let chat = applyFrame(emptyChat(), { type: 'history', messages: [{ id: 'a1', name: 'QuietFalcon-417', minute: 'm', text: 'mine' }, { id: 'b2', name: 'BoldOtter-100', minute: 'm', text: 'theirs' }], you: { name: 'QuietFalcon-417', mod: false } })
  chat = applyFrame(chat, { type: 'renamed', ids: ['a1'], name: 'NewName-123', you: true })
  assert.equal(chat.you, 'NewName-123')
  assert.deepEqual(chat.messages.map(m => m.name), ['NewName-123', 'BoldOtter-100'])
  const list = new FakeNode('div')
  drawMessages(list, chat.messages, { mod: false, reported: [], you: chat.you })
  assert.deepEqual(reportButtons(list), ['b2'])
  // Someone else's rename changes their messages, not who you are.
  chat = applyFrame(chat, { type: 'renamed', ids: ['b2'], name: 'CalmHeron-512' })
  assert.deepEqual([chat.you, chat.messages[1].name], ['NewName-123', 'CalmHeron-512'])
  // A moderator compares by key, whatever the name says.
  let modChat = applyFrame(emptyChat(), { type: 'history', messages: [{ id: 'c3', from: 'KMOD', name: 'OldModName-001', minute: 'm', text: 'x' }], you: { name: 'ModFox-001', mod: true, key: 'KMOD' } })
  assert.equal(modChat.youKey, 'KMOD')
  const modList = new FakeNode('div')
  drawMessages(modList, modChat.messages, { mod: true, reported: [], you: modChat.you, youKey: modChat.youKey })
  assert.deepEqual(reportButtons(modList), [])
  // A deleted player's messages lose the key in the moderator's view too; Delete still works on them, mute and ban do not.
  modChat = applyFrame(applyFrame(modChat, { type: 'message', message: { id: 'd4', from: 'KGONE', name: 'Gone-404', minute: 'm', text: 'y' } }), { type: 'renamed', ids: ['d4'], name: 'deleted player' })
  assert.deepEqual(modChat.messages.at(-1), { id: 'd4', from: undefined, name: 'deleted player', minute: 'm', text: 'y' })
  drawMessages(modList, modChat.messages, { mod: true, reported: [], you: modChat.you, youKey: modChat.youKey })
  const actions = buttons(modList).filter(node => node.dataset.id === 'd4' || node.dataset.key === 'KGONE').map(node => node.dataset.hubChat)
  assert.deepEqual(actions, ['report', 'delete'])
})

test('the Results sort starts on frame rate, the same as the dropdown shows', async () => {
  const hub = await import('../src/pages/hub.ts')
  assert.equal(hub.hubUi.query.sort, 'fps')
  reset({ hub_runs: { runs: [], more: false } })
  mine()
  state.tab = 'Hub'
  state.subTab = 'Results'
  hub.hubUi.loaded = ''
  await hub.loadSub()
  assert.equal(sentArgs.find(c => c.command === 'hub_runs').args.query.sort, 'fps')
})

test('board groups are shown as words, and Results can filter by VIrage version', async () => {
  const hub = await import('../src/pages/hub.ts')
  const { boardGroupText } = await import('../src/hub/board-group.ts')
  const group = 'atlantic-day-night|0.7.3|series-s|2560x1440|dlss|quality|high|on|off'
  const text = boardGroupText(group)
  assert.ok(!text.includes('|'), text)
  for (const part of ['Atlantic Day Night', 'VIrage 0.7.3', 'Series S', '2560×1440', 'DLSS', 'Quality']) assert.ok(text.includes(part), part + ' in ' + text)
  // Something not shaped like a board group is shown as it came (still as text).
  assert.equal(boardGroupText('odd'), 'odd')
  const runs = new FakeNode('div')
  hub.drawRunRows(runs, [{ id: 1, name: 'AnnFox-101', day: '2026-12-28', boardGroup: group, gpu: 'RTX 5070', fpsMean: 60, capped: false, unusual: false, profileLinked: false, body: {} }])
  assert.ok(html(runs).includes(text) && !html(runs).includes(group))
  // The VIrage filter is drawn and sent.
  mine()
  state.tab = 'Hub'
  state.subTab = 'Results'
  const root = new FakeNode('div')
  hub.drawHub(root)
  assert.ok(elements(root).some(node => node.attributes.id === 'hub-f-virage' || node.id === 'hub-f-virage'), html(root))
  assert.ok(html(root).includes('VIrage version'))
  reset({ hub_runs: { runs: [], more: false } })
  const virage = new FakeNode('input')
  virage.value = '0.7.3'
  byId.set('hub-f-virage', virage)
  await hub.searchRuns()
  assert.equal(sentArgs.find(c => c.command === 'hub_runs').args.query.virage, '0.7.3')
  // The leaderboard picker shows the words too.
  hub.hubUi.groups = [{ boardGroup: group, runs: 3 }]
  hub.hubUi.group = group
  state.subTab = 'Leaderboards'
  hub.drawHub(root)
  const option = elements(root).find(node => node.tagName === 'option')
  assert.equal(option.textContent, text)
  assert.equal(option.attributes.value, group)
})

test('known local failures read as themselves, and a profile shows no driver or thread count', async () => {
  const hub = await import('../src/pages/hub.ts')
  assert.equal(hubErrorText(parseHubError('{"kind":"local","reason":"notBackup"}')), 'That file is not a hub key backup.')
  assert.match(hubErrorText(parseHubError('{"kind":"local","reason":"unpostable"}')), /can't be posted/)
  assert.equal(hubErrorText(parseHubError('{"kind":"local","reason":"C:\\\\secret"}')), 'Something went wrong on this PC.')
  mine()
  state.tab = 'Hub'
  state.subTab = 'Results'
  hub.hubUi.profile = { name: 'AnnFox-101', runsPosted: 0, hardware: { gpu: 'RTX 5070', cpu: 'Ryzen', logicalCores: 32, driver: '576.80', ramGb: 64 } }
  const root = new FakeNode('div')
  hub.drawHub(root)
  hub.hubUi.profile = undefined
  const out = html(root)
  assert.ok(out.includes('RTX 5070') && out.includes('64'), out)
  assert.ok(!out.includes('Threads') && !out.includes('576.80') && !out.includes('>32<'), out)
})

test('the Me tab says when a sharing change has not reached the hub yet', async () => {
  const hub = await import('../src/pages/hub.ts')
  mine({ sharingPending: true })
  state.subTab = 'Me'
  const root = new FakeNode('div')
  hub.drawHub(root)
  assert.ok(html(root).includes('have not reached the hub yet'), html(root))
  mine({ sharingPending: false })
  hub.drawHub(root)
  assert.ok(!html(root).includes('have not reached the hub yet'))
})

// ---- custom names ----

test('a generated name and the custom-name gate follow the server rules', async () => {
  const { isRandomName, customNameGate } = await import('../src/hub/gate.ts')
  assert.equal(isRandomName('QuietFalcon-417'), true)
  assert.equal(isRandomName('Cixx'), false)
  assert.equal(isRandomName('cixx_99'), false)
  assert.equal(customNameGate(undefined), 'unshared')
  assert.equal(customNameGate(24.9), 'short')
  assert.equal(customNameGate(25), 'ok')
})

const meTab = async (profile, hubExtra = {}) => {
  const hub = await import('../src/pages/hub.ts')
  mine(hubExtra)
  state.subTab = 'Me'
  hub.hubUi.mine = profile
  hub.hubUi.nameNote = ''
  const root = new FakeNode('div')
  hub.drawHub(root)
  const field = elements(root).find(node => node.id === 'hub-name-request')
  const ask = buttons(root).find(node => node.dataset.hub === 'request-name')
  return { hub, root, field, ask }
}

test('the Me tab offers a custom name at 25 shared hours and sends what was typed', async () => {
  const { hub, root, field, ask } = await meTab({ name: 'QuietFalcon-417', playtimeHours: 30 })
  assert.equal(field.disabled, false)
  assert.equal(ask.disabled, false)
  assert.ok(html(root).includes('Custom name'))
  reset({ hub_request_name: { nameRequest: { name: 'Lamp', status: 'open', day: '2026-12-28' } } })
  const typed = new FakeNode('input')
  typed.value = '  Lamp '
  byId.set('hub-name-request', typed)
  await hub.requestCustomName()
  assert.deepEqual(sentArgs, [{ command: 'hub_request_name', args: { name: 'Lamp' } }])
  const after = new FakeNode('div')
  hub.drawHub(after)
  assert.ok(html(after).includes('Requested: Lamp, waiting for a moderator.'), html(after))
})

test('the custom-name box is off without shared or enough playtime, and says why', async () => {
  let { root, field, ask } = await meTab({ name: 'QuietFalcon-417' })
  assert.equal(field.disabled, true)
  assert.equal(ask.disabled, true)
  assert.ok(html(root).includes('Share your playtime on your profile; you need 25 hours.'))
  ;({ root, field } = await meTab({ name: 'QuietFalcon-417', playtimeHours: 12 }))
  assert.equal(field.disabled, true)
  assert.ok(html(root).includes('You have 12 hours; you need 25.'))
  ;({ root } = await meTab({ name: 'QuietFalcon-417', playtimeHours: 40, nameRequest: { name: 'Lamp', status: 'declined', day: '2026-12-28' } }))
  assert.ok(html(root).includes('Your request for Lamp was declined.'))
})

test('a custom name has no New name button, a generated one does', async () => {
  let { root } = await meTab({ name: 'Cixx' }, { name: 'Cixx' })
  assert.ok(!labelsOf(root).includes('New name'))
  assert.ok(html(root).includes("Your name was given by a moderator, so it can&#39;t be re-rolled.") || html(root).includes("Your name was given by a moderator, so it can't be re-rolled."))
  ;({ root } = await meTab({ name: 'QuietFalcon-417' }))
  assert.ok(labelsOf(root).includes('New name'))
})

test('custom-name refusals each read as themselves', async () => {
  const { nameErrorText } = await import('../src/hub/errors.ts')
  const refusedWith = (status, reason, nextDay) => nameErrorText({ kind: 'refused', status, reason, nextDay })
  assert.equal(refusedWith(409, 'taken'), 'That name is taken.')
  assert.equal(refusedWith(400, 'reserved'), 'That name is reserved.')
  assert.match(refusedWith(400, 'bad'), /3 to 20/)
  assert.equal(refusedWith(403, 'hours'), 'You need 25 hours of shared playtime to ask for a name.')
  assert.equal(refusedWith(429, 'wait', '2026-12-29'), 'You can ask again on 2026-12-29.')
  assert.equal(refusedWith(404), 'No account has that hub ID.')
  assert.equal(refusedWith(409, 'changed'), 'The player changed this request since you looked. Open Name requests again.')
  assert.equal(nameErrorText({ kind: 'offline' }), "Can't reach the hub. Check your connection and try again.")
  assert.equal(hubErrorText({ kind: 'refused', status: 409, reason: 'custom' }), "Your name was given by a moderator, so it can't be re-rolled.")
})

test('moderators see name requests, approve or decline them, and set names by hub ID', async () => {
  const chat = await import('../src/pages/hub-chat.ts')
  reset({
    hub_mod_name_requests: { requests: [{ id: 3, name: '<img src=x onerror=alert(1)>', currentName: 'CalmHeron-303', playtimeHours: null, day: '2026-12-28' }, { id: 4, name: 'Torch', currentName: 'BraveOtter-102', playtimeHours: 31, day: '2026-12-28' }] },
    hub_mod_name_approve: { name: 'Torch' },
    hub_mod_name_decline: { ok: true },
    hub_mod_set_name: { name: 'Cixx' },
    hub_status: joined,
  })
  chat.onChatFrame({ type: 'history', messages: [], slow: 0, locked: false, you: { name: 'ModFox-001', mod: true, key: 'KMOD' } })
  let root = new FakeNode('div')
  chat.drawChat(root)
  await chat.chatClick(buttons(root).find(node => node.textContent === 'Name requests'))
  root = new FakeNode('div')
  chat.drawChat(root)
  const page = html(root)
  assert.ok(page.includes('&lt;img src=x onerror=alert(1)&gt;'), page)
  assert.ok(!elements(root).some(node => node.tagName === 'img'))
  assert.ok(page.includes('not shared'))
  assert.ok(page.includes('31 h'))
  const link = buttons(root).find(node => node.textContent === 'CalmHeron-303')
  assert.deepEqual({ ...link.dataset }, { hub: 'profile', name: 'CalmHeron-303' })

  await chat.chatClick(buttons(root).find(node => node.dataset.hubChat === 'approve-name' && node.dataset.id === '4'))
  await chat.chatClick(buttons(root).find(node => node.dataset.hubChat === 'decline-name' && node.dataset.id === '3'))
  const key = new FakeNode('input')
  key.value = ' KEY '
  const name = new FakeNode('input')
  name.value = ' Cixx '
  byId.set('hub-set-key', key)
  byId.set('hub-set-name', name)
  await chat.chatClick(buttons(root).find(node => node.dataset.hubChat === 'set-name'))
  assert.deepEqual(sentArgs.filter(c => c.command !== 'hub_status'), [
    { command: 'hub_mod_name_requests', args: {} },
    { command: 'hub_mod_name_approve', args: { id: 4, name: 'Torch' } },
    { command: 'hub_mod_name_decline', args: { id: 3, name: '<img src=x onerror=alert(1)>' } },
    { command: 'hub_mod_set_name', args: { key: 'KEY', name: 'Cixx' } },
  ])
  root = new FakeNode('div')
  chat.drawChat(root)
  assert.ok(html(root).includes('No open name requests.'))
  assert.ok(html(root).includes('Name set: Cixx.'))
})

test('players see no name moderation, and their own rename in chat updates the name shown', async () => {
  const chat = await import('../src/pages/hub-chat.ts')
  reset({})
  mine()
  chat.onChatFrame({ type: 'history', messages: [], slow: 0, locked: false, you: { name: 'QuietFalcon-417', mod: false } })
  const root = new FakeNode('div')
  chat.drawChat(root)
  assert.ok(!labelsOf(root).includes('Name requests'))
  assert.ok(!buttons(root).some(node => node.dataset.hubChat === 'set-name'))
  chat.onChatFrame({ type: 'renamed', ids: [], name: 'Lamp', you: true })
  assert.equal(state.hub.name, 'Lamp')
  chat.onChatFrame({ type: 'renamed', ids: [], name: 'Other' })
  assert.equal(state.hub.name, 'Lamp')
})

test('after an approval elsewhere, the Me tab signs in again and loads the new name', async () => {
  const hub = await import('../src/pages/hub.ts')
  mine({ name: 'QuietFalcon-417' })
  state.tab = 'Hub'
  state.subTab = 'Me'
  hub.hubUi.loaded = ''
  hub.hubUi.mine = undefined
  reset({
    hub_profile: args => {
      if (args.name === 'QuietFalcon-417') throw JSON.stringify({ kind: 'refused', status: 404 })
      return { name: args.name, playtimeHours: 30 }
    },
    hub_open: { ...joined, name: 'Lamp' },
  })
  await hub.loadSub()
  assert.deepEqual(sent, ['hub_profile', 'hub_open', 'hub_profile'])
  assert.equal(state.hub.name, 'Lamp')
  assert.equal(hub.hubUi.mine?.name, 'Lamp')
  assert.equal(hub.hubUi.error, undefined)
})

test('a profile opened on Results shows on Chat for moderators, never on Me or Leaderboards', async () => {
  const hub = await import('../src/pages/hub.ts')
  mine()
  hub.hubUi.profile = { name: 'CalmHeron-303', runsPosted: 2 }
  hub.hubUi.mine = { name: 'QuietFalcon-417' }
  for (const [sub, shown] of [['Me', false], ['Leaderboards', false], ['Chat', true]]) {
    state.subTab = sub
    const root = new FakeNode('div')
    hub.drawHub(root)
    assert.equal(html(root).includes('CalmHeron-303'), shown, sub)
  }
  hub.hubUi.profile = undefined
})

// ---- the Dev tag: the hub sends badge: 'dev' next to a tagged player's name ----

const devTags = root => elements(root).filter(node => node.className === 'hub-tag dev').map(node => node.textContent)

test('the chat model keeps a dev badge and drops any other value', async () => {
  const { applyFrame, emptyChat } = await import('../src/hub/chat-model.ts')
  const chat = applyFrame(emptyChat(), { type: 'history', messages: [
    { id: 'a1', name: 'cixx', minute: 'm', text: 'one', badge: 'dev' },
    { id: 'b2', name: 'BoldOtter-100', minute: 'm', text: 'two', badge: 'owner' },
  ], you: { name: 'QuietFalcon-417', mod: false } })
  assert.deepEqual(chat.messages.map(m => m.badge), ['dev', undefined])
  const live = applyFrame(chat, { type: 'message', message: { id: 'c3', name: 'cixx', minute: 'm', text: 'three', badge: 'dev' } })
  assert.equal(live.messages.at(-1).badge, 'dev')
})

test('chat shows a Dev tag next to a tagged name only', async () => {
  const { drawMessages } = await import('../src/pages/hub-chat.ts')
  const list = new FakeNode('div')
  drawMessages(list, [
    { id: 'a1', name: 'cixx', minute: '2026-12-30T10:00', text: 'hi', badge: 'dev' },
    { id: 'b2', name: 'BoldOtter-100', minute: '2026-12-30T10:01', text: 'yo' },
  ], { mod: false, reported: [], you: '' })
  assert.deepEqual(devTags(list), ['Dev'])
  assert.ok(devTags(list.children[0]).length === 1 && devTags(list.children[1]).length === 0)
})

test('the run list, the boards and a profile show the Dev tag', async () => {
  const hub = await import('../src/pages/hub.ts')
  const runs = new FakeNode('div')
  hub.drawRunRows(runs, [
    { id: 1, name: 'cixx', badge: 'dev', day: '2026-12-30', boardGroup: 'g', gpu: 'RTX 5070', fpsMean: 60, capped: false, unusual: false, profileLinked: true, body: {} },
    { id: 2, name: 'BoldOtter-100', day: '2026-12-30', boardGroup: 'g', gpu: 'RTX 5070', fpsMean: 50, capped: false, unusual: false, profileLinked: false, body: {} },
  ])
  assert.deepEqual(devTags(runs), ['Dev'])

  mine()
  state.subTab = 'Leaderboards'
  hub.hubUi.profile = undefined
  hub.hubUi.fastest = [{ name: 'cixx', badge: 'dev', gpu: 'RTX 5070', fpsMean: 60 }]
  hub.hubUi.playtime = [{ name: 'cixx', badge: 'dev', playtimeHours: 40 }, { name: 'BoldOtter-100', playtimeHours: 30 }]
  hub.hubUi.mostRuns = [{ name: 'cixx', badge: 'dev', runsPosted: 3 }]
  const boards = new FakeNode('div')
  hub.drawHub(boards)
  assert.deepEqual(devTags(boards), ['Dev', 'Dev', 'Dev'])
  hub.hubUi.fastest = []
  hub.hubUi.playtime = []
  hub.hubUi.mostRuns = []

  const { root } = await meTab({ name: 'cixx', badge: 'dev', playtimeHours: 40 })
  assert.deepEqual(devTags(root), ['Dev'])

  // Someone else's profile, opened from a run.
  state.subTab = 'Results'
  hub.hubUi.profile = { name: 'cixx', badge: 'dev', moderator: true, runsPosted: 3 }
  const results = new FakeNode('div')
  hub.drawHub(results)
  assert.deepEqual(devTags(results), ['Dev'])
  hub.hubUi.profile = { name: 'BoldOtter-100', runsPosted: 1 }
  const plain = new FakeNode('div')
  hub.drawHub(plain)
  assert.deepEqual(devTags(plain), [])
  hub.hubUi.profile = undefined
})
