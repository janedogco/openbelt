import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { ANONYMOUS, type Change, type CollectionEntry, type Doc, Refused } from "@openbelt/model"
import { encodeQueryCursor, type openIndexes } from "./indexes.ts"
import {
  bornOf,
  CHUNK,
  COLUMNS,
  cursorOf,
  type ListRange,
  MAX_LIMIT,
  type Row,
  toDoc,
} from "./data-codec.ts"

/**
 * A remix's chunk of a documents table (Dataset.remixRows, remixDocs): the documents of the collections bound second (a JSON array)
 * after the seq bound first, oldest first, at most the count bound third, and past the bytes of data bound fourth only the one
 * that crosses them.
 */
const chunkOf = (docs: string) =>
  `SELECT ${COLUMNS} FROM (
     SELECT ${COLUMNS}, SUM(length(data)) OVER (ORDER BY seq ROWS UNBOUNDED PRECEDING) AS run FROM (
       SELECT ${COLUMNS} FROM ${docs}
        WHERE gone = 0 AND seq > ? AND collection IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT ?))
   WHERE run - length(data) < ? ORDER BY seq`

type DatasetReadsDeps = {
  readonly sql: DurableObjectStorage["sql"]
  readonly docs: string
  readonly seq: () => number
  readonly indexes: ReturnType<typeof openIndexes>
}

