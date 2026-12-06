import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import {
  type CollectionEntry,
  collectionIndexesOf,
  collectionProblem,
  collectionSearchOf,
  CONFIG_LIMITS,
  type DatasetName,
  FIELD_PATH_PATTERN,
  type Json,
  Refused,
} from "@openbelt/model"

export type QueryOptions = {
  readonly where?: Readonly<Record<string, Json>> | undefined
  readonly orderBy?: string | ReadonlyArray<string> | undefined
  readonly search?: string | undefined
}

export type OrderSpec = {
  readonly field: string
  readonly dir: "ASC" | "DESC"
}

type ScalarValue = string | number | boolean | null

export type FieldCondition =
  | { readonly kind: "eq"; readonly field: string; readonly value: ScalarValue }
  | {
      readonly kind: "range"
      readonly field: string
      readonly valueType: "number" | "string"
      readonly gt?: string | number | undefined
      readonly gte?: string | number | undefined
      readonly lt?: string | number | undefined
      readonly lte?: string | number | undefined
    }

const extractField = (data: Json, field: string): Json | undefined => {
  let cur: Json | undefined = data

  for (const part of field.split(".")) {
    const record = asRecord(cur)

    if (Option.isNone(record)) return undefined

    cur = record.value[part]
  }

  return cur
}

/** Strings in SQLite's order (UTF-8 bytes, which is code points), not JS's (UTF-16 units: an emoji sorts below U+E000-U+FFFF). */
const textOrder = (a: string, b: string): number => {
  if (a === b) return 0

  const left = a[Symbol.iterator]()
  const right = b[Symbol.iterator]()

  for (;;) {
    const x = left.next()
    const y = right.next()

    if (x.done === true) return y.done === true ? 0 : -1

    if (y.done === true) return 1

    const cx = x.value.codePointAt(0) ?? 0
    const cy = y.value.codePointAt(0) ?? 0

    if (cx !== cy) return cx < cy ? -1 : 1
  }
}

export const matchesWhere = (data: Json, conditions: ReadonlyArray<FieldCondition>): boolean => {
  for (const cond of conditions) {
    const val = extractField(data, cond.field)

    if (cond.kind === "eq") {
      if (cond.value === null) {
        if (val !== null && val !== undefined) return false
      } else if (Predicate.isBoolean(cond.value)) {
        if (!Predicate.isBoolean(val) || val !== cond.value) return false
      } else if (Predicate.isNumber(cond.value)) {
        if (!Predicate.isNumber(val) || val !== cond.value) return false
      } else if (!Predicate.isString(val) || val !== cond.value) {
        return false
      }

      continue
    }

    if (cond.valueType === "number") {
      if (!Predicate.isNumber(val)) return false

      if (Predicate.isNumber(cond.gt) && !(val > cond.gt)) return false

      if (Predicate.isNumber(cond.gte) && !(val >= cond.gte)) return false

      if (Predicate.isNumber(cond.lt) && !(val < cond.lt)) return false

      if (Predicate.isNumber(cond.lte) && !(val <= cond.lte)) return false

      continue
    }

    if (!Predicate.isString(val)) return false

    if (Predicate.isString(cond.gt) && !(textOrder(val, cond.gt) > 0)) return false

    if (Predicate.isString(cond.gte) && !(textOrder(val, cond.gte) >= 0)) return false

    if (Predicate.isString(cond.lt) && !(textOrder(val, cond.lt) < 0)) return false

    if (Predicate.isString(cond.lte) && !(textOrder(val, cond.lte) <= 0)) return false
  }

  return true
}

const sqliteRank = (v: Json | undefined): number => {
  if (v === null || v === undefined) return 0

  if (Predicate.isBoolean(v) || Predicate.isNumber(v)) return 1

  if (Predicate.isString(v)) return 2

  return 3
}

const numericOf = (v: Json | undefined): number => {
  if (Predicate.isBoolean(v)) return v ? 1 : 0

  if (Predicate.isNumber(v)) return v

  return 0
}

