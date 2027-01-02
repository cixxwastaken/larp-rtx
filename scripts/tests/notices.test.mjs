import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseFiles, creditedIn, linked, missingFrom, render } from '../notices.mjs'

test('takes MIT where a library offers the choice, and every file where it does not', () => {
  const files = ['Cargo.toml', 'LICENSE-APACHE', 'LICENSE-MIT', 'README.md']
  assert.deepEqual(chooseFiles(files, 'MIT OR Apache-2.0'), ['LICENSE-MIT'])
  assert.deepEqual(chooseFiles(files, '(MIT OR Apache-2.0) AND Unicode-3.0'), ['LICENSE-APACHE', 'LICENSE-MIT'])
  assert.deepEqual(chooseFiles(['LICENSE', 'license.rs'], 'MIT'), ['LICENSE'])
  assert.deepEqual(chooseFiles(['README.md'], 'MIT'), [])
})

test('lists linked libraries, not build or test tools', () => {
  const dep = (pkg, kind) => ({ pkg, dep_kinds: [{ kind }] })
  const metadata = {
    workspace_members: ['own'],
    packages: ['own', 'used', 'deep', 'tool', 'tester'].map(id => ({ id })),
    resolve: {
      nodes: [
        { id: 'own', deps: [dep('used', null), dep('tool', 'build'), dep('tester', 'dev')] },
        { id: 'used', deps: [dep('deep', null)] },
        { id: 'deep', deps: [] }, { id: 'tool', deps: [] }, { id: 'tester', deps: [] },
      ],
    },
  }
  assert.deepEqual(linked(metadata).map(p => p.id), ['used', 'deep'])
})

test('finds the people that attribution comments name', () => {
  const names = creditedIn([
    "// Adapted from someone's #12. Keep it.",
    '/// Found by @other-person (#34).',
    '//! Ported from owner/project 1234abc.',
    'let mail = "@not-a-comment";',
    '// jump to title@0x144F9A598',
  ].join('\n'))
  assert.deepEqual([...names].sort(), ['other-person', 'owner', 'someone'])
})

test('reports names that the credits leave out', () => {
  assert.deepEqual(missingFrom('- **Someone** wrote it.', new Set(['someone', 'nobody'])), ['nobody'])
})

test('writes a shared license text once', () => {
  const lib = name => ({ name, version: '1.0.0', license: 'MIT', url: null, texts: ['Same  text\n'], used: new Set(['launcher']) })
  const out = render([], [lib('b'), lib('a')])
  assert.equal(out.match(/^### Text/gm).length, 1)
  assert.ok(out.indexOf('| a |') < out.indexOf('| b |'))
})
