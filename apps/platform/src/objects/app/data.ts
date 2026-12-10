import { openAggregates } from "./aggregates.ts"
import { matchesWhere, openIndexes } from "./indexes.ts"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import {
  type Change,
  Conflict,
  type DatasetName,
  type Doc,
  type Json,
  type LogLine,
  type Refused,
  type RunAuthority,
  type Writer,
} from "@openbelt/model"
import type { Tree } from "./trees.ts"
import {
  checkSeq,
  CHUNK,
  COLUMNS,
  type Committed,
  DEFAULT_LIMIT,
  type ListRange,
  MAX_LIMIT,
  mergeInto,
  missing,
  type Moved,
  type PlannedWrite,
  type Row,
  type RunReads,
  type RunWrite,
  sized,
  sizeOfDoc,
  type Stamp,
  stampOf,
  toDoc,
} from "./data-codec.ts"
import { openDatasetReads } from "./data-reads.ts"

export {
  checkSeq,
  type Committed,
  DEFAULT_LIMIT,
  type ListRange,
  MAX_LIMIT,
  mergeInto,
  missing,
  type Moved,
  type PlannedWrite,
  type RunReads,
  type RunWrite,
  sized,
  sizeOfDoc,
  type Stamp,
  stampOf,
}

/** A documents table from before documents named their agent gets the column (null: no agent), so old rows read as they were. */
const withAgentColumn = Effect.fnUntraced(function* (
  sql: DurableObjectStorage["sql"],
  table: string,
) {
  const columns = yield* (yield* sql.exec<{ name: string }>(
    `SELECT name FROM pragma_table_info('${table}')`,
  )).toArray()

  if (columns.length > 0 && !columns.some((column) => column.name === "agent"))
    yield* sql.exec(`ALTER TABLE ${table} ADD COLUMN agent TEXT`)
})

/** A run's list with where is checked against at most this many documents written since; more, and it runs again. */
const FILTERED_SCAN = 500

type Hooks = {
  readonly log: (
    level: LogLine["level"],
    trace: string,
    message: string,
  ) => Effect.Effect<void, never, HoldingTurn>
  readonly announce: (
    change: Change,
    origin: RunAuthority,
  ) => Effect.Effect<void, never, HoldingTurn>
  readonly announceMany?: (
    changes: ReadonlyArray<Change>,
    origin: RunAuthority,
  ) => Effect.Effect<void, never, HoldingTurn>
  readonly checkStorage?: (
    trace: string,
    addedBytes?: number,
  ) => Effect.Effect<void, Refused, HoldingTurn>
  readonly label: string
  readonly committed?: (
    changes: ReadonlyArray<Committed>,
    trace: string,
    chain: ReadonlyArray<string>,
    origin: RunAuthority,
    tree: Tree | undefined,
    aiDbOnly?: boolean,
  ) => Effect.Effect<void, never, HoldingTurn>
}

