import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { frameUrl } from "@openbelt/model/hosts"
import { Refused, type WorkspaceId } from "@openbelt/model"
import type { InternalAppCapability } from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import type WorkspaceDO from "../workspace/index.ts"
import { carriedIn, carriedMessage } from "./capabilities.ts"
import { hashOf } from "./runs.ts"
import {
  EmailOpSchema,
  emailProblem,
  noticeProblem,
  NotifyOpSchema,
  prepareEmail,
} from "./shared-email.ts"

type WorkspaceMethods =
  typeof WorkspaceDO extends Effect.Effect<Runtime.Namespace<infer Methods, WorkspaceId>>
    ? Methods
    : never

const workspaceStub = (workspace: WorkspaceId) =>
  Runtime.namespaceOf<WorkspaceMethods, WorkspaceId>("WorkspaceDO").getByName(workspace)

const decodeEmailOp = Schema.decodeUnknownResult(EmailOpSchema)

const decodeNotifyOp = Schema.decodeUnknownResult(NotifyOpSchema)

const decodeEmailReplay = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      sent: Schema.Boolean,
      logged: Schema.optionalKey(Schema.Boolean),
      messageId: Schema.NullOr(Schema.String),
      delivered: Schema.Array(Schema.String),
      queued: Schema.Array(Schema.String),
      bounced: Schema.Array(Schema.String),
      error: Schema.optionalKey(Schema.String),
    }),
  ),
)

const EMAIL_HARNESS_EXPR = `{
      send: (message = {}) => {
        if (message === null || typeof message !== "object")
          return Promise.reject(new _Error("ctx.email.send expects an object: { to, subject, text, html?, replyTo?, inReplyTo?, references?, idempotencyKey? }"))
        const to = message.to === undefined || message.to === null ? [] : (Array.isArray(message.to) ? message.to : [message.to]).map(String)
        const references = message.references === undefined ? undefined : (Array.isArray(message.references) ? message.references : [message.references]).map(String)
        return call({
          op: "email",
          to,
          subject: message.subject === undefined || message.subject === null ? "" : String(message.subject),
          ...(message.text !== undefined ? { text: String(message.text) } : {}),
          ...(message.html !== undefined ? { html: String(message.html) } : {}),
          ...(message.replyTo !== undefined ? { replyTo: String(message.replyTo) } : {}),
          ...(message.inReplyTo !== undefined ? { inReplyTo: String(message.inReplyTo) } : {}),
          ...(references !== undefined ? { references } : {}),
          ...(message.idempotencyKey !== undefined ? { idempotencyKey: String(message.idempotencyKey) } : {}),
        })
      },
    }`

const NOTIFY_HARNESS_EXPR = `(to, notice = {}) =>
      call({ op: "notify", to: (Array.isArray(to) ? to : [to]).map(String), title: String(notice.title ?? ""), body: String(notice.body ?? ""), path: String(notice.path ?? "/") })`

