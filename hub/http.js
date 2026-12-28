// Small response and body helpers. Copied in spirit from the reports Worker, not imported: the hub shares nothing with it.

export const reply = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

// Every D1 call goes through d1(), so a database failure is tagged by type and never recognised by message text.
export class DatabaseError extends Error {
  constructor(cause) {
    super('D1 call failed', { cause })
    this.name = 'DatabaseError'
  }
}

export async function d1(call) {
  try {
    return await call()
  } catch (error) {
    throw new DatabaseError(error)
  }
}

// The hub is out of free plan or its database is down.
export const busy = () => reply(503, { ok: false, busy: true })

// Reads the body as text, or null when it is larger than max bytes.
export async function readCapped(request, max) {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}
