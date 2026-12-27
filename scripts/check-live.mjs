#!/usr/bin/env node
// Checks a live.json before it is posted, with the launcher's own rules
// (launcher/src/live/rules.ts): `node scripts/check-live.mjs live.json`.
// Prints "ok: N messages", or one line per problem and exits 1.

import { readFileSync } from 'node:fs'
import { approvedUrl, parseFeed } from '../launcher/src/live/rules.ts'

const MAX_BYTES = 65_536
const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g

/** The names of the launcher's own links (`COMMUNITY_LINKS` in main.rs). */
function linkNames() {
  const main = readFileSync(new URL('../launcher/src-tauri/src/main.rs', import.meta.url), 'utf8')
  const block = /const COMMUNITY_LINKS: &\[\(&str, &str\)\] = &\[([\s\S]*?)\n\];/.exec(main)
  if (!block) throw new Error('COMMUNITY_LINKS not found in launcher/src-tauri/src/main.rs')
  return [...block[1].matchAll(/\("([a-z0-9-]+)",/g)].map(match => match[1])
}

/** Text links the launcher would show as plain words: an error before posting. */
function textLinkProblems(feed) {
  const problems = []
  for (const [index, message] of (Array.isArray(feed.messages) ? feed.messages : []).slice(0, 50).entries()) {
    const texts = [message?.text, ...Object.values(message?.translations ?? {}).map(t => t?.text)]
    for (const text of texts) {
      if (typeof text !== 'string') continue
      for (const [, , url] of text.matchAll(LINK)) {
        if (!approvedUrl(url)) problems.push(`message ${index + 1} (${message?.id}): text link to an unapproved site ${JSON.stringify(url)}`)
      }
    }
  }
  return problems
}

function check(path) {
  let bytes
  try {
    bytes = readFileSync(path)
  } catch (error) {
    return [`cannot read ${path}: ${error.code ?? error.message}`]
  }
  if (bytes.length > MAX_BYTES) return [`the file is ${bytes.length} bytes, over 64 KiB: the launcher refuses all of it`]
  let feed
  try {
    feed = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    return [`the file is not JSON: ${error.message}`]
  }
  if (feed?.version !== 1) return ['the file must have "version": 1']
  const { messages, errors } = parseFeed(feed, linkNames())
  const problems = [...errors, ...textLinkProblems(feed)]
  return problems.length ? problems : messages.length
}

const path = process.argv[2]
if (!path) {
  console.error('usage: node scripts/check-live.mjs <live.json>')
  process.exit(2)
}
const result = check(path)
if (typeof result === 'number') {
  console.log(`ok: ${result} messages`)
} else {
  for (const line of result) console.error(line)
  process.exit(1)
}