const compareSqliteValues = (a: Json | undefined, b: Json | undefined): number => {
  const ra = sqliteRank(a)
  const rb = sqliteRank(b)

  if (ra !== rb) return ra - rb

  if (ra === 0) return 0

  if (ra === 1) {
    const na = numericOf(a)
    const nb = numericOf(b)

    return na < nb ? -1 : na > nb ? 1 : 0
  }

  if (ra === 2 && Predicate.isString(a) && Predicate.isString(b)) return textOrder(a, b)

  return 0
}

export const compareByOrder = (
  a: { readonly data: Json; readonly seq: number; readonly id: string },
  b: { readonly data: Json; readonly seq: number; readonly id: string },
  orderBy: ReadonlyArray<OrderSpec>,
): number => {
  for (const spec of orderBy) {
    const cmp = compareSqliteValues(
      extractField(a.data, spec.field),
      extractField(b.data, spec.field),
    )

    if (cmp !== 0) return spec.dir === "DESC" ? -cmp : cmp
  }

  if (a.seq !== b.seq) return b.seq - a.seq

  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

const StoredIndex = Schema.Struct({
  name: Schema.String,
  collection: Schema.String,
  fields: Schema.Array(Schema.String),
})

const StoredFts = Schema.Struct({
  table: Schema.String,
  collection: Schema.String,
  fields: Schema.Array(Schema.String),
})

const IndexState = Schema.Struct({
  indexes: Schema.Array(StoredIndex),
  fts: Schema.Array(StoredFts),
})

type IndexState = typeof IndexState.Type

const EMPTY_STATE: IndexState = { indexes: [], fts: [] }

const decodeState = Schema.decodeUnknownOption(IndexState)

const QueryCursorPayload = Schema.Struct({
  o: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  s: Schema.String,
})

const decodeCursorPayload = Schema.decodeUnknownOption(Schema.fromJsonString(QueryCursorPayload))

const asRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

const MAX_SEARCH_CHARS = 500

const MAX_SEARCH_TOKENS = 32

const RANGE_OPS = new Set(["eq", "gt", "gte", "lt", "lte"])

const fnv1a = (text: string) => {
  let hash = 0x811c9dc5

  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)

  return (hash >>> 0).toString(16).padStart(8, "0")
}

const toJsonPath = (field: string): string => `$."${field.split(".").join('"."')}"`

const quoteFtsQuery = (raw: string): string =>
  raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => `"${token.replaceAll('"', '""')}"`)
    .join(" ")

export const hasQueryOptions = (options: QueryOptions): boolean => {
  if (options.where !== undefined && Object.keys(options.where).length > 0) return true

  if (options.orderBy !== undefined) {
    if (Predicate.isString(options.orderBy)) {
      if (options.orderBy.trim() !== "") return true
    } else if (options.orderBy.length > 0) {
      return true
    }
  }

  if (options.search !== undefined && options.search.trim() !== "") return true

  return false
}

const isScalar = (value: Json): value is ScalarValue =>
  value === null ||
  Predicate.isString(value) ||
  Predicate.isBoolean(value) ||
  (Predicate.isNumber(value) && Number.isFinite(value))

