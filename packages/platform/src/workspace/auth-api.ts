import * as Runtime from "../runtime/index.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  SIWC_MANAGE_URL,
  type ResolvedAiAuth,
  aiStatusOf,
  apiKeyFromConfig,
  siwcAuthorizeUrl,
  siwcExchangeCode,
  siwcPkce,
  siwcRefreshToken,
  siwcRevokeToken,
} from "../ai.ts"
import { MAX_WORKSPACE_NAMES } from "../apex.ts"
import { PaidPlan, type Plan, type StripeEventPayload } from "../billing.ts"
import { secretValueProblem } from "../capabilities.ts"
import { APP_SEPARATOR, hostProblem, MAX_LABEL } from "../hosts.ts"
import {
  AgentApps,
  AgentLevel,
  DEFAULT_LEVEL,
  type ErrorCode,
  type Held,
  type Json,
  levelRefusal,
  LIMITED_CANT_MANAGE,
  newMemberOf,
  notInApps,
  type PersonId,
  privateApp,
  Refused,
  secretNameProblem,
  type Viewer,
  type ViewingAs,
  WorkspaceId,
  type WorkspaceName,
} from "../model.ts"
import type { AuthorizeRequest, ClientRow } from "../oauth.ts"
import { type Member, refusalOf } from "../people.ts"
import { shutUntilClaimed } from "../trials.ts"
import {
  APPS,
  CONNECTION_ROUTES,
  decodeRename,
  decodeWorkspaceName,
  READ_ONLY_POSTS,
  type Row,
  type WorkspaceBase,
} from "./context.ts"

