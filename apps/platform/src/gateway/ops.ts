import { refreshCatalogFeed } from "../connections/catalog-feed.ts"
import { cappedBody } from "../objects/app/index.ts"
import { callerSaid, mcpNameOf } from "../auth/door.ts"
import { sizeOf } from "../lib/files.ts"
import { clientAddress, json } from "../lib/http.ts"
import { mcpRequestIsWrite, UNKNOWN_SESSION } from "../objects/mcp/index.ts"
import type { Workspace } from "@openbelt/model"
import { challengeHeader } from "../auth/oauth.ts"
import { tokenRefusal } from "../people/index.ts"
import { isLoopback, overLimit } from "../lib/rate.ts"
import * as Runtime from "@openbelt/runtime"
import { isAdminBearer } from "../auth/session.ts"
import { platformPlugins, reloadPluginsEffect } from "../plugins/kernel/index.ts"
import type { StartMessage } from "@openbelt/runtime/supervisor"
import { type GatewayContext, signInFirst } from "./context.ts"
import { openGatewayOpsAdmin } from "./ops-admin.ts"
import { openGatewayOpsIntegrations } from "./ops-integrations.ts"
import { openMcpEventStream } from "./mcp-events-stream.ts"
import { eventStreamRpcOf } from "../lib/mcp-events.ts"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { fromWeb, HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** The most an MCP request may carry: a deploy's files included. */
const MAX_MCP_BODY = 64 * 1024 * 1024

/**
 * MCP request bodies this process holds at once, from before the first byte is read until the answer, in all and per person (by
 * email, so their workspaces share one). Each is held several times over while it is decoded, parsed and handed to the person's
 * McpDO: 60 requests of 63 MB at once from one person took a 4 GB container through its swap, and the kernel ended a platform
 * process. One person's share holds one request at the cap with room for their small ones beside it.
 */
const MCP_BODIES_BYTES = 192 * 1024 * 1024

const MCP_BODIES_PERSON_BYTES = MAX_MCP_BODY + 16 * 1024 * 1024

const mcpBodies = { all: 0, of: new Map<string, number>() }

/**
 * Books `bytes` of MCP request for `who`: undefined past either share. `settle` lowers the booking to what the body turned out to
 * be; `release` gives it back (once, however often it is called).
 */
const bookMcpBody = (who: string, bytes: number) => {
  const theirs = mcpBodies.of.get(who) ?? 0

  if (mcpBodies.all + bytes > MCP_BODIES_BYTES || theirs + bytes > MCP_BODIES_PERSON_BYTES)
    return undefined

  let held = bytes

  const move = (by: number) => {
    mcpBodies.all += by

    const now = (mcpBodies.of.get(who) ?? 0) + by

    if (now <= 0) mcpBodies.of.delete(who)
    else mcpBodies.of.set(who, now)
  }

  move(held)

  return {
    settle: (actual: number) => {
      if (actual >= held) return

      move(actual - held)
      held = actual
    },
    release: () => {
      move(-held)
      held = 0
    },
  }
}

/** The operator's view of the running platform (gateway.observe). */
export const OBSERVE_ROUTE =
  /^\/_ops\/(logs|trace|metrics|turns(\/release)?|inflight|actors(\/sleep)?|journal(\/capture|\/bundles\/[\w.-]+)?|catalog\/refresh|plugins(\/reload)?|clock(\/advance)?)$/

/** POST /_ops/journal/capture: which objects (actor ids or `cls/name`), a trace id, or a time range (ms since the epoch). */
const CaptureAsk = Schema.fromJsonString(
  Schema.Struct({
    objects: Schema.optionalKey(Schema.Array(Schema.String)),
    trace: Schema.optionalKey(Schema.String),
    from: Schema.optionalKey(Schema.Number),
    to: Schema.optionalKey(Schema.Number),
    why: Schema.optionalKey(Schema.String),
  }),
)

const ClockAdvanceAsk = Schema.fromJsonString(
  Schema.Struct({
    ms: Schema.optionalKey(Schema.Finite),
    toNextWake: Schema.optionalKey(Schema.Boolean),
  }),
)

const decodeLevel = Schema.decodeUnknownOption(Runtime.LogLevel)

/** `since` as ms since the epoch: an ISO time, or how long ago (30s, 5m, 2h). */
const sinceOf = (given: string) => {
  const ago = /^(\d+)(s|m|h)$/.exec(given)
  const unit = { s: 1000, m: 60_000, h: 3_600_000 }[ago?.[2] ?? "s"] ?? 1000

  return ago === null ? Date.parse(given) || undefined : Date.now() - Number(ago[1]) * unit
}

export const openGatewayOps = (ctx: GatewayContext) => {
  const { workspaces, mcps, adminToken, throughFrontDoor, refusedOverLimit } = ctx

  const opsAdmin = openGatewayOpsAdmin(ctx)
  const opsIntegrations = openGatewayOpsIntegrations(ctx)
  const mcpEventStream = openMcpEventStream(ctx)

  const mcp = Effect.fn("gateway.mcp")(function* (
    workspace: Workspace,
    origin: string,
    url: URL,
    trace: string,
    token: string | undefined,
  ) {
    const request = yield* HttpServerRequest

    const anonymousRate = Effect.gen(function* () {
      const remote = Option.getOrUndefined(request.remoteAddress)
      const trusted = yield* throughFrontDoor()

      if (isLoopback(remote) && request.headers["x-forwarded-for"] === undefined) return undefined
      const address = clientAddress(trusted ? request.headers : {}, remote)
      const over = overLimit(address, !["GET", "HEAD", "OPTIONS"].includes(request.method))

      return over === undefined
        ? undefined
        : yield* refusedOverLimit(address, over, url.pathname, trace)
    })

    const mcpPath = url.pathname === "/mcp/directory" ? "/mcp/directory" : "/mcp"

    if (token === undefined)
      return (yield* anonymousRate) ?? signInFirst(workspace.name, url.origin, trace, mcpPath)

    const bodiless = request.method === "GET" || request.method === "HEAD"
    const length = Number(request.headers["content-length"] ?? Number.NaN)
    const fastSmallBody = bodiless || (Number.isFinite(length) && length >= 0 && length <= 65_536)

    let preReadBody: string | undefined
    let preReadBytes = 0

    if (fastSmallBody && !bodiless) {
      if (mcpBodies.all + length > MCP_BODIES_BYTES) {
        return HttpServerResponse.jsonUnsafe(
          {
            error: `this server is reading as many MCP requests as it holds at once (${sizeOf(MCP_BODIES_BYTES)} in all): try again in a few seconds`,
            code: "busy",
            trace,
          },
          { status: 503, headers: { "retry-after": "5", "x-openbelt-busy": "1" } },
        )
      }

      const capped = yield* cappedBody(request, 65_536)

      if (capped.kind === "over")
        return json(
          {
            error: `an MCP request is at most ${MAX_MCP_BODY / 1024 / 1024} MB: deploy large files in several calls`,
            code: "invalid",
            trace,
          },
          413,
        )

      preReadBytes = capped.kind === "read" ? capped.bytes.length : 0
      preReadBody = capped.kind === "read" ? new TextDecoder().decode(capped.bytes) : ""
    } else if (bodiless) {
      preReadBody = ""
    }

    const fused =
      preReadBody !== undefined
        ? yield* workspaces
            .getByName(workspace.id)
            .checkMcpToken(token, mcpRequestIsWrite(request.method, preReadBody))
        : undefined

    const check =
      fused !== undefined
        ? fused.check
        : yield* workspaces.getByName(workspace.id).checkToken(token)

    if (check.kind !== "valid") {
      const rate = yield* anonymousRate

      if (rate !== undefined) return rate

      const probe = request.headers["user-agent"] === "ops-probe" && check.kind === "unknown"

      if (probe) yield* Runtime.aboutRequest({ probe: "true" })

      const line = Effect.logInfo(`MCP refused a token: ${check.kind}`).pipe(
        Effect.annotateLogs({ trace, workspace: workspace.id }),
      )

      yield* probe ? line.pipe(Effect.annotateLogs("probe", "true")) : line

      const why = tokenRefusal(workspace.name, check, token) ?? ""

      return HttpServerResponse.setHeader(
        json({ error: why, code: "unauthorized", trace }, 401),
        "www-authenticate",
        challengeHeader(url.origin, why, undefined, mcpPath),
      )
    }

    if (!check.scopes.includes("mcp"))
      return json(
        { error: 'MCP requires a token granted the "mcp" scope.', code: "denied", trace },
        403,
      )

    yield* Runtime.aboutRequest({
      workspace: workspace.id,
      "workspace.name": workspace.name,
      person: check.person.email,
    })

    const directory = url.pathname === "/mcp/directory"

    const headers = Headers.merge(
      request.headers,
      Headers.fromInput({
        ...callerSaid(workspace, check, origin, trace),
        "x-openbelt-mcp-surface": directory ? "directory" : "default",
      }),
    )

    // Booked before a byte is read: what it says it carries, the most one may when it doesn't say (then what it carried), none
    // past the cap (refused unread below).
    const booking = bookMcpBody(
      check.person.email,
      preReadBody !== undefined
        ? preReadBytes
        : bodiless || length > MAX_MCP_BODY
          ? 0
          : Number.isFinite(length)
            ? length
            : MAX_MCP_BODY,
    )

    if (booking === undefined) {
      yield* Effect.logWarning(
        `MCP request from ${check.person.email} refused: ${sizeOf(mcpBodies.all)} of MCP requests in flight here (${sizeOf(mcpBodies.of.get(check.person.email) ?? 0)} theirs)`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

      return HttpServerResponse.jsonUnsafe(
        {
          error: `this server is reading as many MCP requests as it holds at once (${sizeOf(MCP_BODIES_BYTES)} in all, ${sizeOf(MCP_BODIES_PERSON_BYTES)} of one person's): try again in a few seconds, and send large deploys one at a time`,
          code: "busy",
          trace,
        },
        { status: 503, headers: { "retry-after": "5", "x-openbelt-busy": "1" } },
      )
    }

    return yield* Effect.gen(function* () {
      let body: string

      if (preReadBody !== undefined) {
        body = preReadBody
      } else {
        const capped = yield* cappedBody(request, MAX_MCP_BODY)

        if (capped.kind === "over")
          return json(
            {
              error: `an MCP request is at most ${MAX_MCP_BODY / 1024 / 1024} MB: deploy large files in several calls`,
              code: "invalid",
              trace,
            },
            413,
          )

        if (capped.kind === "read") booking.settle(capped.bytes.length)

        body = capped.kind === "read" ? new TextDecoder().decode(capped.bytes) : ""
      }

      const over =
        fused !== undefined
          ? fused.over
          : yield* workspaces
              .getByName(workspace.id)
              .requestLimit(check.person.id, mcpRequestIsWrite(request.method, body))

      if (over !== null) return yield* refusedOverLimit("person", over, url.pathname, trace)

      if (!directory && request.method === "POST") {
        const streamRpc = eventStreamRpcOf(body)

        if (streamRpc !== undefined)
          return yield* mcpEventStream.streamEvents(workspace, token, check, streamRpc, trace)
      }

      const theirs = mcps.getByName(mcpNameOf(workspace.id, check))
      const forwardUrl = directory ? new URL(`/mcp${url.search}`, url.origin).href : url.href

      const send = () =>
        theirs.fetch(
          fromWeb(
            new Request(forwardUrl, {
              method: request.method,
              headers,
              body: bodiless ? null : body,
            }),
          ),
        )

      const response = yield* send()
      const claimed = request.headers["mcp-session-id"]

      if (response.headers[UNKNOWN_SESSION] === undefined || claimed === undefined) return response

      const earlier = yield* mcps
        .getByName(`${workspace.id}/${check.person.email}`)
        .savedSession(claimed)

      if (earlier === undefined) return response

      yield* theirs.adopt(earlier)
      yield* Effect.logInfo(
        `MCP session ${claimed} moved to ${check.person.email}'s instance`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id }))

      return yield* send()
    }).pipe(Effect.ensuring(Effect.sync(booking.release)))
  })

  const observe = Effect.fn("gateway.observe")(function* (path: string, url: URL, trace: string) {
    const request = yield* HttpServerRequest

    if (!isAdminBearer(request.headers["authorization"], adminToken)) {
      return json(
        {
          error: `${path} needs Authorization: Bearer <OPENBELT_ADMIN_TOKEN>`,
          code: "unauthorized",
          trace,
        },
        401,
      )
    }

    const query = url.searchParams
    const given = (name: string) => query.get(name) ?? undefined

    if (path === "/_ops/logs") {
      const level = given("level")
      const since = given("since")

      const lines = yield* Effect.promise(() =>
        Runtime.machineLogs({
          trace: given("trace"),
          workspace: given("workspace"),
          app: given("app"),
          level: level === undefined ? undefined : Option.getOrUndefined(decodeLevel(level)),
          since: since === undefined ? undefined : sinceOf(since),
          text: given("text"),
          limit: Math.min(5000, Math.max(1, Number(given("limit") ?? 200) || 200)),
        }),
      )

      return HttpServerResponse.jsonUnsafe(lines)
    }

    if (path === "/_ops/trace") {
      const id = given("id")

      if (id === undefined)
        return json({ error: "/_ops/trace needs ?id=<trace id>", code: "invalid", trace }, 400)

      return HttpServerResponse.jsonUnsafe(yield* Effect.promise(() => Runtime.machineTrace(id)))
    }

    if (path === "/_ops/metrics") {
      const openbelt = yield* Effect.promise(Runtime.machineMetrics)

      return HttpServerResponse.text(openbelt, {
        contentType: "text/plain; version=0.0.4; charset=utf-8",
      })
    }

    if (path === "/_ops/turns" && request.method === "GET")
      return HttpServerResponse.jsonUnsafe(yield* Effect.promise(Runtime.machineTurns))

    if (path === "/_ops/turns/release" && request.method === "POST") {
      const id = given("id")

      if (id === undefined)
        return json(
          {
            error: "POST /_ops/turns/release needs ?id=<actor id> (from /_ops/turns)",
            code: "invalid",
            trace,
          },
          400,
        )

      const was = yield* Effect.promise(() => Runtime.releaseActorTurn(id))

      return was === undefined
        ? json({ error: `nobody holds ${id}'s turn`, code: "missing", trace }, 404)
        : HttpServerResponse.jsonUnsafe({ released: id, from: was })
    }

    if (path === "/_ops/journal" && request.method === "GET")
      return HttpServerResponse.jsonUnsafe(Runtime.journalStatus())

    if (path === "/_ops/journal/capture" && request.method === "POST") {
      const text = yield* request.text.pipe(Effect.orElseSucceed(() => "{}"))
      const ask = Schema.decodeUnknownOption(CaptureAsk)(text === "" ? "{}" : text)

      if (Option.isNone(ask))
        return json(
          {
            error:
              'POST /_ops/journal/capture takes JSON: {"objects": [actor ids or "cls/name"]} or {"trace": "<trace id>"} or {"from": ms, "to": ms}',
            code: "invalid",
            trace,
          },
          400,
        )

      const { objects, why, ...rest } = ask.value

      const asked: Runtime.MachineCapture = { why: why ?? "asked", ...rest }

      const made = yield* Effect.promise(() =>
        Runtime.machineCapture(objects === undefined ? asked : { ...asked, actors: objects }),
      )

      return made === undefined
        ? json(
            {
              error:
                "nothing captured: the journal is off here (OPENBELT_JOURNAL), or no object named has a window (GET /_ops/journal lists them)",
              code: "missing",
              trace,
            },
            404,
          )
        : HttpServerResponse.jsonUnsafe({
            ...made,
            path: undefined,
            download: `/_ops/journal/bundles/${made.id}.obb`,
          })
    }

    if (path.startsWith("/_ops/journal/bundles/") && request.method === "GET") {
      const found = Runtime.journalBundle(path.slice("/_ops/journal/bundles/".length))

      return found === undefined
        ? json(
            { error: `no bundle ${path}: GET /_ops/journal lists them`, code: "missing", trace },
            404,
          )
        : HttpServerResponse.raw(found, {
            headers: { "content-type": "application/octet-stream" },
          })
    }

    if (path === "/_ops/inflight" && request.method === "GET")
      return HttpServerResponse.jsonUnsafe(yield* Effect.promise(Runtime.machineInflight))

    if (path === "/_ops/actors" && request.method === "GET") {
      const state = given("state")
      const object = given("object")

      const found = yield* Effect.promise(Runtime.localActors)

      return HttpServerResponse.jsonUnsafe(
        found.filter(
          (actor) =>
            (state === undefined || actor.state === state) &&
            (object === undefined || actor.object.includes(object)),
        ),
      )
    }

    if (path === "/_ops/actors/sleep" && request.method === "POST") {
      const id = given("id")

      if (id === undefined)
        return json(
          {
            error: "POST /_ops/actors/sleep needs ?id=<actor id> (from /_ops/actors)",
            code: "invalid",
            trace,
          },
          400,
        )

      const slept = yield* Effect.promise(() => Runtime.sleepActor(id))

      return slept
        ? HttpServerResponse.jsonUnsafe({ slept: id })
        : json(
            {
              error: `no process holds ${id} awake: is the id from /_ops/actors?`,
              code: "missing",
              trace,
            },
            404,
          )
    }

    if (path === "/_ops/catalog/refresh" && request.method === "POST") {
      const refreshed = yield* refreshCatalogFeed()

      return HttpServerResponse.jsonUnsafe(refreshed, {
        status: refreshed.status === "failed" ? 502 : 200,
      })
    }

    if (path === "/_ops/plugins" && request.method === "GET") {
      return HttpServerResponse.jsonUnsafe({
        worker: Runtime.text("OPENBELT_PROCESS", "0"),
        profile: platformPlugins.profileName(),
        revision: platformPlugins.revision(),
        hooks: {
          total: platformPlugins.hooks.count(),
          "mail.send": platformPlugins.hooks.count("mail.send"),
          "signin.before": platformPlugins.hooks.count("signin.before"),
          "signin.after": platformPlugins.hooks.count("signin.after"),
          "invite.created": platformPlugins.hooks.count("invite.created"),
          "workspace.create.before": platformPlugins.hooks.count("workspace.create.before"),
          "deploy.before": platformPlugins.hooks.count("deploy.before"),
          "deploy.after": platformPlugins.hooks.count("deploy.after"),
          "function.failed": platformPlugins.hooks.count("function.failed"),
          "mcp.tool.before": platformPlugins.hooks.count("mcp.tool.before"),
          "mcp.tool.after": platformPlugins.hooks.count("mcp.tool.after"),
          "connection.call.before": platformPlugins.hooks.count("connection.call.before"),
          "connection.call.after": platformPlugins.hooks.count("connection.call.after"),
          "app.publish.before": platformPlugins.hooks.count("app.publish.before"),
          "app.publish.after": platformPlugins.hooks.count("app.publish.after"),
        },
        routes: platformPlugins
          .routes()
          .map((r) => `${r.method ?? "*"} ${r.host}:${r.path} (${r.pluginId})`),
        mcpTools: platformPlugins.mcpTools().map((t) => `${t.name} (${t.pluginId})`),
        mcpPrompts: platformPlugins.mcpPrompts().map((p) => `${p.name} (${p.pluginId})`),
        mcpGuideFragments: platformPlugins.mcpGuideFragments().map((f) => f.id),
        uiSlots: [
          ...platformPlugins
            .uiSlots("workspace-banner")
            .map((s) => `workspace-banner:${s.id} (${s.pluginId})`),
          ...platformPlugins
            .uiSlots("signin-footer")
            .map((s) => `signin-footer:${s.id} (${s.pluginId})`),
        ],
        settingsPages: platformPlugins.settingsPages().map((p) => `${p.slug} (${p.pluginId})`),
        mailTransports: platformPlugins.mailTransports().map((t) => `${t.id}@${t.priority}`),
        aiProviders: platformPlugins.aiProviders().map((p) => p.id),
        oidcProviders: platformPlugins.oidcProviders().map((p) => p.slug),
        frontDoors: platformPlugins.frontDoors().map((f) => `${f.id}@${f.priority}`),
        connectionProtocols: platformPlugins.connectionProtocols().map((p) => p.kind),
        cdnPurgers: platformPlugins.cdnPurgers().map((p) => `${p.id}@${p.priority}`),
        telemetrySinks: platformPlugins.telemetrySinks().length,
        auditSinks: platformPlugins.audit.count(),
        fileStores: platformPlugins.fileStores().map((s) => `${s.scheme} (${s.pluginId})`),
        sealedFileStore: platformPlugins.sealedFileStore(),
        appCapabilities: platformPlugins.appCapabilities().map((c) => `${c.name} (${c.pluginId})`),
        disabled: platformPlugins.disabledIds(),
        configError: platformPlugins.configError(),
        plugins: platformPlugins.list(),
      })
    }

    if (path === "/_ops/clock" && request.method === "GET") {
      if (!Runtime.virtualClockEnabled())
        return json({ error: "virtual clock is disabled", code: "missing", trace }, 404)

      return HttpServerResponse.jsonUnsafe(yield* Effect.promise(Runtime.machineClock))
    }

    if (path === "/_ops/clock/advance" && request.method === "POST") {
      if (!Runtime.virtualClockEnabled())
        return json({ error: "virtual clock is disabled", code: "missing", trace }, 404)

      const text = yield* request.text.pipe(Effect.orElseSucceed(() => "{}"))
      const ask = Schema.decodeUnknownOption(ClockAdvanceAsk)(text === "" ? "{}" : text)

      if (Option.isNone(ask) || (ask.value.ms !== undefined && ask.value.ms < 0))
        return json(
          {
            error:
              'POST /_ops/clock/advance takes JSON: {"ms": number >= 0, "toNextWake": boolean}',
            code: "invalid",
            trace,
          },
          400,
        )

      return HttpServerResponse.jsonUnsafe(
        yield* Effect.promise(() => Runtime.machineAdvanceClock(ask.value)),
      )
    }

    if (path === "/_ops/plugins/reload" && request.method === "POST") {
      const force = url.searchParams.get("force") === "1"
      const reloaded = yield* reloadPluginsEffect(force)

      if (process.send !== undefined) {
        const msg: StartMessage = force
          ? { t: "plugin-reload", force: true }
          : { t: "plugin-reload" }

        process.send(msg)
      }

      return HttpServerResponse.jsonUnsafe({
        worker: Runtime.text("OPENBELT_PROCESS", "0"),
        ...reloaded,
      })
    }

    return json(
      {
        error: `no ${request.method} ${path}: /_ops/logs, /_ops/trace, /_ops/metrics, /_ops/turns, POST /_ops/turns/release, /_ops/inflight, /_ops/actors, POST /_ops/actors/sleep, /_ops/journal, POST /_ops/journal/capture, /_ops/journal/bundles/<id>.obb, POST /_ops/catalog/refresh, /_ops/plugins, POST /_ops/plugins/reload`,
        code: "missing",
        trace,
      },
      404,
    )
  })

  return {
    mcp,
    observe,
    ...opsAdmin,
    ...opsIntegrations,
  }
}