export const parseWhere = Effect.fnUntraced(function* (
  raw: Readonly<Record<string, Json>> | undefined,
): Effect.fn.Return<ReadonlyArray<FieldCondition>, Refused> {
  if (raw === undefined) return []

  const conditions: Array<FieldCondition> = []

  for (const [field, value] of Object.entries(raw)) {
    if (!FIELD_PATH_PATTERN.test(field)) {
      return yield* new Refused({
        message: `where."${field.slice(0, 60)}" is not a valid field path: use letters, digits, "_" and "." (e.g. "status" or "meta.priority")`,
      })
    }

    if (isScalar(value)) {
      conditions.push({ kind: "eq", field, value })
      continue
    }

    if (Predicate.isNumber(value) && !Number.isFinite(value)) {
      return yield* new Refused({
        message: `where.${field} must be a finite number`,
      })
    }

    const obj = asRecord(value)

    if (Option.isNone(obj)) {
      return yield* new Refused({
        message: `where.${field} must be a string, number, boolean, null, or an operator object { eq, gt, gte, lt, lte }`,
      })
    }

    const keys = Object.keys(obj.value)

    if (keys.length === 0) {
      return yield* new Refused({
        message: `where.${field} operator object is empty: pass a value directly for equality, or one of { eq, gt, gte, lt, lte }`,
      })
    }

    const unknown = keys.find((k) => !RANGE_OPS.has(k))

    if (unknown !== undefined) {
      return yield* new Refused({
        message: `where.${field}: unknown operator "${unknown.slice(0, 40)}"; use a direct value for equality or { eq, gt, gte, lt, lte }`,
      })
    }

    if (Object.hasOwn(obj.value, "eq")) {
      if (keys.length > 1) {
        return yield* new Refused({
          message: `where.${field}: cannot combine "eq" with range operators (${keys.join(", ")})`,
        })
      }

      const eqVal = obj.value.eq

      if (eqVal === undefined || !isScalar(eqVal)) {
        return yield* new Refused({
          message: `where.${field}.eq must be a string, finite number, boolean, or null`,
        })
      }

      conditions.push({ kind: "eq", field, value: eqVal })
      continue
    }

    let valueType: "number" | "string" | undefined
    let gt: string | number | undefined
    let gte: string | number | undefined
    let lt: string | number | undefined
    let lte: string | number | undefined

    for (const op of ["gt", "gte", "lt", "lte"] as const) {
      if (!Object.hasOwn(obj.value, op)) continue

      const bound = obj.value[op]
      let typedBound: string | number
      let kind: "number" | "string"

      if (Predicate.isNumber(bound) && Number.isFinite(bound)) {
        typedBound = bound
        kind = "number"
      } else if (Predicate.isString(bound)) {
        typedBound = bound
        kind = "string"
      } else {
        return yield* new Refused({
          message: `where.${field}.${op} must be a string or finite number`,
        })
      }

      if (valueType !== undefined && valueType !== kind) {
        return yield* new Refused({
          message: `where.${field} range bounds must all be the same type (all numbers or all strings)`,
        })
      }

      valueType = kind

      if (op === "gt") gt = typedBound
      else if (op === "gte") gte = typedBound
      else if (op === "lt") lt = typedBound
      else lte = typedBound
    }

    if (valueType === undefined) {
      return yield* new Refused({
        message: `where.${field} requires at least one of eq, gt, gte, lt, lte`,
      })
    }

    conditions.push({ kind: "range", field, valueType, gt, gte, lt, lte })
  }

  return conditions
})

export const parseOrderBy = Effect.fnUntraced(function* (
  raw: string | ReadonlyArray<string> | undefined,
): Effect.fn.Return<ReadonlyArray<OrderSpec>, Refused> {
  if (raw === undefined) return []

  const items = Predicate.isString(raw)
    ? raw.trim() === ""
      ? []
      : raw.split(",").map((s) => s.trim())
    : raw

  if (items.length > CONFIG_LIMITS.indexFields) {
    return yield* new Refused({
      message: `orderBy lists ${items.length} fields; at most ${CONFIG_LIMITS.indexFields} are allowed`,
    })
  }

  const specs: Array<OrderSpec> = []
  const seen = new Set<string>()

  for (const item of items) {
    const desc = item.startsWith("-")
    const field = desc ? item.slice(1) : item

    if (!FIELD_PATH_PATTERN.test(field)) {
      return yield* new Refused({
        message: `orderBy "${item.slice(0, 60)}" is not a valid field spec: use "field" for ascending or "-field" for descending`,
      })
    }

    if (seen.has(field)) {
      return yield* new Refused({
        message: `orderBy repeats field "${field}"`,
      })
    }

    seen.add(field)
    specs.push({ field, dir: desc ? "DESC" : "ASC" })
  }

  return specs
})

