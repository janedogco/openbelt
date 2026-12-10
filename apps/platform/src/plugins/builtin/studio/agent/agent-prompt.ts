// Studio agent system prompt, tool allowlist, and Pi Durable MCP extension builder.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import type { ImageContent, TextContent } from "@earendil-works/pi-ai"
import { defineExtension, defineTool, type JsonObject, section } from "@earendil-works/pi-durable"
import type { Json } from "@openbelt/model"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { LISTS_EVERY_TOOL } from "../../../../objects/mcp/two-tools.ts"
import {
  type AgentAbout,
  Called,
  decodeDeployArgs,
  decodeJsonRecord,
  filesOf,
  Initialized,
  labelOf,
  Listed,
  type StudioAppSnapshot,
  Versioned,
} from "./agent-protocol.ts"

const STUDIO_TOOLS: ReadonlySet<string> = new Set([
  "docs",
  "skills",
  "app_info",
  "app_files",
  "app_diff",
  "app_logs",
  "deploy_app",
  "check_app",
  "collection_list",
  "collection_add",
  "collection_update",
  "collection_delete",
  "call_function",
  "function_runs",
  "preview_reset",
  "connections",
  "connection_call",
])

const PREVIEW_TOOLS: ReadonlySet<string> = new Set([
  "app_logs",
  "check_app",
  "collection_list",
  "collection_add",
  "collection_update",
  "collection_delete",
  "call_function",
])

export const studioInstructions = (about: AgentAbout, preview: string, snap: StudioAppSnapshot) => {
  const existingVersion = snap.previewVersion ?? snap.liveVersion
  const hasExisting = existingVersion !== null && snap.files.length > 0

  const base = [
    `You are ${hasExisting ? "editing the existing" : "building the new"} app "${about.app}" in workspace "${about.workspace.name}" for ${about.person.email}.`,
    `Always deploy and test in your draft preview environment: pass app: "${about.app}" and preview: "${preview}" to deploy_app, check_app, app_logs, call_function, and collection tools.`,
    `Do not promote or save live yourself; the user reviews your draft preview and clicks Save.`,
    `Before calling your first tool in a turn, write one brief user-visible sentence (under 15 words) stating what you are about to ${hasExisting ? "change" : "build"}.`,
    `Keep thinking proportional to the change: a color, copy, or small layout tweak needs almost none.`,
    `Format HTML, CSS, and JS across multiple lines; never minify app source files.`,
    `If the prompt asks for native desktop features (floating or transparent window, desktop pet, overlay, widget, menu bar popover, tray icon, global shortcuts, notifications, screen capture, clipboard, or start at login), call docs({ page: "sdk", section: "Desktop" }) first, declare the needed "desktop" block in openbelt.json (for floating apps, set "floating": true and transparent html/body when desktop.available), and use /sdk.js's desktop API.`,
  ]

  if (hasExisting) {
    const statusLine =
      snap.liveVersion !== null
        ? snap.previewVersion !== null && snap.previewVersion !== snap.liveVersion
          ? `This app is ALREADY LIVE (live version ${snap.liveVersion}) with an in-progress draft (${snap.previewVersion}). Current files: ${snap.files.join(", ")}.`
          : `This app is ALREADY LIVE (version ${snap.liveVersion}). Current files: ${snap.files.join(", ")}.`
        : `This app already has an unsaved draft (version ${snap.previewVersion}). Current files: ${snap.files.join(", ")}.`

    return [
      ...base,
      statusLine,
      ...(snap.liveVersion === null
        ? []
        : [
            `Your draft preview holds a copy of the live data (the newest 5000 documents), so the user sees real data while you iterate. Never add sample data to it; Save promotes code only and live data stays as it is.`,
          ]),
      `You are MODIFYING this existing app, NOT creating a new app from scratch. Preserve existing features, files, styles, functions, and data unless the user explicitly asks to remove or replace them.`,
      `ALWAYS call app_files({ app: "${about.app}" }) first to inspect the current code before calling deploy_app.`,
      `When calling deploy_app, pass base_version: "${existingVersion}" with edits (preferred) or keep_others: true so untouched files are preserved. NEVER send a partial files array without keep_others: true.`,
      `Put every file or edit a request needs into a single deploy_app call.`,
      `Keep your final reply to 1-3 concise sentences describing what you changed. Write plain prose without preview URLs or markdown links (the user sees the draft right beside the chat).`,
    ].join("\n")
  }

  return [
    ...base,
    `This is a NEW app with no files yet.`,
    `Put every file or edit a request needs into a single deploy_app call. Always list index.html first in files so the preview streams immediately.`,
    `Skip app_files and connections (unless the prompt asks for an external connection). For a standalone browser-only app that needs no collections, functions, or desktop features, skip docs and skills too and call deploy_app immediately with index.html + openbelt.json (plain HTML/CSS/JS). Keep openbelt.json minimal: {"description": "one line about the app"} (never include a "name" key), plus any required config blocks such as "desktop".`,
    `Keep your final reply to 1-3 concise sentences describing what you built. Write plain prose without preview URLs or markdown links (the user sees the draft right beside the chat).`,
  ].join("\n")
}

