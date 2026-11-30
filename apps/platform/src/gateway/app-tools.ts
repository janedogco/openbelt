import {
  AiStepBodySchema,
  type ResolvedAttachment,
  resolveInlineAttachment,
  streamAiStep,
} from "../ai/index.ts"
import { Fields } from "../connections/answers.ts"
import { cappedBody, CUT_OFF } from "../objects/app/index.ts"
import { FILE_READ_BYTES, sizeOf } from "../lib/files.ts"
import { crossOrigin, json } from "../lib/http.ts"
import { type Json, type Workspace } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { type GatewayContext, refererEnv } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const TOOLS_ROUTE = /^(?:_preview\/([^/]+)\/)?_tools(\/call)?$/

export const AI_ROUTE = /^(?:_preview\/([^/]+)\/)?_ai\/(status|step)$/

const ToolCallBody = Schema.fromJsonString(
  Schema.Struct({
    tool: Schema.String,
    input: Schema.optionalKey(Schema.Json),
    fields: Schema.optionalKey(Fields),
  }),
)

const AiStepBodyJson = Schema.fromJsonString(AiStepBodySchema)

const AI_STEP_MAX_BYTES = 16 * 1024 * 1024

export const openGatewayAppTools = (ctx: GatewayContext) => {
  const { apps, workspaces, aiConfig, reach, viewerOf } = ctx

  const pageTools = Effect.fn("gateway.tools")(function* (
    workspace: Workspace,
    name: string,
    path: string,
    origin: string,
    workspaceOrigin: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const [, under, call] = TOOLS_ROUTE.exec(path) ?? []
    const env = under
    const crossed = crossOrigin(request.headers, origin)

    if (crossed !== undefined) {
      const message = `a page of another origin (${crossed}) called "${name}"'s connection tools on ${origin}, so it was refused and nothing ran. Only "${name}"'s own pages call its tools, as whoever is viewing them.`
      const record = yield* workspaces.getByName(workspace.id).app(name)

      if (record !== null)
        yield* apps
          .getByName(record.id)
          .note("warn", trace, `refused ${request.method} /${path}: ${message}`)

      return json(
        {
          error: message,
          code: "cross_origin",
          fix: "Call tools.call from the app's own pages",
          trace,
        },
        403,
      )
    }

    const method = call === undefined ? "GET" : "POST"

    if (request.method !== method) {
      return json(
        {
          error: `${call === undefined ? "/_tools lists the app's tools (GET)" : "/_tools/call calls one (POST)"}; this was a ${request.method}`,
          code: "method",
          fix: 'Use tools.call and tools.list from "/sdk.js"',
          trace,
        },
        405,
      )
    }

    let asked: {
      readonly tool: string
      readonly input: Json
      readonly fields: ReadonlyArray<string> | undefined
    } | null = null

    if (call !== undefined) {
      // A form can't send JSON, so a page of another origin can't post one here without a preflight.
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(
          {
            error: "tools.call sends JSON (content-type: application/json)",
            code: "invalid",
            fix: 'Use tools.call from "/sdk.js"',
            trace,
          },
          415,
        )
      }

      const read = yield* cappedBody(request, 256_000)

      if (read.kind === "cut") return json({ error: CUT_OFF, code: "invalid", trace }, 400)

      const body =
        read.kind === "read"
          ? Schema.decodeUnknownOption(ToolCallBody)(new TextDecoder().decode(read.bytes))
          : Option.none()

      if (Option.isNone(body)) {
        return json(
          {
            error: `send {"tool": "<connection>.<tool>", "input": {...}, "fields": ["name", ...] (optional)}${read.kind === "over" ? " under 256 KB" : ""}`,
            code: "invalid",
            fix: 'tools.call("deepwiki.ask_wiki_question", { repoName, question })',
            trace,
          },
          400,
        )
      }

      asked = { tool: body.value.tool, input: body.value.input ?? {}, fields: body.value.fields }
    }

    const who = yield* viewerOf(env !== undefined, new URL(origin).host)
    const test = env !== undefined && who.person !== null ? who.person.email : null
    const from = refererEnv(request.headers["referer"], origin) ?? who.env

    if (who.env !== undefined && env !== undefined && env !== who.env) {
      return json(
        {
          error: `this check session is scoped to preview "${who.env}", so it cannot call "${name}"'s tools in preview "${env}"`,
          code: "not_allowed",
          trace,
        },
        403,
      )
    }

    if (asked !== null && env === undefined && (from !== undefined || who.person !== null)) {
      return json(
        {
          error: `a preview page cannot call "${name}"'s live connection tools`,
          code: "live_from_preview",
          trace,
        },
        403,
      )
    }

    const answer = yield* workspaces
      .getByName(workspace.id)
      .pageTools(
        workspace.name,
        name,
        env,
        who.viewer,
        test,
        who.checkedBy,
        asked,
        trace,
        workspaceOrigin,
        who.readonly || request.headers["x-openbelt-readonly"] === "1",
      )

    return HttpServerResponse.jsonUnsafe(answer.body, {
      status: answer.status,
      headers: { "cache-control": "no-store" },
    })
  })

  const pageAi = Effect.fn("gateway.ai")(function* (
    workspace: Workspace,
    name: string,
    path: string,
    origin: string,
    workspaceOrigin: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const [, under, action] = AI_ROUTE.exec(path) ?? []
    const env = under
    const crossed = crossOrigin(request.headers, origin)

    if (crossed !== undefined) {
      return json(
        {
          error: `a page of another origin (${crossed}) called "${name}"'s AI endpoint on ${origin}, so it was refused`,
          code: "cross_origin",
          fix: "Call ai.stream / ai.run / ai.status from the app's own pages",
          trace,
        },
        403,
      )
    }

    const who = yield* viewerOf(env !== undefined, new URL(origin).host)
    const test = env !== undefined && who.person !== null ? who.person.email : null
    const from = refererEnv(request.headers["referer"], origin) ?? who.env

    if (who.env !== undefined && env !== undefined && env !== who.env) {
      return json(
        {
          error: `this check session is scoped to preview "${who.env}", so it cannot reach "${name}"'s AI endpoint in preview "${env}"`,
          code: "not_allowed",
          trace,
        },
        403,
      )
    }

    if (action === "status") {
      if (request.method !== "GET") {
        return json(
          {
            error: "/_ai/status expects GET",
            code: "method",
            fix: 'Use ai.status() from "/sdk.js"',
            trace,
          },
          405,
        )
      }

      const answer = yield* workspaces
        .getByName(workspace.id)
        .aiStatusFor(name, env, who.viewer, test, who.checkedBy, workspaceOrigin)

      return HttpServerResponse.jsonUnsafe(answer.body, {
        status: answer.status,
        headers: { "cache-control": "no-store", "x-openbelt-trace": trace },
      })
    }

    if (request.method !== "POST") {
      return json(
        {
          error: "/_ai/step expects POST",
          code: "method",
          fix: 'Use ai.stream() or ai.run() from "/sdk.js"',
          trace,
        },
        405,
      )
    }

    if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
      return json(
        {
          error: "AI step requests send JSON (content-type: application/json)",
          code: "invalid",
          trace,
        },
        415,
      )
    }

    const read = yield* cappedBody(request, AI_STEP_MAX_BYTES)

    if (read.kind === "cut") return json({ error: CUT_OFF, code: "invalid", trace }, 400)

    if (read.kind === "over")
      return json(
        { error: "AI request body exceeds 16 MB limit", code: "file_too_large", trace },
        413,
      )

    const decoded = Schema.decodeUnknownOption(AiStepBodyJson)(new TextDecoder().decode(read.bytes))

    if (Option.isNone(decoded)) {
      return json(
        {
          error:
            "Invalid AI request body; expected { messages, system?, schema?, functions?, toolChoice?, webSearch?, tier?, model?, step? }",
          code: "invalid",
          trace,
        },
        400,
      )
    }

    if (env === undefined && (from !== undefined || who.person !== null)) {
      return json(
        {
          error: `a preview page cannot call "${name}"'s live AI endpoint`,
          code: "live_from_preview",
          trace,
        },
        403,
      )
    }

    if (
      (who.readonly || request.headers["x-openbelt-readonly"] === "1") &&
      aiConfig.stub !== "on"
    ) {
      return json(
        {
          error:
            "check_app is read-only (readonly: true): AI calls are blocked on live apps; test in a preview environment",
          code: "check_readonly",
          fix: "Run check_app against a preview environment",
          trace,
        },
        423,
      )
    }

    const body = decoded.value

    const resolved = yield* workspaces
      .getByName(workspace.id)
      .aiResolveStep(name, env, who.viewer, test, who.checkedBy, workspaceOrigin)

    if (!resolved.ok) {
      return HttpServerResponse.jsonUnsafe(
        { ...resolved.body, trace },
        {
          status: resolved.status,
          headers: { "cache-control": "no-store", "x-openbelt-trace": trace },
        },
      )
    }

    if (body.webSearch === true && !resolved.webSearchAllowed) {
      return json(
        {
          error: `webSearch is disabled for "${name}"`,
          code: "unsupported_feature",
          fix: 'Set "ai": { "webSearch": true } in openbelt.json and deploy',
          trace,
        },
        403,
      )
    }

    const fnByName = new Map(resolved.functions.map((f) => [f.name, f]))
    const tools = []

    for (const fnName of body.functions ?? []) {
      const found = fnByName.get(fnName)

      if (found === undefined) {
        return json(
          {
            error: `function "${fnName}" is not a callable function of "${name}" (available: ${resolved.functions.map((f) => f.name).join(", ") || "none"})`,
            code: "not_allowed",
            fix: "Declare the function in openbelt.json functions and list its exact name",
            trace,
          },
          400,
        )
      }

      tools.push(found)
    }

    const attachmentsByMessage = new Map<number, ReadonlyArray<ResolvedAttachment>>()

    const fileCache = new Map<
      string,
      { readonly attachment: ResolvedAttachment; readonly size: number }
    >()

    let totalAttachments = 0
    let totalAttachmentBytes = 0
    const MAX_ATTACHMENTS = 20
    const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

    for (let i = 0; i < body.messages.length; i += 1) {
      const msg = body.messages[i]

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
          return json(
            {
              error: `At most ${MAX_ATTACHMENTS} file attachments are allowed per AI request`,
              code: "file_too_large",
              trace,
            },
            413,
          )
        }

        const kind = resolveInlineAttachment(f)

        if (kind.kind === "too_large") {
          return json(
            { error: "Inline file exceeds 10 MB limit", code: "file_too_large", trace },
            413,
          )
        }

        if (kind.kind === "inline") {
          totalAttachmentBytes += Math.floor((kind.attachment.dataBase64.length * 3) / 4)

          if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
            return json(
              {
                error: `Total file attachments exceed ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
                code: "file_too_large",
                trace,
              },
              413,
            )
          }

          list.push(kind.attachment)
          continue
        }

        const cached = fileCache.get(kind.id)

        if (cached !== undefined) {
          totalAttachmentBytes += cached.size

          if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
            return json(
              {
                error: `Total file attachments exceed ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
                code: "file_too_large",
                trace,
              },
              413,
            )
          }

          list.push(cached.attachment)
          continue
        }

        const meta = yield* apps.getByName(resolved.appId).fileMeta(kind.id, env ?? "")

        if (meta === null) {
          return json(
            {
              error: `There is no file with id "${kind.id.slice(0, 80)}" in "${name}"`,
              code: "missing",
              trace,
            },
            404,
          )
        }

        if (meta.size > FILE_READ_BYTES) {
          return json(
            {
              error: `File "${meta.id}" is ${sizeOf(meta.size)}, over the ${sizeOf(FILE_READ_BYTES)} AI attachment limit`,
              code: "file_too_large",
              trace,
            },
            413,
          )
        }

        totalAttachmentBytes += meta.size

        if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
          return json(
            {
              error: `Total file attachments exceed ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
              code: "file_too_large",
              trace,
            },
            413,
          )
        }

        const bytes = yield* Effect.tryPromise(() =>
          new Response(Runtime.fileStore.read(meta.key)).bytes(),
        ).pipe(Effect.orElseSucceed(() => null))

        if (bytes === null) {
          return json(
            { error: `Failed reading file "${meta.id}" from storage`, code: "storage", trace },
            502,
          )
        }

        const attachment: ResolvedAttachment = {
          mime: meta.type,
          dataBase64: bytes.toBase64(),
          name: meta.name ?? meta.id,
        }

        fileCache.set(kind.id, { attachment, size: meta.size })
        list.push(attachment)
      }

      attachmentsByMessage.set(i, list)
    }

    yield* apps
      .getByName(resolved.appId)
      .note(
        "info",
        trace,
        `ai step ${body.step ?? 0} (${resolved.auth.kind}${body.tier ? `, ${body.tier}` : ""}${body.webSearch ? ", webSearch" : ""}${tools.length > 0 ? `, tools: ${tools.map((t) => t.name).join(",")}` : ""})`,
      )

    const stream = streamAiStep({
      cfg: aiConfig,
      reach,
      auth: resolved.auth,
      body,
      tools,
      attachmentsByMessage,
    })

    return HttpServerResponse.fromWeb(
      new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
          "x-openbelt-trace": trace,
        },
      }),
    )
  })

  return {
    pageTools,
    pageAi,
  }
}
