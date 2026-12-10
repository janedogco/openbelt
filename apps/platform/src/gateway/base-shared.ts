import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import ApexDO, {
  APEX,
  workspaceNameFor,
  workspaceNameProblem,
  slugOf,
  workDomainOf,
} from "../objects/apex/index.ts"
import { cappedBody } from "../objects/app/index.ts"
import { htmlOf, WORKSPACE_PAGE, sameHost, withOAuthCors } from "../lib/http.ts"
import {
  type Json,
  planSubtitle,
  type Workspace,
  WorkspaceId,
  WorkspaceName,
  type Viewer,
} from "@openbelt/model"
import { idOfNewWorkspace } from "../objects/apex/workspace-names.ts"
import WorkspaceDO from "../objects/workspace/index.ts"
import type { sessions } from "../auth/session.ts"
import {
  type Membership,
  type WorkspacePick,
  workspacePickPage,
  refusedPage,
} from "../web/pages/index.ts"
import type { BillingGatewayHandle } from "../plugins/contracts/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"

export type Answer = HttpServerResponse.HttpServerResponse

/** What the gateway lends this host: who is viewing, its sign-in pages and MCP, and whether a workspace exists. */
export type BaseDeps = {
  readonly session: ReturnType<typeof sessions>
  readonly viewerOf: (
    inPreview: boolean,
    onHost: string,
  ) => Effect.Effect<
    { readonly viewer: Viewer | null; readonly session: string | null },
    never,
    HttpServerRequest
  >
  readonly signIn: (url: URL, trace: string) => Effect.Effect<Answer, unknown, HttpServerRequest>
  readonly mcp: (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
    token: string,
  ) => Effect.Effect<Answer, unknown, HttpServerRequest>
  readonly workspaceExists: (workspace: Workspace) => Effect.Effect<boolean>
  /** The workspace a name is for (workspace-names.ts): an old name gives the renamed workspace, a name never used a workspace made under it. */
  readonly workspaceNamed: (name: WorkspaceName) => Effect.Effect<Workspace>
  /** A workspace's own host, from a request to this one (same scheme and port). */
  readonly workspaceOrigin: (url: URL, workspace: Workspace) => string
  readonly billing: BillingGatewayHandle
  readonly headlessOrigins: ReadonlySet<string>
}

/** A token or code this host gave out: the workspace it was made in (its id), then that workspace's own (`acme~pra_...`). */
const WORKSPACE_TOKEN = /^([a-z0-9][a-z0-9-]{0,62})~(pr[acr]_[A-Za-z0-9_-]+)$/

export const decodeName = Schema.decodeUnknownOption(WorkspaceName)

export const workspaceToken = (presented: string) => {
  const m = WORKSPACE_TOKEN.exec(presented)
  const label = m === null ? undefined : Option.getOrUndefined(decodeName(m[1]))

  return m === null || label === undefined ? undefined : { label, token: m[2] ?? "" }
}

const decodeWorkspaces = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ workspace: WorkspaceId, name: WorkspaceName })),
)

/** ApexDO's rows (a workspace's id and current name, as RPC sends them: unchecked) as workspaces. */
const workspacesOfRows = (
  rows: ReadonlyArray<{ readonly workspace: string; readonly name: string }>,
) => decodeWorkspaces(rows).map((r): Workspace => ({ id: r.workspace, name: r.name }))

export const oauthJson = (body: Readonly<Record<string, Json>>, status = 200) =>
  withOAuthCors(
    HttpServerResponse.jsonUnsafe(body, {
      status,
      headers: { "cache-control": "no-store", pragma: "no-cache" },
    }),
  )

/** What the workspace picker's form chose: a workspace to go on in, or a problem to show the page again with. */
type Decided =
  | { readonly kind: "workspace"; readonly workspace: Workspace }
  | { readonly kind: "again"; readonly problem: string; readonly name: string | null }
  | {
      readonly kind: "asked"
      readonly workspace: Workspace
      readonly admins: ReadonlyArray<string>
    }

/** Who has to invite someone who asked to join: the workspace's admins, by name. */
export const whoInvites = (asked: {
  readonly workspace: Workspace
  readonly admins: ReadonlyArray<string>
}) =>
  asked.admins.length === 0 ? `an admin of ${asked.workspace.name}` : asked.admins.join(" or ")

export const refusedHere = (title: string, message: string, trace: string, status: number) =>
  htmlOf(refusedPage(title, message, trace), { status, headers: WORKSPACE_PAGE })

export const go = (location: string) =>
  HttpServerResponse.redirect(location, {
    status: 303,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
  })

