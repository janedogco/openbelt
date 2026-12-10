// Build-time placeholder tokens substituted when serving or inlining browser scripts,
// plus OpenBelt window/navigator/document globals used across packages/client/src/*.browser.js.

declare const __WORKSPACE_HOST__: string

declare const __SDK_VERSION__: string

declare const __SHEET_CSS__: string

declare const __UPDATE_ICON__: string

declare const __CONNECTION_LABELS__: Record<string, string>

declare const __OPENBELT_WORDMARK__: string

declare const __OPENBELT_TILE__: string

declare const __INSTALL_GUIDE_CSS__: string

declare const __INSTALL_GUIDE_PATHS__: Record<string, string>

declare const __TOAST_CSS__: string

declare const __PWA_BELL__: string

declare const __PWA_NOTICE_ICONS__: {
  readonly update: string
  readonly editing: string
  readonly failed: string
  readonly offline: string
  readonly done: string
}

declare const __OPENBELT_THEME_DATA__: {
  readonly theme: "light" | "dark" | "system" | null
  readonly form: string | null
} | null

declare const __PALETTE_APP__: OpenBeltPaletteApp | null

declare const __PALETTE_ICONS__: Record<string, string>

declare const __PALETTE_TYPOS__: (a: string, b: string, max: number) => number

declare const __REPORTER_CFG__: {
  readonly v: string
  readonly at: readonly [number, number, number]
  readonly au: boolean
}

declare const __APP_THEME__: "light" | "dark" | "system"

declare const __FRAMED_QUERY__: string

declare const __TINT_STYLE_FN__: (key: string) => string

declare const __PWA_CLOSE__: string

declare const __ICON_X__: string

declare const __ICON_OK__: string

declare const __ICON_MINUS__: string

declare const __ICON_TOAST_OK__: string

declare const __ICON_TOAST_MINUS__: string

declare const __ICON_CHECK__: string

declare const __ICON_PIN__: string

declare const __ICON_CIRCLE_CHECK__: string

declare const __ICON_ALERT__: string

declare const __ICON_KEY__: string

declare const __GROUP_ICON_WORDS__: Record<string, string>

declare const __GROUP_ICON_DEFAULT__: string

declare const __DEVICE_ICONS__: Record<string, string>

declare const __SHOT_HTML__: string

declare const __OPT_FRAME_CSS__: string

declare const __SETTINGS_EXACT__: ReadonlyArray<string>

declare const __STUDIO_SCRIPT_URL__: string

declare const __AI_FORM_TOKEN__: string

declare const __AI_RETURN_TO__: string

declare const __AI_SCOPE__: "personal" | "workspace"

declare const __AI_PROVIDERS__: ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly authKind: "oauth" | "api_key"
  readonly keyUrl: string | null
  readonly keyUrlLabel: string | null
  readonly keyPlaceholder: string
  readonly defaultModel: string
  readonly needsBaseUrl: boolean
  readonly chipHtml: string
}>

declare const __AI_INITIAL_PROVIDER__: string | null

declare const __AI_WORKSPACE__: string

declare const __AI_ERR_ICON__: string

declare const __AI_OK_ICON__: string

interface OpenBeltReporterHandle {
  report: (message: string, trace?: string | null) => void
  version: string
  autoUpdate: boolean
}

interface OpenBeltNotifyState {
  readonly state: string
  readonly on: boolean
  readonly blocked: boolean
}

interface OpenBeltNotifyHandle {
  readonly state: (app: string) => Promise<OpenBeltNotifyState>
  readonly answer: (app: string, on: boolean) => Promise<OpenBeltNotifyState>
}

interface OpenBeltPaletteApp {
  readonly name: string
  readonly title?: string | null
  readonly panel: boolean
  readonly manage: boolean
}

interface OpenBeltPaletteHandle {
  readonly open: () => void
  readonly close: () => void
  app: OpenBeltPaletteApp | null
}

