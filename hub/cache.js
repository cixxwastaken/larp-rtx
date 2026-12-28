// Public answers (the boards, the run list) are cached at the edge and in each isolate's memory.
// caches.default does nothing on *.workers.dev, so the memory copy is what saves D1 reads there.

const memory = new Map()
export const clearBoardMemory = () => memory.clear()
export const boardMemorySize = () => memory.size
const MEMORY_LIMIT = 500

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
export async function cached(env, key, seconds, now, produce) {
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