export const openWorkspaceAuthApi = (base: WorkspaceBase) => {
  const {
    state,
    sql,
    appDOs,
    apex,
    config,
    billing,
    app,
    aiSealer,
    recordedChange,
    connections,
    oauth,
    people,
    login,
    joinAsks,
    agentAppCounts,
    outsideOf,
    billingSnapshot,
    checkToken,
    callingApp,
    directory,
    pageWho,
    previewLive,
    standable,
    hiddenFrom,
  } = base

  const { aiConfig } = config

  const oauthPerson = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    viewer: Viewer | null,
    client: string,
  ) {
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return {
        kind: "refused" as const,
        message:
          refusalOf(workspace, admission) ??
          `nobody is signed in here (the front door, Tailscale, didn't say who you are), so there's nobody for ${client} to act as. Open this link from a device signed in to ${workspace}.`,
      }

    return { kind: "person" as const, person: admission.person }
  })

  /** Who signs the agent in; a refusal of a device sign-in also ends it, so the terminal waiting on it says why. */
  const agentPerson = (
    workspace: WorkspaceName,
    viewer: Viewer | null,
    asked: AuthorizeRequest,
    checked: { readonly client: { readonly name: string }; readonly userCode: string | null },
  ) =>
    oauthPerson(workspace, viewer, checked.client.name).pipe(
      Effect.tap((who) =>
        who.kind === "refused" && checked.userCode !== null
          ? oauth.deviceDone(asked.state ?? "", { refused: who.message })
          : Effect.void,
      ),
    )

  const allowAgent = Effect.fnUntraced(function* (
    asked: AuthorizeRequest,
    issuer: string,
    person: { readonly id: PersonId; readonly email: string },
    checked: {
      readonly client: { readonly id: string; readonly name: string }
      readonly userCode: string | null
    },
    how: string,
    deviceElsewhere?: string,
    chosen?: Held,
  ) {
    const done = yield* oauth.authorize(asked, issuer, person.id, deviceElsewhere, chosen)

    if (done.kind === "consent") return yield* Effect.die("oauth: allowed, but no code made")

    yield* Effect.logInfo(
      `oauth: ${person.email} ${how}: ${checked.client.name} (${checked.client.id}) back to ${asked.redirectUri}`,
    )

    return done
  })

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
  ) {
    const within = held.apps

    const caller: Member =
      within === "every" && held.level === "all" ? who : { ...who, role: "member" }

    if (method !== "GET" && held.level !== "all" && route !== "me/tokens/create")
      return yield* new Refused({
        message: levelRefusal(
          held.level,
          "all",
          "change the workspace's people, connections, access or anyone's agents",
          who.email,
        ),
      })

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

    return CONNECTION_ROUTES.test(route)
      ? yield* connections
          .act(workspace, origin, caller, route, method, text, trace, directory)
          .pipe(Effect.annotateLogs({ trace }))
      : yield* people.act(workspace, origin, caller, route, method, text, trace, held)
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
    ) {
      const secretRoute = /^me\/apps\/([^/]+)\/secrets\/([^/]+)$/.exec(route)

      if (secretRoute !== null) {
        const [, appName = "", secret = ""] = secretRoute

        const fail = (status: number, code: ErrorCode, error: string) => ({
          check,
          answer: { status, body: { error, code, trace } },
        })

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

        const said = yield* Effect.result(
          appDOs.getByName(record.id).setSecret(secret, value, check.person.email, trace),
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
        answer: yield* act(workspace, origin, check.person, route, method, text, trace, check).pipe(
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

  const aiAuthForPerson = Effect.fnUntraced(function* (personEmail: string | null) {
    if (aiConfig.stub === "on") return { kind: "stub" as const } satisfies ResolvedAiAuth

    if (personEmail === null) return null

    const member = yield* people.find(personEmail).pipe(Effect.orElseSucceed(() => null))

    if (member === null || member.status === "removed") return null

    const email = member.email

    const [row] = yield* (yield* sql.exec<{
      client_id: string
      email: string | null
      scopes: string
      access_token: string
      refresh_token: string
      expires_at: number
    }>(
      "SELECT client_id, email, scopes, access_token, refresh_token, expires_at FROM ai_credentials WHERE person = ?",
      email,
    )).toArray()

    if (row !== undefined) {
      const access = yield* aiSealer.open(row.access_token, email)
      const refresh = yield* aiSealer.open(row.refresh_token, email)

      if (access !== undefined && row.expires_at > Date.now() + 60_000) {
        return {
          kind: "siwc" as const,
          accessToken: access,
          baseUrl: aiConfig.baseUrl,
          email: row.email,
        }
      }

      if (refresh !== undefined) {
        const refreshed = yield* Runtime.away(
          Effect.promise(() =>
            siwcRefreshToken({
              clientId: row.client_id,
              refreshToken: refresh,
              previousScopes: row.scopes.split(/\s+/).filter(Boolean),
              previousEmail: row.email,
            }),
          ),
        )

        if (refreshed.ok) {
          const sealedAccess = yield* aiSealer.seal(refreshed.accessToken, email)
          const sealedRefresh = yield* aiSealer.seal(refreshed.refreshToken, email)
          yield* sql.exec(
            `UPDATE ai_credentials
             SET email = ?, scopes = ?, access_token = ?, refresh_token = ?, expires_at = ?, updated = ?
             WHERE person = ?`,
            refreshed.email,
            refreshed.scopes.join(" "),
            sealedAccess,
            sealedRefresh,
            refreshed.expiresAt,
            new Date().toISOString(),
            email,
          )

          return {
            kind: "siwc" as const,
            accessToken: refreshed.accessToken,
            baseUrl: aiConfig.baseUrl,
            email: refreshed.email,
          }
        }
      }
    }

    const apiKey = apiKeyFromConfig(aiConfig)

    if (apiKey !== null) {
      return {
        kind: "api_key" as const,
        apiKey,
        baseUrl: aiConfig.baseUrl,
      }
    }

    return null
  })

  /** View as: the person `email` for the admin `by`; null for anyone but an admin, or nobody here. */
  const viewingAs = Effect.fn("WorkspaceDO.viewingAs")(function* (by: Viewer, email: string) {
    const seen = yield* people.admit({ email, name: "", viewedBy: by.email })

    if (seen.kind !== "member") return null

    const of = newMemberOf(seen.person.email)

    if (of === undefined)
      return {
        kind: "person",
        email: seen.person.email,
        name: seen.person.name,
      } satisfies ViewingAs

    return {
      kind: "new_member",
      email: seen.person.email,
      name: seen.person.name,
      group: of.group,
      groups: yield* people.groups(),
    } satisfies ViewingAs
  })

  /** Whom the admin `by` may View as: everyone else here with their groups, and the groups (each a new member of it); null for anyone but an admin. */
  const viewAsPeople = Effect.fn("WorkspaceDO.viewAsPeople")(function* (by: Viewer) {
    const admission = yield* people.admit(by)

    if (admission.kind !== "member" || admission.person.role !== "admin") return null

    return {
      people: (yield* people.active(5000))
        .filter((p) => p.email !== by.email)
        .map((p) => ({ email: p.email, name: p.name, groups: p.groups })),
      groups: yield* people.groups(),
    }
  })

  /**
   * Whom the admin `by` may add to `group`: the first 20 active people whose name or email holds `q`, those already in it
   * marked, and how many match in all; null for anyone but an admin.
   */
  const groupCandidates = Effect.fn("WorkspaceDO.groupCandidates")(function* (
    by: Viewer,
    group: string,
    q: string,
  ) {
    const admission = yield* people.admit(by)

    if (admission.kind !== "member" || admission.person.role !== "admin") return null

    const found = yield* people.search(q, 20, null)

    return {
      people: found.people.map((p) => ({
        email: p.email,
        name: p.name,
        in: p.groups.includes(group),
      })),
      matching: found.matching,
    }
  })

  /**
   * A group's people for its page, as the admin `by` sees them: the first `shown` whose name or email holds `q`, with
   * their pictures, and how many match; null for anyone but an admin.
   */
  const groupMembers = Effect.fn("WorkspaceDO.groupMembers")(function* (
    by: Viewer,
    group: string,
    q: string,
    shown: number,
  ) {
    const admission = yield* people.admit(by)

    if (admission.kind !== "member" || admission.person.role !== "admin") return null

    const found = yield* people.search(q, shown, group)
    const avatars = yield* people.avatarsAll()

    return {
      people: found.people.map((p) => ({ ...p, avatar: avatars[p.id] ?? null })),
      matching: found.matching,
    }
  })

  const loginViewer = Effect.fn("WorkspaceDO.loginViewer")(function* (session: string) {
    const parent = yield* login.parent(session)

    if (parent !== null && !(yield* apex.browserActive(parent))) return null

    return yield* login.viewer(session)
  })

  const loginEndParent = Effect.fn("WorkspaceDO.loginEndParent")(function* (parent: string) {
    for (const email of yield* login.endParent(parent))
      yield* people.closePages(email, "they signed out")
  })

  const loginSignOut = Effect.fn("WorkspaceDO.loginSignOut")(function* (session: string) {
    const email = yield* login.signOut(session)

    if (email !== null) yield* people.closePages(email, "they signed out")

    return email
  })

  const oauthAuthorize = Effect.fn("WorkspaceDO.oauthAuthorize")(function* (
    workspace: WorkspaceName,
    asked: AuthorizeRequest,
    issuer: string,
    viewer: Viewer | null,
    navigated: boolean,
  ) {
    const checked = yield* oauth.authorize(asked, issuer, undefined)

    if (checked.kind !== "consent") return checked

    const who = yield* agentPerson(workspace, viewer, asked, checked)

    if (who.kind === "refused") return who

    const person = who.person

    // A device sign-in always asks: its code is the person's only check that the sign-in is the one in their terminal.
    if (
      navigated &&
      checked.userCode === null &&
      (yield* oauth.remembered(person.id, checked.client.id, asked.redirectUri))
    )
      return yield* allowAgent(asked, issuer, person, checked, "allowed before")

    return {
      ...checked,
      person: { email: person.email, name: person.name },
      handle: yield* oauth.pend(person.id, asked),
      chosen: (yield* oauth.lastHeld(person.id, checked.client.name, checked.redirectHost)) ?? {
        apps: "every" as const,
        level: DEFAULT_LEVEL,
      },
      counts: yield* agentAppCounts(person.id),
    }
  })

  const oauthDecide = Effect.fn("WorkspaceDO.oauthDecide")(function* (
    workspace: WorkspaceName,
    handle: string,
    issuer: string,
    viewer: Viewer | null,
    decision: "allow" | "deny",
    /** What the person chose on the page; undefined, the agent's last sign-in's (or every app, Everything). */
    chosen: Held | undefined,
  ) {
    const pending = yield* oauth.take(handle)

    if (pending === undefined)
      return {
        kind: "page" as const,
        title: "This sign-in page was used",
        message: "Each sign-in page answers once, within 10 minutes: start again from your agent.",
      }

    const checked = yield* oauth.authorize(pending.asked, issuer, undefined)

    if (checked.kind !== "consent") return checked

    const who = yield* agentPerson(workspace, viewer, pending.asked, checked)

    if (who.kind === "refused") return who

    if (who.person.id !== pending.person)
      return {
        kind: "page" as const,
        title: "Not your sign-in page",
        message: `This page asked someone else, not ${who.person.email}: start again from your agent.`,
      }

    if (decision === "deny")
      return { kind: "redirect" as const, location: oauth.denied(pending.asked, issuer) }

    if (checked.userCode === null)
      yield* oauth.remember(who.person.id, checked.client.id, pending.asked.redirectUri)

    return yield* allowAgent(
      pending.asked,
      issuer,
      who.person,
      checked,
      "allowed",
      undefined,
      chosen,
    )
  })

  const oauthToken = Effect.fn("WorkspaceDO.oauthToken")(function* (
    form: Readonly<Record<string, string>>,
    basic: { readonly id: string; readonly secret: string } | undefined,
    issuer: string,
  ) {
    return yield* oauth.token(form, basic, people.isActive, issuer)
  })

  /** Where someone stands here, for the base host's consent page and free-workspace limit (people.ts standing, billing.ts limits). */
  const standing = Effect.fn("WorkspaceDO.standing")(function* (email: string) {
    return {
      ...(yield* people.standing(email)),
      plan: (yield* billing.limits()).id,
    }
  })

  /** Someone at the work domain of whoever made this workspace asks to be let in (joins.ts): its admins, to say who decides. */
  const askToJoin = Effect.fn("WorkspaceDO.askToJoin")(function* (email: string) {
    yield* joinAsks.ask(email)
    yield* Effect.logInfo(`people: ${email} asked to join`)

    return yield* people.admins()
  })

  /**
   * An agent's sign-in at the base host that chose this workspace: the client it registered there is kept here, and the code is this
   * workspace's, for `viewer` if they're let in (an invite is accepted by it), so the token is too.
   */
  const oauthIssue = Effect.fn("WorkspaceDO.oauthIssue")(function* (
    workspace: WorkspaceName,
    asked: AuthorizeRequest,
    issuer: string,
    viewer: Viewer,
    client: ClientRow | null,
    /** A device sign-in's user code, when the base host found one waiting there (it keeps those, not this workspace). */
    deviceElsewhere: string | null,
  ) {
    if (client !== null) yield* oauth.adopt(client)

    const elsewhere = deviceElsewhere ?? undefined
    const checked = yield* oauth.authorize(asked, issuer, undefined, elsewhere)

    if (checked.kind !== "consent") return checked

    const who = yield* agentPerson(workspace, viewer, asked, checked)

    if (who.kind === "refused") return who

    return yield* allowAgent(
      asked,
      issuer,
      who.person,
      checked,
      "allowed at the base host",
      elsewhere,
    )
  })

  const scim = Effect.fn("WorkspaceDO.scim")(function* (
    workspace: WorkspaceName,
    token: string,
    method: string,
    path: string,
    search: string,
    text: string,
    trace: string,
    origin: string,
  ) {
    return yield* people.scim(
      workspace,
      token,
      method,
      path,
      new URLSearchParams(search),
      text,
      trace,
      origin,
    )
  })

  const api = Effect.fn("WorkspaceDO.api")(function* (
    workspace: WorkspaceName,
    token: string,
    route: string,
    method: string,
    text: string,
    trace: string,
    origin: string,
  ) {
    const check = yield* checkToken(token)

    if (check.kind !== "valid") return { check, answer: null }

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
            // A secret's value is the whole body.
            text: route.startsWith("me/apps/") ? "" : text,
            trace,
          },
          apiAnswer(workspace, check, route, method, text, trace, origin),
        )
      : apiAnswer(workspace, check, route, method, text, trace, origin)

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
  ) {
    const caller = yield* people.find(person)

    if (caller.status === "removed")
      return yield* new Refused({
        message: `${caller.email} was removed from ${workspace}: ask its admins to invite them again`,
      })

    return yield* act(workspace, origin, caller, route, method, text, trace, held)
  })

  const applyStripeEvent = Effect.fn("WorkspaceDO.applyStripeEvent")(function* (
    event: StripeEventPayload,
    trace: string,
  ) {
    const applied = yield* billing.applyEvent(event)

    yield* Effect.logInfo(
      `billing: Stripe event ${event.id} (${event.type}) ${applied.duplicate ? "duplicate ignored" : applied.handled ? `applied -> ${applied.record.plan} (${applied.record.status})` : "recorded (ignored type)"}`,
    ).pipe(
      Effect.annotateLogs({
        trace,
        workspace: state.id.toString(),
        event: "billing_stripe",
        stripe_event: event.type,
        plan: applied.record.plan,
        status: applied.record.status,
      }),
    )

    return applied
  })

  const setBillingPlan = Effect.fn("WorkspaceDO.setBillingPlan")(function* (
    plan: Plan,
    trace: string,
  ) {
    const record = yield* billing.setPlan(plan)

    yield* Effect.logInfo(`billing: the operator set the plan to ${plan}`).pipe(
      Effect.annotateLogs({ trace, workspace: state.id.toString() }),
    )

    return record
  })

  const aiStatusFor = Effect.fn("WorkspaceDO.aiStatusFor")(function* (
    appName: string,
    env: string | undefined,
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
    workspaceOrigin: string,
  ) {
    const who = yield* pageWho(viewer, test, checkedBy)

    if (who.kind === "refused") {
      return {
        status: 200,
        body: aiStatusOf(aiConfig, null, false, undefined, {
          code: "signed_out",
          message: refusalOf("this workspace", who.admission) ?? "Sign in to this workspace",
          fix: "Sign in to this workspace first",
        }),
      }
    }

    const hidden =
      who.kind === "person"
        ? yield* hiddenFrom(appName, who.person)
        : checkedBy === null && (yield* standable(appName))?.view === "private"

    if (hidden) {
      return {
        status: 403,
        body: aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: privateApp(appName, "this workspace"),
          fix: "Ask its owner to share it",
        }),
      }
    }

    const record = yield* app(appName)
    const meta = record === null ? null : yield* appDOs.getByName(record.id).aiMeta(env)

    if (meta === null || !meta.enabled) {
      return {
        status: 200,
        body: aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: `"${appName}" does not have AI enabled`,
          fix: 'Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy',
        }),
      }
    }

    let personEmail: string | null = null

    if (who.kind === "person") personEmail = who.person.email
    else if (who.kind === "test_person") personEmail = who.by.email
    else personEmail = who.by?.email ?? null

    if (personEmail === null && aiConfig.stub !== "on") {
      return {
        status: 200,
        body: aiStatusOf(aiConfig, null, false, undefined, {
          code: "signed_out",
          message: "Sign in to this workspace to use AI",
          fix: "Sign in to this workspace first",
        }),
      }
    }

    const auth = yield* aiAuthForPerson(personEmail)
    const connectUrl = `${workspaceOrigin}/_ai/connect?app=${encodeURIComponent(appName)}`

    return {
      status: 200,
      body: aiStatusOf(aiConfig, auth, meta.webSearch, connectUrl),
    }
  })

  const aiResolveStep = Effect.fn("WorkspaceDO.aiResolveStep")(function* (
    appName: string,
    env: string | undefined,
    viewer: Viewer | null,
    test: string | null,
    checkedBy: string | null,
    workspaceOrigin: string,
  ) {
    const who = yield* pageWho(viewer, test, checkedBy)

    if (who.kind === "refused") {
      return {
        ok: false as const,
        status: 403,
        body: {
          error: refusalOf("this workspace", who.admission) ?? "Sign in to this workspace",
          code: "not_member",
        },
      }
    }

    const hidden =
      who.kind === "person"
        ? yield* hiddenFrom(appName, who.person)
        : checkedBy === null && (yield* standable(appName))?.view === "private"

    if (hidden) {
      return {
        ok: false as const,
        status: 403,
        body: {
          error: privateApp(appName, "this workspace"),
          code: "private",
          fix: "Ask its owner to share it",
        },
      }
    }

    const record = yield* app(appName)

    if (record === null) {
      return {
        ok: false as const,
        status: 404,
        body: { error: `there's no app "${appName}" in this workspace`, code: "missing" },
      }
    }

    const meta = yield* appDOs.getByName(record.id).aiMeta(env)

    if (meta === null) {
      return {
        ok: false as const,
        status: 404,
        body: {
          error:
            env === undefined
              ? `"${appName}" has no live version yet`
              : `"${appName}" isn't deployed into preview environment "${env}"`,
          code: "missing",
        },
      }
    }

    if (!meta.enabled) {
      return {
        ok: false as const,
        status: 403,
        body: {
          error: `"${appName}" does not have AI enabled`,
          code: "not_allowed",
          fix: 'Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy',
        },
      }
    }

    let personEmail: string | null = null

    if (who.kind === "person") personEmail = who.person.email
    else if (who.kind === "test_person") personEmail = who.by.email
    else personEmail = who.by?.email ?? null

    if (personEmail === null && aiConfig.stub !== "on") {
      return {
        ok: false as const,
        status: 401,
        body: {
          error: "Sign in to this workspace to use AI",
          code: "signed_out",
          fix: "Sign in to this workspace first",
        },
      }
    }

    if (env !== undefined && previewLive(env) === null && aiConfig.stub !== "on") {
      return {
        ok: false as const,
        status: 403,
        body: {
          error: `preview environment "${env}" does not send real AI calls without preview_side_effects (or OPENBELT_AI_STUB=on)`,
          code: "not_allowed",
          fix: `Enable preview_side_effects({ env: "${env}", send: true }) or test with OPENBELT_AI_STUB=on`,
        },
      }
    }

    const auth = yield* aiAuthForPerson(personEmail)
    const connectUrl = `${workspaceOrigin}/_ai/connect?app=${encodeURIComponent(appName)}`

    if (auth === null) {
      return {
        ok: false as const,
        status: 401,
        body: {
          error:
            "Connect your ChatGPT account (or configure OPENBELT_AI_API_KEY) to use AI in this app",
          code: "needs_token",
          fix: "Open the connect link to sign in with ChatGPT",
          url: connectUrl,
        },
      }
    }

    return {
      ok: true as const,
      appId: record.id,
      auth,
      webSearchAllowed: meta.webSearch,
      functions: meta.functions,
    }
  })

  const aiResolveFunction = Effect.fn("WorkspaceDO.aiResolveFunction")(function* (
    appName: string,
    personEmail: string | null,
    workspaceOrigin: string,
  ) {
    const auth = yield* aiAuthForPerson(personEmail)
    const connectUrl = `${workspaceOrigin}/_ai/connect?app=${encodeURIComponent(appName)}`

    return { auth, connectUrl }
  })

  const aiConnectInfo = Effect.fn("WorkspaceDO.aiConnectInfo")(function* (viewer: Viewer | null) {
    if (viewer === null) return { ok: false as const }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member") return { ok: false as const }
    const person = admission.person.email

    const [row] = yield* (yield* sql.exec<{ email: string | null; updated: string }>(
      "SELECT email, updated FROM ai_credentials WHERE person = ?",
      person,
    )).toArray()

    return {
      ok: true as const,
      person,
      connected: row !== undefined,
      chatgptEmail: row?.email ?? null,
      updated: row?.updated ?? null,
      apiKeyConfigured: apiKeyFromConfig(aiConfig) !== null,
      stub: aiConfig.stub === "on",
      manageUrl: SIWC_MANAGE_URL,
    }
  })

  const aiSiwcStart = Effect.fn("WorkspaceDO.aiSiwcStart")(function* (
    viewer: Viewer | null,
    redirectUri: string,
    returnTo: string,
  ) {
    if (viewer === null) return { ok: false as const, error: "Sign in to this workspace first" }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return { ok: false as const, error: "Only workspace members can connect ChatGPT" }
    const person = admission.person.email

    const [existing] = yield* (yield* sql.exec<{ client_id: string; host_id: string }>(
      "SELECT client_id, host_id FROM ai_credentials WHERE person = ?",
      person,
    )).toArray()

    const pkce = siwcPkce()
    const hostId = existing?.host_id ?? `urn:uuid:${crypto.randomUUID()}`
    const clientId = existing?.client_id ?? null

    yield* sql.exec("DELETE FROM ai_pending WHERE created < ?", Date.now() - 15 * 60_000)
    yield* sql.exec(
      `INSERT INTO ai_pending (state, person, verifier, nonce, redirect_uri, client_id, host_id, return_to, created)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      pkce.state,
      person,
      pkce.verifier,
      pkce.nonce,
      redirectUri,
      clientId,
      hostId,
      returnTo,
      Date.now(),
    )

    const authorizeUrl = siwcAuthorizeUrl({
      clientId,
      redirectUri,
      hostId,
      state: pkce.state,
      nonce: pkce.nonce,
      challenge: pkce.challenge,
    })

    return { ok: true as const, authorizeUrl, state: pkce.state }
  })

  const aiSiwcFinish = Effect.fn("WorkspaceDO.aiSiwcFinish")(function* (
    viewer: Viewer | null,
    params: {
      readonly code: string
      readonly state: string
      readonly clientId: string | null
    },
  ) {
    if (viewer === null) return { ok: false as const, error: "Sign in to this workspace first" }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return { ok: false as const, error: "Only workspace members can connect ChatGPT" }
    const person = admission.person.email

    const [pending] = yield* (yield* sql.exec<{
      state: string
      person: string
      verifier: string
      nonce: string
      redirect_uri: string
      client_id: string | null
      host_id: string
      return_to: string
      created: number
    }>(
      "SELECT state, person, verifier, nonce, redirect_uri, client_id, host_id, return_to, created FROM ai_pending WHERE state = ? AND person = ?",
      params.state,
      person,
    )).toArray()

    if (pending === undefined)
      return {
        ok: false as const,
        error: "Sign-in state expired or did not match; start again",
      }

    yield* sql.exec("DELETE FROM ai_pending WHERE state = ?", params.state)

    if (Date.now() - pending.created > 15 * 60_000)
      return { ok: false as const, error: "Sign-in session expired; start again" }

    const effectiveClientId =
      params.clientId !== null && params.clientId.trim() !== ""
        ? params.clientId.trim()
        : pending.client_id

    if (effectiveClientId === null || effectiveClientId === "")
      return {
        ok: false as const,
        error: "Missing ChatGPT client_id in callback; reconnect from the connect page",
      }

    const exchanged = yield* Runtime.away(
      Effect.promise(() =>
        siwcExchangeCode({
          clientId: effectiveClientId,
          code: params.code,
          verifier: pending.verifier,
          redirectUri: pending.redirect_uri,
          nonce: pending.nonce,
        }),
      ),
    )

    if (!exchanged.ok) return { ok: false as const, error: exchanged.error }

    const sealedAccess = yield* aiSealer.seal(exchanged.accessToken, person)
    const sealedRefresh = yield* aiSealer.seal(exchanged.refreshToken, person)

    yield* sql.exec(
      `INSERT INTO ai_credentials (person, provider, client_id, host_id, email, scopes, access_token, refresh_token, expires_at, updated)
       VALUES (?, 'chatgpt', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(person) DO UPDATE SET
         client_id = excluded.client_id,
         host_id = excluded.host_id,
         email = excluded.email,
         scopes = excluded.scopes,
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         expires_at = excluded.expires_at,
         updated = excluded.updated`,
      person,
      effectiveClientId,
      pending.host_id,
      exchanged.email,
      exchanged.scopes.join(" "),
      sealedAccess,
      sealedRefresh,
      exchanged.expiresAt,
      new Date().toISOString(),
    )

    return { ok: true as const, email: exchanged.email, returnTo: pending.return_to }
  })

  const aiSiwcDisconnect = Effect.fn("WorkspaceDO.aiSiwcDisconnect")(function* (
    viewer: Viewer | null,
  ) {
    if (viewer === null) return { ok: false as const }
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member") return { ok: false as const }
    const person = admission.person.email

    const [row] = yield* (yield* sql.exec<{ client_id: string; refresh_token: string }>(
      "SELECT client_id, refresh_token FROM ai_credentials WHERE person = ?",
      person,
    )).toArray()

    yield* sql.exec("DELETE FROM ai_credentials WHERE person = ?", person)
    yield* sql.exec("DELETE FROM ai_pending WHERE person = ?", person)

    if (row !== undefined) {
      const refresh = yield* aiSealer.open(row.refresh_token, person)

      if (refresh !== undefined)
        yield* Runtime.away(Effect.promise(() => siwcRevokeToken(row.client_id, refresh)))
    }

    return { ok: true as const }
  })

  return {
    act,
    viewingAs,
    viewAsPeople,
    groupCandidates,
    groupMembers,
    loginViewer,
    loginEndParent,
    loginSignOut,
    oauthAuthorize,
    oauthDecide,
    oauthToken,
    standing,
    askToJoin,
    oauthIssue,
    scim,
    api,
    management,
    applyStripeEvent,
    setBillingPlan,
    aiStatusFor,
    aiResolveStep,
    aiResolveFunction,
    aiConnectInfo,
    aiSiwcStart,
    aiSiwcFinish,
    aiSiwcDisconnect,
  }
}