export const openDataset = Effect.fn("Dataset.open")(function* (
  storage: DurableObjectStorage,
  name: DatasetName,
  hooks: Hooks,
) {
  const { sql, kv } = storage
  const docs = `docs_${name}`
  const seqKey = `seq:${name}`
  const resetKey = `reset:${name}`
  const where = hooks.label

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS ${docs} (
    collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, author TEXT NOT NULL,
    author_name TEXT NOT NULL, updated_by TEXT NOT NULL, agent TEXT, created TEXT NOT NULL,
    updated TEXT NOT NULL, seq INTEGER NOT NULL,
    born INTEGER NOT NULL, gone INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (collection, id))`)
  yield* withAgentColumn(sql, docs)
  yield* sql.exec(`CREATE INDEX IF NOT EXISTS ${docs}_seq ON ${docs} (seq)`)
  yield* sql.exec(`CREATE INDEX IF NOT EXISTS ${docs}_born ON ${docs} (collection, born)`)
  yield* sql.exec(`CREATE INDEX IF NOT EXISTS ${docs}_coll_seq ON ${docs} (collection, seq)`)

  const [maxSeqRow] = yield* (yield* sql.exec<{ m: number }>(
    `SELECT COALESCE(MAX(seq), 0) AS m FROM ${docs}`,
  )).toArray()

  let currentSeq = Math.max(kv.get<number>(seqKey) ?? 0, maxSeqRow?.m ?? 0)

  const seq = () => currentSeq

  const bump = (floor: number) => {
    currentSeq = floor + 1
    kv.put(seqKey, currentSeq)
    kv.put(resetKey, currentSeq)
  }

  const size = Effect.fnUntraced(function* () {
    const [row] = yield* (yield* sql.exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${docs} WHERE gone = 0`,
    )).toArray()

    return row?.n ?? 0
  })

  const commit = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const savedSeq = currentSeq

      return storage.transaction(effect).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            currentSeq = savedSeq
          }),
        ),
      )
    })

  const aggregates = openAggregates(storage, name)
  const indexes = openIndexes(storage, name)
  const reads = openDatasetReads({ sql, docs, seq, indexes })
  const { get } = reads

  const put = Effect.fnUntraced(function* (
    collection: string,
    id: string,
    data: Json,
    text: string,
    stamp: Stamp,
    before: Doc | null,
  ) {
    const next = seq() + 1
    const now = stamp.kept?.updated ?? new Date().toISOString()

    const doc: Doc = {
      id,
      collection,
      data,
      ...stampOf(stamp, before),
      created: before?.created ?? stamp.kept?.created ?? now,
      updated: now,
      seq: next,
    }

    yield* before === null
      ? sql.exec(
          `INSERT OR REPLACE INTO ${docs} (${COLUMNS}, born) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          collection,
          text,
          doc.author,
          doc.authorName,
          doc.updatedBy,
          doc.agent ?? null,
          doc.created,
          now,
          next,
          next,
        )
      : sql.exec(
          `UPDATE ${docs} SET data = ?, author = ?, author_name = ?, updated_by = ?, agent = ?, updated = ?, seq = ? WHERE collection = ? AND id = ?`,
          text,
          doc.author,
          doc.authorName,
          doc.updatedBy,
          doc.agent ?? null,
          now,
          next,
          collection,
          id,
        )
    currentSeq = next

    const change: Change = { op: before === null ? "add" : "update", doc }

    return change
  })

  const drop = Effect.fnUntraced(function* (before: Doc) {
    const gone: Doc = { ...before, seq: seq() + 1 }

    yield* sql.exec(
      `UPDATE ${docs} SET gone = 1, seq = ? WHERE collection = ? AND id = ?`,
      gone.seq,
      gone.collection,
      gone.id,
    )
    currentSeq = gone.seq

    return gone
  })

  const told = Effect.fnUntraced(function* (
    change: Change,
    by: Writer,
    trace: string,
    origin: RunAuthority,
  ) {
    const verb = { add: "added", update: "updated", delete: "deleted" }[change.op]

    yield* hooks.log(
      "info",
      trace,
      `${verb} ${where}${change.doc.collection}/${change.doc.id} (seq ${change.doc.seq}) by ${by.author}`,
    )
    yield* hooks.announce(change, origin)

    return change.doc
  })

  return {
    aggregates,
    indexes,
    seq,

    resetAt: () => kv.get<number>(resetKey) ?? 0,

    compact: Effect.fn("Dataset.compact")(function* () {
      const [row] = yield* (yield* sql.exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${docs} WHERE gone = 1 AND data != 'null'`,
      )).toArray()

      const n = row?.n ?? 0

      if (n > 0)
        yield* commit(
          Effect.gen(function* () {
            yield* sql.exec(`UPDATE ${docs} SET data = 'null' WHERE gone = 1`)
            bump(seq())
          }),
        )

      return n
    }),

    get,
    list: reads.list,
    query: reads.query,
    changes: reads.changes,

    writeMany: Effect.fn("Dataset.writeMany")(function* (
      collection: string,
      writes: ReadonlyArray<PlannedWrite>,
      by: Writer,
      trace: string,
      origin: RunAuthority,
    ) {
      const stored: Array<{ readonly write: PlannedWrite; readonly text: string }> = []

      for (const write of writes) {
        if (write.op === "delete") {
          stored.push({ write, text: "" })
          continue
        }

        if (write.text !== undefined) {
          stored.push({ write, text: write.text })
          continue
        }

        stored.push({ write, text: yield* sized(write.data) })
      }

      const allFreshPuts =
        stored.length > 1 && stored.every(({ write }) => write.op === "put" && write.fresh === true)

      const addedBytes = stored.reduce(
        (sum, { write, text }) => (write.op === "put" ? sum + text.length : sum),
        0,
      )

      const changes = yield* commit(
        Effect.gen(function* () {
          let done: Array<Committed>

          if (allFreshPuts) {
            const base = seq()
            const now = new Date().toISOString()
            const BATCH_CHUNK = 50
            const multiSql = `INSERT OR REPLACE INTO ${docs} (${COLUMNS}, born) VALUES ${Array.from({ length: BATCH_CHUNK }, () => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`

            const statements: Array<{ readonly query: string; readonly bindings: Array<unknown> }> =
              []

            done = []

            for (let i = 0; i < stored.length;) {
              const count = Math.min(BATCH_CHUNK, stored.length - i)
              const bindings: Array<unknown> = []

              for (let j = 0; j < count; j++, i++) {
                const entry = stored[i]

                if (entry === undefined || entry.write.op !== "put") continue

                const next = base + i + 1
                const created = entry.write.stamp.kept?.created ?? now
                const updated = entry.write.stamp.kept?.updated ?? now

                const doc: Doc = {
                  id: entry.write.id,
                  collection,
                  data: entry.write.data,
                  ...stampOf(entry.write.stamp, null),
                  created,
                  updated,
                  seq: next,
                }

                bindings.push(
                  doc.id,
                  collection,
                  entry.text,
                  doc.author,
                  doc.authorName,
                  doc.updatedBy,
                  doc.agent ?? null,
                  created,
                  updated,
                  next,
                  next,
                )
                done.push({ change: { op: "add", doc }, before: null })
              }

              const query =
                count === BATCH_CHUNK
                  ? multiSql
                  : `INSERT OR REPLACE INTO ${docs} (${COLUMNS}, born) VALUES ${Array.from({ length: count }, () => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`

              statements.push({ query, bindings })
            }

            yield* sql.execBatch(statements)
            currentSeq = base + stored.length
          } else {
            done = yield* Effect.forEach(stored, ({ write, text }) =>
              Effect.gen(function* () {
                const now =
                  write.op === "put" && write.fresh === true
                    ? null
                    : yield* get(collection, write.id)

                if ((now?.seq ?? 0) !== (write.before?.seq ?? 0)) {
                  return yield* new Conflict({
                    message: `${collection}/${write.id} changed while the batch was checked (its seq is now ${now?.seq ?? "gone"}); nothing was written. Send the batch again.`,
                    seq: now?.seq ?? 0,
                  })
                }

                if (write.op === "put") {
                  const change = yield* put(
                    collection,
                    write.id,
                    write.data,
                    text,
                    write.stamp,
                    now,
                  )

                  const one: Committed = { change, before: now }

                  return one
                }

                const gone: Doc = now ?? write.before

                const one: Committed = {
                  change: { op: "delete", doc: yield* drop(gone) },
                  before: gone,
                }

                return one
              }),
            )
          }

          if (stored.some(({ write }) => write.op === "put") && hooks.checkStorage !== undefined)
            yield* hooks.checkStorage(trace, addedBytes)

          if (hooks.committed !== undefined)
            yield* hooks.committed(done, trace, [], origin, undefined)

          return done.map((one) => one.change)
        }),
      )

      const [only] = changes

      if (changes.length === 1 && only !== undefined) return [yield* told(only, by, trace, origin)]

      yield* hooks.log(
        "info",
        trace,
        `wrote ${changes.length} documents to ${where}${collection} in one batch (seq ${only?.doc.seq ?? seq()}-${seq()}) by ${by.author}`,
      )

      if (hooks.announceMany !== undefined) {
        yield* hooks.announceMany(changes, origin)
      } else {
        for (const change of changes) yield* hooks.announce(change, origin)
      }

      return changes.map((change) => change.doc)
    }),

    remixRows: reads.remixRows,
    remixDocs: reads.remixDocs,

    /**
     * A chunk of a remix's documents (remix.ts RemixDocs) written in one statement, as they were where they came from: the same
     * ids, data, authors and dates, each a new seq here in their order there. No trigger runs on them, and a page sees them on its
     * next read (a remix is written before anyone can open it). The storage caps hold as for any write.
     */
    remixIn: Effect.fn("Dataset.remixIn")(function* (rows: string, n: number, trace: string) {
      yield* commit(
        Effect.gen(function* () {
          const base = seq()

          yield* sql.exec(
            `INSERT OR REPLACE INTO ${docs}
               (collection, id, data, author, author_name, updated_by, agent, created, updated, seq, born)
             SELECT r.value ->> 0, r.value ->> 1, r.value ->> 2, r.value ->> 3, r.value ->> 4, r.value ->> 5, NULL,
                    r.value ->> 6, r.value ->> 7, ? + r.key + 1, ? + r.key + 1
               FROM json_each(?) AS r`,
            base,
            base,
            rows,
          )
          currentSeq = base + n

          if (hooks.checkStorage !== undefined) yield* hooks.checkStorage(trace)
        }),
      )

      return n
    }),

    version: reads.version,

    commitRun: Effect.fn("Dataset.commitRun")(function* (run: {
      readonly reads: RunReads
      readonly writes: ReadonlyArray<RunWrite>
      readonly by: Writer
      readonly trace: string
      readonly chain: ReadonlyArray<string>
      readonly origin: RunAuthority
      readonly tree: Tree
      readonly aiDbOnly?: boolean | undefined
      readonly check?: () => Effect.Effect<string | undefined, never, HoldingTurn>
      readonly inside: (
        changes: ReadonlyArray<Committed>,
      ) => Effect.Effect<void, never, HoldingTurn>
    }) {
      const texts = yield* Effect.forEach(run.writes, (write) =>
        write.data === null ? Effect.succeed("") : Effect.orDie(sized(write.data)),
      )

      const outcome = yield* commit(
        Effect.gen(function* () {
          for (const read of run.reads.docs) {
            const now = yield* get(read.collection, read.id)

            if ((now?.seq ?? 0) !== read.seq) {
              return {
                stale: `${read.collection}/${read.id} changed since the run read it (seq ${read.seq}, now ${now?.seq ?? "gone"})`,
              } as const
            }
          }

          for (const read of run.reads.collections) {
            const [row] = yield* (yield* sql.exec<{ v: number }>(
              `SELECT COALESCE(MAX(seq), 0) AS v FROM ${docs} WHERE collection = ?`,
              read.collection,
            )).toArray()

            if ((row?.v ?? 0) !== read.version) {
              return {
                stale: `${read.collection} changed since the run listed it (a document there was written)`,
              } as const
            }
          }

          for (const read of run.reads.filtered) {
            const rows = yield* (yield* sql.exec<Row & { gone: number }>(
              `SELECT ${COLUMNS}, gone FROM ${docs} WHERE collection = ? AND seq > ? ORDER BY seq LIMIT ?`,
              read.collection,
              read.version,
              FILTERED_SCAN + 1,
            )).toArray()

            if (rows.length > FILTERED_SCAN) {
              return {
                stale: `over ${FILTERED_SCAN} documents in ${read.collection} changed since the run listed it`,
              } as const
            }

            const moved = rows.find(
              (row) =>
                read.ids.includes(row.id) ||
                (row.gone === 0 && matchesWhere(toDoc(row).data, read.where)),
            )

            if (moved !== undefined) {
              return {
                stale: `${read.collection}/${moved.id} changed since the run listed ${read.collection} with where (seq ${read.version}, now ${moved.seq})`,
              } as const
            }
          }

          if (run.reads.everything !== null && seq() !== run.reads.everything) {
            return {
              stale: `the data changed since the run read db.collections() (seq ${run.reads.everything}, now ${seq()})`,
            } as const
          }

          const more = run.check === undefined ? undefined : yield* run.check()

          if (more !== undefined) return { stale: more } as const

          const seqBefore = seq()
          const versionsBefore = new Map<string, number>()

          for (const write of run.writes) {
            if (versionsBefore.has(write.collection)) continue

            const [row] = yield* (yield* sql.exec<{ v: number }>(
              `SELECT COALESCE(MAX(seq), 0) AS v FROM ${docs} WHERE collection = ?`,
              write.collection,
            )).toArray()

            versionsBefore.set(write.collection, row?.v ?? 0)
          }

          const done: Array<Committed> = []

          for (const [i, write] of run.writes.entries()) {
            const now = yield* get(write.collection, write.id)

            if (write.data === null) {
              if (now !== null)
                done.push({
                  change: { op: "delete", doc: yield* drop(now) },
                  before: now,
                })
              continue
            }

            const change = yield* put(
              write.collection,
              write.id,
              write.data,
              texts[i] ?? "",
              write.stamp,
              now,
            )

            done.push({ change, before: now })
          }

          if (run.writes.some((write) => write.data !== null) && hooks.checkStorage !== undefined)
            yield* hooks.checkStorage(run.trace)

          yield* run.inside(done)

          if (hooks.committed !== undefined)
            yield* hooks.committed(done, run.trace, run.chain, run.origin, run.tree, run.aiDbOnly)

          const moved: Moved = {
            docs: done.map(({ change, before }) => ({
              collection: change.doc.collection,
              id: change.doc.id,
              before: before?.seq ?? 0,
              after: change.doc.seq,
            })),
            collections: [...versionsBefore].map(([collection, before]) => ({
              collection,
              before,
              after: Math.max(
                before,
                ...done.flatMap((one) =>
                  one.change.doc.collection === collection ? [one.change.doc.seq] : [],
                ),
              ),
            })),
            seq: { before: seqBefore, after: seq() },
          }

          return { changes: done, moved } as const
        }),
      )

      if ("stale" in outcome) return outcome

      const [only] = outcome.changes

      if (outcome.changes.length === 1 && only !== undefined) {
        yield* told(only.change, run.by, run.trace, run.origin)
      } else if (outcome.changes.length > 1) {
        yield* hooks.log(
          "info",
          run.trace,
          `wrote ${outcome.changes.length} documents to ${where || "live "}data in one run's commit (seq ${only?.change.doc.seq ?? seq()}-${seq()}) by ${run.by.author}`,
        )

        for (const one of outcome.changes) yield* hooks.announce(one.change, run.origin)
      }

      return outcome
    }),

    clear: Effect.fn("Dataset.clear")(function* (
      collection: string,
      by: Writer,
      trace: string,
      origin: RunAuthority,
    ) {
      let count = 0

      for (;;) {
        const rows = yield* (yield* sql.exec<Row>(
          `SELECT ${COLUMNS} FROM ${docs} WHERE collection = ? AND gone = 0 ORDER BY born LIMIT ?`,
          collection,
          CHUNK,
        )).toArray()

        if (rows.length === 0) break

        const gone = yield* commit(
          Effect.gen(function* () {
            const dropped = yield* Effect.forEach(rows, (row) => drop(toDoc(row)))
            const before = rows.map(toDoc)

            if (hooks.committed !== undefined) {
              yield* hooks.committed(
                dropped.map((doc, i) => ({
                  change: { op: "delete", doc },
                  before: before[i] ?? doc,
                })),
                trace,
                [],
                origin,
                undefined,
              )
            }

            return dropped
          }),
        )

        for (const doc of gone) yield* hooks.announce({ op: "delete", doc }, origin)

        count += gone.length
      }

      yield* hooks.log(
        "info",
        trace,
        `deleted all ${count} documents in ${where}${collection} (now seq ${seq()}) by ${by.author}`,
      )

      return { deleted: count }
    }),

    replay: reads.replay,

    reset: Effect.fn("Dataset.reset")(function* (why: string, trace: string) {
      const count = yield* commit(
        Effect.gen(function* () {
          const n = yield* size()

          yield* sql.exec(`DELETE FROM ${docs}`)
          bump(seq())

          return n
        }),
      )

      yield* hooks.log(
        "info",
        trace,
        `${where || "live "}data reset: ${count} documents deleted (${why})`,
      )

      return { deleted: count }
    }),

    size,

    seed: Effect.fn("Dataset.seed")(function* (from: DatasetName, cap: number, trace: string) {
      const copied = yield* commit(
        Effect.gen(function* () {
          const [total] = yield* (yield* sql.exec<{ n: number }>(
            `SELECT COUNT(*) AS n FROM docs_${from} WHERE gone = 0`,
          )).toArray()

          yield* withAgentColumn(sql, `docs_${from}`)
          yield* sql.exec(`DELETE FROM ${docs} WHERE gone = 1`)
          yield* sql.exec(
            `INSERT INTO ${docs} (${COLUMNS}, born) SELECT ${COLUMNS}, born FROM docs_${from} WHERE gone = 0 ORDER BY born DESC LIMIT ?`,
            cap,
          )

          const [fromMax] = yield* (yield* sql.exec<{ m: number }>(
            `SELECT COALESCE(MAX(seq), 0) AS m FROM docs_${from}`,
          )).toArray()

          bump(Math.max(seq(), kv.get<number>(`seq:${from}`) ?? 0, fromMax?.m ?? 0))

          if (hooks.checkStorage !== undefined) yield* hooks.checkStorage(trace)

          const n = total?.n ?? 0

          return { docs: Math.min(n, cap), capped: n > cap }
        }),
      )

      yield* hooks.log(
        "info",
        trace,
        `${where}data seeded with ${copied.docs} ${from} documents${copied.capped ? ` (the newest ${cap})` : ""}`,
      )

      return copied
    }),

    drop: Effect.fn("Dataset.drop")(function* (why: string, trace: string) {
      const count = yield* size()

      yield* commit(
        Effect.gen(function* () {
          yield* aggregates.drop()
          yield* indexes.drop()
          yield* sql.exec(`DROP TABLE IF EXISTS ${docs}`)
          bump(seq())
        }),
      )
      yield* hooks.log("info", trace, `${where}data deleted: ${count} documents (${why})`)

      return { deleted: count }
    }),

    counts: reads.counts,
  }
})
