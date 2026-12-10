import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import { workspaceNameFor } from "../objects/apex/index.ts"
import { cappedBody } from "../objects/app/index.ts"
import {
  basicOf,
  bearer,
  decodeAuthorize,
  fieldsOf,
  isAllowedHeadlessRedirect,
  isString,
  json,
  withOAuthCors,
} from "../lib/http.ts"
import type { Json, Viewer, Workspace } from "@openbelt/model"
import {
  type AuthorizeRequest,
  challengeHeader,
  DEVICE_GRANT,
  hasHeadlessScope,
  isMcpOf,
  metadataOf,
  workspaceHintOf,
} from "../auth/oauth.ts"
import { tellYourHuman } from "../web/public/agent-text.ts"
import { agentOfUserAgent } from "../plugins/contracts/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { agentOf, clientNameIn } from "../activity/tool-calls.ts"
import {
  type BaseShared,
  go,
  oauthJson,
  refusedHere,
  whoInvites,
  workspaceToken,
} from "./base-shared.ts"

/** An agent's sign-in link on this host (/_oauth/authorize) as the request it makes, or none when it's malformed. */
export const authorizeRequestOf = (url: URL) =>
  Option.map(decodeAuthorize(Object.fromEntries(url.searchParams)), (q): AuthorizeRequest => ({
    responseType: q.response_type ?? "",
    clientId: q.client_id ?? "",
    redirectUri: q.redirect_uri ?? "",
    state: q.state,
    scope: q.scope,
    challenge: q.code_challenge ?? "",
    challengeMethod: q.code_challenge_method ?? "",
    resource:
      q.resource === undefined
        ? undefined
        : { url: q.resource, ours: isMcpOf(url.origin, q.resource) },
  }))

/** Whether two sign-in links ask for the same thing: the one someone allowed while signing in, and the one they came back to. */
const sameRequest = (a: AuthorizeRequest, b: AuthorizeRequest) =>
  a.responseType === b.responseType &&
  a.clientId === b.clientId &&
  a.redirectUri === b.redirectUri &&
  a.state === b.state &&
  a.scope === b.scope &&
  a.challenge === b.challenge &&
  a.challengeMethod === b.challengeMethod &&
  a.resource?.url === b.resource?.url

/** The sign-in pages' query parameter that says the agent was allowed there (its handle, apex.ts oauthPend). */
export const ALLOWED_PARAM = "allowed"

/** An agent's sign-in back to it: the answer's parameters, its state, and who answered (RFC 9207). */
const backTo = (
  asked: AuthorizeRequest,
  origin: string,
  params: Readonly<Record<string, string>>,
) => {
  const to = new URL(asked.redirectUri)

  for (const [k, v] of Object.entries(params)) to.searchParams.set(k, v)

  if (asked.state !== undefined) to.searchParams.set("state", asked.state)

  to.searchParams.set("iss", origin)

  return go(to.toString())
}

