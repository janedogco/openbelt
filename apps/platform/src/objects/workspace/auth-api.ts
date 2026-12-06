import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { MAX_WORKSPACE_NAMES } from "../apex/index.ts"
import { PaidPlan } from "../../billing/index.ts"
import { secretValueProblem } from "../app/capabilities.ts"
import { APP_SEPARATOR, appUrl, hostProblem, MAX_LABEL } from "@openbelt/model/hosts"
import {
  AgentApps,
  AgentLevel,
  type AiScope,
  type AppRecord,
  CONNECTIONS_LIMITED_CANT_MANAGE,
  type ErrorCode,
  type Held,
  holdsEveryConnection,
  holdsEverything,
  type Json,
  levelRefusal,
  LIMITED_CANT_MANAGE,
  NetworkHost,
  notInApps,
  Refused,
  secretNameProblem,
  StoredView,
  type Viewer,
  WorkspaceId,
  type WorkspaceName,
} from "@openbelt/model"
import type { Member } from "../../people/index.ts"
import { shutUntilClaimed } from "../../billing/trials.ts"
import { owns } from "../../auth/door.ts"
import { openWorkspaceAuthAi, type WorkspaceAuthAiDeps } from "./auth-ai.ts"
import type { OwnerScheduleGrantSummary } from "./owner-schedules.ts"
import { openWorkspaceAuthAiConnect } from "./auth-ai-connect.ts"
import { openWorkspaceAuthAiRoutes } from "./auth-ai-routes.ts"
import { openWorkspaceAuthOAuth } from "./auth-oauth.ts"
import { signInConnectionRoute } from "./signins-grants.ts"
import {
  APPS,
  CONNECTION_ROUTES,
  decodeRename,
  decodeWorkspaceName,
  READ_ONLY_POSTS,
  type Row,
  type WorkspaceBase,
} from "./context.ts"

export type WorkspaceAuthApiDeps = WorkspaceAuthAiDeps & {
  readonly setView: (
    name: string,
    viewer: Viewer,
    view: StoredView,
  ) => Effect.Effect<{ readonly record: AppRecord }, Refused, Runtime.HoldingTurn>
  readonly listOwnerScheduleGrants: (
    appId: string,
  ) => Effect.Effect<ReadonlyArray<OwnerScheduleGrantSummary>, never, Runtime.HoldingTurn>
  readonly revokeOwnerSchedule: (
    appName: string,
    scheduleFn: string,
    caller: Member,
  ) => Effect.Effect<
    { readonly revoked: boolean; readonly app: string; readonly fn: string },
    Refused,
    Runtime.HoldingTurn
  >
}

