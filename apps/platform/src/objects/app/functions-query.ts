import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { Caller } from "./functions.ts"
import type { Charge, LiveRan, Spec as LiveSpec } from "./live.ts"
import {
  bookedAuthority,
  type Json,
  type Missing,
  newTrace,
  type RunAuthority,
} from "@openbelt/model"
import { publicFunction } from "../../lib/public.ts"
import { settingsOf } from "./versions.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import { noPublicFunction, type Outcome, overMessage, type RunSpec } from "./shared.ts"

export const openFunctionsQuery = (
  base: AppBase,
  deps: {
    readonly access: () => AppDataAccess
    readonly execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>
  },
) => {
  const { state, log, appCache, publicBudget } = base
  const { execute } = deps

  const revalidateCache = Effect.fnUntraced(function* (args: {
    readonly env: string | undefined
    readonly fn: string
    readonly input: Json
    readonly caller: Caller | null
    readonly authority: RunAuthority
    readonly flightKey: string
  }) {
    yield* state.ownEvent(
      `cache.revalidate:${args.fn}`,
      execute({
        env: args.env,
        fn: args.fn,
        input: args.input,
        caller: args.caller,
        via: "cache",
        origin: bookedAuthority(args.authority),
        trace: newTrace(),
        readonly: true,
        forceRefreshKey: args.flightKey,
      }).pipe(
        Effect.asVoid,
        Effect.catchTag("Missing", () => Effect.void),
        Effect.catchDefect((defect) =>
          log("warn", newTrace(), `cache revalidate of ${args.fn} failed: ${String(defect)}`),
        ),
        Effect.ensuring(appCache.finishRevalidation(args.flightKey)),
      ),
    )
  })

  const runQuery = (
    spec: LiveSpec,
    origin: RunAuthority | undefined,
  ): Effect.Effect<LiveRan, never, Runtime.HoldingTurn> =>
    execute({
      env: spec.env,
      fn: spec.name,
      input: spec.input,
      origin,
      caller: spec.audience === "public" ? null : spec.viewer,
      via: spec.via,
      trace: newTrace(),
      expect: "query",
    }).pipe(
      Effect.map((ran): LiveRan =>
        ran.ok
          ? {
              ok: true,
              result: ran.result,
              reads: {
                ...(ran.read ?? { docs: [], collections: [], filtered: [], everything: true }),
                clock: ran.clock,
              },
            }
          : {
              ok: false,
              error: ran.kind === "kind" ? ran.error : `query ${spec.name} failed: ${ran.error}`,
              code: ran.kind === "kind" || ran.kind === "bad_input" ? "invalid" : "function_failed",
            },
      ),
      Effect.catchTag("Missing", (e) =>
        Effect.succeed<LiveRan>({ ok: false, error: e.message, code: "missing" }),
      ),
    )

  /**
   * The authority a run anyone starts on the public host has: the function's own "public".functions entry, its secrets and
   * connections, for it and every run it leads to. Undefined: the function isn't on the public host.
   */
  const publicOrigin = Effect.fnUntraced(function* (fn: string) {
    const { versions } = deps.access()
    const published = settingsOf(yield* versions.config()).public
    const granted = published === undefined ? undefined : publicFunction(published, fn)

    if (granted === undefined) return undefined

    const origin: RunAuthority = {
      kind: "public",
      fn,
      secrets: granted.secrets,
      uses: granted.uses,
    }

    return origin
  })

  /**
   * A public page's watched query: free when only writes from outside the public host made it due, otherwise charged to the app's public
   * budget (and the asking page's address), and given back when it was refused before running.
   */
  const publicQuery = Effect.fnUntraced(function* (spec: LiveSpec, charge: Charge) {
    const origin = yield* publicOrigin(spec.name)

    if (origin === undefined) {
      const unlisted: LiveRan = {
        ok: false,
        error: noPublicFunction(spec.name),
        code: "missing",
      }

      return unlisted
    }

    if (charge === "free") return yield* runQuery(spec, origin)

    const over = publicBudget.charge(charge.address)

    if (over !== undefined) {
      const refused: LiveRan = {
        ok: false,
        error: `${overMessage(over)}, so ${spec.name} didn't run; it runs again for this watch in ${over.retryAfter} s, or on the next change`,
        code: "rate_limited",
        retryAfter: over.retryAfter,
      }

      return refused
    }

    const ran = yield* runQuery(spec, origin)

    if (!ran.ok && ran.code !== "function_failed") publicBudget.refund(charge.address)

    return ran
  })

  return { revalidateCache, runQuery, publicOrigin, publicQuery }
}
