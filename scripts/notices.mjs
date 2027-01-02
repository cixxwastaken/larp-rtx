// Keeps the license and credit files current.
//
//   node scripts/notices.mjs           writes THIRD-PARTY-LICENSES.md
//   node scripts/notices.mjs --check   fails when LICENSE, CREDITS.md or
//                                      THIRD-PARTY-LICENSES.md is missing or out of date
//
// Needs cargo on PATH and the launcher's node_modules (pnpm install). Cargo
// downloads any library source that is not on this PC yet.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT = 'THIRD-PARTY-LICENSES.md'
const TARGETS = ['x86_64-pc-windows-msvc', 'x86_64-unknown-linux-gnu']
const WORKSPACES = [
  ['Cargo.toml', 'game program'],
  ['launcher/src-tauri/Cargo.toml', 'launcher'],
]

// Source and data inside this repository that came from elsewhere under terms
// that ask for a notice. GPL projects are in CREDITS.md.
const BUNDLED = [
  ['Opus 1.5.2', 'BSD-3-Clause', 'https://opus-codec.org', 'third-party/opus-1.5.2/COPYING'],
  ['libdeflate 1.27', 'MIT', 'https://github.com/ebiggers/libdeflate', 'third-party/libdeflate-1.27/COPYING'],
  ['D3D12 Memory Allocator', 'MIT', 'https://github.com/GPUOpen-LibrariesAndSDKs/D3D12MemoryAllocator', 'crates/larp-gpu/d3d12ma/LICENSE.txt'],
  ['D3D12 Memory Allocator, further notices', 'MIT', 'https://github.com/GPUOpen-LibrariesAndSDKs/D3D12MemoryAllocator', 'crates/larp-gpu/d3d12ma/NOTICES.txt'],
  ['NVIDIA Image Scaling', 'MIT', 'https://github.com/NVIDIAGameWorks/NVIDIAImageScaling', 'crates/larp-gpu/src/nis/LICENSE.txt'],
  ['Archivo (overlay and launcher font)', 'OFL-1.1', 'https://github.com/Omnibus-Type/Archivo', 'crates/larp-overlay/assets/OFL.txt'],
  ['VI-Ultrawide 0.1.9', 'MIT', 'https://github.com/outcome/VI-Ultrawide', 'third-party/licenses/vi-ultrawide.txt'],
  ['Larp Universal Rain Fix', 'MIT', 'https://github.com/KetcappDev/Larp-Universal-Rain-Fix', 'third-party/licenses/larp-universal-rain-fix.txt'],
  ['reflex2-framewarp-reshade', 'MIT', 'https://github.com/chasmlol/reflex2-framewarp-reshade', 'third-party/licenses/reflex2-framewarp-reshade.txt'],
  ['AMD address library, as shipped in Mesa', 'MIT', 'https://gitlab.freedesktop.org/mesa/mesa', 'third-party/licenses/mesa-addrlib.txt'],
  ['Mesa ACO opcode tables (22.3.0)', 'MIT', 'https://gitlab.freedesktop.org/mesa/mesa', 'third-party/licenses/mesa-aco.txt'],
  ['Rust standard library', 'MIT OR Apache-2.0', 'https://github.com/rust-lang/rust', 'third-party/licenses/rust-standard-library.txt'],
  ['Microsoft Edge WebView2 loader', 'BSD-3-Clause', 'https://www.nuget.org/packages/Microsoft.Web.WebView2', 'third-party/licenses/webview2-loader.txt'],
]

// Libraries whose package leaves its license file out: a file here, or
// another package of the same terms (`crate:`) that has it.
const MISSING = {
  'iced-x86': 'third-party/licenses/iced-x86.txt',
  'webview2-com': 'third-party/licenses/webview2-rs.txt',
  'webview2-com-macros': 'third-party/licenses/webview2-rs.txt',
  'webview2-com-sys': 'third-party/licenses/webview2-rs.txt',
  'alloc-stdlib': 'crate:alloc-no-stdlib',
  dlopen2: 'third-party/licenses/dlopen2.txt',
  dlopen2_derive: 'third-party/licenses/dlopen2.txt',
  'libappindicator-sys': 'crate:libappindicator',
  selectors: 'crate:cssparser',
}

const NPM = ['@tauri-apps/api', '@tauri-apps/plugin-dialog']

