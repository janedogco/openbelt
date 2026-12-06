// (a headless Chrome the platform starts itself, runtime/browser.ts),
import * as Runtime from "@openbelt/runtime"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schedule from "effect/Schedule"
import { type CheckReport, Refused } from "@openbelt/model"
import { SESSION_MS, SESSION_SECRET, sessions } from "../auth/session.ts"
import { reason, within } from "./steps.ts"
import {
  type Checked,
  checkTimeLimit,
  type CheckTarget,
  type Cookies,
  inspect,
  type Person,
  phases,
  type Sealed,
} from "./inspect.ts"

export type { Person } from "./inspect.ts"

/** Retries when a remote browser session connects over CDP but stalls before receiving any HTTP response. */
const DEAD_BROWSER_RETRIES = 2

const isDeadBrowser = (report: CheckReport) =>
  report.status === null &&
  report.failedRequests.length === 0 &&
  report.errors.some(
    (line) =>
      line.includes("the browser stopped:") ||
      (line.includes("the page didn't load:") &&
        /Timeout|took longer than|has been closed/i.test(line)),
  )

/** The most a check's steps may take, for `people` signed in, with or without the app's tools: what check_app books (mcp.ts). */
export class Checker extends Context.Service<
  Checker,
  {
    readonly check: (target: CheckTarget) => Effect.Effect<Checked, Refused>
  }
>()("openbelt/Checker") {
  /** Over a headless Chrome the platform starts itself (runtime/browser.ts). */
  static readonly layer = Layer.effect(
    Checker,
    Effect.gen(function* () {
      const chrome = yield* Runtime.Browser

      const cookies = sessions(yield* SESSION_SECRET.pipe(Effect.orDie))

      return {
        check: Effect.fn("Checker.check")(function* (target: CheckTarget) {
          const started = Date.now()
          const timed = phases()

          const until =
            started +
            Math.min(
              SESSION_MS,
              checkTimeLimit(target.people.length, target.tools) +
                15_000 +
                DEAD_BROWSER_RETRIES * 10_000,
            )

          const urls = [new URL(target.root).origin, ...target.others]
          const previewEnv = /^\/_preview\/([^/]+)\//.exec(new URL(target.root).pathname)?.[1]
          const envScope = previewEnv === undefined ? {} : { env: previewEnv }
          const readonly = target.blockWrites ? { readonly: true } : {}

          const sealFor = (who: Person | undefined) =>
            target.isPublic === true
              ? Effect.succeed<Cookies>([])
              : Effect.forEach(urls, (url) => {
                  const host = new URL(url).host

                  const { scope } = target

                  return Effect.map(
                    cookies.seal(
                      scope.kind === "picture"
                        ? { kind: "shot", host, until, app: scope.app, ...envScope }
                        : who === undefined
                          ? {
                              kind: "check",
                              host,
                              until,
                              by: target.by,
                              apps: scope.apps,
                              ...envScope,
                              ...readonly,
                            }
                          : {
                              kind: "test",
                              email: who.email,
                              name: who.shown,
                              groups: who.groups,
                              host,
                              until,
                              by: target.by,
                              apps: scope.apps,
                              ...envScope,
                              ...readonly,
                            },
                    ),
                    (value) => ({ url, value }),
                  )
                })

          const sealed: Sealed = {
            ...target,
            cookies: yield* sealFor(undefined),
            people: yield* Effect.forEach(target.people, (person) =>
              Effect.map(sealFor(person), (sealedFor) => ({ ...person, cookies: sealedFor })),
            ),
          }

          // A browser launch can fail for reasons of its own (a busy machine is slow to start Chrome):
          // two more tries, 2s then 4s apart, before refusing.
          const launchBrowser = Effect.tryPromise({
            try: () => {
              const launching = chrome.launch()

              return within(20_000, "starting the browser", () => launching).catch(
                (cause: unknown) => {
                  void launching.then(
                    (late) => late.close().catch(() => undefined),
                    () => undefined,
                  )
                  throw cause
                },
              )
            },
            catch: (cause) =>
              new Refused({
                message: `check_app couldn't start a browser (${reason(cause)}). Try again in a minute.`,
              }),
          }).pipe(
            Effect.tapError((e) => Effect.logWarning(`check_app: ${e.message}; trying again`)),
            Effect.retry({
              times: 2,
              schedule: Schedule.exponential("2 seconds"),
              while: () => !Runtime.stopping(),
            }),
          )

          const runOnce = Effect.gen(function* () {
            const owned = yield* launchBrowser

            timed.lap("launch")

            const opened = Date.now()

            return yield* Effect.promise(async (): Promise<Omit<Checked, "ms">> => {
              try {
                return await inspect(owned.browser, sealed, opened, timed.lap)
              } catch (cause) {
                const report: CheckReport = {
                  url: target.root + target.path,
                  status: null,
                  title: "",
                  errors: [`the browser stopped: ${reason(cause)}`],
                  console: [],
                  dialogs: [],
                  failedRequests: [],
                  denied: [],
                  expectedDenials: [],
                  blocked: [],
                  refusedTools: [],
                  steps: [],
                  text: "",
                  controls: [],
                  incomplete: null,
                  ms: Date.now() - started,
                }

                return {
                  report,
                  screenshot: undefined,
                  dark: undefined,
                  cards: { kind: "none", why: "the browser stopped" },
                }
              } finally {
                await owned.close().catch(() => undefined)
                timed.lap("close")
              }
            })
          })

          let checked = yield* runOnce

          for (
            let attempt = 1;
            attempt <= DEAD_BROWSER_RETRIES && !Runtime.stopping() && isDeadBrowser(checked.report);
            attempt++
          ) {
            yield* Effect.logWarning(
              `check_app: browser session stalled before loading (${checked.report.errors[0] ?? "no response"}); trying a fresh browser (${attempt + 1}/${DEAD_BROWSER_RETRIES + 1})`,
            ).pipe(Effect.annotateLogs({ trace: target.trace }))
            checked = yield* runOnce
          }

          const ms = Date.now() - started

          // One line per check saying where its time went (bench: scripts/verify/bench/check-app-bench.ts).
          yield* Effect.logInfo(
            `check_app: ${ms} ms (${Object.entries(timed.spent)
              .map(([phase, spent]) => `${phase} ${spent}`)
              .join(", ")})`,
          ).pipe(Effect.annotateLogs({ trace: target.trace, phases: timed.spent }))

          return { ...checked, ms }
          // The object that asked (a shot is an app's own callback) gives up its turn while the browser works: the pages it opens
          // are requests to that object and to the people's MCP instances, and they'd wait for a turn the check holds.
        }, Runtime.idle),
      }
    }),
  )
}
