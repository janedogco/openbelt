import * as Runtime from "@openbelt/runtime"
import { Refused } from "@openbelt/model"
import * as Option from "effect/Option"
import { managedKey, loadManaged } from "./personal.ts"
import * as Effect from "effect/Effect"
import { actorKey, type Config } from "./config.ts"
import type { Transcript } from "./model.ts"
import { daily, retryRun } from "./daily.ts"
import { reconcile } from "./threshold.ts"

type Result = {
  manual?: boolean
  status?: string
  next?: number
  reason?: string
  app?: string
  attempt?: number
  title?: string
  action?: string
  output?: string
  usage?: { input: number; output: number } | null
}

type Step = { name: string; at: number; detail?: string }

export type Entry = Result & {
  hasTranscript?: boolean
  started?: number
  steps?: readonly Step[]
  duration?: number
  model?: string
  provider?: string
  instructions?: string
  updated: number
  status: string
}

let enabled = false

let active: Config | undefined

export const install = (config: Config | undefined) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      enabled = true
      active = config
    }),
    () =>
      Effect.sync(() => {
        enabled = false
        active = undefined
      }),
  )

export default class AutomationDO extends Runtime.DurableObject(
  "AutomationDO",
  Effect.gen(function* () {
    const state = yield* Runtime.DurableObjectState

    return Effect.gen(function* () {
      const { storage } = state
      const { kv } = storage
      const paused = () => kv.get<boolean>("paused") === true
      const history = () => kv.get<Entry[]>("history") ?? []
      const schedule = (at: number) => job.schedule("due", { at, payload: {} })

      let running = false
      let requested = false
      let current: Entry | undefined

      const queued = () => {
        const started = kv.get<number>("queuedAt")

        return started && kv.get("manual")
          ? {
              started,
              updated: started,
              manual: true,
              status: "running",
              steps: [{ name: "Queued", at: started }],
            }
          : undefined
      }

      const evaluate = Effect.fn("AutomationDO.evaluate")(function* () {
        if (!enabled || paused()) return
        const key = Option.getOrUndefined(managedKey(state.id.toString()))
        const config = key ? yield* loadManaged(key) : active

        if (!config || paused()) return
        const rule = config.routines.find((r) => actorKey(config, r) === state.id.toString())

        if (!rule) return

        const manual = kv.get<string>("manual")
        const start = queued()?.started ?? Date.now()
        const steps: Step[] = []
        current = {
          started: start,
          updated: start,
          status: "running",
          steps,
          manual: !!manual,
        }

        const progress = (name: string, detail = "") => {
          steps.push({ name, at: Date.now(), detail })
        }

        if (rule.kind === "threshold") progress("Checking the reading")

        let transcript: Transcript | undefined

        const result: Result =
          rule.kind === "threshold"
            ? yield* reconcile(config, rule, storage).pipe(
                Effect.catch((err) => {
                  Runtime.say("warn", "Threshold action failed", {
                    rule: rule.id,
                    reason: err.message,
                  })

                  return Effect.succeed({
                    status: "failed",
                    reason: err.message,
                    next: Date.now() + 30000,
                  })
                }),
              )
            : yield* daily(
                config,
                rule,
                storage,
                paused,
                progress,
                (value) => {
                  transcript = value
                },
                manual,
              )

        current = undefined

        if (manual) {
          kv.delete("manual")
          kv.delete("queuedAt")
        }

        if (result.status) {
          const item: Entry = {
            ...result,
            started: start,
            steps,
            status: result.status,
            updated: Date.now(),
            duration: Date.now() - start,
          }

          if (manual) item.manual = true

          if (rule.kind !== "threshold") {
            item.model = rule.model
            item.provider = config.connections[rule.connection]?.provider ?? rule.connection

            if (rule.instructions) item.instructions = rule.instructions
          }

          if (transcript) {
            kv.put("transcript/" + item.updated, transcript)
            item.hasTranscript = true
          }

          const entries = [item, ...history()]

          for (const old of entries.slice(30)) {
            if (old.hasTranscript) kv.delete("transcript/" + old.updated)
          }

          kv.put("history", entries.slice(0, 30))
        }

        if (manual) {
          if (!paused()) yield* schedule(Date.now())

          return
        }

        const next = requested ? Date.now() : result.next

        if (!paused() && next !== undefined) {
          yield* schedule(next)
          kv.put("next", next)
        } else kv.delete("next")
      })

      // Calls to other objects release the turn. Coalesce changes during a call and read again after it returns.
      const wake = Effect.fn("AutomationDO.wake")(function* () {
        if (running) {
          requested = true

          yield* schedule(Date.now() + 300000)

          return
        }

        running = true
        requested = false
        yield* evaluate().pipe(
          Effect.ensuring(
            Effect.sync(() => {
              running = false
              current = undefined
            }),
          ),
        )
      })

      const job: Runtime.Callback<Record<string, never>> = yield* Runtime.makeCallback(
        "evaluate",
        wake,
        { retry: { delay: "5 minutes" } },
      )

      const request = Effect.fnUntraced(function* () {
        if (paused()) return

        if (running) requested = true
        else yield* schedule(Date.now())
      })

      return {
        request,
        runNow: Effect.fnUntraced(function* () {
          if (paused() || running || kv.get("manual"))
            return yield* new Refused({
              message: "Resume the automation or wait for the current run to finish.",
            })

          return yield* storage.transaction(
            Effect.gen(function* () {
              const started = Date.now()
              kv.put("queuedAt", started)
              kv.put("manual", crypto.randomUUID())
              yield* schedule(started)

              return started
            }),
          )
        }),
        retry: Effect.fnUntraced(function* (updated: number) {
          const last = history()[0]

          if (
            running ||
            kv.get("manual") ||
            paused() ||
            !last ||
            last.status !== "failed" ||
            last.updated !== updated ||
            kv.get("retry") === updated
          )
            return yield* new Refused({
              message: "Only the latest failed run of an enabled automation can be retried.",
            })

          return yield* storage.transaction(
            Effect.gen(function* () {
              retryRun(storage, last.manual)
              kv.put("retry", updated)
              yield* schedule(Date.now())
            }),
          )
        }),
        setPaused: Effect.fn("AutomationDO.setPaused")(function* (pause: boolean) {
          kv.put("paused", pause)
          kv.delete("next")

          if (pause) {
            kv.delete("manual")
            kv.delete("queuedAt")
            yield* job.cancel("due")
          } else yield* request()
        }),
        transcript: (updated: number) =>
          Effect.sync(() => kv.get<Transcript>("transcript/" + updated) ?? null),
        view: () =>
          Effect.sync(() => {
            const entries = history()
            const last = entries[0]
            const live = current ?? queued()

            return {
              paused: paused(),
              running: !!live || !!kv.get("manual"),
              live: live ?? null,
              status: last?.status ?? "waiting",
              updated: last?.updated ?? 0,
              next: kv.get<number>("next") ?? null,
              history: entries,
            }
          }),
      }
    })
  }),
) {}