const text = path => readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** The license files to reproduce. Where a library offers a choice that includes MIT, MIT is taken. */
export function chooseFiles(names, license) {
  const found = names.filter(n => /^(licen[sc]e|copying|notice|unlicense|copyright)/i.test(n) && !/\.(rs|toml|json|html)$/i.test(n)).sort(order)
  const choice = /\bMIT\b/.test(license) && /\bOR\b|\//.test(license) && !/\bAND\b/.test(license)
  const mit = found.filter(n => /mit/i.test(n) && !/mit-0/i.test(n))
  return choice && mit.length ? mit : found
}

/** The packages linked into a workspace's programs: build and test tools are left out. */
export function linked(metadata) {
  const nodes = new Map(metadata.resolve.nodes.map(n => [n.id, n]))
  const own = new Set(metadata.workspace_members)
  const seen = new Set()
  const todo = [...own]
  while (todo.length) {
    const id = todo.pop()
    if (seen.has(id)) continue
    seen.add(id)
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(k => k.kind === null)) todo.push(dep.pkg)
    }
  }
  return metadata.packages.filter(p => seen.has(p.id) && !own.has(p.id))
}

function crates() {
  const all = new Map()
  for (const [manifest, used] of WORKSPACES) {
    for (const target of TARGETS) {
      const out = execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', target,
        '--manifest-path', join(repo, manifest)], { maxBuffer: 1 << 28, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
      for (const p of linked(JSON.parse(out))) {
        const key = `${p.name} ${p.version}`
        const entry = all.get(key) ?? { name: p.name, version: p.version, license: p.license, url: p.repository, dir: dirname(p.manifest_path), used: new Set() }
        entry.used.add(used)
        all.set(key, entry)
      }
    }
  }
  const list = [...all.values()]
  const own = c => chooseFiles(readdirSync(c.dir), c.license ?? '').map(n => text(join(c.dir, n)))
  for (const c of list) {
    c.texts = own(c)
    if (c.texts.length) continue
    const from = MISSING[c.name]
    if (from?.startsWith('crate:')) {
      const other = list.find(o => o.name === from.slice(6))
      if (other) c.texts = own(other)
    } else if (from) {
      c.texts = [text(join(repo, from))]
    }
  }
  const bare = list.filter(c => !c.texts.length).map(c => `${c.name} ${c.version} (${c.license}) ${c.url}`)
  if (bare.length) throw new Error(`No license file in: ${bare.join(', ')}. Add the text to third-party/licenses and to MISSING in scripts/notices.mjs.`)
  return list
}

function npm() {
  return NPM.map(name => {
    const dir = join(repo, 'launcher/node_modules', name)
    if (!existsSync(dir)) throw new Error(`Missing ${dir}. Run pnpm install in launcher first.`)
    const p = JSON.parse(text(join(dir, 'package.json')))
    const texts = chooseFiles(readdirSync(dir), p.license).map(n => text(join(dir, n)))
    if (!texts.length) throw new Error(`${name} has no license file.`)
    return { name, version: p.version, license: p.license, url: (p.repository?.url ?? '').replace(/^git\+|\.git$/g, ''), texts, used: new Set(['launcher']) }
  })
}

export function render(bundled, libraries) {
  const numbers = new Map()
  const texts = []
  const ref = body => {
    const key = body.replace(/\s+/g, ' ').trim()
    if (!numbers.has(key)) {
      numbers.set(key, texts.length + 1)
      texts.push(body.trim().split('\n').map(l => l.trimEnd()).join('\n'))
    }
    const n = numbers.get(key)
    return `[${n}](#text-${n})`
  }
  const link = (name, url) => (url ? `[${name}](${url})` : name)
  const first = bundled.map(b => `| ${link(b.name, b.url)} | ${b.license} | ${b.texts.map(ref).join(', ')} |`)
  const rest = [...libraries].sort((a, b) => order(a.name, b.name) || order(a.version, b.version))
    .map(c => `| ${link(c.name, c.url)} | ${c.version} | ${c.license} | ${[...c.used].sort(order).join(', ')} | ${c.texts.map(ref).join(', ')} |`)
  return [
    '# Third-party licenses',
    '',
    'LarpRTX itself is licensed under GPL-3.0-or-later: see [LICENSE](LICENSE). The people and projects behind it are in [CREDITS.md](CREDITS.md).',
    '',
    'This file lists the other software inside the LarpRTX programs, with the license text of each. Where a library offers a choice that includes MIT, LarpRTX uses it under MIT. Source for every Rust library is on [crates.io](https://crates.io) under the name and version shown.',
    '',
    'Made by `node scripts/notices.mjs`. Do not edit it by hand.',
    '',
    '## Included source, data and fonts',
    '',
    '| Component | License | Text |',
    '| --- | --- | --- |',
    ...first,
    '',
    'The XMA audio decoder follows FFmpeg\'s `wmaprodec.c` and uses its tables (LGPL-2.1-or-later, [FFmpeg](https://ffmpeg.org)). As that license allows, they are used here under the GPL: see [LICENSE](LICENSE).',
    '',
    '## Libraries',
    '',
    '| Library | Version | License | Used by | Text |',
    '| --- | --- | --- | --- | --- |',
    ...rest,
    '',
    '## License texts',
    '',
    ...texts.flatMap((t, i) => [`### Text ${i + 1}`, '', '````text', t, '````', '']),
  ].join('\n')
}