const EMAIL_CAPABILITY: InternalAppCapability = {
  id: "core-email",
  name: "email",
  opNames: ["email"],
  harnessExpr: EMAIL_HARNESS_EXPR,
  budget: "requests",
  queryRefusal: "send an email (ctx.email.send)",
  aiDbOnlyRefusal: "send an email (ctx.email.send)",
  readonlyRefusal: () => "send an email (ctx.email.send)",
  handle: Effect.fnUntraced(function* (rawOp, ctx) {
    const decoded = decodeEmailOp(rawOp)

    if (Result.isFailure(decoded)) {
      return yield* new Refused({
        message: `email(…) got an argument it can't use (${decoded.failure.message.replace(/\s*\n\s*/g, " ")}): check the value passed there isn't undefined (a missing input key, a typo) or of another type`,
      })
    }

    const op = decoded.success
    const problem = emailProblem(op)

    if (problem !== undefined) return yield* new Refused({ message: `email.send: ${problem}` })

    const carried = carriedIn(
      ctx.values,
      [op.subject, op.text ?? "", op.html ?? "", op.replyTo ?? ""],
      () => true,
    )

    if (carried !== undefined) {
      yield* ctx.log(
        "warn",
        ctx.trace,
        `function ${ctx.fn}: email.send refused (${carried.kind === "unchecked" ? "too slow to check for secrets" : `holds secret ${carried.name}'s value`})`,
      )

      return yield* new Refused({
        message: `ctx.email.send: ${carriedMessage(ctx.appName, carried, "an outbound email")}`,
      })
    }

    const prepared = prepareEmail(op)
    const workspace = ctx.workspaceId

    if (workspace === undefined)
      return yield* new Refused({ message: "email.send: this app isn't in a workspace" })

    const toList = prepared.to.join(", ")

    if (ctx.env !== undefined && !ctx.sendsForReal) {
      yield* ctx.log(
        "info",
        ctx.trace,
        `function ${ctx.fn}: email.send ${toList} not sent: preview ${ctx.env} doesn't send for real (preview_side_effects)`,
      )

      return {
        sent: false,
        preview: ctx.env,
        previewed: true,
        messageId: null,
        delivered: [],
        queued: [],
        bounced: [],
      }
    }

    const idempotencyScope =
      prepared.idempotencyKey === undefined
        ? undefined
        : `email@${ctx.env === undefined ? "live" : `env:${ctx.env}`}#send`

    const idempotencyHash =
      prepared.idempotencyKey === undefined
        ? undefined
        : yield* hashOf(
            JSON.stringify({
              to: prepared.to,
              subject: prepared.subject,
              text: prepared.text,
              html: prepared.html ?? null,
              replyTo: prepared.replyTo ?? null,
              headers: prepared.headers,
            }),
          )

    if (
      prepared.idempotencyKey !== undefined &&
      idempotencyScope !== undefined &&
      idempotencyHash !== undefined
    ) {
      const prior = yield* ctx.runs.keyed(idempotencyScope, prepared.idempotencyKey)

      if (prior !== undefined) {
        if (prior.input_hash !== idempotencyHash)
          return yield* new Refused({
            message: `email.send: idempotencyKey "${prepared.idempotencyKey}" was already used for a different email: use a new key for a new email`,
          })

        const cached = decodeEmailReplay(prior.result)

        if (Option.isSome(cached)) {
          yield* ctx.log(
            "info",
            ctx.trace,
            `function ${ctx.fn}: email.send ${toList} replayed (idempotencyKey ${prepared.idempotencyKey})`,
          )

          return { ...cached.value, replayed: true }
        }
      }
    }

    // Record the external effect BEFORE sending so an OCC commit conflict or RPC timeout never retries and double-sends.
    ctx.effects.push(`email.send ${toList}`)

    const workspaceLabel = URL.parse(ctx.origin)?.hostname.split(".")[0] ?? ""

    const sent = yield* workspaceStub(workspace)
      .sendEmail(ctx.appName, workspaceLabel, {
        to: prepared.to,
        subject: prepared.subject,
        text: prepared.text,
        html: prepared.html,
        replyTo: prepared.replyTo,
        headers: prepared.headers,
      })
      .pipe(
        Effect.catchTag("Refused", (e) =>
          Effect.fail(new Refused({ message: `email.send: ${e.message}` })),
        ),
      )

    const baseResult = {
      sent: sent.sent,
      messageId: sent.messageId,
      delivered: [...sent.delivered],
      queued: [...sent.queued],
      bounced: [...sent.bounced],
    }

    const withLogged = sent.logged ? { ...baseResult, logged: true } : baseResult
    const result = sent.error === undefined ? withLogged : { ...withLogged, error: sent.error }

    if (
      prepared.idempotencyKey !== undefined &&
      idempotencyScope !== undefined &&
      idempotencyHash !== undefined &&
      sent.sent
    ) {
      yield* ctx.runs.remember(
        idempotencyScope,
        prepared.idempotencyKey,
        ctx.trace,
        idempotencyHash,
        JSON.stringify(result),
      )
    }

    yield* ctx.log(
      sent.sent ? "info" : "warn",
      ctx.trace,
      `function ${ctx.fn}: email.send ${toList}: ${
        sent.sent
          ? sent.logged
            ? "logged (no mail token)"
            : `sent (${sent.delivered.length} delivered, ${sent.queued.length} queued)`
          : `failed (${sent.error ?? "unknown error"})`
      }`,
    )

    return result
  }),
}

