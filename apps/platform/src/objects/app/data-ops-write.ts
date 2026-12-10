import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Result from "effect/Result"
import { misfit } from "@openbelt/model/contracts"
import {
  type Actor,
  type AppConfig,
  type BatchWrite,
  collectionProblem,
  collectionSchemaOf,
  type Denied,
  type FunctionContract,
  type FunctionSummary,
  type Json,
  newDocId,
  Refused,
  writeAuthority,
} from "@openbelt/model"
import { matchKey } from "@openbelt/model/rules"
import type { AppBase, AppDataAccess } from "./context.ts"
import {
  checkSeq,
  MAX_LIMIT,
  mergeInto,
  missing,
  type PlannedWrite,
  sized,
  sizeOfDoc,
  type Stamp,
  stampOf,
} from "./data.ts"
import { type Asked, type Dataset, joinHint, type Target } from "./shared.ts"
import { settingsOf, type StoredConfig } from "./versions.ts"

type DataWriteOpsDeps = {
  readonly access: () => AppDataAccess
  readonly configOf: (
    env: string | undefined,
  ) => Effect.Effect<StoredConfig, never, Runtime.HoldingTurn>
  readonly allow: (
    asked: Asked & { readonly actor: Actor; readonly trace: string },
  ) => Effect.Effect<void, Denied, Runtime.HoldingTurn>
  readonly storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
  readonly functionsOf: (
    version: string | undefined,
  ) => Effect.Effect<Array<FunctionSummary>, never, Runtime.HoldingTurn>
  readonly functionCode: (
    version: string,
    fn: string,
  ) => Effect.Effect<
    | {
        readonly hash: string
        readonly code: string
        readonly contract: FunctionContract
        readonly config: AppConfig
      }
    | undefined,
    never,
    Runtime.HoldingTurn
  >
}

