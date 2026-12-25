import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import { nonceBook, openSecrets } from "./capabilities.ts"
import { openActivityReport } from "./activity-report.ts"
import { openAppCache } from "./cache.ts"
import type { Purger } from "../../lib/cdn.ts"
import { appUrl } from "@openbelt/model/hosts"
import { type InputReads, observe, readPart } from "@openbelt/model/contracts"
import { openFunctions } from "./functions.ts"
import { openHookSecrets } from "./hooks.ts"
import { openAppLimits } from "./limits.ts"
import type { openLive } from "./live.ts"
import {
  type DatasetName,
  type Doc,
  type FunctionContract,
  type Json,
  type LogLine,
} from "@openbelt/model"
import { maskedFor } from "../../lib/public.ts"
import { openPublicBudget } from "../../lib/rate.ts"
import { openRuns } from "./runs.ts"
import type { openSchedules } from "./schedules.ts"
import type { openShots } from "./shots.ts"
import { openTrees } from "./trees.ts"
import { type Opener, openUsage } from "./usage.ts"
import { type Reach } from "../../lib/upstream-egress.ts"
import type { openVersions } from "./versions.ts"
import {
  type ChangeWaiter,
  type Dataset,
  decodeSeen,
  decodeWorkspaceId,
  KEEP_LOGS,
  LOG_LEVEL,
  NOTHING_SEEN,
  OPEN_SENT_MS,
  type Reader,
  type Seen,
  SocketTag,
  TRIM_EVERY,
  workspaceStub,
} from "./shared.ts"

export type AppVersions = Effect.Success<ReturnType<typeof openVersions>>

export type AppShots = Effect.Success<ReturnType<typeof openShots>>

export type AppLive = ReturnType<typeof openLive>

export type AppSchedules = Effect.Success<ReturnType<typeof openSchedules>>

type AppState = Effect.Success<typeof Runtime.DurableObjectState>

export type AppConfigValues = {
  readonly secretsKey: string
  readonly reach: Reach
  readonly publicHost: string
  readonly purger: Purger
  readonly hiddenMs: number
  readonly uploads: boolean
}

const isLocalOrigin = (value: string | undefined) => {
  if (value === undefined || !URL.canParse(value)) return false

  const hostname = new URL(value).hostname.toLowerCase()

  return hostname === "localhost" || hostname.endsWith(".localhost")
}

