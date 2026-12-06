import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { type Json, Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { bearerChallenge } from "./signins/oauth-wire.ts"
import { redact } from "./upstream-egress.ts"
import { failed, open, send } from "./upstream-http.ts"
import {
  type Attempt,
  CALL_MS,
  capped,
  decodeCreateTask,
  decodeReadResource,
  decodeSkillsPage,
  decodeTaskReply,
  decodeToolResult,
  decodeToolsPage,
  OPEN_MS,
  type Session,
  TASK_POLL_DEFAULT_MS,
  TASK_POLL_MAX_MS,
  TASK_POLL_MIN_MS,
  tokenOf,
  type Upstream,
  type UpstreamCallHooks,
  type UpstreamResourceContent,
  type UpstreamSkillEntry,
  type UpstreamTask,
  type UpstreamTool,
} from "./upstream-wire.ts"

export {
  correlation,
  lookedUp,
  pinned,
  REACH,
  type Reach,
  redact,
  type ResolvedPublic,
  resolvePublic,
  resolvesPrivate,
  urlProblem,
} from "./upstream-egress.ts"

export {
  textOf,
  type ToolResult,
  type Upstream,
  type UpstreamCallHooks,
  type UpstreamCredential,
  type UpstreamSkillEntry,
  type UpstreamTool,
} from "./upstream-wire.ts"

export const upstreamClient = () => {
  const sessions = new Map<string, Deferred.Deferred<Session | undefined, Refused>>()

  const sessionOf = Effect.fnUntraced(function* (upstream: Attempt) {
    const known = sessions.get(upstream.key)

    // Waiting on another call's opening gives up the turn: that call's own steps need it.
    if (known !== undefined) return yield* Runtime.idle(Deferred.await(known))

    const deferred = Deferred.makeUnsafe<Session | undefined, Refused>()

    sessions.set(upstream.key, deferred)

    yield* Deferred.into(open(upstream), deferred)

    const opened = yield* Effect.result(Deferred.await(deferred))

    if (Result.isFailure(opened) || opened.success === undefined) {
      if (sessions.get(upstream.key) === deferred) sessions.delete(upstream.key)
    }

    if (Result.isFailure(opened)) return yield* opened.failure

    return opened.success
  })

  const drop = Effect.fnUntraced(function* (upstream: Upstream, session: Session) {
    const known = sessions.get(upstream.key)

    if (known === undefined) return

    const current = yield* Runtime.idle(Deferred.await(known)).pipe(Effect.option)

    if (Option.isNone(current) || current.value?.id === session.id) sessions.delete(upstream.key)
  })

  const request = Effect.fnUntraced(function* (
    first: Upstream,
    method: string,
    params: Json,
    timeoutMs: number,
    routingName?: string,
  ) {
    let upstream: Attempt = { ...first, renewed: false }

    const renewable = () => upstream.credential.kind === "signed_in" && !upstream.renewed

    const renew = Effect.fnUntraced(function* () {
      const { credential } = upstream

      if (credential.kind !== "signed_in") return

      yield* Effect.logInfo(`${upstream.connection}: it answered 401, so the sign-in is refreshed`)
      upstream = {
        ...upstream,
        credential: { ...credential, token: yield* credential.renew },
        renewed: true,
      }
    })

    let opened = yield* sessionOf(upstream)

    if (opened === undefined && renewable()) {
      yield* renew()
      opened = yield* sessionOf(upstream)
    }

    if (opened === undefined) return yield* Effect.die("a session opens or fails")

    let session = opened
    let sent = yield* send(upstream, session, method, params, timeoutMs, routingName)

    const again = Effect.fnUntraced(function* () {
      yield* drop(upstream, session)

      const next = yield* sessionOf(upstream)

      if (next === undefined) return yield* failed(upstream, "initialize", { ...sent, status: 401 })

      session = next
      sent = yield* send(upstream, session, method, params, timeoutMs, routingName)

      return sent
    })

    if (sent.status === 404 && session.id !== undefined) {
      yield* Effect.logInfo(`${upstream.connection}: its session expired, so another was opened`)
      yield* again()
    }

    if (sent.status === 401 && renewable()) {
      yield* renew()
      yield* again()
    }

    if (sent.reply?.result === undefined) {
      const { credential } = upstream

      if (sent.status === 401 || sent.status === 403) yield* drop(upstream, session)

      if (sent.status === 401 && credential.kind === "signed_in" && upstream.renewed)
        yield* credential.turnedDown

      // Asked for OAuth on a call with no sign-in to renew (Google's tools/call).
      if (
        sent.status === 401 &&
        credential.kind === "unsigned" &&
        bearerChallenge(sent.challenge).metadata !== undefined
      )
        return yield* credential.challenged(sent.challenge ?? "")

      return yield* failed(upstream, method, sent)
    }

    return redact(redact(JSON.stringify(sent.reply.result), tokenOf(first)), tokenOf(upstream))
  })

  return {
    forget: (match: (key: string) => boolean) => {
      for (const key of sessions.keys()) if (match(key)) sessions.delete(key)
    },

    listTools: Effect.fnUntraced(function* (upstream: Upstream) {
      const tools: Array<UpstreamTool> = []
      let cursor: string | undefined

      for (let page = 0; page < 20; page++) {
        const result = yield* request(
          upstream,
          "tools/list",
          cursor === undefined ? {} : { cursor },
          OPEN_MS,
        )

        const decoded = Option.getOrUndefined(decodeToolsPage(result))

        if (decoded === undefined) {
          return yield* new Refused({
            message: `${upstream.connection}'s tools/list reply isn't a list of tools`,
          })
        }

        for (const tool of decoded.tools) {
          tools.push({
            name: tool.name,
            description: tool.description ?? "",
            inputSchema: tool.inputSchema ?? { type: "object" },
            annotations: tool.annotations ?? {},
            readOnly: tool.annotations?.["readOnlyHint"] === true,
          })
        }

        cursor = decoded.nextCursor ?? undefined

        if (cursor === undefined) break
      }

      return tools
    }),

    callTool: Effect.fnUntraced(function* (
      upstream: Upstream,
      tool: string,
      args: Json,
      hooks?: UpstreamCallHooks,
    ) {
      const result = yield* request(
        upstream,
        "tools/call",
        { name: tool, arguments: args },
        CALL_MS,
        tool,
      )

      const created = Option.getOrUndefined(decodeCreateTask(result))

      if (created !== undefined) {
        if (hooks?.onTaskStarted !== undefined) {
          yield* hooks.onTaskStarted(
            created.statusMessage ?? `Running ${upstream.connection}.${tool}...`,
          )
        }

        const started = Date.now()

        const deadline =
          created.ttlMs !== undefined && created.ttlMs !== null && created.ttlMs > 0
            ? started + Math.min(created.ttlMs, CALL_MS)
            : started + CALL_MS

        let current: UpstreamTask = created

        while (current.status === "working") {
          if (hooks?.isCancelled?.() === true) {
            yield* request(
              upstream,
              "tasks/cancel",
              { taskId: current.taskId },
              OPEN_MS,
              current.taskId,
            ).pipe(Effect.ignore)

            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} was cancelled`,
            })
          }

          const remaining = deadline - Date.now()

          if (remaining <= 0) {
            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} didn't finish within ${Math.round((deadline - started) / 1000)}s: try again later`,
            })
          }

          const rawPoll = current.pollIntervalMs ?? TASK_POLL_DEFAULT_MS

          const waitMs = Math.min(
            remaining,
            Math.max(TASK_POLL_MIN_MS, Math.min(TASK_POLL_MAX_MS, rawPoll)),
          )

          // Release the object's turn between polls so other connection calls and cancellation run freely.
          if (hooks?.cancelSignal !== undefined) {
            yield* Runtime.holdingTimeout(Duration.millis(waitMs))(
              Runtime.idle(Deferred.await(hooks.cancelSignal)),
            )
          } else {
            yield* Runtime.idle(Effect.sleep(Duration.millis(waitMs)))
          }

          if (hooks?.isCancelled?.() === true) {
            yield* request(
              upstream,
              "tasks/cancel",
              { taskId: current.taskId },
              OPEN_MS,
              current.taskId,
            ).pipe(Effect.ignore)

            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} was cancelled`,
            })
          }

          const polled = yield* request(
            upstream,
            "tasks/get",
            { taskId: current.taskId },
            OPEN_MS,
            current.taskId,
          )

          const next = Option.getOrUndefined(decodeTaskReply(polled))

          if (next === undefined) {
            return yield* new Refused({
              message: `${upstream.connection}'s tasks/get reply for ${tool} wasn't a valid task`,
            })
          }

          current = next

          if (
            current.status === "working" &&
            current.statusMessage !== undefined &&
            hooks?.onProgress !== undefined
          )
            yield* hooks.onProgress(current.statusMessage)
        }

        if (current.status === "completed") {
          if (current.result === undefined) {
            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} completed without a tool result`,
            })
          }

          return capped(current.result)
        }

        if (current.status === "failed") {
          const detail =
            current.error !== undefined
              ? `error ${current.error.code}: ${current.error.message}`
              : (current.statusMessage ?? "the task failed")

          return yield* new Refused({
            message: `${upstream.connection}'s task for ${tool} failed (${redact(detail, tokenOf(upstream)).slice(0, 500)})`,
          })
        }

        if (current.status === "cancelled") {
          return yield* new Refused({
            message: `${upstream.connection}'s task for ${tool} was cancelled${current.statusMessage === undefined ? "" : `: ${redact(current.statusMessage, tokenOf(upstream)).slice(0, 300)}`}`,
          })
        }

        return yield* new Refused({
          message: `${upstream.connection}'s task for ${tool} paused for interactive input (input_required), which OpenBelt doesn't forward to upstream connections yet`,
        })
      }

      const decoded = Option.getOrUndefined(decodeToolResult(result))

      if (decoded === undefined) {
        return yield* new Refused({
          message: `${upstream.connection}'s reply to ${tool} isn't a tool result`,
        })
      }

      return capped(decoded)
    }),

    listSkills: Effect.fnUntraced(function* (upstream: Upstream) {
      const opened = yield* sessionOf({ ...upstream, renewed: false }).pipe(
        Effect.orElseSucceed(() => undefined),
      )

      const empty: ReadonlyArray<UpstreamSkillEntry> = []

      if (opened !== undefined && !opened.hasSkills) return empty

      const skills: Array<UpstreamSkillEntry> = []
      let cursor: string | undefined

      for (let page = 0; page < 10; page++) {
        const result = yield* request(
          upstream,
          "skills/list",
          cursor === undefined ? {} : { cursor },
          OPEN_MS,
        ).pipe(Effect.orElseSucceed(() => undefined))

        if (result === undefined) break

        const decoded = Option.getOrUndefined(decodeSkillsPage(result))

        if (decoded === undefined) break

        skills.push(...decoded.skills)
        cursor = decoded.nextCursor ?? undefined

        if (cursor === undefined || skills.length >= 50) break
      }

      return skills.slice(0, 50)
    }),

    readSkillResource: Effect.fnUntraced(function* (upstream: Upstream, uri: string) {
      const result = yield* request(upstream, "resources/read", { uri }, OPEN_MS).pipe(
        Effect.orElseSucceed(() => undefined),
      )

      if (result === undefined) return undefined

      const first = Option.getOrUndefined(decodeReadResource(result))?.contents[0]

      if (first === undefined) return undefined

      const mimeType = first.mimeType ?? "text/markdown"

      if (first.text !== undefined) {
        const content: UpstreamResourceContent = { mimeType, text: first.text }

        return content
      }

      if (first.blob !== undefined) {
        const content: UpstreamResourceContent = { mimeType, blob: first.blob }

        return content
      }

      return undefined
    }),
  }
}