const parseTuple = (tuple: ReadonlyArray<string>): ReadonlyArray<OrderSpec> =>
  tuple.map((spec) =>
    spec.startsWith("-")
      ? { field: spec.slice(1), dir: "DESC" as const }
      : { field: spec, dir: "ASC" as const },
  )

const describeQuery = (
  conditions: ReadonlyArray<FieldCondition>,
  orderBy: ReadonlyArray<OrderSpec>,
) => {
  const parts: Array<string> = []

  if (conditions.length > 0) parts.push(`where [${conditions.map((c) => c.field).join(", ")}]`)

  if (orderBy.length > 0)
    parts.push(
      `orderBy [${orderBy.map((o) => (o.dir === "DESC" ? `-${o.field}` : o.field)).join(", ")}]`,
    )

  return parts.join(" ")
}

type IndexMatch = {
  readonly tuple: ReadonlyArray<string>
  readonly cols: ReadonlyArray<OrderSpec>
  readonly scanDir: "forward" | "backward"
  readonly eqCount: number
  readonly effectiveOrder: ReadonlyArray<OrderSpec>
}

const matchIndex = Effect.fnUntraced(function* (
  collection: string,
  declared: ReadonlyArray<ReadonlyArray<string>>,
  conditions: ReadonlyArray<FieldCondition>,
  orderBy: ReadonlyArray<OrderSpec>,
): Effect.fn.Return<IndexMatch, Refused> {
  const eqFields = new Set(conditions.flatMap((c) => (c.kind === "eq" ? [c.field] : [])))
  const rangeConditions = conditions.filter((c) => c.kind === "range")

  if (rangeConditions.length > 1) {
    return yield* new Refused({
      message: `query on "${collection}" can filter at most one field by range (gt/gte/lt/lte); got ${rangeConditions.map((c) => c.field).join(", ")}`,
    })
  }

  const rangeField = rangeConditions[0]?.field
  const effectiveOrder = orderBy.filter((o) => !eqFields.has(o.field))
  const k = eqFields.size

  for (const tuple of declared) {
    const cols = parseTuple(tuple)

    if (cols.length < k) continue

    if (!cols.slice(0, k).every((c) => eqFields.has(c.field))) continue

    if (rangeField !== undefined && cols[k]?.field !== rangeField) continue

    if (effectiveOrder.length === 0) {
      return { tuple, cols, scanDir: "forward", eqCount: k, effectiveOrder }
    }

    if (rangeField !== undefined && effectiveOrder[0]?.field !== rangeField) continue

    if (effectiveOrder.length > cols.length - k) continue

    const fieldsMatch = effectiveOrder.every((o, i) => cols[k + i]?.field === o.field)

    if (!fieldsMatch) continue

    const forward = effectiveOrder.every((o, i) => cols[k + i]?.dir === o.dir)
    const backward = effectiveOrder.every((o, i) => cols[k + i]?.dir !== o.dir)

    if (!forward && !backward) continue

    return {
      tuple,
      cols,
      scanDir: forward ? "forward" : "backward",
      eqCount: k,
      effectiveOrder,
    }
  }

  const suggested: Array<string> = [
    ...eqFields,
    ...(rangeField !== undefined && !effectiveOrder.some((o) => o.field === rangeField)
      ? [rangeField]
      : []),
    ...effectiveOrder.map((o) => (o.dir === "DESC" ? `-${o.field}` : o.field)),
  ]

  const listed = declared.length === 0 ? "none" : declared.map((t) => JSON.stringify(t)).join(", ")

  return yield* new Refused({
    message: `collection "${collection}" has no declared index covering ${describeQuery(conditions, orderBy)} (declared indexes: ${listed}). Add it to openbelt.json under collections.${collection}.indexes: ${JSON.stringify([suggested])} and deploy.`,
  })
})