export const openDatasetReads = (deps: DatasetReadsDeps) => {
  const { sql, docs, seq, indexes } = deps

  const get = Effect.fn("Dataset.get")(function* (collection: string, id: string) {
    const [row] = yield* (yield* sql.exec<Row>(
      `SELECT ${COLUMNS} FROM ${docs} WHERE collection = ? AND id = ? AND gone = 0`,
      collection,
      id,
    )).toArray()

    return row === undefined ? null : toDoc(row)
  })

  const list = Effect.fn("Dataset.list")(function* (collection: string, range: ListRange) {
    const before = range.cursor === undefined ? Number.MAX_SAFE_INTEGER : bornOf(range.cursor)

    if (before === undefined) {
      return yield* new Refused({
        message: `cursor "${range.cursor?.slice(0, 40)}" isn't one a list returned: pass the cursor from the previous page as is, or leave it out to start from the newest`,
      })
    }

    const rows = yield* (yield* sql.exec<Row & { born: number }>(
      `SELECT ${COLUMNS}, born FROM ${docs} WHERE collection = ? AND born < ? AND gone = 0 ORDER BY born DESC LIMIT ?`,
      collection,
      before,
      range.limit + 1,
    )).toArray()

    const kept: Array<Row & { born: number }> = []
    let bytes = 0

    for (const row of rows.slice(0, range.limit)) {
      bytes += row.data.length + 200

      if (kept.length > 0 && range.maxBytes !== undefined && bytes > range.maxBytes) break

      kept.push(row)
    }

    const last = kept.at(-1)

    return {
      docs: kept.map(toDoc),
      cursor: kept.length < rows.length && last !== undefined ? cursorOf(last.born) : null,
    }
  })

  const query = Effect.fn("Dataset.query")(function* (args: {
    readonly collection: string
    readonly entry: CollectionEntry | undefined
    readonly range: ListRange
    readonly author: string | undefined
    readonly checkStorage: () => Effect.Effect<void, Refused, HoldingTurn>
    readonly allow?: ((doc: Doc) => Effect.Effect<boolean, never, HoldingTurn>) | undefined
  }) {
    const { collection, entry, range, author, checkStorage, allow } = args

    const prepared = yield* indexes.prepare({
      collection,
      columns: COLUMNS,
      entry,
      options: range,
      cursor: range.cursor,
      author,
      checkStorage,
    })

    if (allow === undefined) {
      const rows = yield* (yield* sql.exec<Row>(
        prepared.sql,
        ...prepared.bindings,
        range.limit + 1,
        prepared.offset,
      )).toArray()

      const kept: Array<Row> = []
      let bytes = 0

      for (const row of rows.slice(0, range.limit)) {
        bytes += row.data.length + 200

        if (kept.length > 0 && range.maxBytes !== undefined && bytes > range.maxBytes) break

        kept.push(row)
      }

      return {
        docs: kept.map(toDoc),
        cursor:
          kept.length < rows.length
            ? encodeQueryCursor(prepared.offset + kept.length, prepared.sig)
            : null,
      }
    }

    const MAX_OVERFETCH = 2000
    const kept: Array<Doc> = []
    let bytes = 0
    let scanned = 0
    let offset = prepared.offset
    let hasMore = false

    while (kept.length < range.limit && scanned < MAX_OVERFETCH) {
      const batchSize = Math.min(
        Math.max((range.limit - kept.length) * 4, 50),
        MAX_LIMIT,
        MAX_OVERFETCH - scanned + 1,
      )

      const rows = yield* (yield* sql.exec<Row>(
        prepared.sql,
        ...prepared.bindings,
        batchSize,
        offset,
      )).toArray()

      if (rows.length === 0) {
        hasMore = false
        break
      }

      let stopped = false

      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]

        if (row === undefined) continue

        const doc = toDoc(row)
        const ok = yield* allow(doc)

        if (ok) {
          const nextBytes = bytes + row.data.length + 200

          if (kept.length > 0 && range.maxBytes !== undefined && nextBytes > range.maxBytes) {
            hasMore = true
            stopped = true
            break
          }

          bytes = nextBytes
          kept.push(doc)
          offset += 1
          scanned += 1

          if (kept.length >= range.limit) {
            hasMore = i + 1 < rows.length || rows.length === batchSize
            stopped = true
            break
          }
        } else {
          offset += 1
          scanned += 1

          if (scanned >= MAX_OVERFETCH) {
            hasMore = i + 1 < rows.length || rows.length === batchSize
            stopped = true
            break
          }
        }
      }

      if (stopped) break

      if (rows.length < batchSize) {
        hasMore = false
        break
      }
    }

    return {
      docs: kept,
      cursor: hasMore ? encodeQueryCursor(offset, prepared.sig) : null,
    }
  })

  /** What changed in one collection after seq `since`, oldest first: each document once, as it is now (a delete: a tombstone). */
  const changes = Effect.fn("Dataset.changes")(function* (
    collection: string,
    since: number,
    range: { readonly limit: number; readonly maxBytes: number },
  ) {
    const rows = yield* (yield* sql.exec<Row & { born: number; gone: number }>(
      `SELECT ${COLUMNS}, born, gone FROM ${docs} WHERE collection = ? AND seq > ? ORDER BY seq LIMIT ?`,
      collection,
      since,
      range.limit,
    )).toArray()

    const kept: Array<Change> = []
    let bytes = 0

    for (const row of rows) {
      bytes += row.data.length + 200

      if (kept.length > 0 && bytes > range.maxBytes) break

      kept.push({
        op: row.gone === 1 ? "delete" : row.born > since ? "add" : "update",
        doc: toDoc(row),
      })
    }

    const last = kept.at(-1)

    return {
      changes: kept,
      cursor:
        kept.length < rows.length || rows.length === range.limit ? (last?.doc.seq ?? since) : seq(),
    }
  })

  /**
   * A remix's next chunk of `collections`' documents after seq `after`, oldest first, as SQLite writes it: one JSON array, no
   * document in JavaScript. At most maxDocs, and past maxBytes of data only the one document that crosses it. `anonymous`: each
   * author is "anonymous" (a remix from another workspace). `last` is the newest seq read; it stays `after` at the end.
   */
  const remixRows = Effect.fn("Dataset.remixRows")(function* (
    collections: ReadonlyArray<string>,
    after: number,
    limits: { readonly maxBytes: number; readonly maxDocs: number },
    anonymous: boolean,
  ) {
    const who = anonymous
      ? `'${ANONYMOUS.author}', '${ANONYMOUS.name}', '${ANONYMOUS.author}'`
      : "author, author_name, updated_by"

    const [row] = yield* (yield* sql.exec<{
      rows: string | null
      n: number
      last: number | null
    }>(
      `SELECT json_group_array(json_array(collection, id, data, ${who}, created, updated) ORDER BY seq) AS rows,
              COUNT(*) AS n, MAX(seq) AS last
         FROM (${chunkOf(docs)})`,
      after,
      JSON.stringify(collections),
      limits.maxDocs,
      limits.maxBytes,
    )).toArray()

    return { rows: row?.rows ?? "[]", n: row?.n ?? 0, last: row?.last ?? after }
  })

  /** The same chunk as remixRows, as documents, for a remix whose rules read each one before it is copied. */
  const remixDocs = Effect.fn("Dataset.remixDocs")(function* (
    collections: ReadonlyArray<string>,
    after: number,
    limits: { readonly maxBytes: number; readonly maxDocs: number },
  ) {
    const rows = yield* (yield* sql.exec<Row>(
      chunkOf(docs),
      after,
      JSON.stringify(collections),
      limits.maxDocs,
      limits.maxBytes,
    )).toArray()

    return { docs: rows.map(toDoc), last: rows.at(-1)?.seq ?? after }
  })

  const version = Effect.fnUntraced(function* (collection: string) {
    const [row] = yield* (yield* sql.exec<{ v: number }>(
      `SELECT COALESCE(MAX(seq), 0) AS v FROM ${docs} WHERE collection = ?`,
      collection,
    )).toArray()

    return row?.v ?? 0
  })

  const replay = Effect.fn("Dataset.replay")(function* (
    since: number,
    send: (change: Change) => Effect.Effect<void, never, HoldingTurn>,
  ) {
    let after = since

    for (;;) {
      const rows = yield* (yield* sql.exec<Row & { born: number; gone: number }>(
        `SELECT ${COLUMNS}, born, gone FROM ${docs} WHERE seq > ? ORDER BY seq LIMIT ?`,
        after,
        CHUNK,
      )).toArray()

      for (const row of rows) {
        const op = row.gone === 1 ? "delete" : row.born > since ? "add" : "update"

        yield* send({ op, doc: toDoc(row) })
      }

      const last = rows.at(-1)

      if (rows.length < CHUNK || last === undefined) return

      after = last.seq
    }
  })

  const counts = Effect.fn("Dataset.counts")(function* () {
    const rows = yield* (yield* sql.exec<{
      collection: string
      n: number
      last: string
    }>(
      `SELECT collection, COUNT(*) AS n, MAX(updated) AS last FROM ${docs} WHERE gone = 0 GROUP BY collection ORDER BY collection`,
    )).toArray()

    return rows.map((r) => ({ name: r.collection, docs: r.n, lastWrite: r.last }))
  })

  return {
    get,
    list,
    query,
    changes,
    remixRows,
    remixDocs,
    version,
    replay,
    counts,
  }
}