export const buildStudioExtension = async (deps: {
  readonly about: AgentAbout
  readonly preview: string
  readonly send: (method: string, params: Json, notify?: boolean) => Promise<Json | null>
  readonly resetSession: () => void
  readonly refreshAppSnapshot: (about: AgentAbout, preview: string) => Promise<StudioAppSnapshot>
  readonly broadcastDraft: (html: string | null) => void
}) => {
  const { about, preview, send, resetSession, refreshAppSnapshot, broadcastDraft } = deps

  resetSession()

  const initialized = Schema.decodeUnknownSync(Initialized)(
    await send("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: LISTS_EVERY_TOOL, version: "1" },
    }),
  )

  await send("notifications/initialized", {}, true)

  const { tools } = Schema.decodeUnknownSync(Listed)(await send("tools/list", {}))
  const allowed = tools.filter((t) => STUDIO_TOOLS.has(t.name))

  await refreshAppSnapshot(about, preview)

  const sections = [
    section("openbelt", () => initialized.instructions ?? ""),
    section("studio", async () =>
      studioInstructions(about, preview, await refreshAppSnapshot(about, preview)),
    ),
  ]

  return defineExtension({
    name: "openbelt",
    sections,
    tools: allowed.map((tool) =>
      defineTool({
        name: tool.name,
        description: tool.description ?? "",
        parameters: tool.inputSchema,
        replay: tool.annotations?.readOnlyHint === true ? "safe" : "unsafe",
        executionMode: "sequential",
        execute: async (args, api) => {
          const rawInput = Schema.decodeUnknownSync(Schema.Json)(args)
          const rec = Option.getOrUndefined(decodeJsonRecord(rawInput))

          let input: Json

          if (rec === undefined) {
            input = rawInput
          } else if (tool.name === "deploy_app") {
            const snap = await refreshAppSnapshot(about, preview)

            // The draft's first deploy copies live data in, so the draft shows what the app really holds; Save promotes code only.
            input =
              snap.previewVersion === null && snap.liveVersion !== null
                ? { ...rec, app: about.app, preview, seed: "live" }
                : { ...rec, app: about.app, preview }
          } else if (tool.name === "app_files") {
            const snap = await refreshAppSnapshot(about, preview)

            input =
              rec["version"] === undefined && snap.previewVersion !== null
                ? { ...rec, app: about.app, version: snap.previewVersion }
                : { ...rec, app: about.app }
          } else if (tool.name === "app_info") {
            input = { ...rec, app: about.app }
          } else if (PREVIEW_TOOLS.has(tool.name)) {
            input = { ...rec, app: about.app, preview: rec["preview"] ?? preview }
          } else {
            input = rec
          }

          const files = filesOf(tool.name, input)
          const label = labelOf(tool.name, files)

          if (tool.name === "deploy_app") {
            const snap = await refreshAppSnapshot(about, preview)
            const existingVersion = snap.previewVersion ?? snap.liveVersion
            const parsedDeploy = Option.getOrUndefined(decodeDeployArgs(input))
            const hasEdits = (parsedDeploy?.edits?.length ?? 0) > 0
            const hasDelete = (parsedDeploy?.delete?.length ?? 0) > 0
            const keepOthers = parsedDeploy?.keep_others === true

            if (snap.files.length > 0 && !hasEdits && !keepOthers && !hasDelete) {
              const incoming = new Set((parsedDeploy?.files ?? []).map((f) => f.path))
              const dropped = snap.files.filter((path) => !incoming.has(path))

              if (dropped.length > 0) {
                broadcastDraft(null)

                return {
                  output: [
                    {
                      type: "text",
                      text: `Refused: "${about.app}" already exists with ${snap.files.length} files (${snap.files.join(", ")}), and this deploy_app call omits ${dropped.join(", ")} without keep_others: true or delete. Call app_files({ app: "${about.app}" }) first to inspect the existing app, then deploy with edits or keep_others: true${existingVersion === null ? "" : ` and base_version: "${existingVersion}"`} so untouched files are preserved. If you intentionally want to remove files, list them in delete with keep_others: true.`,
                    },
                  ],
                  isError: true,
                  details: { tool: tool.name, label, files },
                }
              }
            }
          }

          const runningDetails: JsonObject = {
            tool: tool.name,
            label,
            files,
          }

          await api.details(runningDetails, context)

          const called = Schema.decodeUnknownSync(Called)(
            await send("tools/call", { name: tool.name, arguments: input }),
          )

          const version =
            tool.name === "deploy_app" && called.isError !== true
              ? Option.getOrUndefined(
                  Schema.decodeUnknownOption(Versioned)(called.structuredContent),
                )?.version
              : undefined

          if (tool.name === "deploy_app") {
            broadcastDraft(null)

            if (called.isError !== true) await refreshAppSnapshot(about, preview)
          }

          const image = called.content.find(
            (part) => part.type === "image" && part.data !== undefined,
          )

          const text: TextContent = {
            type: "text",
            text: called.content.map((part) => part.text ?? "").join("\n"),
          }

          const output: Array<TextContent | ImageContent> =
            image?.data === undefined
              ? [text]
              : [
                  text,
                  {
                    type: "image",
                    data: image.data,
                    mimeType: image.mimeType ?? "image/jpeg",
                  },
                ]

          const finalDetails: JsonObject = {
            tool: tool.name,
            label,
          }

          if (version !== undefined) finalDetails["version"] = version

          if (files.length > 0) finalDetails["files"] = files

          return {
            output,
            isError: called.isError === true,
            details: finalDetails,
          }
        },
      }),
    ),
  })
}
