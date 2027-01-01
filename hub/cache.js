// Public answers (the boards, the run list) are cached at the edge and in each isolate's memory.
// caches.default does nothing on *.workers.dev, so the memory copy is what saves D1 reads there.

const memory = new Map()
export const clearBoardMemory = () => memory.clear()
export const boardMemorySize = () => memory.size
const MEMORY_LIMIT = 500

// The board stamp: one D1 row that every change to a shown name, a ban or a shown run raises. It is part of every cache
// key, so a change made on one server copy drops the cached boards on all of them at once, not five minutes later.
const READ = 'SELECT version FROM board_stamp WHERE id = 1'
const BUMP = 'INSERT INTO board_stamp (id, version) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET version = version + 1'
export const BOARD_STAMP_SQL = { READ, BUMP }

// 0 before the first change, or when the table is missing (schema.sql not re-run): the copies then last until they run out.
async function boardStamp(env) {
  try {
    const row = await env.DB.prepare(READ).bind().first()
    return row?.version ?? 0
  } catch {
    return 0
  }
}

// Called after the change is stored. A failure here is not the caller's: the boards then catch up within five minutes.
export async function bumpBoards(env) {
  try {
    await env.DB.prepare(BUMP).bind().run()
  } catch {
    // The change itself stands.
  }
}

function stamped(key, stamp) {
  if (!stamp) return key
  const url = new URL(key)
  url.searchParams.set('stamp', String(stamp))
  return url.href
}

// At the cap, expired entries go first, then the oldest (Map keeps insertion order).
function remember(key, text, now, seconds) {
  memory.delete(key)
  if (memory.size >= MEMORY_LIMIT) {
    for (const [at, entry] of memory) if (entry.expires <= now) memory.delete(at)
    for (const at of memory.keys()) {
      if (memory.size < MEMORY_LIMIT) break
      memory.delete(at)
    }
  }
  memory.set(key, { text, expires: now + seconds * 1000 })
}

const answer = (text, seconds) => new Response(text, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': `max-age=${seconds}` } })

// The answer for `key`: from memory, then the edge cache, else from produce(). Only 200 answers are kept.
// env.CACHE is for tests; in the Worker it is the default cache.
export async function cached(env, unstamped, seconds, now, produce) {
  const key = stamped(unstamped, await boardStamp(env))
  const remembered = memory.get(key)
  if (remembered && remembered.expires <= now) memory.delete(key)
  else if (remembered) return answer(remembered.text, seconds)
  const cache = env.CACHE ?? caches.default
  const keyed = new Request(key)
  const hit = await cache.match(keyed)
  if (hit) {
    remember(key, await hit.clone().text(), now, seconds)
    return hit
  }
  const response = await produce()
  if (response.status !== 200) return response
  const text = await response.text()
  remember(key, text, now, seconds)
  const stored = answer(text, seconds)
  await cache.put(keyed, stored.clone())
  return stored
}

