/**
 * McpDO handlers for MCP Events (2026-07-28 webhook profile): `events/list`, `events/subscribe`,
 * and `events/unsubscribe`.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { can, type Caller } from "../../auth/door.ts"
import {
  ARGS_HINT,
  COLLECTION_CHANGED,
  decodeCollectionChangedArgs,
  decodeSubscribeParams,
  decodeUnsubscribeParams,
  decodeWhsec,
  DEFAULT_TTL_MS,
  deterministicSubId,
  EVENT_TYPES,
  eventError,
  eventResult,
  type EventRpc,
  MAX_TTL_MS,
  MIN_TTL_MS,
  runVerificationChallenge,
  validateWebhookUrl,
} from "../../connections/mcp-events.ts"
import { privateApp } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import type { McpContext } from "./context.ts"
import { remote } from "./remote.ts"

export const openMcpEvents = (ctx: McpContext) => {
  const { caller, workspace, unlisted, isWorkspaceAdmin, urlReach } = ctx

  const answerSubscribe = Effect.fn("McpDO.eventsSubscribe")(function* (rpc: EventRpc) {
    const parsed = Option.getOrUndefined(decodeSubscribeParams(rpc.params))

    if (parsed === undefined)
      return eventError(
        rpc.id,
        -32602,
        'InvalidParams: expected { name, arguments, delivery: { mode: "webhook", url, secret }, ttlMs? }',
      )

    if (parsed.name !== COLLECTION_CHANGED)
      return eventError(rpc.id, -32602, `NotFound: unknown event "${parsed.name}"`)

    const args = Option.getOrUndefined(decodeCollectionChangedArgs(parsed.arguments))

    if (args === undefined || args.app.trim() === "" || args.collection.trim() === "")
      return eventError(rpc.id, -32602, `InvalidParams: ${ARGS_HINT}`)

    if (decodeWhsec(parsed.delivery.secret) === undefined)
      return eventError(
        rpc.id,
        -32602,
        "InvalidParams: delivery.secret must be whsec_<base64 of 24-64 bytes>",
      )

    // Validate destination URL before touching any app or network.
    const urlErr = validateWebhookUrl(parsed.delivery.url, urlReach)

    if (urlErr !== undefined) return eventError(rpc.id, -32602, `InvalidDestination: ${urlErr}`)

    // Check app visibility and read permission via door.ts.
    const who = caller()

    if (unlisted(args.app))
      return eventError(rpc.id, -32003, `Forbidden: "${args.app}" is outside this agent's apps`)

    const found = yield* workspace().appStanding(args.app, who.person, who.apps)

    if (found === null)
      return eventError(
        rpc.id,
        -32602,
        `NotFound: there's no app "${args.app}" in ${who.workspaceName}`,
      )

    if (!found.reached)
      return eventError(rpc.id, -32003, `Forbidden: "${args.app}" is outside this agent's apps`)

    const me: Caller = {
      user: who.user,
      standing: found.standing,
      level: who.level,
      agent: who.agent,
      groups: found.groups,
    }

    const verdict = can(me, "read", "live")

    if (!verdict.allow) {
      if (verdict.why === "private")
        return eventError(rpc.id, -32003, `Forbidden: ${privateApp(args.app, who.workspaceName)}`)

      return eventError(
        rpc.id,
        -32003,
        `Forbidden: your sign-in cannot read "${args.app}" to subscribe to its events`,
      )
    }

    const subId = deterministicSubId(who.person, parsed.delivery.url, parsed.name, args)

    // Verification challenge POST runs in Runtime.away so McpDO's turn stays free.
    const verified = yield* Runtime.away(
      runVerificationChallenge({
        url: parsed.delivery.url,
        secret: parsed.delivery.secret,
        subscriptionId: subId,
        reach: urlReach,
      }),
    )

    if (!verified.ok) return eventError(rpc.id, verified.code, verified.message)

    const ttlMs =
      parsed.ttlMs !== undefined && Number.isFinite(parsed.ttlMs) && parsed.ttlMs > 0
        ? Math.max(MIN_TTL_MS, Math.min(parsed.ttlMs, MAX_TTL_MS))
        : DEFAULT_TTL_MS

    const saved = yield* remote(
      workspace().eventSubscribe({
        id: subId,
        personId: who.person,
        personEmail: who.user,
        standing: found.standing === "manage" ? "manage" : "view",
        appId: found.record.id,
        appName: args.app,
        collection: args.collection,
        eventName: parsed.name,
        args,
        url: parsed.delivery.url,
        secret: parsed.delivery.secret,
        ttlMs,
      }),
    ).pipe(
      Effect.map((ok) => ({ ok: true as const, value: ok })),
      Effect.catchTag("Refused", (e) => Effect.succeed({ ok: false as const, message: e.message })),
    )

    if (!saved.ok) return eventError(rpc.id, -32602, saved.message)

    return eventResult(rpc.id, {
      id: saved.value.id,
      refreshBefore: saved.value.refreshBefore,
      expiresAt: saved.value.expiresAt,
    })
  })

  const answerUnsubscribe = Effect.fn("McpDO.eventsUnsubscribe")(function* (rpc: EventRpc) {
    const parsed = Option.getOrUndefined(decodeUnsubscribeParams(rpc.params))

    if (parsed === undefined || parsed.id.trim() === "")
      return eventError(rpc.id, -32602, "InvalidParams: id is required")

    const result = yield* workspace().eventUnsubscribe(
      parsed.id,
      caller().person,
      isWorkspaceAdmin(),
    )

    if (result.kind === "forbidden") return eventError(rpc.id, -32003, result.message)

    return eventResult(rpc.id, { unsubscribed: result.unsubscribed })
  })

  const answerEventRpc = Effect.fnUntraced(function* (rpc: EventRpc) {
    if (rpc.method === "events/list") return eventResult(rpc.id, { events: EVENT_TYPES })

    if (rpc.method === "events/subscribe") return yield* answerSubscribe(rpc)

    return yield* answerUnsubscribe(rpc)
  })

  return { answerEventRpc }
}