// Words after an @ in comments that are not people.
const NOT_PEOPLE = new Set(['source', 'other', 'fluxer', 'api', 'release-assets'])
// Accounts and tools that need no line in CREDITS.md: this project's own
// account, and owner names of the base project's repositories.
const NOT_LISTED = new Set(['whysoparasocial', 'claude', 'skuza-oss'])

/** Names that the attribution comments of one source file give credit to. */
export function creditedIn(source) {
  const names = new Set()
  for (const line of source.split('\n')) {
    const comment = /(?:^|\s)\/\/[/!]?\s?(.*)$/.exec(line)?.[1]
    if (!comment) continue
    for (const m of comment.matchAll(/(?<![\w/.])@([A-Za-z0-9][\w-]{2,})/g)) {
      if (!/^0x[0-9A-Fa-f]{6,}$/.test(m[1]) && !NOT_PEOPLE.has(m[1])) names.add(m[1])
    }
    for (const m of comment.matchAll(/(?:adapted|ported|backported) (?:\w+ )?(?:from|by) ([A-Za-z0-9][\w-]{2,})(?:'s| #|\/[\w.-]+)/gi)) names.add(m[1])
  }
  return names
}

export const missingFrom = (credits, names) => {
  const have = credits.toLowerCase()
  return [...names].filter(n => !NOT_LISTED.has(n.toLowerCase()) && !have.includes(n.toLowerCase())).sort(order)
}

function credited() {
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 1 << 28, encoding: 'utf8' })
  const names = new Set()
  for (const file of git('ls-files', '-z', '*.rs', '*.hlsl', '*.hlsli').split('\0')) {
    if (file && !file.startsWith('third-party/') && existsSync(join(repo, file))) for (const n of creditedIn(text(join(repo, file)))) names.add(n)
  }
  // A shallow checkout (CI) sees only its newest commits. The release build sees all of them.
  for (const line of git('log', '--format=%an%n%(trailers:key=Co-authored-by,valueonly)').split('\n')) {
    const name = line.replace(/\s*<.*/, '').trim()
    if (name && !/^Claude\b/.test(name)) names.add(name)
  }
  return names
}

function main() {
  const check = process.argv.includes('--check')
  const problems = []
  const bundled = BUNDLED.map(([name, license, url, path]) => ({ name, license, url, texts: [text(join(repo, path)).replace(/^\/\/ ?/gm, '')] }))
  const made = render(bundled, [...crates(), ...npm()])
  const output = join(repo, OUTPUT)
  if (!check) {
    writeFileSync(output, made)
    console.log(`Wrote ${OUTPUT}.`)
  } else if (!existsSync(output) || text(output) !== made) {
    problems.push(`${OUTPUT} is out of date. Run: node scripts/notices.mjs`)
  }
  const license = join(repo, 'LICENSE')
  if (!existsSync(license) || !/GNU GENERAL PUBLIC LICENSE\s+Version 3/.test(text(license)) || !text(license).includes('END OF TERMS AND CONDITIONS')) {
    problems.push('LICENSE must hold the full text of the GPL, version 3.')
  }
  const credits = join(repo, 'CREDITS.md')
  const names = existsSync(credits) ? missingFrom(text(credits), credited()) : null
  if (!names) problems.push('CREDITS.md is missing.')
  else if (names.length) problems.push(`CREDITS.md does not name: ${names.join(', ')}`)
  for (const p of problems) console.error(p)
  if (problems.length) process.exitCode = 1
  else console.log('License and credit files are current.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