export const openWorkspaceAuthApi = (base: WorkspaceBase, deps: WorkspaceAuthApiDeps) => {
  const {
    state,
    sql,
    appDOs,
    apex,
    billing,
    app,
    recordedChange,
    connections,
    oauth,
    people,
    joinAsks,
    outsideOf,
    billingSnapshot,
    checkToken,
    callingApp,
    directory,
    hiddenFrom,
  } = base

  const authOAuth = openWorkspaceAuthOAuth(base)
  const authAi = openWorkspaceAuthAi(base, deps)
  const authAiConnect = openWorkspaceAuthAiConnect(base)
  const aiRoutes = openWorkspaceAuthAiRoutes(authAiConnect)

  const REDACTED_SECRET_BODY = /^(?:me\/apps\/[^/]+\/secrets\/|(?:me|workspace)\/ai\/key(?:\/|$))/

  /** Why apps here couldn't have a host if the workspace were called `to` (`<app>--<to>` passes a DNS label's 63 characters). */
  const hostsTooLong = Effect.fnUntraced(function* (to: string) {
    const long = yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM apps WHERE length(name) > ?",
      MAX_LABEL - APP_SEPARATOR.length - to.length,
    )).toArray()

    return long.flatMap((row) => hostProblem(row.name, to) ?? [])
  })

  /**
   * Rename the workspace, for its admins: its name changes in the directory (ApexDO.renameWorkspace, one transaction), and nothing here
   * does. Its id, objects, tokens and data stay as they are, and its old names keep reaching it. Asked again once done, it
   * answers the same.
   */
  const rename = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    caller: Member,
    method: string,
    text: string,
    trace: string,
  ) {
    const fail = (status: number, code: ErrorCode, error: string) => ({
      status,
      body: { error, code, trace },
    })

    if (method !== "POST")
      return fail(405, "method", 'POST /_workspace/rename {"to": "<new name>"}')

    if (caller.role !== "admin") {
      const admins = yield* people.admins()

      return fail(
        403,
        "not_admin",
        admins.length === 0
          ? `renaming ${workspace} is for its admins, and it has none yet: whoever runs this OpenBelt names one (POST /_ops/workspace-admins)`
          : `renaming ${workspace} is for its admins (${admins.join(", ")}), and ${caller.email} is a member: ask one of them`,
      )
    }

    const unclaimed = shutUntilClaimed(state.storage)

    if (unclaimed !== undefined)
      return fail(403, "not_allowed", `${unclaimed}. Its name stays ${workspace} until then`)

    const asked = Option.getOrUndefined(decodeRename(text))

    if (asked === undefined) return fail(400, "invalid", 'send JSON like {"to": "acme-labs"}')

    const to = Option.getOrUndefined(decodeWorkspaceName(asked.to.trim().toLowerCase()))

    if (to === undefined)
      return fail(
        400,
        "invalid",
        `"${asked.to}" can't be a workspace name: use lowercase letters, digits and single dashes, at most 40, like acme-labs`,
      )

    const tooLong = yield* hostsTooLong(to)

    if (tooLong.length > 0)
      return fail(
        409,
        "conflict",
        `${workspace} can't become ${to}: ${tooLong.join("; ")}. Nothing was renamed`,
      )

    const done = yield* apex.renameWorkspace(
      Schema.decodeUnknownSync(WorkspaceId)(state.id.toString()),
      to,
    )

    if (done.kind === "taken")
      return fail(
        409,
        "conflict",
        `${to} is another workspace's name, now or before (a workspace keeps its old names): pick another`,
      )

    if (done.kind === "full")
      return fail(
        409,
        "conflict",
        `${workspace} has had ${done.names} names, the most a workspace keeps (${MAX_WORKSPACE_NAMES}: each stays reserved for it): rename it to one of its old names instead`,
      )

    if (done.changed)
      yield* Effect.logInfo(`${caller.email} renamed the workspace ${done.from} → ${to}`).pipe(
        Effect.annotateLogs({ trace, workspace: state.id.toString() }),
      )

    return {
      status: 200,
      body: { workspace: to, from: done.from, renamed: done.changed, trace },
    }
  })

  /**
   * An admin's or a person's route (/_workspace/..., /_me/...), from a token or a settings page. `held`: the apps the calling
   * agent is limited to and how far it goes (HOLDS_ALL for a settings page). Only one that holds everything is an admin
   * here or changes anything, but for making a token no wider than itself.
   */
  const act = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    origin: string,
    who: Member,
    route: string,
    method: string,
    text: string,
    trace: string,
    held: Held,
    callerScopes?: ReadonlyArray<string>,
  ) {
    const within = held.apps

    const caller: Member = holdsEverything(held) ? who : { ...who, role: "member" }

    if (method !== "GET" && held.level !== "all" && route !== "me/tokens/create")
      return yield* new Refused({
        message: levelRefusal(
          held.level,
          "all",
          "change the workspace's people, connections, access or anyone's agents",
          who.email,
        ),
      })

    if (
      method !== "GET" &&
      !holdsEveryConnection(held) &&
      (route.startsWith("me/signins/") ||
        route.startsWith("me/tokens/") ||
        route.startsWith("me/ai/") ||
        route.startsWith("me/connections/") ||
        route.startsWith("me/consents/"))
    )
      return yield* new Refused({ message: CONNECTIONS_LIMITED_CANT_MANAGE })

    if (route === "workspace/rename") return yield* rename(workspace, caller, method, text, trace)

    const done = (body: Readonly<Record<string, Json>>) => ({
      status: 200,
      body: { ...body, trace },
    })

    if (route === "workspace/join-requests" && method === "GET") {
      if (caller.role !== "admin")
        return {
          status: 403,
          body: {
            error: "listing join requests requires a workspace admin",
            code: "not_admin",
            trace,
          },
        }

      return done({ requests: yield* joinAsks.pending() })
    }

    if (route === "workspace/billing" && method === "GET") {
      if (caller.role !== "admin")
        return {
          status: 403,
          body: {
            error: "reading workspace billing requires a workspace admin",
            code: "not_admin",
            trace,
          },
        }

      const snap = yield* billingSnapshot()

      return done({
        workspaceId: snap.workspaceId,
        enabled: snap.enabled,
        plan: snap.record.plan,
        effectivePlan: snap.record.effectivePlan,
        status: snap.record.status,
        hasCustomer: snap.record.stripeCustomerId !== null,
        hasSubscription: snap.record.stripeSubscriptionId !== null,
        currentPeriodEnd: snap.record.currentPeriodEnd,
        limits: {
          maxWorkspaces: snap.limits.maxWorkspaces,
          maxPeople: snap.limits.maxPeople,
          maxApps: snap.limits.maxApps,
          maxStorageBytes: snap.limits.maxStorageBytes,
          publicApps: snap.limits.publicApps,
          connectionAccessControls: snap.limits.connectionAccessControls,
          scim: snap.limits.scim,
        },
        usage: snap.usage,
      })
    }

    if (route === "workspace/billing/checkout" && method === "POST") {
      if (caller.role !== "admin")
        return {
          status: 403,
          body: {
            error: "starting billing checkout requires a workspace admin",
            code: "not_admin",
            trace,
          },
        }

      const asked = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ plan: PaidPlan })),
      )(text).pipe(
        Effect.mapError(
          () =>
            new Refused({
              message: 'send {"plan":"pro"}',
              said: "Choose Pro.",
            }),
        ),
      )

      const session = yield* billing.createCheckout(
        Schema.decodeUnknownSync(WorkspaceId)(state.id.toString()),
        asked.plan,
        caller.email,
        origin,
      )

      yield* Effect.logInfo(
        `${caller.email} started Stripe checkout for ${asked.plan} (${session.id})`,
      ).pipe(
        Effect.annotateLogs({
          trace,
          workspace: state.id.toString(),
          person: caller.email,
          event: "billing_checkout",
          plan: asked.plan,
        }),
      )

      return done({ id: session.id, url: session.url, plan: asked.plan })
    }

    if (route === "workspace/billing/portal" && method === "POST") {
      if (caller.role !== "admin")
        return {
          status: 403,
          body: {
            error: "opening the billing portal requires a workspace admin",
            code: "not_admin",
            trace,
          },
        }

      const portal = yield* billing.createPortal(origin)

      yield* Effect.logInfo(`${caller.email} opened Stripe billing portal`).pipe(
        Effect.annotateLogs({
          trace,
          workspace: state.id.toString(),
          person: caller.email,
          event: "billing_portal",
        }),
      )

      return done({ url: portal.url })
    }

    if (route === "me/signins" && method === "GET")
      return done({ signins: yield* oauth.signedIn(caller.id) })

    if (route === "me/signins/apps" && method === "POST") {
      if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

      const asked = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ id: Schema.String, apps: AgentApps })),
      )(text).pipe(
        Effect.mapError(
          () =>
            new Refused({
              message:
                'send {"id":"<sign-in id>","apps":"every" | "yours" | ["<app>"]}: agent_signins lists your signed-in agents',
            }),
        ),
      )

      if ((yield* oauth.setApps(caller.id, asked.id, asked.apps)) === 0)
        return yield* new Refused({
          message: `there's no agent sign-in "${asked.id}" of yours: agent_signins lists them`,
        })

      return done({ id: asked.id, apps: asked.apps })
    }

    if (route === "me/signins/level" && method === "POST") {
      if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

      const asked = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ id: Schema.String, level: AgentLevel })),
      )(text).pipe(
        Effect.mapError(
          () =>
            new Refused({
              message:
                'send {"id":"<sign-in id>","level":"look" | "draft" | "live" | "all"}: agent_signins lists your signed-in agents',
            }),
        ),
      )

      if ((yield* oauth.setLevel(caller.id, asked.id, asked.level)) === 0)
        return yield* new Refused({
          message: `there's no agent sign-in "${asked.id}" of yours: agent_signins lists them`,
        })

      return done({ id: asked.id, level: asked.level })
    }

    if (route === "me/signins/connection" && method === "POST")
      return yield* signInConnectionRoute(
        base,
        "connection",
        workspace,
        origin,
        caller,
        within,
        text,
        trace,
      )

    if (route === "me/signins/tool" && method === "POST")
      return yield* signInConnectionRoute(
        base,
        "tool",
        workspace,
        origin,
        caller,
        within,
        text,
        trace,
      )

    if (route === "me/signins/tools" && method === "POST")
      return yield* signInConnectionRoute(
        base,
        "tools",
        workspace,
        origin,
        caller,
        within,
        text,
        trace,
      )

    if (route === "me/ai" && method === "GET")
      return yield* aiRoutes.status("personal", origin, caller, trace)

    if (route === "workspace/ai" && method === "GET")
      return yield* aiRoutes.status("workspace", origin, caller, trace)

    if (route === "me/ai/openrouter/start" && method === "POST")
      return yield* aiRoutes.openRouterStart("personal", origin, caller, within, text, trace)

    if (route === "workspace/ai/openrouter/start" && method === "POST")
      return yield* aiRoutes.openRouterStart("workspace", origin, caller, within, text, trace)

    if (route === "me/ai/disconnect" && method === "POST")
      return yield* aiRoutes.disconnect("personal", workspace, caller, within, trace)

    if (route === "workspace/ai/disconnect" && method === "POST")
      return yield* aiRoutes.disconnect("workspace", workspace, caller, within, trace)

    if (route === "me/ai/key" && method === "POST")
      return yield* aiRoutes.keyMcp("personal", origin, caller, within, text, trace)

    if (route === "workspace/ai/key" && method === "POST")
      return yield* aiRoutes.keyMcp("workspace", origin, caller, within, text, trace)

    if (route === "me/signins/revoke" && method === "POST") {
      if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

      const asked = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
      )(text).pipe(
        Effect.mapError(
          () =>
            new Refused({
              message: 'send {"id":"<sign-in id>"}: agent_signins lists your signed-in agents',
            }),
        ),
      )

      const revoked = yield* oauth.signOut(caller.id, asked.id, `${caller.email} signed it out`)

      if (!revoked)
        return yield* new Refused({
          message: `there's no agent sign-in "${asked.id}" of yours: agent_signins lists them`,
        })

      yield* Effect.logInfo(`${caller.email} signed out agent ${asked.id}`).pipe(
        Effect.annotateLogs({ trace, workspace }),
      )

      return done({ revoked: asked.id })
    }

    if (route === "me/consents" && method === "GET") {
      const names = new Map(
        (yield* (yield* sql.exec<Row>(APPS)).toArray()).map((r) => [r.id, r.name]),
      )

      const visibleApp = Effect.fnUntraced(function* (appId: string) {
        const appName = names.get(appId)

        if (appName === undefined) return undefined

        if (within !== "every" && (yield* outsideOf(within, caller, [appName])) !== undefined)
          return undefined

        if (yield* hiddenFrom(appName, caller)) return undefined

        return appName
      })

      const consents = (yield* Effect.forEach(yield* connections.consents(caller.id), (c) =>
        Effect.map(visibleApp(c.app), (appName) =>
          appName === undefined
            ? undefined
            : {
                app: appName,
                connection: c.connection,
                tools: c.tools,
                granted: c.granted,
              },
        ),
      )).filter((c) => c !== undefined)

      const requests = (yield* Effect.forEach(yield* connections.asks(caller.id), (a) =>
        Effect.map(visibleApp(a.app), (appName) =>
          appName === undefined
            ? undefined
            : {
                app: appName,
                connection: a.connection,
                asked: a.asked,
              },
        ),
      )).filter((a) => a !== undefined)

      return done({ consents, requests })
    }

    if (/^me\/consents\/(grant|revoke|dismiss)$/.test(route) && method === "POST") {
      const asked = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({
            app: Schema.String,
            connection: Schema.String,
            tools: Schema.optionalKey(Schema.Array(Schema.String)),
            preview: Schema.optionalKey(Schema.String),
          }),
        ),
      )(text).pipe(
        Effect.mapError(
          () =>
            new Refused({
              message: 'send {"app":"<app>","connection":"<connection>","tools":["<tool>"]}',
            }),
        ),
      )

      if (within !== "every" && (yield* outsideOf(within, caller, [asked.app])) !== undefined)
        return yield* new Refused({ message: notInApps(within, asked.app) })

      if (yield* hiddenFrom(asked.app, caller))
        return yield* new Refused({
          message: `there's no app "${asked.app}" in ${workspace}`,
        })

      const calling = yield* callingApp(asked.app, asked.preview)
      const person = yield* people.find(caller.id)
      let tools: ReadonlyArray<string> = []

      if (route === "me/consents/grant") {
        if (asked.tools === undefined || asked.tools.length === 0)
          return yield* new Refused({
            message:
              "connection_consent_grant needs the explicit tools you allow: app_info shows the app's tool bindings",
          })
        tools = yield* connections.grant(person, calling, asked.connection, asked.tools)
      } else if (route === "me/consents/revoke") {
        yield* connections.revokeConsent(person, calling.id, asked.connection)
      } else {
        yield* connections.dismissAsk(person, calling.id, asked.connection)
      }

      const line = `${route.split("/")[2]} ${calling.name}'s consent for ${asked.connection}`
      yield* Effect.logInfo(`${caller.email}: ${line}`).pipe(
        Effect.annotateLogs({ trace, workspace }),
      )
      yield* appDOs.getByName(calling.id).note("info", trace, `${caller.email}: ${line}`)

      return done({ app: calling.name, connection: asked.connection, tools, changed: true })
    }

    const visibilityRoute = /^me\/apps\/([^/]+)\/visibility$/.exec(route)

    if (visibilityRoute !== null && method === "POST") {
      const appName = decodeURIComponent(visibilityRoute[1] ?? "")

      const asked = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ view: StoredView })),
      )(text).pipe(
        Effect.mapError(
          () =>
            new Refused({
              message: 'send {"view":"private" | "workspace"}',
            }),
        ),
      )

      if (within !== "every" && (yield* outsideOf(within, caller, [appName])) !== undefined)
        return yield* new Refused({ message: notInApps(within, appName) })

      const found = yield* deps.setView(
        appName,
        { email: caller.email, name: caller.name },
        asked.view,
      )

      const appStub = appDOs.getByName(found.record.id)

      const unpublished = (yield* appStub.published())
        ? yield* appStub.publish(null, caller.email, trace)
        : null

      if (unpublished !== null) yield* appStub.shootSoon(appUrl(origin, found.record.name))

      yield* Effect.logInfo(
        `${caller.email} set ${found.record.name}'s visibility to ${asked.view}${unpublished === null ? "" : " (unpublished public link)"}`,
      ).pipe(Effect.annotateLogs({ trace, workspace }))

      return done({
        app: found.record.name,
        appId: found.record.id,
        view: asked.view,
        version: unpublished?.version ?? null,
        unpublished: unpublished !== null,
      })
    }

    const ownerSchedStatusRoute = /^me\/apps\/([^/]+)\/owner-schedules$/.exec(route)

    if (ownerSchedStatusRoute !== null && method === "GET") {
      const decodedApp = Option.liftThrowable(decodeURIComponent)(ownerSchedStatusRoute[1] ?? "")

      if (Option.isNone(decodedApp)) return yield* new Refused({ message: "invalid app name" })

      const appName = decodedApp.value

      if (within !== "every" && (yield* outsideOf(within, caller, [appName])) !== undefined)
        return yield* new Refused({ message: notInApps(within, appName) })

      const found = yield* base.standable(appName)

      if (found === null) return yield* new Refused({ message: `there's no app "${appName}"` })

      if (!owns(caller, found.owned) && caller.role !== "admin")
        return yield* new Refused({
          message: `only ${found.record.owner} (who owns ${appName}) or a workspace admin may inspect its owner schedules`,
        })

      const facts = yield* appDOs.getByName(found.record.id).ownerScheduleFacts()
      const grants = yield* deps.listOwnerScheduleGrants(found.record.id)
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

      if (within !== "every" && (yield* outsideOf(within, caller, [appName])) !== undefined)
        return yield* new Refused({ message: notInApps(within, appName) })

      const res = yield* deps.revokeOwnerSchedule(appName, scheduleFn, caller)

      yield* Effect.logInfo(
        `${caller.email} revoked owner schedule ${res.app}.${res.fn} (was active: ${res.revoked})`,
      ).pipe(Effect.annotateLogs({ trace, workspace }))

      return done(res)
    }

    return CONNECTION_ROUTES.test(route)
      ? yield* connections
          .act(workspace, origin, caller, route, method, text, trace, directory)
          .pipe(Effect.annotateLogs({ trace }))
      : yield* people.act(workspace, origin, caller, route, method, text, trace, held, callerScopes)
  })

  /** A valid token's request to /_workspace/... or /_me/... (WorkspaceDO.api), answered. */
  const apiAnswer = Effect.fnUntraced(
    function* (
      workspace: WorkspaceName,
      check: Extract<Effect.Success<ReturnType<typeof checkToken>>, { readonly kind: "valid" }>,
      route: string,
      method: string,
      text: string,
      trace: string,
      origin: string,
      search: string,
    ) {
      const fail = (status: number, code: ErrorCode, error: string) => ({
        check,
        answer: { status, body: { error, code, trace } },
      })

      const aiKeyParamRoute = /^(me|workspace)\/ai\/key\/([^/]+)$/.exec(route)

      if (aiKeyParamRoute !== null) {
        const scope: AiScope = aiKeyParamRoute[1] === "workspace" ? "workspace" : "personal"
        const rawProvider = decodeURIComponent(aiKeyParamRoute[2] ?? "")

        if (method !== "POST")
          return fail(
            405,
            "method",
            `POST /_${aiKeyParamRoute[1]}/ai/key/<provider> with the API key as the body`,
          )

        const query = new URLSearchParams(search)

        return {
          check,
          answer: yield* aiRoutes.keyUpload(
            workspace,
            check,
            scope,
            rawProvider,
            text.trim(),
            {
              baseUrl: query.get("baseUrl") ?? query.get("base_url") ?? undefined,
              model: query.get("model") ?? undefined,
            },
            trace,
          ),
        }
      }

      if ((route === "me/ai/key" || route === "workspace/ai/key") && method === "POST") {
        const scope: AiScope = route === "workspace/ai/key" ? "workspace" : "personal"
        const answer = yield* aiRoutes.keyDirectJson(workspace, check, scope, text, trace)

        if (answer !== undefined) return { check, answer }
      }

      const secretRoute = /^me\/apps\/([^/]+)\/secrets\/([^/]+)$/.exec(route)

      if (secretRoute !== null) {
        const [, appName = "", secret = ""] = secretRoute

        if (method !== "POST")
          return fail(
            405,
            "method",
            "POST /_me/apps/<app>/secrets/<NAME> with the value as the body",
          )

        if (
          check.apps !== "every" &&
          (yield* outsideOf(check.apps, check.person, [appName])) !== undefined
        )
          return fail(403, "not_allowed", notInApps(check.apps, appName))

        if (check.level !== "all")
          return fail(
            403,
            "not_allowed",
            levelRefusal(check.level, "all", "set a secret", check.person.email),
          )

        const record = yield* app(appName)

        if (record === null || (yield* hiddenFrom(appName, check.person)))
          return fail(
            404,
            "missing",
            `there's no app "${appName}" in ${workspace}: search({ query }) finds the ones that exist`,
          )

        const problem = secretNameProblem(secret)
        const value = text.trim()

        if (problem !== undefined) return fail(400, "invalid", problem)

        const tooShortOrLong = secretValueProblem(value)

        if (tooShortOrLong !== undefined) return fail(400, "invalid", tooShortOrLong)

        if (record.owner !== check.person.email && check.person.role !== "admin")
          return fail(
            403,
            "not_admin",
            `only ${record.owner} (who owns ${appName}) or a workspace admin (${(yield* people.admins()).join(", ")}) may set its secrets: ask one of them`,
          )

        const rawHosts = new URLSearchParams(search).get("hosts")
        let hosts: ReadonlyArray<string> | undefined

        if (rawHosts !== null && rawHosts.trim() !== "") {
          const decodedHosts = Schema.decodeUnknownOption(Schema.Array(NetworkHost))(
            rawHosts
              .split(",")
              .map((h) => h.trim())
              .filter((h) => h !== ""),
          )

          if (Option.isNone(decodedHosts) || decodedHosts.value.length === 0)
            return fail(
              400,
              "invalid",
              'hosts must be a comma-separated list of valid network hosts (e.g. "api.stripe.com")',
            )

          hosts = decodedHosts.value
        }

        const said = yield* Effect.result(
          appDOs.getByName(record.id).setSecret(secret, value, check.person.email, trace, hosts),
        )

        if (Result.isFailure(said)) return fail(400, "invalid", said.failure.message)

        return {
          check,
          answer: {
            status: 200,
            body: { app: appName, name: secret, ...said.success, trace },
          },
        }
      }

      return {
        check,
        answer: yield* act(
          workspace,
          origin,
          check.person,
          route,
          method,
          text,
          trace,
          check,
          check.scopes,
        ).pipe(
          Effect.catchTag("Refused", (cause) =>
            Effect.succeed({
              status: 400,
              body: { error: cause.message, code: "invalid" as const, trace },
            }),
          ),
        ),
      }
    },
    Effect.map((done) => done.answer),
  )

  const api = Effect.fn("WorkspaceDO.api")(function* (
    workspace: WorkspaceName,
    token: string,
    route: string,
    method: string,
    text: string,
    trace: string,
    origin: string,
    search = "",
  ) {
    const check = yield* checkToken(token)

    if (check.kind !== "valid") return { check, answer: null }

    if (!check.scopes.includes("mcp"))
      return {
        check,
        answer: {
          status: 403,
          body: {
            error: 'This endpoint requires a token granted the "mcp" scope.',
            code: "denied",
            trace,
          },
        },
      }

    const answer = (status: number, body: Readonly<Record<string, Json>>) => ({
      check,
      answer: { status, body },
    })

    const answered = yield* method === "POST" && !READ_ONLY_POSTS.has(route)
      ? recordedChange(
          {
            client: "api",
            credential: check.credential,
            person: check.person.email,
            tool: `/_${route}`,
            // A secret's value is the whole body (or an AI key payload).
            text: REDACTED_SECRET_BODY.test(route) ? "" : text,
            trace,
          },
          apiAnswer(workspace, check, route, method, text, trace, origin, search),
        )
      : apiAnswer(workspace, check, route, method, text, trace, origin, search)

    return answer(answered.status, answered.body)
  })

  const management = Effect.fn("WorkspaceDO.management")(function* (
    workspace: WorkspaceName,
    person: string,
    route: string,
    method: "GET" | "POST",
    text: string,
    trace: string,
    origin: string,
    held: Held,
    callerScopes?: ReadonlyArray<string>,
  ) {
    const caller = yield* people.find(person)

    if (caller.status === "removed")
      return yield* new Refused({
        message: `${caller.email} was removed from ${workspace}: ask its admins to invite them again`,
      })

    return yield* act(workspace, origin, caller, route, method, text, trace, held, callerScopes)
  })

  return {
    act,
    api,
    management,
    ...authOAuth,
    ...authAi,
    ...authAiConnect,
  }
}
