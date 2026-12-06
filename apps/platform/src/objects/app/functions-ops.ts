import type * as Runtime from "@openbelt/runtime"
import type * as Effect from "effect/Effect"
import * as Semaphore from "effect/Semaphore"
import type { ListRange } from "./data.ts"
import type { CollectionSummary, Doc, Json, Refused } from "@openbelt/model"
import { createAttemptRunner } from "./attempt.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import { type Dataset, type Reader, rerunGate } from "./shared.ts"
import { openFunctionsCatalog } from "./functions-catalog.ts"
import { openFunctionsLaters } from "./functions-laters.ts"
import { openFunctionsQuery } from "./functions-query.ts"
import { openFunctionsExecute } from "./functions-execute.ts"
import { openFunctionsHttp } from "./functions-http.ts"

export type FunctionsOpsDeps = {
  readonly access: () => AppDataAccess
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
  readonly list: (
    env: string | undefined,
    reader: Reader | null,
    collection: string,
    range: ListRange,
  ) => Effect.Effect<
    { readonly docs: Array<Doc>; readonly cursor: string | null },
    Refused,
    Runtime.HoldingTurn
  >
  readonly fitSchema: (
    env: string | undefined,
    collection: string,
    data: Json,
  ) => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
  readonly job: () => Runtime.Callback<Json>
  readonly bookSweep: () => Effect.Effect<void, never, Runtime.HoldingTurn>
}

export const openFunctionsOps = (base: AppBase, deps: FunctionsOpsDeps) => {
  const catalog = openFunctionsCatalog(base, deps.access)

  const laters = openFunctionsLaters(base, {
    access: deps.access,
    functionsOf: catalog.functionsOf,
    job: deps.job,
  })

  const retries = Semaphore.makeUnsafe(1)
  const reruns = rerunGate()

  const { execute } = openFunctionsExecute(base, {
    access: deps.access,
    catalog,
    laters,
    attemptOf: () => attemptOf,
    storageFull: deps.storageFull,
    retries,
    reruns,
  })

  const { revalidateCache, runQuery, publicOrigin, publicQuery } = openFunctionsQuery(base, {
    access: deps.access,
    execute,
  })

  const attemptOf = createAttemptRunner(base, {
    dataOf: (env) => deps.access().dataOf(env),
    summaries: deps.summaries,
    list: deps.list,
    fitSchema: deps.fitSchema,
    bookLater: laters.bookLater,
    cancelLater: laters.cancelLater,
    listLaters: laters.listLaters,
    revalidateCache,
    execute,
    reruns,
    bookSweep: deps.bookSweep,
  })

  const { executeHttp } = openFunctionsHttp(base, {
    access: deps.access,
    catalog,
    laters,
    attemptOf,
    storageFull: deps.storageFull,
    retries,
    reruns,
  })

  return {
    functionsOf: catalog.functionsOf,
    functionDetails: catalog.functionDetails,
    functionCode: catalog.functionCode,
    exposedFunctions: catalog.exposedFunctions,
    execute,
    executeHttp,
    runQuery,
    publicOrigin,
    publicQuery,
    functionsWithInput: catalog.functionsWithInput,
  }
}
