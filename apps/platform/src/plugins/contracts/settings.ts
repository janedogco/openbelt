import type * as Effect from "effect/Effect"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type { Json, Plan, Refused, Viewer, Workspace } from "@openbelt/model"

type SettingsSlotGlyph = "creditCard" | "shield" | "settings" | "workflow"

type SettingsSlotNav = {
  readonly place: `slot:${string}`
  readonly slug: string
  readonly name: string
  readonly href: string
  readonly glyph: SettingsSlotGlyph
  readonly admin: boolean
}

type SettingsNoticeTone = "success" | "warning" | "error"

export type SettingsNotice = {
  readonly ok: boolean
  readonly message: string
  readonly made: {
    readonly kind: "api" | "scim"
    readonly token: string
    readonly id: string
    readonly expires: string | null
    readonly label?: string
  } | null
  readonly go?: string
  readonly inline?: true
  readonly title?: string
  readonly tone?: SettingsNoticeTone
}

export type SettingsPageWorkspaceSummary = {
  readonly name: string
  readonly current: boolean
  readonly plan?: Plan | undefined
}

type SettingsFrameSpec = {
  readonly title: string
  readonly css: string
  readonly nav: "none" | "member" | "admin"
  readonly here: `slot:${string}`
  readonly bodyHtml: string
  readonly actionHtml?: string | undefined
  readonly address: string
  readonly script: string
}

type SettingsPageChrome = {
  readonly icon: string | null
  readonly workspaces: ReadonlyArray<SettingsPageWorkspaceSummary>
  readonly formToken: () => Effect.Effect<string>
  readonly adminsOnly: (
    title: string,
    admins: ReadonlyArray<string>,
  ) => HttpServerResponse.HttpServerResponse
  readonly renderFrame: (spec: SettingsFrameSpec) => HttpServerResponse.HttpServerResponse
}

type SettingsPageHost = {
  readonly workspace: Workspace
  readonly url: URL
  readonly trace: string
  readonly viewer: Viewer | null
  readonly notice: SettingsNotice | null
  readonly loadChrome: () => Effect.Effect<SettingsPageChrome, Refused>
}

type SettingsSlotActionDecoded = {
  readonly route: string
  readonly body: Readonly<Record<string, Json>>
}

export type SettingsSlot = {
  readonly nav: SettingsSlotNav
  readonly adminOnly: boolean
  readonly actions: ReadonlyArray<string>
  readonly navVisible: () => Effect.Effect<boolean>
  readonly decodeAction: (
    action: string,
    fields: Readonly<Record<string, string>>,
  ) => SettingsSlotActionDecoded | undefined
  readonly noticeFor: (
    action: string,
    asked: Readonly<Record<string, string>>,
    answer: Readonly<Record<string, Json>>,
    workspace: string,
  ) => SettingsNotice
  readonly renderPage: (
    host: SettingsPageHost,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, Refused>
}
