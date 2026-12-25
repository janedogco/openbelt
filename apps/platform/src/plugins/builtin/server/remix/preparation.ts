import { REMIX_CHUNK, type RemixSource } from "../../../../objects/app/remix.ts"

export const inlineChunks = (copy: RemixSource) => {
  const chunks: string[][] = []
  let size = REMIX_CHUNK

  for (const ref of copy.refs) {
    if (ref.store === "external") continue

    if (size + ref.size > REMIX_CHUNK || chunks.length === 0) {
      chunks.push([])
      size = 0
    }

    chunks.at(-1)?.push(ref.hash)
    size += ref.size
  }

  return chunks
}

type Chunk = ReadonlyArray<{ readonly hash: string; readonly base64: string }>

type Ready = { readonly source: string; readonly hashes: string; readonly chunks: readonly Chunk[] }

// A lost process or a missed preparation is just a cold remix. Bound reads in progress
// as well as completed entries, including when Cancel races the last read.
const pending = new Map<
  string,
  { ticket: string; timer: ReturnType<typeof setTimeout>; ready: Promise<Ready | undefined> }
>()

const limit = 3

export const reserve = (key: string, ticket: string) => {
  if (pending.size >= limit || pending.has(key)) return undefined
  const { promise, resolve } = Promise.withResolvers<Ready | undefined>()
  const entry = { ticket, ready: promise, timer: setTimeout(expire, 30000).unref() }
  pending.set(key, entry)

  function expire() {
    resolve(undefined)
    clearTimeout(entry.timer)

    if (pending.get(key) === entry) pending.delete(key)
  }

  return (value: Ready | undefined) => {
    if (value === undefined) expire()
    else resolve(value)
  }
}

export const take = async (key: string, ticket: string) => {
  const entry = pending.get(key)

  if (entry?.ticket !== ticket) return undefined
  const result = await entry.ready

  if (pending.get(key) !== entry) return undefined
  clearTimeout(entry.timer)
  pending.delete(key)

  return result
}