const predicateSql = (conditions: ReadonlyArray<FieldCondition>, alias: string) => {
  const clauses: Array<string> = []
  const bindings: Array<unknown> = []
  const dataCol = `${alias}data`

  for (const cond of conditions) {
    const jpath = toJsonPath(cond.field)
    const expr = `json_extract(${dataCol}, '${jpath}')`
    const typeExpr = `json_type(${dataCol}, '${jpath}')`

    if (cond.kind === "eq") {
      if (cond.value === null) {
        clauses.push(`${expr} IS NULL`)
      } else if (cond.value === true) {
        clauses.push(`${expr} = 1 AND ${typeExpr} = 'true'`)
      } else if (cond.value === false) {
        clauses.push(`${expr} = 0 AND ${typeExpr} = 'false'`)
      } else if (Predicate.isNumber(cond.value)) {
        clauses.push(`${expr} = ? AND ${typeExpr} IN ('integer', 'real')`)
        bindings.push(cond.value)
      } else {
        clauses.push(`${expr} = ? AND ${typeExpr} = 'text'`)
        bindings.push(cond.value)
      }

      continue
    }

    if (cond.gt !== undefined) {
      clauses.push(`${expr} > ?`)
      bindings.push(cond.gt)
    }

    if (cond.gte !== undefined) {
      clauses.push(`${expr} >= ?`)
      bindings.push(cond.gte)
    }

    if (cond.lt !== undefined) {
      clauses.push(`${expr} < ?`)
      bindings.push(cond.lt)
    }

    if (cond.lte !== undefined) {
      clauses.push(`${expr} <= ?`)
      bindings.push(cond.lte)
    }

    clauses.push(
      cond.valueType === "number" ? `${typeExpr} IN ('integer', 'real')` : `${typeExpr} = 'text'`,
    )
  }

  return { clauses, bindings }
}

const ftsTextExpr = (rowAlias: string, field: string) => {
  const jpath = toJsonPath(field)

  return `iif(json_type(${rowAlias}.data, '${jpath}') IN ('text', 'integer', 'real'), CAST(json_extract(${rowAlias}.data, '${jpath}') AS TEXT), '')`
}

const indexNameOf = (dataset: DatasetName, collection: string, tuple: ReadonlyArray<string>) => {
  const safe = collection.replaceAll("-", "_")
  const hash = fnv1a(`${collection}\0${tuple.join(",")}`)

  return `idx_${dataset}_${safe}_${hash}`
}

const ftsTableOf = (dataset: DatasetName, collection: string) => `docs_${dataset}_fts_${collection}`

const querySignature = (
  collection: string,
  conditions: ReadonlyArray<FieldCondition>,
  orderBy: ReadonlyArray<OrderSpec>,
  search: string | undefined,
) =>
  fnv1a(
    JSON.stringify({
      c: collection,
      w: conditions,
      o: orderBy,
      s: search ?? null,
    }),
  )

export const encodeQueryCursor = (offset: number, sig: string) =>
  btoa(`q:${JSON.stringify({ o: offset, s: sig })}`)

const decodeQueryCursor = Effect.fnUntraced(function* (
  cursor: string | undefined,
  expectedSig: string,
): Effect.fn.Return<number, Refused> {
  if (cursor === undefined) return 0

  let text: string

  try {
    text = atob(cursor)
  } catch {
    return yield* new Refused({
      message: `cursor "${cursor.slice(0, 40)}" isn't valid for this query: pass the cursor from the previous page as is, or leave it out to start from the first page`,
    })
  }

  if (!text.startsWith("q:")) {
    return yield* new Refused({
      message: `cursor "${cursor.slice(0, 40)}" isn't valid for this query: pass the cursor from the previous page with the same where, orderBy and search, or leave it out to start from the first page`,
    })
  }

  const parsed = decodeCursorPayload(text.slice(2))

  if (Option.isNone(parsed) || parsed.value.s !== expectedSig) {
    return yield* new Refused({
      message: `cursor "${cursor.slice(0, 40)}" doesn't match this query: keep the same where, orderBy and search when paging, or leave cursor out to start from the first page`,
    })
  }

  return parsed.value.o
})

type PreparedQuery = {
  readonly sql: string
  readonly bindings: ReadonlyArray<unknown>
  readonly offset: number
  readonly sig: string
}