export const openDataWriteOps = (base: AppBase, deps: DataWriteOpsDeps) => {
  const { name } = base
  const { configOf, allow, storageFull } = deps

  /** A write's data against its collection's openbelt.json schema, if it has one: refused, naming each field that doesn't fit. */
  const fitSchema = Effect.fnUntraced(function* (
    env: string | undefined,
    collection: string,
    data: Json,
  ) {
    const stored = yield* configOf(env)

    if (stored.kind === "unreadable") return

    const schema = collectionSchemaOf(matchKey(stored.config.collections ?? {}, collection)?.value)

    const problem = schema === undefined ? undefined : misfit(schema, data, collection)

    if (problem === undefined) return

    yield* new Refused({
      message: `${problem}. openbelt.json "collections".${collection}.schema says what a document there holds: change the data to fit it, or the schema (app_info shows it as a type).`,
    })
  })

  const plan = Effect.fnUntraced(function* (
    env: string | undefined,
    data: Dataset,
    collection: string,
    id: string,
    write: BatchWrite,
    actor: Actor,
    trace: string,
  ) {
    const before = write.op === "add" ? null : yield* data.get(collection, id)

    if (write.op === "delete") {
      if (before === null) return yield* missing(collection, id)

      yield* allow({
        env,
        collection,
        op: "delete",
        id,
        doc: before,
        newDoc: null,
        actor,
        trace,
      })
      yield* checkSeq(collection, id, before, write.ifSeq)

      const planned: PlannedWrite = { op: "delete", id, before }

      return planned
    }

    if (write.op === "update" && before === null && write.ifSeq !== 0) {
      return yield* missing(collection, id)
    }

    const next =
      write.op === "update" ? yield* mergeInto(collection, id, before, write.patch) : write.data

    const stamp: Stamp = { by: actor.writer, author: write.author, updatedBy: write.updatedBy }

    yield* allow({
      env,
      collection,
      op: before === null ? "create" : "update",
      id,
      doc: before,
      newDoc: { id, data: next, ...stampOf(stamp, before) },
      actor,
      trace,
    })

    if (write.op !== "add") yield* checkSeq(collection, id, before, write.ifSeq)

    const text = yield* sized(next)

    yield* fitSchema(env, collection, next)

    const planned: PlannedWrite =
      write.op === "add"
        ? { op: "put", id, data: next, text, before, stamp, fresh: true }
        : { op: "put", id, data: next, text, before, stamp }

    return planned
  })

  const writeOne = Effect.fn("AppDO.write")(function* (
    env: string | undefined,
    collection: string,
    one: BatchWrite,
    actor: Actor,
    trace: string,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)
    const full = one.op === "delete" ? undefined : yield* storageFull(trace)

    if (full !== undefined) return yield* new Refused({ message: full })

    const id = one.op === "add" ? newDocId() : one.id
    const planned = yield* plan(env, data, collection, id, one, actor, trace)

    const [doc] = yield* data.writeMany(
      collection,
      [planned],
      actor.writer,
      trace,
      writeAuthority(actor),
    )

    return doc ?? (yield* Effect.die("a write of one document wrote none"))
  })

  const writeMany = Effect.fn("AppDO.writeMany")(function* (
    env: string | undefined,
    collection: string,
    writes: ReadonlyArray<BatchWrite>,
    actor: Actor,
    trace: string,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)
    const full = writes.every((w) => w.op === "delete") ? undefined : yield* storageFull(trace)

    if (full !== undefined) return yield* new Refused({ message: full })

    // Hoist config/rule/schema lookup once for the whole batch so bulk adds don't re-run configOf + prune 2x per doc.
    const stored = writes.length > 1 ? yield* configOf(env) : undefined

    const canFastAdd =
      stored !== undefined &&
      stored.kind === "read" &&
      (actor.rules === "bypass" ||
        (actor.rules === "apply" && matchKey(stored.config.rules ?? {}, collection) === undefined))

    const batchSchema =
      canFastAdd && stored.kind === "read"
        ? collectionSchemaOf(matchKey(stored.config.collections ?? {}, collection)?.value)
        : undefined

    const first = new Map<string, number>()
    const planned: Array<PlannedWrite> = []
    const problems: Array<string> = []

    for (const [i, write] of writes.entries()) {
      const id = write.op === "add" ? newDocId() : write.id
      const which = write.op === "add" ? `docs[${i}]` : `docs[${i}] (${id})`
      const earlier = first.get(id)

      if (earlier !== undefined) {
        problems.push(
          `${which}: docs[${earlier}] has the same id; a batch writes each document once`,
        )
        continue
      }

      first.set(id, i)

      if (canFastAdd && write.op === "add") {
        const checked = sizeOfDoc(write.data)

        if (!checked.ok) {
          problems.push(`${which}: ${checked.message}`)
          continue
        }

        const schemaProblem =
          batchSchema === undefined ? undefined : misfit(batchSchema, write.data, collection)

        if (schemaProblem !== undefined) {
          problems.push(
            `${which}: ${schemaProblem}. openbelt.json "collections".${collection}.schema says what a document there holds: change the data to fit it, or the schema (app_info shows it as a type).`,
          )
          continue
        }

        const stamp: Stamp = { by: actor.writer, author: write.author, updatedBy: write.updatedBy }

        planned.push({
          op: "put",
          id,
          data: write.data,
          text: checked.text,
          before: null,
          stamp,
          fresh: true,
        })
        continue
      }

      const result = yield* Effect.result(
        plan(env, data, collection, id, write, actor, trace).pipe(
          Effect.catchTags({
            Denied: (e) => Effect.fail(`${e.message} (403): ${e.hint}`),
            Refused: (e) => Effect.fail(e.message),
            Missing: (e) => Effect.fail(e.message),
            Conflict: (e) => Effect.fail(e.message),
          }),
        ),
      )

      if (Result.isSuccess(result)) planned.push(result.success)
      else problems.push(`${which}: ${result.failure}`)
    }

    if (problems.length > 0) {
      const one = writes.length === 1

      return yield* new Refused({
        message: one
          ? (problems[0] ?? "")
          : `${problems.length} of ${writes.length} documents can't be written, so none were:\n${problems.join("\n")}`,
      })
    }

    return yield* data.writeMany(collection, planned, actor.writer, trace, writeAuthority(actor))
  })

  const clear = Effect.fn("AppDO.clear")(function* (
    env: string | undefined,
    collection: string,
    actor: Actor,
    trace: string,
  ) {
    const { dataOf } = deps.access()
    const data = yield* dataOf(env)

    if (actor.rules === "apply") {
      let cursor: string | undefined

      do {
        const page = yield* data.list(collection, { limit: MAX_LIMIT, cursor })

        for (const doc of page.docs) {
          yield* allow({
            env,
            collection,
            op: "delete",
            id: doc.id,
            doc,
            newDoc: null,
            actor,
            trace,
          })
        }

        cursor = page.cursor ?? undefined
      } while (cursor !== undefined)
    }

    return yield* data.clear(collection, actor.writer, trace, writeAuthority(actor))
  })

  const writeProblem = Effect.fnUntraced(function* (target: Target, collection: string) {
    const { versions } = deps.access()
    const here = name()

    if (target.kind === "outside") {
      return {
        code: "live_from_preview" as const,
        message: `"${here}" isn't deployed into preview environment "${target.env}", so pages there read its live data, read-only: a preview page never changes live data. To test writes to "${here}", ${joinHint(here, target.env)}`,
      }
    }

    const request = yield* HttpServerRequest
    const caller = request.headers["x-openbelt-caller"]
    const callerEnv = request.headers["x-openbelt-caller-env"]

    if (caller === undefined) {
      return {
        code: "not_writable" as const,
        message: `this write to "${here}" didn't come through an app's host, so OpenBelt can't tell which app's page sent it, and refused it: pages write from their own app's host (db.collection, or db.app("${here}") from another app)`,
      }
    }

    if (target.kind === "live" && callerEnv !== undefined) {
      return {
        code: "live_from_preview" as const,
        message: `a page in preview environment "${callerEnv}" never changes live data, and this is "${here}"'s live "${collection}". To test writes to "${here}", ${joinHint(here, callerEnv)}`,
      }
    }

    if (caller === here) return undefined

    const config = settingsOf(
      yield* versions.config(target.kind === "env" ? target.version : undefined),
    )

    if ((config.writable ?? []).includes(collection)) return undefined

    return {
      code: "not_writable" as const,
      message: `pages of "${caller}" can't change "${here}"'s "${collection}": another app's collections are read-only. To accept writes from other apps, "${here}" lists the collection in its openbelt.json: {"writable": ["${collection}"]}`,
    }
  })

  const ownedByFunctions = Effect.fn("AppDO.ownedByFunctions")(function* (
    collection: string,
    ops: ReadonlyArray<"create" | "update" | "delete">,
    via: string,
  ) {
    const { versions } = deps.access()
    const rule = matchKey(settingsOf(yield* versions.config()).rules ?? {}, collection)?.value

    const closed = ops.filter(
      (op) => rule !== undefined && ["nobody", "false"].includes(rule[op].trim()),
    )

    if (closed.length === 0) return undefined

    const current = versions.liveName()

    if (collectionProblem(collection) !== undefined) return undefined

    const uses = new RegExp(`\\bcollection\\(\\s*["'\`]${collection}["'\`]\\s*\\)`)

    const writers =
      current === undefined
        ? []
        : yield* Effect.filter(
            (yield* deps.functionsOf(undefined)).filter((f) => f.kind === "function"),
            (f) =>
              Effect.map(
                deps.functionCode(current, f.name),
                (found) => found !== undefined && uses.test(found.code),
              ),
          )

    if (writers.length === 0) return undefined

    const named = writers.map((m) => m.name).join(", ")

    return `"${collection}" in "${name()}" is written only by its functions (its rules let nobody ${closed.join(" or ")} there), so ${via} would go around the checks they make, and OpenBelt refused it. Call the function that does this, call_function({ app: "${name()}", function: "<one of: ${named}>", input }) (app_info says what each takes); to seed or fix data, add a function that does it (e.g. "seed") and call that. In a preview environment, test data can be written directly.`
  })

  const remove = (
    env: string | undefined,
    collection: string,
    id: string,
    actor: Actor,
    trace: string,
  ) => writeOne(env, collection, { op: "delete", id }, actor, trace)

  return {
    fitSchema,
    plan,
    writeOne,
    writeMany,
    clear,
    writeProblem,
    ownedByFunctions,
    remove,
  }
}
