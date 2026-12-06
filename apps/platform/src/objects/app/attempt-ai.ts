import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  AiFunctionBodySchema,
  type ResolvedAiAuth,
  type ResolvedAttachment,
  aiStatusOf,
  resolveInlineAttachment,
  runAiBuffered,
} from "../../ai/index.ts"
import { FILE_READ_BYTES, sizeOf } from "../../lib/files.ts"
import { FUNCTION_LIMITS, type Op } from "./functions.ts"
import {
  aiEnabledOf,
  aiWebSearchOf,
  contractOf,
  type Json,
  Missing,
  Refused,
} from "@openbelt/model"
import type { AppBase } from "./context.ts"
import {
  aiCallableTools,
  MAX_CALL_DEPTH,
  NO_READS,
  type Outcome,
  type RunSpec,
  workspaceStub,
} from "./shared.ts"
import type { AttemptRun } from "./attempt-context.ts"

export const createAttemptAi = (
  base: AppBase,
  execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>,
) => {
  const { state, sql, config, name, workspaceOf } = base
  const { reach, aiConfig } = config

  return (ctx: {
    readonly env: string | undefined
    readonly version: string
    readonly run: AttemptRun
    readonly effects: Array<string>
    readonly markBlocked: () => void
  }) => {
    const { env, version, run, effects, markBlocked } = ctx

    return Effect.fnUntraced(function* (op: Extract<Op, { op: "ai" | "aiStatus" }>) {
      const { workspace, origin } = workspaceOf()
      const enabled = aiEnabledOf(run.config)
      const webSearchAllowed = aiWebSearchOf(run.config)

      if (op.op === "aiStatus") {
        if (!enabled) {
          return aiStatusOf(aiConfig, null, false, undefined, {
            code: "not_allowed",
            message: `"${name()}" does not have AI enabled`,
            fix: 'Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy',
          })
        }

        if (workspace === undefined) {
          return aiStatusOf(aiConfig, null, false, undefined, {
            code: "not_allowed",
            message: `${name()} has no workspace configured yet; deploy it again`,
            fix: "Deploy this app again",
          })
        }

        if (run.authority.kind === "owner_schedule") {
          if (env !== undefined) {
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

        if ((run.authority.kind !== "person" || !run.authority.present) && aiConfig.stub !== "on") {
          return aiStatusOf(aiConfig, null, false, undefined, {
            code: "not_allowed",
            message: `AI calls via "${run.via}" cannot use a viewer's AI credentials`,
            fix: "Call this function from the app's own page or an agent",
          })
        }

        const viewerEmail = run.caller?.testFor ?? run.caller?.email ?? null

        const resolved = yield* workspaceStub(workspace).aiResolveFunction(
          name(),
          viewerEmail,
          origin,
        )

        return aiStatusOf(
          aiConfig,
          resolved.auth,
          webSearchAllowed,
          resolved.connectUrl ?? undefined,
        )
      }

      if (!enabled) {
        return yield* new Refused({
          message: `ctx.ai.run: "${name()}" does not have AI enabled. Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy`,
        })
      }

      if (run.readonly && aiConfig.stub !== "on") {
        markBlocked()

        return yield* new Refused({
          message: `"${run.fn}" runs read-only here (check_app or execute with readonly: true), so it may not call ctx.ai.run. Test it in a preview environment, or with OPENBELT_AI_STUB=on`,
        })
      }

      if (run.authority.kind === "public" && aiConfig.stub !== "on") {
        return yield* new Refused({
          message: `ctx.ai.run: public visitors cannot invoke AI on "${name()}"`,
        })
      }

      if (env !== undefined && !run.sendsForReal && aiConfig.stub !== "on") {
        return yield* new Refused({
          message: `ctx.ai.run: preview environment "${env}" does not send real AI calls without preview_side_effects (or OPENBELT_AI_STUB=on)`,
        })
      }

      if (workspace === undefined) {
        return yield* new Refused({
          message: `${name()} was deployed before AI was available: deploy it again`,
        })
      }

      const aiDecoded = Schema.decodeUnknownOption(AiFunctionBodySchema)(op.request)

      if (Option.isNone(aiDecoded)) {
        return yield* new Refused({
          message:
            "ctx.ai.run expects { prompt?, messages?, files?, system?, schema?, functions?, toolChoice?, maxSteps?, webSearch?, tier?, model? }",
        })
      }

      const req = aiDecoded.value

      const isOwnerSched = run.authority.kind === "owner_schedule"

      if (isOwnerSched && req.webSearch === true) {
        return yield* new Refused({
          message: `ctx.ai.run: webSearch is not allowed inside owner-authorized schedules`,
        })
      }

      if (req.webSearch === true && !webSearchAllowed) {
        return yield* new Refused({
          message: `ctx.ai.run: webSearch is disabled for "${name()}". Set "ai": { "webSearch": true } in openbelt.json and deploy`,
        })
      }

      let resolvedAuth: ResolvedAiAuth
      let resolvedConnectUrl: string | undefined
      let consentedAiFunctions: ReadonlySet<string> | undefined

      if (isOwnerSched) {
        if (env !== undefined) {
          return yield* new Refused({
            message: `ctx.ai.run: owner-authorized schedules cannot run AI in preview environments`,
          })
        }

        const ownerResolved = yield* workspaceStub(workspace).aiResolveOwnerSchedule({
          appName: name(),
          scheduleFn: run.authority.scheduleFn,
          ownerPersonId: run.authority.ownerPersonId,
          codeDigest: run.authority.codeDigest,
          epoch: run.authority.epoch,
          workspaceOrigin: origin,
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
        if ((run.authority.kind !== "person" || !run.authority.present) && aiConfig.stub !== "on") {
          return yield* new Refused({
            message: `ctx.ai.run: "${name()}" cannot use a viewer's AI credentials when called via "${run.via}"`,
          })
        }

        const viewerEmail = run.caller?.testFor ?? run.caller?.email ?? null

        const resolved = yield* workspaceStub(workspace).aiResolveFunction(
          name(),
          viewerEmail,
          origin,
        )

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
            const c = contractOf(run.config, fnName)

            if (
              c === undefined ||
              c.http !== undefined ||
              Object.hasOwn(run.config.webhooks ?? {}, fnName) ||
              Object.hasOwn(run.config.triggers ?? {}, fnName)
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
        : aiCallableTools(run.config, name())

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
            : `ctx.ai.run: function "${badFn.fnName}" is not a callable function of "${name()}" (available: ${callable.map((t) => t.name).join(", ") || "none"})`,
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
            env ?? "",
          )).toArray()

          if (storedFile === undefined) {
            return yield* new Missing({
              message: `ctx.ai.run: there's no file with id "${kind.id.slice(0, 80)}" in ${name()}`,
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

          const key = `${workspace}/${state.id.toString()}/${storedFile.id}`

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

      effects.push("ctx.ai.run")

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

        if (run.depth >= MAX_CALL_DEPTH) {
          return {
            ok: false,
            value: {
              error: `ctx.ai.run: runs calling runs go at most ${MAX_CALL_DEPTH} deep`,
            },
          }
        }

        if (run.tree.runs >= FUNCTION_LIMITS.tree.runs) {
          return {
            ok: false,
            value: {
              error: `ctx.ai.run: this run tree reached the limit of ${FUNCTION_LIMITS.tree.runs} nested runs`,
            },
          }
        }

        run.tree.runs += 1

        const nested = yield* execute({
          env,
          fn: toolName,
          input: toolInput,
          caller: isOwnerSched ? null : run.caller,
          via: `ai:${run.fn}`,
          trace: run.trace,
          origin: isOwnerSched ? { kind: "nobody" } : run.authority,
          depth: run.depth + 1,
          tree: run.tree,
          chain: run.chain,
          turn: run.turn,
          readonly: run.readonly,
          aiDbOnly: isOwnerSched || run.aiDbOnly === true,
        }).pipe(
          Effect.catchTag("Missing", (e) =>
            Effect.succeed<Outcome>({
              ok: false,
              kind: "missing",
              error: e.message,
              logs: [],
              calls: 0,
              ms: 0,
              version,
              run: "",
              attempts: 0,
              reads: 0,
              replayed: false,
              checked: NO_READS,
              moves: [],
            }),
          ),
        )

        return nested.ok
          ? { ok: true, value: nested.result }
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
    })
  }
}