export const openBaseOAuth = (shared: BaseShared) => {
  const { deps, workspaces, apex, choicesOf, freeName, pickPage, decide, formOf } = shared

  /**
   * The one workspace an agent allowed on the sign-in page goes in, with nothing to choose: the only one they're in, or, in none and
   * with no colleague's to ask to join, a new one named for them (its first admin, as Create on the picker makes it). Anything else
   * (an invite, a colleague's workspace, two of their own) is theirs to pick: null.
   */
  const onlyWorkspace = Effect.fnUntraced(function* (viewer: Viewer, url: URL, trace: string) {
    const choices = yield* choicesOf(viewer.email)
    const [one, ...more] = choices.open

    if (one !== undefined)
      return one.membership.kind === "in" && more.length === 0 ? one.workspace : null

    if (choices.colleagues.length > 0) return null

    const made = yield* decide(
      viewer,
      { choice: "create", name: yield* freeName(workspaceNameFor(viewer.email)) },
      url,
      trace,
    )

    return made.kind === "workspace" ? made.workspace : null
  })

  /** The agent signed in to `workspace`, as `viewer`: its code, back to it. */
  const issue = Effect.fnUntraced(function* (
    viewer: Viewer,
    asked: AuthorizeRequest,
    workspace: Workspace,
    origin: string,
    trace: string,
  ) {
    if (
      hasHeadlessScope(asked.scope) &&
      !isAllowedHeadlessRedirect(asked.redirectUri, deps.headlessOrigins)
    )
      return refusedHere(
        "Frontend not allowed",
        "This frontend isn't on this OpenBelt's allowlist for workspace, Studio, or app access.",
        trace,
        403,
      )
    // A device sign-in is kept here, not in the workspace: checked still waiting, its code goes to the workspace with it.
    const still = yield* apex.oauthCheck(asked, origin)

    if (still.kind !== "consent")
      return still.kind === "page"
        ? refusedHere(still.title, still.message, trace, 400)
        : go(still.location)

    const client = yield* apex.oauthClient(asked.clientId)

    const issued = yield* workspaces
      .getByName(workspace.id)
      .oauthIssue(
        workspace.name,
        { ...asked, resource: undefined },
        origin,
        viewer,
        client,
        still.userCode,
      )

    if (issued.kind === "page") return refusedHere(issued.title, issued.message, trace, 400)

    if (issued.kind === "refused") {
      if (still.userCode !== null)
        yield* apex.oauthDeviceDone(asked.state ?? "", { refused: issued.message })

      return refusedHere("Can't sign in an agent", issued.message, trace, 403)
    }

    const to = new URL(issued.location)
    const code = to.searchParams.get("code")

    // The workspace's id: a code (and the tokens it gives) still reaches the workspace after a rename.
    if (code !== null) to.searchParams.set("code", `${workspace.id}~${code}`)

    yield* Effect.logInfo(
      `base host: ${viewer.email} signed an agent in to ${workspace.name}`,
    ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

    yield* platformPlugins.funnel().funnel("agent_signed_in", undefined, trace, {
      email: viewer.email,
      agent: agentOf(client?.name ?? "", ""),
    })

    return go(to.toString())
  })

  const authorize = Effect.fn("base.authorize")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const origin = url.origin
    const { viewer } = yield* deps.viewerOf(false, url.host)

    if (request.method === "GET") {
      const decoded = authorizeRequestOf(url)

      if (
        Option.isSome(decoded) &&
        hasHeadlessScope(decoded.value.scope) &&
        !isAllowedHeadlessRedirect(decoded.value.redirectUri, deps.headlessOrigins)
      )
        return refusedHere(
          "Frontend not allowed",
          "This frontend isn't on this OpenBelt's allowlist for workspace, Studio, or app access.",
          trace,
          403,
        )

      if (viewer === null)
        return HttpServerResponse.redirect(
          `/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
          { status: 302, headers: { "cache-control": "no-store" } },
        )

      if (Option.isNone(decoded))
        return refusedHere(
          "Can't sign in",
          "This sign-in link is malformed: start again from your agent.",
          trace,
          400,
        )

      const asked = decoded.value

      const checked = yield* apex.oauthCheck(asked, origin)

      if (checked.kind === "redirect") return go(checked.location)

      if (checked.kind === "page") return refusedHere(checked.title, checked.message, trace, 400)

      // Allowed on the sign-in page (Continue there was Allow): with one workspace to put the agent in, it's done without asking again.
      const allowed = url.searchParams.get(ALLOWED_PARAM)
      const was = allowed === null ? null : yield* apex.oauthTake(allowed, viewer.email)

      const named = workspaceHintOf(asked.resource?.url) ?? null

      if (was !== null && sameRequest(was, asked)) {
        const only = yield* onlyWorkspace(viewer, url, trace)

        if (only !== null && (named === null || only.name === named))
          return yield* issue(viewer, asked, only, origin, trace)
      }

      // The agent's address names a workspace this person can't open: nothing on the picker could let it in.
      if (
        named !== null &&
        !(yield* choicesOf(viewer.email)).open.some((o) => o.workspace.name === named)
      ) {
        yield* Runtime.aboutRequest({ person: viewer.email, workspace: named })
        yield* Effect.logWarning(
          `oauth: authorize refused: ${viewer.email} is not in ${named}`,
        ).pipe(
          Effect.annotateLogs({
            trace,
            workspace: named,
            person: viewer.email,
            reason: "not_member",
          }),
        )

        return refusedHere(
          "Can't sign in this agent",
          `Its address names the workspace ${named}, and ${viewer.email} isn't in it. Ask an admin of ${named} to invite you, or give the agent the address of a workspace you're in.`,
          trace,
          403,
        )
      }

      yield* platformPlugins.funnel().funnel("authorize", url, trace, {
        email: viewer.email,
        agent: agentOf(checked.client.name, ""),
      })

      return yield* pickPage(
        viewer,
        {
          kind: "agent",
          client: checked.client,
          redirectHost: checked.redirectHost,
          userCode: checked.userCode,
          handle: yield* apex.oauthPend(viewer.email, asked),
          named,
        },
        null,
        null,
        url,
      )
    }

    if (request.method !== "POST")
      return refusedHere("Not here", "GET this page from your agent's sign-in link.", trace, 405)

    const fields = yield* formOf(url, viewer)

    if (fields === undefined || viewer === null)
      return refusedHere(
        "Refused",
        "This choice didn't come from OpenBelt's own page, or the page was made for someone else, so nothing was allowed. Start again from your agent.",
        trace,
        403,
      )

    const asked = yield* apex.oauthTake(fields["handle"] ?? "", viewer.email)

    if (asked === null)
      return refusedHere(
        "This sign-in page was used",
        "Each sign-in page answers once, within 10 minutes: start again from your agent.",
        trace,
        400,
      )

    if (fields["decision"] !== "allow")
      return backTo(asked, origin, {
        error: "access_denied",
        error_description: "the person didn't allow it",
      })

    const hint = workspaceHintOf(asked.resource?.url)

    if (hint !== undefined && fields["choice"] !== `workspace:${hint}`)
      return backTo(asked, origin, {
        error: "access_denied",
        error_description: `this agent's address names ${hint}, and ${fields["choice"] ?? "nothing"} was picked: sign in again and pick ${hint}, or give the agent that workspace's address`,
      })

    const decided = yield* decide(viewer, fields, url, trace)

    if (decided.kind === "again") {
      const checked = yield* apex.oauthCheck(asked, origin)

      if (checked.kind !== "consent")
        return refusedHere("Can't sign in an agent", decided.problem, trace, 400)

      return yield* pickPage(
        viewer,
        {
          kind: "agent",
          client: checked.client,
          redirectHost: checked.redirectHost,
          userCode: checked.userCode,
          handle: yield* apex.oauthPend(viewer.email, asked),
          named: hint ?? null,
        },
        decided.problem,
        decided.name,
        url,
      )
    }

    // The agent is waiting on this sign-in: end it, saying who has to let them in, so it can tell its person.
    if (decided.kind === "asked")
      return backTo(asked, origin, {
        error: "access_denied",
        error_description: `asked to join ${decided.workspace.name}: ${whoInvites(decided)} must invite ${viewer.email}, then sign in again`,
      })

    return yield* issue(viewer, asked, decided.workspace, origin, trace)
  })

  /** /_oauth/token, /register and /revoke: registered here; a code or token goes to the workspace it names. */
  const oauth = Effect.fn("base.oauth")(function* (url: URL, path: string, trace: string) {
    const request = yield* HttpServerRequest
    const origin = url.origin

    if (request.method === "OPTIONS")
      return withOAuthCors(HttpServerResponse.empty({ status: 204 }))

    if (path.startsWith("/.well-known/")) {
      const mcpPath = path.endsWith("/mcp/directory") ? "/mcp/directory" : "/mcp"

      const metadata = metadataOf(
        origin,
        "every workspace",
        mcpPath,
        platformPlugins.oauthDevices().enabled,
      )

      const hint = workspaceHintOf(url.toString())

      return oauthJson(
        path === "/.well-known/oauth-authorization-server"
          ? metadata.server
          : {
              ...metadata.resource,
              // The address an agent was given names its workspace: the sign-in carries it, so the picker offers only that one.
              resource:
                hint === undefined
                  ? metadata.resource.resource
                  : `${origin}${mcpPath}?workspace=${encodeURIComponent(hint)}`,
              resource_name: "OpenBelt",
              resource_documentation: `${origin}/auth.md`,
            },
      )
    }

    if (path === "/_oauth/authorize") return yield* authorize(url, trace)

    if (path === "/_oauth/device") {
      const answer = yield* platformPlugins.oauthDevices().routeDevice(url, {
        find: (typed, issuer) => apex.oauthDeviceFind(typed, issuer),
        done: (state, outcome) => apex.oauthDeviceDone(state, outcome),
      })

      return answer ?? HttpServerResponse.text("Not found.\n", { status: 404 })
    }

    if (request.method !== "POST")
      return oauthJson(
        {
          error: "invalid_request",
          error_description: `POST ${path}. How an agent signs in, with or without a browser: ${origin}/auth.md`,
        },
        405,
      )

    const body = yield* cappedBody(request, 20_000)

    if (body.kind !== "read")
      return oauthJson(
        { error: "invalid_request", error_description: "the body is over 20 KB, or cut off" },
        400,
      )

    const text = new TextDecoder().decode(body.bytes)

    if (path === "/_oauth/register") {
      const made = yield* apex.oauthRegister(text)

      yield* Effect.logInfo(
        made.ok
          ? `base host oauth: a client registered (${made.id}, ${made.name})`
          : `base host oauth: a registration was refused: ${made.description}`,
      ).pipe(Effect.annotateLogs({ trace }))

      return made.ok
        ? oauthJson(made.body, 201)
        : oauthJson({ error: made.error, error_description: made.description }, made.status)
    }

    const form = fieldsOf(text, request.headers["content-type"])
    const basic = basicOf(request.headers["authorization"])

    if (path === "/_oauth/device_authorization") {
      if (!platformPlugins.oauthDevices().enabled)
        return oauthJson(
          {
            error: "unsupported_grant_type",
            error_description: "OAuth device authorization is disabled on this server.",
          },
          404,
        )

      const started = yield* apex.oauthDeviceStart(form, basic, origin)

      if (started.status === 200)
        yield* platformPlugins.funnel().funnel("device", url, trace, {
          agent: agentOfUserAgent(request.headers["user-agent"]),
        })

      yield* Effect.logInfo(
        `base host oauth: a device sign-in ${started.status === 200 ? "started" : "was refused"}`,
      ).pipe(Effect.annotateLogs({ trace }))

      return oauthJson(started.body, started.status)
    }

    if (path === "/_oauth/revoke") {
      const named = workspaceToken(form["token"] ?? "")
      const workspace = named === undefined ? undefined : yield* deps.workspaceNamed(named.label)

      if (
        named !== undefined &&
        workspace !== undefined &&
        (yield* deps.workspaceExists(workspace))
      )
        yield* workspaces
          .getByName(workspace.id)
          .oauthRevoke(named.token, basic?.id ?? form["client_id"] ?? "")

      return withOAuthCors(HttpServerResponse.empty({ status: 200 }))
    }

    const resource = form["resource"]

    if (resource !== undefined && !isMcpOf(origin, resource))
      return oauthJson(
        {
          error: "invalid_target",
          error_description: `${resource} isn't this host's MCP server: tokens here are for ${origin}/mcp only`,
        },
        400,
      )

    if (form["grant_type"] === DEVICE_GRANT && !platformPlugins.oauthDevices().enabled)
      return oauthJson(
        {
          error: "unsupported_grant_type",
          error_description: "OAuth device authorization is disabled on this server.",
        },
        400,
      )

    // A device code, once approved, stands for the authorization code its approval made: a workspace's, traded there as one.
    const polled =
      form["grant_type"] === DEVICE_GRANT ? yield* apex.oauthDevicePoll(form, basic) : undefined

    if (polled?.kind === "answer") return oauthJson(polled.answer.body, polled.answer.status)

    const fields =
      polled === undefined
        ? form
        : {
            ...form,
            grant_type: "authorization_code",
            code: polled.code,
            code_verifier: polled.verifier,
          }

    const refresh = fields["grant_type"] === "refresh_token"
    const named = workspaceToken((refresh ? fields["refresh_token"] : fields["code"]) ?? "")
    const workspace = named === undefined ? undefined : yield* deps.workspaceNamed(named.label)

    if (named === undefined || workspace === undefined || !(yield* deps.workspaceExists(workspace)))
      return oauthJson(
        {
          error: "invalid_grant",
          error_description: `that ${refresh ? "refresh token" : "code"} isn't one ${origin} gave out`,
        },
        400,
      )

    const answer = yield* workspaces
      .getByName(workspace.id)
      .oauthToken(
        { ...fields, ...(refresh ? { refresh_token: named.token } : { code: named.token }) },
        basic,
        origin,
      )

    yield* Effect.logInfo(
      `base host oauth: ${fields["grant_type"] ?? ""} for ${workspace.name}: ${answer.status}`,
    ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

    if (answer.status !== 200) return oauthJson(answer.body, answer.status)

    const withWorkspace = (value: Json | undefined) =>
      isString(value) ? `${workspace.id}~${value}` : (value ?? null)

    return oauthJson({
      ...answer.body,
      access_token: withWorkspace(answer.body["access_token"]),
      refresh_token: withWorkspace(answer.body["refresh_token"]),
    })
  })

  /** /mcp and /mcp/directory here: a token this host gave out goes to its workspace's MCP; anything else is told to sign in (and how). */
  const mcp = Effect.fn("base.mcp")(function* (url: URL, trace: string) {
    const request = yield* HttpServerRequest
    const mcpPath = url.pathname === "/mcp/directory" ? "/mcp/directory" : "/mcp"
    const presented = bearer(request.headers["authorization"])
    const named = presented === undefined ? undefined : workspaceToken(presented)
    const workspace = named === undefined ? undefined : yield* deps.workspaceNamed(named.label)
    const hint = workspaceHintOf(url.toString())

    // The address names one workspace and this sign-in is for another: sign in again, and the picker offers only the named one.
    if (
      hint !== undefined &&
      workspace !== undefined &&
      workspace.name !== hint &&
      (yield* deps.workspaceExists(workspace))
    ) {
      const why = `this sign-in is for ${workspace.name}, but this address names ${hint}: sign in again and pick ${hint}`

      return HttpServerResponse.setHeader(
        json({ error: why, code: "unauthorized", trace }, 401),
        "www-authenticate",
        challengeHeader(url.origin, why, hint, mcpPath),
      )
    }

    if (named !== undefined && workspace !== undefined && (yield* deps.workspaceExists(workspace)))
      return yield* deps.mcp(
        workspace,
        deps.workspaceOrigin(url, workspace),
        url,
        trace,
        named.token,
      )

    if (presented === undefined) {
      const body = request.method === "POST" ? yield* cappedBody(request, 20_000) : undefined
      const client = body?.kind === "read" ? clientNameIn(new TextDecoder().decode(body.bytes)) : ""

      yield* platformPlugins.funnel().funnel("mcp", url, trace, {
        agent: client !== "" ? client : agentOfUserAgent(request.headers["user-agent"]),
      })
    }

    const tell = `${tellYourHuman(url.origin, "OpenBelt", mcpPath, platformPlugins.oauthDevices().enabled)}. Signing in there picks the workspace, or makes one.`

    const why =
      presented === undefined
        ? undefined
        : `that token isn't one ${url.origin} gave out: an API token works only at its workspace's own /mcp (https://<workspace>.<host>/mcp, the mcp_url token_create answered with)`

    return HttpServerResponse.setHeader(
      json(
        { error: why === undefined ? tell : `${why}. ${tell}`, code: "unauthorized", trace },
        401,
      ),
      "www-authenticate",
      challengeHeader(url.origin, why, hint, mcpPath),
    )
  })

  return { oauth, mcp }
}
