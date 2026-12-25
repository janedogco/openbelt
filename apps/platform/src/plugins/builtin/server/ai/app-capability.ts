import {
  aiEnabledOf,
  aiWebSearchOf,
  contractOf,
  type Json,
  Missing,
  Refused,
} from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { AiRuntimeConfig } from "../../../../lib/ai-shared.ts"
import { FILE_READ_BYTES, sizeOf } from "../../../../lib/files.ts"
import type { Reach } from "../../../../lib/upstream-egress.ts"
import { aiCallableTools } from "../../../../objects/app/shared.ts"
import type { AiAppCapabilityHost, ResolvedAiAuth } from "../../../contracts/ai.ts"
import type {
  InternalAppCapability,
  InternalAppCapabilityContext,
} from "../../../contracts/app-capability.ts"
import {
  AiFunctionBodySchema,
  aiStatusOf,
  type ResolvedAttachment,
  resolveInlineAttachment,
} from "./schemas.ts"
import { runAiBuffered } from "./steps.ts"
import { aiWorkspaces } from "./workspace-module.ts"

type AiAppCapabilityContext = InternalAppCapabilityContext & Partial<AiAppCapabilityHost>

const AI_HARNESS_EXPR = `{
      run: (req = {}) => call({ op: "ai", request: req }),
      status: () => call({ op: "aiStatus" }),
    }`

