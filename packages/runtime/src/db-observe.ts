import { AsyncLocalStorage } from "node:async_hooks"
import * as Predicate from "effect/Predicate"
import * as Fiber from "effect/Fiber"
import type * as Tracer from "effect/Tracer"
import { oneOf } from "./settings.ts"

const mode = oneOf("OPENBELT_DB_TRACE", ["sampled", "all", "off"], "sampled")

export type ScanCheckMode = "off" | "warn" | "fail"

const rawScanMode = (process.env["OPENBELT_CHECK_SCANS"] ?? "").trim().toLowerCase()

/**
 * Env-gated SQLite query-plan scan auditor (`OPENBELT_CHECK_SCANS=1|warn|fail`).
 * Off by default so production incurs zero overhead.
 */
export const scanCheckMode: ScanCheckMode =
  rawScanMode === "fail"
    ? "fail"
    : rawScanMode === "1" || rawScanMode === "true" || rawScanMode === "warn"
      ? "warn"
      : "off"

const DDL_QUERY = /^\s*(?:CREATE|ALTER|DROP)\b/i

const HAS_WHERE = /\bWHERE\b/i

const EXPLAINABLE_DML = /^\s*(?:SELECT|WITH|UPDATE|DELETE|INSERT)\b/i

const MAX_SEEN_PLANS = 5000

const seenScanPlans = new Set<string>()

export const isDdlQuery = (query: string): boolean => DDL_QUERY.test(query)

/** Drop cached plans for an object class after DDL so new or removed indexes are re-checked. */
export const noteSchemaChange = (cls: string): void => {
  const prefix = `${cls}\u0000`

  for (const key of seenScanPlans) {
    if (key.startsWith(prefix)) seenScanPlans.delete(key)
  }
}

export const normalizeScanSql = (query: string): string =>
  query
    .replace(/\s+/g, " ")
    .replace(/\bIN\s*\(\s*\?(?:\s*,\s*\?)*\s*\)/gi, "IN (?)")
    .trim()

export const claimScanCheck = (cls: string, query: string): string | undefined => {
  if (scanCheckMode === "off") return undefined

  if (!EXPLAINABLE_DML.test(query) || !HAS_WHERE.test(query)) return undefined

  const normalized = normalizeScanSql(query)
  const key = `${cls}\u0000${normalized}`

  if (seenScanPlans.has(key)) return undefined

  if (seenScanPlans.size >= MAX_SEEN_PLANS) seenScanPlans.clear()

  seenScanPlans.add(key)

  return normalized
}

export type ScanFinding = {
  readonly tables: ReadonlyArray<string>
  readonly plan: ReadonlyArray<string>
}

const CTE_PLAN = /^(?:MATERIALIZE|CO-ROUTINE)\s+([^\s]+)/i

const SCAN_LINE = /^SCAN\s+([^\s]+)/i

const NON_TABLE_SCAN =
  /\b(?:CONSTANT ROW|VIRTUAL TABLE INDEX|VALUES CLAUSE)\b|^SCAN\s+(?:subquery-\d+|sqlite_(?:master|schema|temp_master|temp_schema))\b/i

/** Extract real table/index full scans from SQLite EXPLAIN QUERY PLAN detail lines. */
export const detectFullScans = (details: ReadonlyArray<string>): ScanFinding | undefined => {
  const materialized = new Set<string>()

  for (const line of details) {
    const cte = CTE_PLAN.exec(line)

    if (cte?.[1] !== undefined) materialized.add(cte[1])
  }

  const tables: Array<string> = []

  for (const line of details) {
    const scan = SCAN_LINE.exec(line)

    if (scan === null || NON_TABLE_SCAN.test(line)) continue

    const target = scan[1] ?? ""

    if (target === "" || materialized.has(target)) continue

    tables.push(target)
  }

  return tables.length === 0 ? undefined : { tables: [...new Set(tables)], plan: details }
}

export type DbContext = {
  readonly parent: Tracer.Span
  readonly enqueued: number
  dispatched: boolean
}

export type DbTiming = {
  readonly queueMs: number
  readonly executionMs: number
  readonly transportMs: number
  readonly sqlQueueMs: number
}

export type DbTotals = DbTiming & { readonly count: number; readonly errors: number }

export const dbTotals = new WeakMap<Tracer.Span, DbTotals>()

export const dbContext = new AsyncLocalStorage<DbContext | undefined>()

/** Epoch milliseconds from the monotonic clock, comparable between this process's worker threads. */
export const now = () => performance.timeOrigin + performance.now()

/** Capture the calling fiber before the database's promise queue can inherit another request's context. */
export const withDbContext = <A>(work: () => A): A => {
  const parent = Fiber.getCurrent()?.cache.span

  const selected =
    mode === "all" ||
    (mode === "sampled" &&
      parent !== undefined &&
      Number.parseInt(parent.traceId.slice(-2), 16) % 16 === 0)

  return dbContext.run(
    parent !== undefined && Predicate.isTagged(parent, "Span") && selected
      ? { parent, enqueued: now(), dispatched: false }
      : undefined,
    work,
  )
}
