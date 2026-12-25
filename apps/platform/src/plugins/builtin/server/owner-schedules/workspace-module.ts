import { type Json, notInApps, Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { owns } from "../../../../auth/door.ts"
import type { AppOwnerScheduleFacts } from "../../../../objects/app/owner-schedules.ts"
import type { WorkspaceOwnerSchedulePort } from "../../../contracts/ai.ts"
import type { OwnerScheduleWorkspacePort } from "../../../contracts/owner-schedules.ts"
import type {
  WorkspaceManagementHandler,
  WorkspaceObjectModule,
  WorkspacePorts,
} from "../../../contracts/quota.ts"

type AppOwnerScheduleMethods = {
  readonly ownerScheduleFacts: () => Effect.Effect<
    AppOwnerScheduleFacts,
    never,
    Runtime.HoldingTurn
  >
}

const ownerScheduleApps = Runtime.namespaceOf<AppOwnerScheduleMethods>("AppDO")

type OwnerSchedulePortView = WorkspaceOwnerSchedulePort & {
  readonly listGrantsForApp?: OwnerScheduleWorkspacePort["listGrantsForApp"] | undefined
  readonly revokeGrant?: OwnerScheduleWorkspacePort["revokeGrant"] | undefined
}

const initMembers = (rawPorts: WorkspacePorts) => {
  const ownerSchedule: OwnerSchedulePortView | undefined = rawPorts.ownerSchedule
  const outsideOf = rawPorts.outsideOf
  const standable = rawPorts.standable

  const management: WorkspaceManagementHandler = Effect.fnUntraced(function* ({
    workspace,
    caller,
    origin,
    route,
    method,
    trace,
    within,
  }) {
    const done = (body: Readonly<Record<string, Json>>) => ({
      status: 200,
      body: { ...body, trace },
    })

    const ownerSchedStatusRoute = /^me\/apps\/([^/]+)\/owner-schedules$/.exec(route)

    if (ownerSchedStatusRoute !== null && method === "GET") {
      const decodedApp = Option.liftThrowable(decodeURIComponent)(ownerSchedStatusRoute[1] ?? "")

      if (Option.isNone(decodedApp)) return yield* new Refused({ message: "invalid app name" })

      const appName = decodedApp.value

      if (
        within !== "every" &&
        (outsideOf === undefined || (yield* outsideOf(within, caller, [appName])) !== undefined)
      )
        return yield* new Refused({ message: notInApps(within, appName) })

      if (standable === undefined || ownerSchedule?.listGrantsForApp === undefined)
        return yield* new Refused({ message: "owner schedules are unavailable" })

      const found = yield* standable(appName)

      if (found === null) return yield* new Refused({ message: `there's no app "${appName}"` })

      if (!owns(caller, found.owned) && caller.role !== "admin")
        return yield* new Refused({
          message: `only ${found.record.owner} (who owns ${appName}) or a workspace admin may inspect its owner schedules`,
        })

      const facts = yield* ownerScheduleApps.getByName(found.record.id).ownerScheduleFacts()
      const grants = yield* ownerSchedule.listGrantsForApp(found.record.id)
      const byFn = new Map(grants.map((g) => [g.fn, g]))

      const schedules = facts.schedules.map((s) => {
        const g = byFn.get(s.fn)

        const approved =
          g !== undefined &&
          found.view === "private" &&
          !facts.hasPublic &&
          !facts.hasWritable &&
          !facts.hasWebhooks &&
          facts.codeDigest !== null &&
          g.codeDigest === facts.codeDigest &&
          g.epoch === facts.epoch &&
          JSON.stringify([...g.tools].toSorted((a, b) => a.localeCompare(b))) ===
            JSON.stringify([...s.tools].toSorted((a, b) => a.localeCompare(b))) &&
          g.aiEnabled === s.aiEnabled &&
          JSON.stringify([...g.aiFunctions].toSorted((a, b) => a.localeCompare(b))) ===
            JSON.stringify([...s.aiFunctions].toSorted((a, b) => a.localeCompare(b)))

        return {
          fn: s.fn,
          cron: s.cron,
          timezone: s.timezone,
          tools: s.tools,
          aiEnabled: s.aiEnabled,
          aiFunctions: s.aiFunctions,
          approved,
          approvalUrl: `${origin}/owner-schedules/${encodeURIComponent(found.record.name)}/${encodeURIComponent(s.fn)}`,
        }
      })

      return done({
        app: found.record.name,
        view: found.view,
        sealed: found.sealed,
        epoch: facts.epoch,
        schedules,
      })
    }

    const ownerSchedRevokeRoute = /^me\/apps\/([^/]+)\/owner-schedules\/([^/]+)\/revoke$/.exec(
      route,
    )

    if (ownerSchedRevokeRoute !== null && method === "POST") {
      const decodedApp = Option.liftThrowable(decodeURIComponent)(ownerSchedRevokeRoute[1] ?? "")
      const decodedFn = Option.liftThrowable(decodeURIComponent)(ownerSchedRevokeRoute[2] ?? "")

      if (Option.isNone(decodedApp) || Option.isNone(decodedFn))
        return yield* new Refused({ message: "invalid app or schedule function name" })

      const appName = decodedApp.value
      const scheduleFn = decodedFn.value

      if (
        within !== "every" &&
        (outsideOf === undefined || (yield* outsideOf(within, caller, [appName])) !== undefined)
      )
        return yield* new Refused({ message: notInApps(within, appName) })

      if (ownerSchedule?.revokeGrant === undefined)
        return yield* new Refused({ message: "owner schedules are unavailable" })

      const res = yield* ownerSchedule.revokeGrant(appName, scheduleFn, caller)

      yield* Effect.logInfo(
        `${caller.email} revoked owner schedule ${res.app}.${res.fn} (was active: ${res.revoked})`,
      ).pipe(Effect.annotateLogs({ trace, workspace }))

      return done(res)
    }

    return undefined
  })

  return { members: {}, management }
}

export const ownerSchedulesWorkspaceModule: WorkspaceObjectModule = {
  id: "owner-schedules",
  memberNames: [],
  open: () => Effect.succeed(() => Effect.succeed({ initMembers })),
}