interface OpenBeltModelContext {
  registerTool?: (
    tool: Record<string, string | boolean | object | ((input: object | null) => Promise<object>)>,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<void> | void
}

interface OpenBeltNetworkConnection {
  readonly effectiveType?: string
  readonly rtt?: number
  readonly downlink?: number
  readonly saveData?: boolean
}

interface OpenBeltNavigation {
  readonly activation?: {
    readonly from?: {
      readonly url?: string
    }
  }
}

interface OpenBeltBeforeInstallPromptEvent {
  preventDefault(): void
  prompt(): Promise<void>
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>
}

interface OpenBeltServiceWorkerClient {
  readonly url: string
  focus(): Promise<OpenBeltServiceWorkerClient>
  navigate(url: string): Promise<OpenBeltServiceWorkerClient | null>
}

interface OpenBeltServiceWorkerClients {
  claim(): Promise<void>
  matchAll(options?: {
    readonly type?: "window" | "worker" | "sharedworker" | "all"
    readonly includeUncontrolled?: boolean
  }): Promise<ReadonlyArray<OpenBeltServiceWorkerClient>>
  openWindow(url: string): Promise<OpenBeltServiceWorkerClient | null>
}

interface OpenBeltServiceWorkerRegistration {
  showNotification(
    title: string,
    options?: {
      readonly body?: string
      readonly icon?: string
      readonly data?: { readonly navigate?: string }
    },
  ): Promise<void>
}

interface OpenBeltExtendableEvent {
  waitUntil(promise: Promise<void>): void
}

interface OpenBeltPushEvent extends OpenBeltExtendableEvent {
  readonly data: {
    json(): {
      readonly notification?: {
        readonly title?: string
        readonly body?: string
        readonly navigate?: string
      }
    }
  } | null
}

interface OpenBeltNotificationEvent extends OpenBeltExtendableEvent {
  readonly notification: {
    readonly data?: { readonly navigate?: string } | null
    close(): void
  }
}

interface OpenBeltServiceWorkerScope {
  skipWaiting(): Promise<void>
  readonly clients: OpenBeltServiceWorkerClients
  readonly registration: OpenBeltServiceWorkerRegistration
  addEventListener(type: "install", listener: () => void): void
  addEventListener(type: "activate", listener: (event: OpenBeltExtendableEvent) => void): void
  addEventListener(type: "push", listener: (event: OpenBeltPushEvent) => void): void
  addEventListener(
    type: "notificationclick",
    listener: (event: OpenBeltNotificationEvent) => void,
  ): void
}

interface Window {
  __openbelt?: OpenBeltReporterHandle
  __openbeltTheme?: () => "light" | "dark"
  __openbeltSetTheme?: (next: "light" | "dark" | "system") => void
  __openbeltTiming?: boolean
  openbeltNotify?: OpenBeltNotifyHandle
  openbeltPalette?: OpenBeltPaletteHandle
  openbeltTheme?: (theme: string) => Promise<void>
  openbeltPanel?: (id: string) => void
  openbeltPanelData?: () => Promise<object | null>
  openbeltPage?: AbortController
  openbeltFrame?: AbortController
  openbeltPop?: boolean
  openbeltNav?: (href: string, fromEl?: object | null) => boolean
  openbeltPinned?: () => Set<string>
  openbeltRefreshSidebar?: () => Promise<void>
  openbeltTogglePin?: (name: string, pinned: boolean, trigger?: object) => Promise<boolean>
  openbeltStudio?: {
    readonly open: () => void
    readonly close: () => void
    readonly toggle: () => void
    readonly destroy: () => void
  }
  openbeltStudioMount?: () => void
  __openbeltStudioLoad?: Promise<void> | null
  dialsSet?: (root: object | null, level: string, apps: string | ReadonlyArray<string>) => void
  card?: { readonly color: string; readonly source: string }
  readonly navigation?: OpenBeltNavigation
}

interface Navigator {
  readonly standalone?: boolean
  readonly modelContext?: OpenBeltModelContext
  readonly connection?: OpenBeltNetworkConnection
  install?: (options: { readonly manifest: string; readonly manifestId: string }) => Promise<void>
}

interface Document {
  readonly modelContext?: OpenBeltModelContext
}

declare var __openbelt: OpenBeltReporterHandle | undefined

declare var __openbeltTheme: (() => "light" | "dark") | undefined

declare var __openbeltSetTheme: ((next: "light" | "dark" | "system") => void) | undefined

declare var __openbeltTiming: boolean | undefined
