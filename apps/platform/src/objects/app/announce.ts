import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import {
  type ActiveEventSub,
  buildWebhookHeaders,
  DELIVERY_TIMEOUT_MS,
  pinnedWebhookPost,
  wants,
} from "../../lib/mcp-events.ts"
import {
  type Change,
  type DatasetName,
  type Doc,
  envDataset,
  type Json,
  type RunAuthority,
  type WorkspaceId,
} from "@openbelt/model"
import { matchKey, UNREADABLE } from "@openbelt/model/rules"
import type { AppBase, AppLive } from "./context.ts"
import { publicReads, type Reader, toPage, workspaceStub } from "./shared.ts"
import type { StoredConfig } from "./versions.ts"

type AnnouncerDeps = {
  readonly configOf: (
    env: string | undefined,
  ) => Effect.Effect<StoredConfig, never, Runtime.HoldingTurn>
  readonly mayRead: (
    env: string | undefined,
    reader: Reader,
    doc: Doc,
  ) => Effect.Effect<boolean, never, Runtime.HoldingTurn>
  readonly watched: () => AppLive
}

type PendingEventDelivery = {
  readonly sub: ActiveEventSub
  readonly webhookId: string
  readonly payload: string
}

type Announcer = {
  readonly setEventSubs: (subs: ReadonlyArray<ActiveEventSub>) => Effect.Effect<void>
  readonly broadcast: (
    dataset: DatasetName,
    message: Readonly<Record<string, Json>>,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly announce: (
    env: string | undefined,
    change: Change,
    origin: RunAuthority,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly announceMany: (
    env: string | undefined,
    changes: ReadonlyArray<Change>,
    origin: RunAuthority,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
}

export const openAnnouncer: (base: AppBase, deps: AnnouncerDeps) => Effect.Effect<Announcer> =
  Effect.fnUntraced(function* (base: AppBase, deps: AnnouncerDeps) {
    const { kv, config, workspaceId, masked, listeners, wakeWaiters } = base
    const { secretsKey, reach } = config
    const { configOf, mayRead, watched } = deps

    const eventSealer = yield* Runtime.sealing(secretsKey)

    let activeEventSubs: ReadonlyArray<ActiveEventSub> =
      kv.get<ReadonlyArray<ActiveEventSub>>("events:subs") ?? []

    const setEventSubs = (subs: ReadonlyArray<ActiveEventSub>) =>
      Effect.sync(() => {
        activeEventSubs = subs

        if (subs.length === 0) kv.delete("events:subs")
        else kv.put("events:subs", subs)
      })

    const deliverEventBatch = (
      wsId: WorkspaceId,
      batch: ReadonlyArray<PendingEventDelivery>,
    ): Effect.Effect<void> =>
      Effect.forEach(
        batch,
        Effect.fnUntraced(function* (item: PendingEventDelivery) {
          const secret = yield* eventSealer.open(item.sub.sealedSecret, item.sub.id)

          if (secret === undefined) return

          const headers = buildWebhookHeaders({
            secret,
            subscriptionId: item.sub.id,
            webhookId: item.webhookId,
            timestampSec: Math.floor(Date.now() / 1000),
            rawBody: item.payload,
          })

          if (headers === undefined) return

          const outcome = yield* pinnedWebhookPost({
            url: item.sub.url,
            reach,
            headers,
            body: item.payload,
            timeoutMs: DELIVERY_TIMEOUT_MS,
            readBody: false,
          })

          const report = Match.value(outcome).pipe(
            Match.discriminatorsExhaustive("kind")({
              ok: (o) =>
                item.sub.consecutiveFailures > 0
                  ? { outcome: "ok" as const, detail: `HTTP ${o.status}` }
                  : undefined,
              gone: (o) => ({ outcome: "gone" as const, detail: `HTTP ${o.status}` }),
              retry: (o) => ({ outcome: "retry" as const, detail: o.detail }),
              redirect: (o) => ({
                outcome: "permanent" as const,
                detail: `redirect HTTP ${o.status}`,
              }),
              ssrf: (o) => ({ outcome: "permanent" as const, detail: o.detail }),
              permanent: (o) => ({ outcome: "permanent" as const, detail: o.detail }),
            }),
          )

          if (report !== undefined) {
            yield* workspaceStub(wsId)
              .eventDeliveryResult({
                subId: item.sub.id,
                webhookId: item.webhookId,
                payload: item.payload,
                outcome: report.outcome,
                detail: report.detail,
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    `mcp events: failed to report delivery outcome for ${item.sub.id}`,
                    cause,
                  ),
                ),
              )
          }
        }),
        { concurrency: 16, discard: true },
      )

    const broadcast = Effect.fnUntraced(function* (
      dataset: DatasetName,
      message: Readonly<Record<string, Json>>,
    ) {
      const text = JSON.stringify(message)

      // A socket that closed before its close event arrived stops watching: the others still get it.
      for (const { socket } of yield* listeners(dataset))
        yield* socket.send(text).pipe(Effect.catchDefect(() => watched().closed(socket)))
    })

    const announce = Effect.fnUntraced(function* (
      env: string | undefined,
      change: Change,
      origin: RunAuthority,
    ) {
      const dataset = env === undefined ? "live" : envDataset(env)
      const open = yield* listeners(dataset)
      const hasEventSubs = env === undefined && activeEventSubs.length > 0

      if (open.length > 0 || hasEventSubs) {
        const out = toPage(change)
        const stored = yield* configOf(env)

        const reads =
          stored.kind === "unreadable"
            ? UNREADABLE
            : matchKey(stored.config.rules ?? {}, change.doc.collection)?.value.read

        if (open.length > 0) {
          const text = JSON.stringify({ type: "change", ...out })

          const hidden = JSON.stringify({
            type: "change",
            op: "delete",
            doc: { ...change.doc, data: null },
          })

          for (const { socket, reader } of open) {
            const message =
              reader.audience === "public"
                ? (yield* mayRead(env, reader, change.doc))
                  ? JSON.stringify({ type: "change", ...out, doc: masked(out.doc) })
                  : change.op !== "add" && publicReads(stored, change.doc.collection)
                    ? JSON.stringify({
                        type: "change",
                        op: "delete",
                        doc: { ...masked(change.doc), data: null },
                      })
                    : undefined
                : reads === undefined || (yield* mayRead(env, reader, change.doc))
                  ? text
                  : change.op !== "add"
                    ? hidden
                    : undefined

            // A socket that can't take it (closed before its close event arrived) stops watching:
            // the others still get theirs.
            if (message !== undefined)
              yield* socket.send(message).pipe(Effect.catchDefect(() => watched().closed(socket)))
          }
        }

        if (hasEventSubs) {
          const now = Date.now()
          const matched: Array<PendingEventDelivery> = []

          for (const sub of activeEventSubs) {
            if (sub.collection !== change.doc.collection || sub.expiresAt <= now) continue

            if (
              sub.standing !== "manage" &&
              reads !== undefined &&
              !(yield* mayRead(
                undefined,
                { audience: "workspace", me: sub.personEmail, groups: sub.groups },
                change.doc,
              ))
            )
              continue

            if (!wants(out, sub.args, sub.personEmail)) continue

            const eventId = `evt_${out.doc.id}_${out.doc.seq}`
            const webhookId = `msg_${out.doc.id}_${out.doc.seq}_${sub.id.slice(4, 12)}`

            const payload = JSON.stringify({
              type: "event",
              subscriptionId: sub.id,
              event: {
                eventId,
                name: sub.eventName,
                timestamp: out.doc.updated,
                cursor: String(out.doc.seq),
                data: { op: out.op, doc: out.doc },
              },
            })

            matched.push({ sub, webhookId, payload })
          }

          const ws = workspaceId()

          if (matched.length > 0 && ws !== undefined) {
            yield* Runtime.tell(deliverEventBatch(ws, matched))
          }
        }
      }

      wakeWaiters(dataset, change.doc.collection)
      yield* watched().changed(env, change, origin.kind === "public")
    })

    const announceMany = Effect.fnUntraced(function* (
      env: string | undefined,
      changes: ReadonlyArray<Change>,
      origin: RunAuthority,
    ) {
      if (changes.length === 0) return

      const dataset = env === undefined ? "live" : envDataset(env)
      const open = yield* listeners(dataset)
      const hasEventSubs = env === undefined && activeEventSubs.length > 0

      if (open.length > 0 || hasEventSubs) {
        for (const change of changes) yield* announce(env, change, origin)

        return
      }

      const collections = new Set(changes.map((c) => c.doc.collection))

      for (const collection of collections) wakeWaiters(dataset, collection)

      yield* watched().changedMany(env, changes, origin.kind === "public")
    })

    return { setEventSubs, broadcast, announce, announceMany }
  })