export const openIndexes = (storage: DurableObjectStorage, dataset: DatasetName) => {
  const { sql, kv } = storage
  const source = `docs_${dataset}`
  const stateKey = `indexes:state:${dataset}`
  const observedKey = `indexes:config:${dataset}`

  const loadState = (): IndexState =>
    Option.getOrElse(decodeState(kv.get(stateKey)), () => EMPTY_STATE)

  const saveState = (next: IndexState) => {
    if (next.indexes.length === 0 && next.fts.length === 0) kv.delete(stateKey)
    else kv.put(stateKey, next)
  }

  const dropFtsEntry = Effect.fnUntraced(function* (table: string) {
    for (const suffix of ["ai", "au", "ad"])
      yield* sql.exec(`DROP TRIGGER IF EXISTS "${table}_${suffix}"`)
    yield* sql.exec(`DROP TABLE IF EXISTS "${table}"`)
  })

  const drop = Effect.fnUntraced(function* () {
    const state = loadState()

    for (const entry of state.fts) yield* dropFtsEntry(entry.table)

    for (const entry of state.indexes) yield* sql.exec(`DROP INDEX IF EXISTS "${entry.name}"`)

    kv.delete(stateKey)
    kv.delete(observedKey)
  })

  const prune = Effect.fnUntraced(function* (
    collections: Readonly<Record<string, CollectionEntry>>,
  ) {
    const declaredIndexes = new Map<string, Set<string>>()
    const declaredSearch = new Map<string, string>()

    for (const [key, entry] of Object.entries(collections)) {
      if (key.endsWith("*")) continue

      const idxs = collectionIndexesOf(entry)

      if (idxs.length > 0) {
        declaredIndexes.set(key, new Set(idxs.map((t) => JSON.stringify(t))))
      }

      const search = collectionSearchOf(entry)

      if (search.length > 0) {
        declaredSearch.set(key, JSON.stringify(search))
      }
    }

    const signature = JSON.stringify({
      i: [...declaredIndexes.entries()]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([k, set]) => [k, [...set].toSorted()]),
      s: [...declaredSearch.entries()].toSorted(([a], [b]) => a.localeCompare(b)),
    })

    if (kv.get<string>(observedKey) === signature) return

    const current = loadState()

    if (
      current.indexes.length === 0 &&
      current.fts.length === 0 &&
      declaredIndexes.size === 0 &&
      declaredSearch.size === 0
    ) {
      kv.put(observedKey, signature)

      return
    }

    yield* storage.transaction(
      Effect.gen(function* () {
        const state = loadState()
        const keptIndexes: Array<typeof StoredIndex.Type> = []
        const keptFts: Array<typeof StoredFts.Type> = []

        for (const entry of state.indexes) {
          const wanted = declaredIndexes.get(entry.collection)

          if (wanted !== undefined && wanted.has(JSON.stringify(entry.fields))) {
            keptIndexes.push(entry)
          } else {
            yield* sql.exec(`DROP INDEX IF EXISTS "${entry.name}"`)
          }
        }

        for (const entry of state.fts) {
          const wanted = declaredSearch.get(entry.collection)

          if (wanted !== undefined && wanted === JSON.stringify(entry.fields)) {
            keptFts.push(entry)
          } else {
            yield* dropFtsEntry(entry.table)
          }
        }

        saveState({ indexes: keptIndexes, fts: keptFts })
        kv.put(observedKey, signature)
      }),
    )
  })

  const ensureIndex = Effect.fnUntraced(function* (
    collection: string,
    tuple: ReadonlyArray<string>,
    checkStorage: () => Effect.Effect<void, Refused, HoldingTurn>,
  ): Effect.fn.Return<string, Refused, HoldingTurn> {
    const idxName = indexNameOf(dataset, collection, tuple)
    const current = loadState()

    if (current.indexes.some((entry) => entry.name === idxName)) return idxName

    yield* storage.transaction(
      Effect.gen(function* () {
        const state = loadState()

        if (state.indexes.some((entry) => entry.name === idxName)) return

        const cols = parseTuple(tuple)
          .map((c) => `json_extract(data, '${toJsonPath(c.field)}') ${c.dir}`)
          .join(", ")

        yield* sql.exec(
          `CREATE INDEX IF NOT EXISTS "${idxName}" ON ${source} (${cols}) WHERE collection = '${collection}' AND gone = 0`,
        )

        saveState({
          ...state,
          indexes: [...state.indexes, { name: idxName, collection, fields: [...tuple] }],
        })

        yield* checkStorage()
      }),
    )

    return idxName
  })

  const ensureFts = Effect.fnUntraced(function* (
    collection: string,
    fields: ReadonlyArray<string>,
    checkStorage: () => Effect.Effect<void, Refused, HoldingTurn>,
  ): Effect.fn.Return<string, Refused, HoldingTurn> {
    const table = ftsTableOf(dataset, collection)
    const fieldSig = JSON.stringify(fields)
    const current = loadState()
    const existing = current.fts.find((entry) => entry.collection === collection)

    if (existing !== undefined && JSON.stringify(existing.fields) === fieldSig) return table

    yield* storage.transaction(
      Effect.gen(function* () {
        const state = loadState()
        const stored = state.fts.find((entry) => entry.collection === collection)

        if (stored !== undefined && JSON.stringify(stored.fields) === fieldSig) return

        if (stored !== undefined) yield* dropFtsEntry(stored.table)

        const colNames = fields.map((_, i) => `c${i}`).join(", ")
        const selectExprs = fields.map((f) => ftsTextExpr(source, f)).join(", ")
        const newExprs = fields.map((f) => ftsTextExpr("NEW", f)).join(", ")

        yield* sql.exec(
          `CREATE VIRTUAL TABLE IF NOT EXISTS "${table}" USING fts5(${colNames}, content='', contentless_delete=1, tokenize='porter unicode61')`,
        )

        yield* sql.exec(
          `INSERT INTO "${table}"(rowid, ${colNames}) SELECT rowid, ${selectExprs} FROM ${source} WHERE collection = '${collection}' AND gone = 0`,
        )

        yield* sql.exec(
          `CREATE TRIGGER "${table}_ai" AFTER INSERT ON ${source} WHEN NEW.collection = '${collection}' AND NEW.gone = 0 BEGIN INSERT INTO "${table}"(rowid, ${colNames}) VALUES (NEW.rowid, ${newExprs}); END`,
        )

        yield* sql.exec(
          `CREATE TRIGGER "${table}_ad" AFTER DELETE ON ${source} WHEN OLD.collection = '${collection}' AND OLD.gone = 0 BEGIN DELETE FROM "${table}" WHERE rowid = OLD.rowid; END`,
        )

        yield* sql.exec(
          `CREATE TRIGGER "${table}_au" AFTER UPDATE ON ${source} WHEN OLD.collection = '${collection}' OR NEW.collection = '${collection}' BEGIN DELETE FROM "${table}" WHERE rowid = OLD.rowid AND OLD.collection = '${collection}' AND OLD.gone = 0; INSERT INTO "${table}"(rowid, ${colNames}) SELECT NEW.rowid, ${newExprs} WHERE NEW.collection = '${collection}' AND NEW.gone = 0; END`,
        )

        saveState({
          ...state,
          fts: [
            ...state.fts.filter((entry) => entry.collection !== collection),
            { table, collection, fields: [...fields] },
          ],
        })

        yield* checkStorage()
      }),
    )

    return table
  })

  const prepare = Effect.fn("Indexes.prepare")(function* (args: {
    readonly collection: string
    readonly columns: string
    readonly entry: CollectionEntry | undefined
    readonly options: QueryOptions
    readonly cursor: string | undefined
    readonly author: string | undefined
    readonly checkStorage: () => Effect.Effect<void, Refused, HoldingTurn>
  }): Effect.fn.Return<PreparedQuery, Refused, HoldingTurn> {
    const { collection, columns, entry, options, cursor, author, checkStorage } = args

    const collProblem = collectionProblem(collection)

    if (collProblem !== undefined) return yield* new Refused({ message: collProblem })

    const conditions = yield* parseWhere(options.where)
    const orderBy = yield* parseOrderBy(options.orderBy)
    const rawSearch = options.search?.trim()
    const search = rawSearch !== undefined && rawSearch !== "" ? rawSearch : undefined

    if (search !== undefined) {
      if (search.length > MAX_SEARCH_CHARS) {
        return yield* new Refused({
          message: `search query is ${search.length} characters, over the limit of ${MAX_SEARCH_CHARS}`,
        })
      }

      const tokens = search.split(/\s+/).filter(Boolean)

      if (tokens.length > MAX_SEARCH_TOKENS) {
        return yield* new Refused({
          message: `search query has ${tokens.length} terms, over the limit of ${MAX_SEARCH_TOKENS}`,
        })
      }

      const searchFields = collectionSearchOf(entry)

      if (searchFields.length === 0) {
        return yield* new Refused({
          message: `collection "${collection}" has no full-text search configured. Add "search": ["title", "body"] to openbelt.json under collections.${collection} and deploy.`,
        })
      }

      const sig = querySignature(collection, conditions, orderBy, search)
      const offset = yield* decodeQueryCursor(cursor, sig)
      const table = yield* ensureFts(collection, searchFields, checkStorage)
      const matched = quoteFtsQuery(search)

      const dCols = columns
        .split(",")
        .map((c) => `d.${c.trim()}`)
        .join(", ")

      const whereParts: Array<string> = [
        `"${table}" MATCH ?`,
        `d.collection = '${collection}'`,
        "d.gone = 0",
      ]

      const queryBindings: Array<unknown> = [matched]

      if (author !== undefined) {
        whereParts.push("d.author = ?")
        queryBindings.push(author)
      }

      const condSql = predicateSql(conditions, "d.")

      whereParts.push(...condSql.clauses)
      queryBindings.push(...condSql.bindings)

      const orderClause =
        orderBy.length > 0
          ? `${orderBy.map((o) => `json_extract(d.data, '${toJsonPath(o.field)}') ${o.dir}`).join(", ")}, d.rowid DESC`
          : `bm25("${table}") ASC, d.rowid DESC`

      return {
        sql: `SELECT ${dCols} FROM "${table}" f JOIN ${source} d ON d.rowid = f.rowid WHERE ${whereParts.join(" AND ")} ORDER BY ${orderClause} LIMIT ? OFFSET ?`,
        bindings: queryBindings,
        offset,
        sig,
      }
    }

    const declaredIndexes = collectionIndexesOf(entry)
    const matched = yield* matchIndex(collection, declaredIndexes, conditions, orderBy)
    const sig = querySignature(collection, conditions, orderBy, undefined)
    const offset = yield* decodeQueryCursor(cursor, sig)
    const idxName = yield* ensureIndex(collection, matched.tuple, checkStorage)

    const whereParts: Array<string> = [`collection = '${collection}'`, "gone = 0"]
    const queryBindings: Array<unknown> = []

    if (author !== undefined) {
      whereParts.push("author = ?")
      queryBindings.push(author)
    }

    const condSql = predicateSql(conditions, "")

    whereParts.push(...condSql.clauses)
    queryBindings.push(...condSql.bindings)

    const orderCols =
      matched.effectiveOrder.length > 0
        ? matched.effectiveOrder
        : matched.cols.slice(matched.eqCount)

    const rowidDir = matched.scanDir === "forward" ? "ASC" : "DESC"

    const orderParts = [
      ...orderCols.map((o) => `json_extract(data, '${toJsonPath(o.field)}') ${o.dir}`),
      `rowid ${rowidDir}`,
    ]

    return {
      sql: `SELECT ${columns} FROM ${source} INDEXED BY "${idxName}" WHERE ${whereParts.join(" AND ")} ORDER BY ${orderParts.join(", ")} LIMIT ? OFFSET ?`,
      bindings: queryBindings,
      offset,
      sig,
    }
  })

  return {
    prune,
    prepare,
    drop,
  }
}