const NOTIFY_CAPABILITY: InternalAppCapability = {
  id: "core-notify",
  name: "notify",
  opNames: ["notify"],
  harnessExpr: NOTIFY_HARNESS_EXPR,
  budget: "requests",
  queryRefusal: "send a notification (ctx.notify)",
  aiDbOnlyRefusal: "send a notification (ctx.notify)",
  readonlyRefusal: () => "send a notification (ctx.notify)",
  handle: Effect.fnUntraced(function* (rawOp, ctx) {
    const decoded = decodeNotifyOp(rawOp)

    if (Result.isFailure(decoded)) {
      return yield* new Refused({
        message: `notify(…) got an argument it can't use (${decoded.failure.message.replace(/\s*\n\s*/g, " ")}): check the value passed there isn't undefined (a missing input key, a typo) or of another type`,
      })
    }

    const op = decoded.success
    const problem = noticeProblem(op)

    if (problem !== undefined) return yield* new Refused({ message: `notify: ${problem}` })

    const workspace = ctx.workspaceId

    if (workspace === undefined)
      return yield* new Refused({ message: "notify: this app isn't in a workspace" })

    const to = op.to.join(", ")

    if (ctx.env !== undefined && !ctx.sendsForReal) {
      yield* ctx.log(
        "info",
        ctx.trace,
        `function ${ctx.fn}: notify ${to} not sent: preview ${ctx.env} doesn't send for real (preview_side_effects)`,
      )

      return { devices: 0, reached: [], notOptedIn: [], preview: ctx.env }
    }

    const sent = yield* workspaceStub(workspace).notify(
      ctx.appName,
      op.to,
      {
        title: op.title,
        body: op.body,
        navigate: `${frameUrl(ctx.origin, ctx.appName)}${op.path}`,
      },
      ctx.origin.startsWith("https://") ? ctx.origin : "https://openbelt.com",
    )

    ctx.effects.push(`notify ${to}`)

    yield* ctx.log(
      sent.failed === 0 ? "info" : "warn",
      ctx.trace,
      `function ${ctx.fn}: notify ${to}: ${sent.devices} ${sent.devices === 1 ? "device" : "devices"}${sent.failed === 0 ? "" : `, ${sent.failed} failed (${sent.why.join("; ")})`}${sent.notOptedIn.length === 0 ? "" : `; not allowed yet by ${sent.notOptedIn.join(", ")} (${ctx.appName}'s page asks them)`}`,
    )

    return { devices: sent.devices, reached: sent.reached, notOptedIn: sent.notOptedIn }
  }),
}

const CORE_APP_CAPABILITIES: ReadonlyArray<InternalAppCapability> = [
  EMAIL_CAPABILITY,
  NOTIFY_CAPABILITY,
]

const CORE_APP_CAPABILITIES_BY_OP: ReadonlyMap<string, InternalAppCapability> = new Map(
  CORE_APP_CAPABILITIES.flatMap((cap) => cap.opNames.map((op) => [op, cap] as const)),
)

export const allInternalAppCapabilities = (): ReadonlyArray<InternalAppCapability> => [
  ...CORE_APP_CAPABILITIES,
  ...platformPlugins.internalAppCapabilities(),
]

export const findInternalAppCapabilityByOp = (opName: string): InternalAppCapability | undefined =>
  platformPlugins.getInternalAppCapabilityByOp(opName) ?? CORE_APP_CAPABILITIES_BY_OP.get(opName)