export const createAppBase = Effect.fnUntraced(function* (
  state: AppState,
  loader: Runtime.SandboxLoader,
  config: AppConfigValues,
) {
  const { sql, kv } = state.storage

  const name = () => kv.get<string>("name") ?? "?"

  /** The workspace this app is in (its id), set by its first deploy; undefined before one. */
  const workspaceId = () => Option.getOrUndefined(decodeWorkspaceId(kv.get("workspace")))

  const workspaceOf = () => ({
    workspace: workspaceId(),
    origin: kv.get<string>("origin") ?? "",
  })

  /** Replaces a stale *.localhost origin when an app is reached on a real workspace host. */
  const repairOrigin = (callerOrigin: string | undefined) => {
    const appName = kv.get<string>("name")

    if (appName === undefined || callerOrigin === undefined || !URL.canParse(callerOrigin))
      return undefined

    const parsed = new URL(callerOrigin)

    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      isLocalOrigin(parsed.origin)
    )
      return undefined

    const current = kv.get<string>("origin")

    if (current === undefined || !URL.canParse(current) || isLocalOrigin(current))
      kv.put("origin", parsed.origin)

    return appUrl(parsed.origin, appName)
  }

  /** A document as anyone on the public host sees it: members' emails as opaque ids (public.ts). */
  const masked = <D extends Doc>(doc: D): D =>
    maskedFor(config.secretsKey, workspaceId() ?? "", state.id.toString())(doc)

  let logged = 0

  /** One line in the app's own log (logs tool) and in the process's output. */
  const log = Effect.fnUntraced(function* (lvl: LogLine["level"], trace: string, message: string) {
    const entry: LogLine = {
      at: new Date().toISOString(),
      level: lvl,
      trace,
      app: name(),
      message,
    }

    const ws = workspaceId()

    const line = Effect.logWithLevel(LOG_LEVEL[lvl])(message).pipe(
      Effect.annotateLogs({ trace, app: entry.app }),
    )

    yield* ws === undefined ? line : line.pipe(Effect.annotateLogs("workspace", ws))
    yield* sql.exec(
      "INSERT INTO logs (at, level, trace, message) VALUES (?, ?, ?, ?)",
      entry.at,
      entry.level,
      entry.trace,
      entry.message,
    )

    // Trimmed every TRIM_EVERY lines, not after each: the log keeps KEEP_LOGS lines and up to TRIM_EVERY more.
    if (++logged % TRIM_EVERY === 0)
      yield* sql.exec("DELETE FROM logs WHERE id <= (SELECT MAX(id) FROM logs) - ?", KEEP_LOGS)
  })

  const listeners = Effect.fnUntraced(function* (dataset: DatasetName) {
    const found: Array<{
      readonly socket: Runtime.Socket
      readonly reader: Reader
    }> = []

    for (const socket of yield* state.getWebSockets()) {
      const tag = yield* socket.getAttachment(SocketTag).pipe(
        Effect.orElseSucceed((): SocketTag => ({
          dataset: "live",
          audience: "public",
          viewer: null,
        })),
      )

      if (tag.dataset === dataset)
        found.push({
          socket,
          reader:
            tag.audience === "public"
              ? { audience: "public" }
              : { audience: "workspace", me: tag.viewer, groups: tag.groups ?? [] },
        })
    }

    return found
  })

  // Who waits in collection_changes or GET /_changes for a collection to change, by dataset: woken by the next change there.
  const changeWaiters = new Set<ChangeWaiter>()

  const wakeWaiters = (dataset: string, collection: string) => {
    for (const waiter of changeWaiters) {
      if (waiter.dataset !== dataset || waiter.collection !== collection) continue

      changeWaiters.delete(waiter)
      waiter.wake("change")
    }
  }

  const cancelWaiter = (id: string) => {
    for (const waiter of changeWaiters) {
      if (waiter.id !== id) continue

      changeWaiters.delete(waiter)
      waiter.wake("cancelled")
    }
  }

  const revokeWaiters = (match: (waiter: ChangeWaiter) => boolean) => {
    for (const waiter of changeWaiters) {
      if (!match(waiter)) continue

      changeWaiters.delete(waiter)
      waiter.wake("revoked")
    }
  }

  const runs = yield* openRuns(state.storage)
  const appCache = yield* openAppCache(state.storage)
  const appUsage = yield* openUsage(state.storage)
  const activityReport = openActivityReport(state, workspaceId)

  // Opens and buffered function-run activity are written on graceful sleep (with a turn); forced retirement holds no turn and rolls back.
  yield* Effect.addFinalizer((exit) =>
    Exit.isSuccess(exit)
      ? Effect.andThen(appUsage.flush(), activityReport.flushOnSleep())
      : Effect.void,
  )

  /** When each person's open was last sent to the workspace (its Jump back in), so a busy page sends one a minute per person at most. */
  const openSent = new Map<string, number>()

  /** Someone opened one of the app's pages: counted here (usage.ts), and a person's open also told to the workspace, without waiting. */
  // Typed here: AppDO calls WorkspaceDO, whose type is inferred from AppDO's, so inferring this would go round in a circle.
  const pageOpened: (opener: Opener) => Effect.Effect<void, never, Runtime.HoldingTurn> =
    Effect.fnUntraced(function* (opener: Opener) {
      yield* appUsage.opened(opener)

      const workspace = workspaceId()

      if (opener.kind !== "person" || workspace === undefined) return

      const now = Date.now()

      if (now - (openSent.get(opener.email) ?? 0) < OPEN_SENT_MS) return

      openSent.set(opener.email, now)

      yield* Runtime.tell(
        workspaceStub(workspace)
          .appOpened(state.id.toString(), opener.email, new Date(now).toISOString())
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("jump back in: the workspace didn't take this open", cause),
            ),
          ),
      )
    })

  const trees = yield* openTrees(state.storage)
  const opened = new Map<string, Dataset>()

  const envVersion = Effect.fnUntraced(function* (env: string) {
    const [row] = yield* (yield* sql.exec<{ version: string }>(
      "SELECT version FROM environments WHERE env = ?",
      env,
    )).toArray()

    return row?.version
  })

  const environments = Effect.fnUntraced(function* () {
    return yield* (yield* sql.exec<{ env: string; version: string }>(
      "SELECT env, version FROM environments ORDER BY env",
    )).toArray()
  })

  // An app whose workspace isn't known yet (it is set by the first deploy, before any code loads) is its own tenant, never a shared one.
  const functions = openFunctions(
    loader,
    state.id.toString(),
    () => workspaceId() ?? `app:${state.id.toString()}`,
  )

  const nonces = nonceBook()
  const appLimits = openAppLimits(state.storage)
  const sealer = yield* Runtime.sealing(config.secretsKey)
  const sealed = yield* openSecrets(state.storage, sealer, state.id.toString())
  const hookSecrets = openHookSecrets(kv, sealer, state.id.toString())
  const publicBudget = openPublicBudget()
  const fullLogged = new Map<string, number>()

  const previewLive = (env: string) => {
    const { workspace } = workspaceOf()

    return workspace === undefined
      ? Effect.succeed(false)
      : workspaceStub(workspace)
          .previewLive(env)
          .pipe(Effect.orElseSucceed(() => false))
  }

  const seenOf = (fn: string) =>
    Option.getOrElse(decodeSeen(kv.get(`fn-observed:${fn}`)), () => NOTHING_SEEN)

  /** Learns a function's undeclared input (from what the run read of it) and output, and returns its input as learned. */
  const observed = (
    fn: string,
    contract: FunctionContract,
    input: Json,
    result: Json,
    read: InputReads | undefined,
  ) => {
    if (contract.input !== undefined && contract.output !== undefined) return undefined

    const before = seenOf(fn)
    const learned = before.fromReads === true ? before.input : undefined

    const next: Seen = {
      input:
        contract.input === undefined
          ? observe(learned, read === undefined ? input : readPart(input, read))
          : undefined,
      output: contract.output === undefined ? observe(before.output, result) : undefined,
      fromReads: true,
    }

    if (JSON.stringify(next) !== JSON.stringify(before)) kv.put(`fn-observed:${fn}`, next)

    return next.input
  }

  return {
    state,
    sql,
    kv,
    config,
    name,
    workspaceId,
    workspaceOf,
    repairOrigin,
    masked,
    log,
    listeners,
    changeWaiters,
    wakeWaiters,
    cancelWaiter,
    revokeWaiters,
    runs,
    appCache,
    appUsage,
    activityReport,
    pageOpened,
    trees,
    opened,
    envVersion,
    environments,
    functions,
    nonces,
    appLimits,
    sealed,
    hookSecrets,
    publicBudget,
    fullLogged,
    previewLive,
    seenOf,
    observed,
  }
})

export type AppBase = Effect.Success<ReturnType<typeof createAppBase>>

export type AppDataAccess = {
  readonly live: Dataset
  readonly versions: AppVersions
  readonly envData: (env: string) => Effect.Effect<Dataset, never, Runtime.HoldingTurn>
  readonly dataOf: (env: string | undefined) => Effect.Effect<Dataset, never, Runtime.HoldingTurn>
}
