import type { ArchivedDraft } from "./studio.ts"

export type AppPanelSectionContext = {
  readonly appName: string
  readonly workspaceName: string
  readonly canManage: boolean
  readonly remixedFrom?: { readonly workspace: string; readonly app: string } | null | undefined
}

/** First-party internal UI slots registered by compiled-in profile plugins (never exposed to external plugins). */
export type InternalUiSlot =
  | {
      readonly slot: "account-menu-item"
      readonly id: string
      readonly html: string
    }
  | {
      readonly slot: "shell-popover"
      readonly id: string
      readonly html: string
    }
  | {
      readonly slot: "shell-dock"
      readonly id: string
      readonly render: (form: string | null) => string | undefined
    }
  | {
      readonly slot: "frame-css"
      readonly id: string
      readonly css: string
    }
  | {
      readonly slot: "home-archived-tab"
      readonly id: string
      readonly css: string
      readonly script: string
      readonly render: (items: ReadonlyArray<ArchivedDraft>) => string
    }
  | {
      readonly slot: "app-panel-section"
      readonly id: string
      readonly render: (ctx: AppPanelSectionContext) => string | undefined
    }