export const remember = (answer: Answer, viewer: Viewer, workspace: Workspace) =>
  HttpServerResponse.setHeader(
    answer,
    "set-cookie",
    `__Host-openbelt_last_workspace=${encodeURIComponent(JSON.stringify({ email: viewer.email, workspace: workspace.id }))}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000`,
  )

export const rememberedWorkspace = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ email: Schema.String, workspace: WorkspaceId })),
)

export const openBaseShared = Effect.fnUntraced(function* (deps: BaseDeps) {
  const workspaces = yield* WorkspaceDO
  const apex = (yield* ApexDO).getByName(APEX)

  /**
   * The workspaces `email` can open (in it or invited), from the base host's index, each asked where they stand now; and the workspaces made
   * for their work domain they aren't in, where they can ask to be let in.
   */
  const choicesOf = Effect.fnUntraced(function* (email: string) {
    const candidates = workspacesOfRows(yield* apex.workspacesOf(email))

    const standings = yield* Effect.forEach(
      candidates,
      (workspace) =>
        Effect.map(workspaces.getByName(workspace.id).standing(email), (standing) => ({
          workspace,
          standing,
        })),
      { concurrency: 8 },
    )

    const open = standings.flatMap(({ workspace, standing }) => {
      const membership = Match.value(standing.status).pipe(
        Match.when("active", (): Membership => ({ kind: "in" })),
        Match.when("invited", (): Membership => ({ kind: "invited", by: standing.invitedBy })),
        Match.orElse(() => null),
      )

      return membership === null ? [] : [{ workspace, standing, membership }]
    })

    const domain = workDomainOf(email)
    const made = domain === null ? [] : yield* apex.madeFor(domain)
    const creators = new Map(made.map((o) => [o.workspace, o.creator]))

    const colleagues = workspacesOfRows(made).flatMap((workspace) =>
      candidates.some((c) => c.id === workspace.id) || domain === null
        ? []
        : [{ workspace, creator: creators.get(workspace.id) ?? "", domain }],
    )

    return { open, colleagues }
  })

  /** A name for someone's new workspace nobody has: theirs (workspaceNameFor), or with -2, -3... after it. */
  const freeName = Effect.fnUntraced(function* (base: string) {
    for (let n = 1; n < 10; n++) {
      const name = n === 1 ? base : `${base}-${n}`

      const free = Option.getOrUndefined(decodeName(name))

      if (free !== undefined && !(yield* deps.workspaceExists(yield* deps.workspaceNamed(free))))
        return name
    }

    return `${base}-${crypto.getRandomValues(new Uint32Array(1))[0]?.toString(36) ?? "1"}`
  })

  const pickPage = Effect.fnUntraced(function* (
    viewer: Viewer,
    asking: WorkspacePick["asking"],
    problem: string | null,
    name: string | null,
    url: URL,
  ) {
    const all = yield* choicesOf(viewer.email)
    const named = asking.kind === "agent" ? asking.named : null

    // An agent whose address names a workspace is offered that one alone.
    const choices =
      named === null
        ? all
        : { open: all.open.filter((o) => o.workspace.name === named), colleagues: [] }

    const freeLimit = deps.billing.enabled
      ? (all.open.find(
          (o) =>
            o.standing.status === "active" && o.standing.admin && o.standing.plan === "personal",
        )?.workspace ?? null)
      : null

    const proCheckoutReady = deps.billing.proCheckoutReady

    return htmlOf(
      workspacePickPage({
        asking,
        person: viewer,
        workspaces: choices.open.map((o) => ({
          ...o,
          origin: deps.workspaceOrigin(url, o.workspace),
          subtitle: deps.billing.enabled ? planSubtitle(o.standing.plan, o.standing.people) : null,
        })),
        colleagues: choices.colleagues,
        name:
          name === null
            ? { kind: "suggested", value: yield* freeName(workspaceNameFor(viewer.email)) }
            : { kind: "retry", value: name },
        problem,
        formToken: yield* deps.session.formToken(viewer.email, url.host),
        createBlocked:
          freeLimit === null
            ? null
            : {
                workspace: freeLimit.name,
                billingUrl: `${deps.workspaceOrigin(url, freeLimit)}/admin/billing`,
                createProUrl: proCheckoutReady ? "/start/new" : null,
              },
      }),
      { status: problem === null ? 200 : 400, headers: WORKSPACE_PAGE },
    )
  })

  /** What the workspace picker's form chose: a workspace they can open, or a new one they make now (its first admin). */
  const decide = Effect.fnUntraced(function* (
    viewer: Viewer,
    fields: Readonly<Record<string, string>>,
    url: URL,
    trace: string,
  ) {
    const choice = fields["choice"] ?? ""

    if (choice === "create") {
      const typed = fields["name"] ?? ""
      const slug = slugOf(typed)
      const name = Option.getOrUndefined(decodeName(slug))

      if (name === undefined)
        return {
          kind: "again",
          problem: workspaceNameProblem(typed, slug) ?? `"${typed}" can't be a workspace name`,
          name: typed,
        } satisfies Decided

      const workspace = yield* deps.workspaceNamed(name)

      // A name another workspace has or had (workspace-names.ts) is that workspace's: exists, and the directory refuses the claim too (apex.ts).
      const claimed = yield* apex.claim(name, viewer)

      if (claimed.kind === "limit")
        return {
          kind: "again",
          problem: platformPlugins
            .apexQuota()
            .freeWorkspaceRefusalMessage(
              claimed.workspace.name,
              `${deps.workspaceOrigin(url, claimed.workspace)}/admin/billing`,
            ),
          name: typed,
        } satisfies Decided

      const made =
        claimed.kind === "claimed" &&
        !(yield* deps.workspaceExists(workspace)) &&
        (yield* workspaces.getByName(idOfNewWorkspace(name)).found(viewer))

      if (!made)
        return {
          kind: "again",
          problem: `${name} is taken: pick another name.`,
          name: yield* freeName(name),
        } satisfies Decided

      yield* Effect.logInfo(`base host: ${viewer.email} made the workspace ${name}`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
      )

      yield* platformPlugins.funnel().funnel("workspace", undefined, trace, {
        email: viewer.email,
        detail: `made ${name}`,
      })

      return { kind: "workspace", workspace } satisfies Decided
    }

    const choices = yield* choicesOf(viewer.email)

    if (choice.startsWith("ask:")) {
      const asked = choices.colleagues.find(
        (o) => o.workspace.id === choice.slice("ask:".length),
      )?.workspace

      if (asked === undefined)
        return {
          kind: "again",
          problem: "Pick one of the workspaces shown.",
          name: null,
        } satisfies Decided

      const admins = yield* workspaces.getByName(asked.id).askToJoin(viewer.email)

      yield* Effect.logInfo(`base host: ${viewer.email} asked to join ${asked.name}`).pipe(
        Effect.annotateLogs({ trace, workspace: asked.id }),
      )

      return { kind: "asked", workspace: asked, admins } satisfies Decided
    }

    const picked = choice.startsWith("workspace:")
      ? choices.open.find((o) => o.workspace.id === choice.slice("workspace:".length))?.workspace
      : undefined

    if (picked === undefined)
      return {
        kind: "again",
        problem: "Pick one of the workspaces shown.",
        name: null,
      } satisfies Decided

    return { kind: "workspace", workspace: picked } satisfies Decided
  })

  /** A form posted to this host: from its own page (same origin), by whoever the page was made for (its form token). */
  const formOf = Effect.fnUntraced(function* (url: URL, viewer: Viewer | null) {
    const request = yield* HttpServerRequest
    const from = request.headers["origin"]

    if (
      request.headers["sec-fetch-site"] !== "same-origin" ||
      from === undefined ||
      !sameHost(from, url.origin) ||
      viewer === null
    )
      return undefined

    const body = yield* cappedBody(request, 20_000)

    if (body.kind !== "read") return undefined

    const fields = Object.fromEntries(new URLSearchParams(new TextDecoder().decode(body.bytes)))

    return fields["form"] === (yield* deps.session.formToken(viewer.email, url.host))
      ? fields
      : undefined
  })

  /** The workspace `viewer` is most likely heading to (their last visited one, or their sole workspace), without waking any WorkspaceDO. */
  const preferredWorkspace = Effect.fnUntraced(function* (
    viewer: Viewer,
    session: string | null,
    cookies: Readonly<Record<string, string>>,
  ) {
    const saved = Option.getOrUndefined(
      rememberedWorkspace(cookies["__Host-openbelt_last_workspace"] ?? ""),
    )

    const [browserLast, rows] = yield* Effect.all(
      [
        session === null ? Effect.succeed(null) : apex.browserLast(session),
        apex.workspacesOf(viewer.email),
      ],
      { concurrency: 2 },
    )

    const last = browserLast ?? (saved?.email === viewer.email ? saved.workspace : null)
    const candidates = workspacesOfRows(rows)

    return (
      (last === null ? undefined : candidates.find((w) => w.id === last)) ??
      (candidates.length === 1 ? candidates[0] : undefined)
    )
  })

  return {
    deps,
    workspaces,
    apex,
    choicesOf,
    freeName,
    pickPage,
    decide,
    formOf,
    preferredWorkspace,
  }
})

export type BaseShared = Effect.Success<ReturnType<typeof openBaseShared>>