export const createAiAppCapabilities = (
  aiConfig: AiRuntimeConfig,
  reach: Reach,
): ReadonlyArray<InternalAppCapability> => {
  const aiStatusCapability: InternalAppCapability = {
    id: "ai-status",
    name: "aiStatus",
    opNames: ["aiStatus"],
    budget: "none",
    allowInQuery: false,
    allowInAiDbOnly: false,
    queryRefusal: "check AI status (ctx.ai.status)",
    aiDbOnlyRefusal: "check AI status (ctx.ai.status)",
    isReadonly: () => Effect.succeed(true),
    handle: Effect.fnUntraced(function* (_rawOp, rawCtx) {
      const ctx: AiAppCapabilityContext = rawCtx
      const appConfig = ctx.appConfig

      if (appConfig === undefined) {
        return aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: `ctx.ai.status: AppDO capability host is not configured for "${ctx.appName}"`,
          fix: "Check server configuration",
        })
      }

      const workspace = ctx.workspaceId
      const enabled = aiEnabledOf(appConfig)
      const webSearchAllowed = aiWebSearchOf(appConfig)

      if (!enabled) {
        return aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: `"${ctx.appName}" does not have AI enabled`,
          fix: 'Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy',
        })
      }

      if (workspace === undefined) {
        return aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: `${ctx.appName} has no workspace configured yet; deploy it again`,
          fix: "Deploy this app again",
        })
      }

      if (ctx.authority.kind === "owner_schedule") {
        if (ctx.env !== undefined) {
          return aiStatusOf(aiConfig, null, false, undefined, {
            code: "not_allowed",
            message: "Owner-authorized schedules cannot use AI in preview environments",
            fix: "Run on the live version",
          })
        }

        return aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: "Use ctx.ai.run inside an approved owner-authorized schedule",
          fix: "Enable ai in openbelt.json schedules and approve in your browser",
        })
      }

      if ((ctx.authority.kind !== "person" || !ctx.authority.present) && aiConfig.stub !== "on") {
        return aiStatusOf(aiConfig, null, false, undefined, {
          code: "not_allowed",
          message: `AI calls via "${ctx.via}" cannot use a viewer's AI credentials`,
          fix: "Call this function from the app's own page or an agent",
        })
      }

      const viewerEmail = ctx.caller?.testFor ?? ctx.caller?.email ?? null

      const resolved = yield* aiWorkspaces
        .getByName(workspace)
        .aiResolveFunction(ctx.appName, viewerEmail, ctx.origin)

      return aiStatusOf(aiConfig, resolved.auth, webSearchAllowed, resolved.connectUrl ?? undefined)
    }),
  }

  const aiCapability: InternalAppCapability = {
    id: "ai",
    name: "ai",
    opNames: ["ai"],
    harnessExpr: AI_HARNESS_EXPR,
    budget: "requests",
    allowInQuery: false,
    allowInAiDbOnly: false,
    queryRefusal: "call AI (ctx.ai.run)",
    aiDbOnlyRefusal: "call AI (ctx.ai.run)",
    // Allow handle to enforce the exact !enabled -> readonly (with OPENBELT_AI_STUB=on bypass + markBlocked) sequence.
    isReadonly: () => Effect.succeed(true),
    handle: Effect.fnUntraced(function* (rawOp, rawCtx) {
      const ctx: AiAppCapabilityContext = rawCtx
      const { appConfig, sql, callNestedFunction } = ctx

      if (appConfig === undefined || sql === undefined || callNestedFunction === undefined) {
        return yield* new Refused({
          message: `ctx.ai.run: AppDO capability host is not configured for "${ctx.appName}"`,
        })
      }

      const workspace = ctx.workspaceId
      const enabled = aiEnabledOf(appConfig)
      const webSearchAllowed = aiWebSearchOf(appConfig)

      if (!enabled) {
        return yield* new Refused({
          message: `ctx.ai.run: "${ctx.appName}" does not have AI enabled. Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy`,
        })
      }

      if (ctx.readonly && aiConfig.stub !== "on") {
        ctx.markBlocked()

        return yield* new Refused({
          message: `"${ctx.fn}" runs read-only here (check_app or execute with readonly: true), so it may not call ctx.ai.run. Test it in a preview environment, or with OPENBELT_AI_STUB=on`,
        })
      }

      if (ctx.authority.kind === "public" && aiConfig.stub !== "on") {
        return yield* new Refused({
          message: `ctx.ai.run: public visitors cannot invoke AI on "${ctx.appName}"`,
        })
      }

      if (ctx.env !== undefined && !ctx.sendsForReal && aiConfig.stub !== "on") {
        return yield* new Refused({
          message: `ctx.ai.run: preview environment "${ctx.env}" does not send real AI calls without preview_side_effects (or OPENBELT_AI_STUB=on)`,
        })
      }

      if (workspace === undefined) {
        return yield* new Refused({
          message: `${ctx.appName} was deployed before AI was available: deploy it again`,
        })
      }

      const aiDecoded = Schema.decodeUnknownOption(AiFunctionBodySchema)(rawOp["request"])

      if (Option.isNone(aiDecoded)) {
        return yield* new Refused({
          message:
            "ctx.ai.run expects { prompt?, messages?, files?, system?, schema?, functions?, toolChoice?, maxSteps?, webSearch?, tier?, model? }",
        })
      }

      const req = aiDecoded.value
      const isOwnerSched = ctx.authority.kind === "owner_schedule"

      if (isOwnerSched && req.webSearch === true) {
        return yield* new Refused({
          message: `ctx.ai.run: webSearch is not allowed inside owner-authorized schedules`,
        })
      }

      if (req.webSearch === true && !webSearchAllowed) {
        return yield* new Refused({
          message: `ctx.ai.run: webSearch is disabled for "${ctx.appName}". Set "ai": { "webSearch": true } in openbelt.json and deploy`,
        })
      }

      let resolvedAuth: ResolvedAiAuth
      let resolvedConnectUrl: string | undefined
      let consentedAiFunctions: ReadonlySet<string> | undefined

      if (isOwnerSched) {
        if (ctx.env !== undefined) {
          return yield* new Refused({
            message: `ctx.ai.run: owner-authorized schedules cannot run AI in preview environments`,
          })
        }

        const ownerResolved = yield* aiWorkspaces.getByName(workspace).aiResolveOwnerSchedule({
          appName: ctx.appName,
          scheduleFn: ctx.authority.scheduleFn,
          ownerPersonId: ctx.authority.ownerPersonId,
          codeDigest: ctx.authority.codeDigest,
          epoch: ctx.authority.epoch,
          workspaceOrigin: ctx.origin,
        })

        if (!ownerResolved.ok) {
          if (ownerResolved.code === "needs_token") {
            return yield* new Refused({
              code: "needs_token",
              message: ownerResolved.message,
              connect: { url: ownerResolved.connectUrl, why: "not_connected", tool: "ai" },
            })
          }

          return yield* new Refused({
            message: `ctx.ai.run: ${ownerResolved.message}`,
          })
        }

        resolvedAuth = ownerResolved.auth
        resolvedConnectUrl = ownerResolved.connectUrl
        consentedAiFunctions = new Set(ownerResolved.aiFunctions)
      } else {
        if ((ctx.authority.kind !== "person" || !ctx.authority.present) && aiConfig.stub !== "on") {
          return yield* new Refused({
            message: `ctx.ai.run: "${ctx.appName}" cannot use a viewer's AI credentials when called via "${ctx.via}"`,
          })
        }

        const viewerEmail = ctx.caller?.testFor ?? ctx.caller?.email ?? null

        const resolved = yield* aiWorkspaces
          .getByName(workspace)
          .aiResolveFunction(ctx.appName, viewerEmail, ctx.origin)

        if (resolved.auth === null) {
          return yield* new Refused({
            code: "needs_token",
            message:
              "Connect an AI provider (or configure OPENBELT_AI_API_KEY) to use AI in this app",
            connect: { url: resolved.connectUrl, why: "not_connected", tool: "ai" },
          })
        }

        resolvedAuth = resolved.auth
        resolvedConnectUrl = resolved.connectUrl ?? undefined
      }

      const callable = isOwnerSched
        ? [...(consentedAiFunctions ?? [])].flatMap((fnName) => {
            const c = contractOf(appConfig, fnName)

            if (
              c === undefined ||
              c.http !== undefined ||
              Object.hasOwn(appConfig.webhooks ?? {}, fnName) ||
              Object.hasOwn(appConfig.triggers ?? {}, fnName)
            )
              return []

            return [
              {
                name: fnName,
                description: c.about,
                inputSchema: c.input ?? { type: "object" as const },
                readOnly: c.kind === "query",
              },
            ]
          })
        : aiCallableTools(appConfig, ctx.appName)

      const byName = new Map(callable.map((t) => [t.name, t]))

      const selectedTools = (req.functions ?? []).map((fnName) => {
        const found = byName.get(fnName)

        return { fnName, found }
      })

      const badFn = selectedTools.find((t) => t.found === undefined)

      if (badFn !== undefined) {
        return yield* new Refused({
          message: isOwnerSched
            ? `ctx.ai.run: function "${badFn.fnName}" is not in this owner schedule's approved ai.functions (${callable.map((t) => t.name).join(", ") || "none"})`
            : `ctx.ai.run: function "${badFn.fnName}" is not a callable function of "${ctx.appName}" (available: ${callable.map((t) => t.name).join(", ") || "none"})`,
        })
      }

      const tools = selectedTools.flatMap((t) => (t.found === undefined ? [] : [t.found]))

      const firstUserMessage =
        req.files === undefined
          ? { role: "user" as const, content: req.prompt ?? "" }
          : { role: "user" as const, content: req.prompt ?? "", files: req.files }

      const messages = req.messages !== undefined ? req.messages : [firstUserMessage]

      const attachmentsByMessage = new Map<number, ReadonlyArray<ResolvedAttachment>>()

      const fileCache = new Map<
        string,
        { readonly attachment: ResolvedAttachment; readonly size: number }
      >()

      let totalAttachments = 0
      let totalAttachmentBytes = 0
      const MAX_ATTACHMENTS = 20
      const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

      for (let i = 0; i < messages.length; i += 1) {
        const msg = messages[i]

        if (
          msg === undefined ||
          msg.role !== "user" ||
          msg.files === undefined ||
          msg.files.length === 0
        )
          continue
        const list: Array<ResolvedAttachment> = []

        for (const f of msg.files) {
          totalAttachments += 1

          if (totalAttachments > MAX_ATTACHMENTS) {
            return yield* new Refused({
              message: `ctx.ai.run: at most ${MAX_ATTACHMENTS} file attachments are allowed per request`,
            })
          }

          const kind = resolveInlineAttachment(f)

          if (kind.kind === "too_large") {
            return yield* new Refused({
              message: "ctx.ai.run: inline file exceeds the 10 MB limit",
            })
          }

          if (kind.kind === "inline") {
            totalAttachmentBytes += Math.floor((kind.attachment.dataBase64.length * 3) / 4)

            if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
              return yield* new Refused({
                message: `ctx.ai.run: total file attachments exceed the ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
              })
            }

            list.push(kind.attachment)
            continue
          }

          const cached = fileCache.get(kind.id)

          if (cached !== undefined) {
            totalAttachmentBytes += cached.size

            if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
              return yield* new Refused({
                message: `ctx.ai.run: total file attachments exceed the ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
              })
            }

            list.push(cached.attachment)
            continue
          }

          const [storedFile] = yield* (yield* sql.exec<{
            id: string
            name: string | null
            type: string
            size: number
          }>(
            "SELECT id, name, type, size FROM files WHERE id = ? AND env = ?",
            kind.id,
            ctx.env ?? "",
          )).toArray()

          if (storedFile === undefined) {
            return yield* new Missing({
              message: `ctx.ai.run: there's no file with id "${kind.id.slice(0, 80)}" in ${ctx.appName}`,
            })
          }

          if (storedFile.size > FILE_READ_BYTES) {
            return yield* new Refused({
              message: `ctx.ai.run: file ${storedFile.id} is ${sizeOf(storedFile.size)}, over the ${sizeOf(FILE_READ_BYTES)} limit`,
            })
          }

          totalAttachmentBytes += storedFile.size

          if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
            return yield* new Refused({
              message: `ctx.ai.run: total file attachments exceed the ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
            })
          }

          const key = `${workspace}/${ctx.appId}/${storedFile.id}`

          const bytes = yield* Runtime.away(
            Effect.tryPromise(() => new Response(Runtime.fileStore.read(key)).bytes()),
          ).pipe(
            Effect.mapError(
              (error) =>
                new Refused({
                  message: `ctx.ai.run: failed reading file ${storedFile.id}: ${error.message}`,
                }),
            ),
          )

          const attachment: ResolvedAttachment = {
            mime: storedFile.type,
            dataBase64: bytes.toBase64(),
            name: storedFile.name ?? storedFile.id,
          }

          fileCache.set(kind.id, { attachment, size: storedFile.size })
          list.push(attachment)
        }

        attachmentsByMessage.set(i, list)
      }

      // Record the external effect BEFORE calling the model so a stale-read OCC retry never double-spends (Fable R3-F1).
      ctx.effects.push("ctx.ai.run")

      const allowedToolNames = new Set(tools.map((t) => t.name))

      const runAiTool = Effect.fnUntraced(function* (toolName: string, toolInput: Json) {
        if (!allowedToolNames.has(toolName)) {
          return {
            ok: false,
            value: {
              error: `function "${toolName}" is not in the allowed functions for this ctx.ai.run call`,
            },
          }
        }

        const nested = yield* callNestedFunction({
          fn: toolName,
          input: toolInput,
          via: `ai:${ctx.fn}`,
          label: "ctx.ai.run",
          asNobody: isOwnerSched,
          aiDbOnly: isOwnerSched || ctx.aiDbOnly,
        })

        return nested.ok
          ? { ok: true, value: nested.value }
          : { ok: false, value: { error: nested.error } }
      })

      const aiResult = yield* runAiBuffered({
        cfg: aiConfig,
        reach,
        auth: resolvedAuth,
        body: req,
        tools,
        attachmentsByMessage,
        away: (eff) => Runtime.away(eff),
        runTool: runAiTool,
      })

      if (!aiResult.ok) {
        if (aiResult.code === "needs_token") {
          return yield* new Refused({
            code: "needs_token",
            connect: { url: resolvedConnectUrl ?? "", why: "reconnect", tool: "ai" },
            message: `ctx.ai.run (${aiResult.code}): ${aiResult.message}`,
          })
        }

        return yield* new Refused({
          message: `ctx.ai.run (${aiResult.code}): ${aiResult.message}`,
        })
      }

      if (aiResult.data !== undefined) {
        return {
          text: aiResult.text,
          data: aiResult.data,
          sources: aiResult.sources,
          calls: aiResult.calls,
          messages: aiResult.messages,
          usage: aiResult.usage,
        }
      }

      return {
        text: aiResult.text,
        sources: aiResult.sources,
        calls: aiResult.calls,
        messages: aiResult.messages,
        usage: aiResult.usage,
      }
    }),
  }

  return [aiCapability, aiStatusCapability]
}
