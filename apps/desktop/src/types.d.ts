import type * as http from "node:http"
import type {
  AppShimHost,
  BrowserWindow,
  Notification,
  Point,
  Rectangle,
  Session,
  Tray,
  WebContents,
  WebContentsView,
} from "electron"

export interface MenuBarConfig {
  path: string
  width?: number
  height?: number
  tooltip?: string
}

export type TitleBarPreference = "default" | "hidden"

export interface DesktopBlock {
  floating?: boolean
  tray?: boolean
  menuBar?: MenuBarConfig | null
  startAtLogin?: boolean
  shortcuts?: Array<string>
  notify?: boolean
  capture?: boolean
  clipboard?: boolean
  width?: number
  height?: number
  titleBar?: TitleBarPreference
  extraPermissions?: Array<string>
}

export interface AppMeta {
  slug: string
  name?: string
  workspace?: string
  origin: string
  version?: string | null
  updatedBy?: string | null
  description?: string | null
  color?: string | null
  iconUrl?: string | null
  desktop?: DesktopBlock | null
}

export interface AppRecord extends AppMeta {
  shimPath?: string | null
  execName?: string | null
  iconPath?: string | null
  bundleId?: string | null
  serverName?: string | null
  cdhash?: string | null
  uniqueBytes?: number
  hostApp?: string | null
  startAtLoginEnabled?: boolean
  updatedAt?: string
}

export interface GrantRecord {
  version: string | null
  caps: Array<string>
  shortcuts: Array<string>
  mode: "granted" | "sandbox"
  approvedAt: string
  updatedAt?: string
}

export interface DesktopPreferences {
  loginItemConfigured?: boolean
  introSeen?: boolean
  introSeenAt?: string
  introDismissedBy?: string
}

export interface VerifyGrantOk {
  ok: true
  origin: string
  grant: GrantRecord
}

export interface VerifyGrantErr {
  ok: false
  error: string
  origin?: string
  cap?: string
  accelerator?: string
  grantedVersion?: string
  liveVersion?: string
}

export type VerifyGrantResult = VerifyGrantOk | VerifyGrantErr

export interface EventEntry {
  t: string
  event: string
  id?: string
  app?: string | null
  from?: string
  marks?: Record<string, number>
  notes?: Record<string, string>
}

export type EventFieldValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Rectangle
  | Point
  | ReadonlyArray<
      | string
      | number
      | boolean
      | null
      | Record<string, string | number | boolean | null | Rectangle>
    >
  | Record<string, string | number | boolean | null | undefined | Rectangle | Point>

export type LogFn = (event: string, fields?: Record<string, EventFieldValue>) => EventEntry

export interface InspectedApp {
  origin: string
  slug: string
  shimPath: string | null
  bundleId: string | null
  cdhash: string | null
  hostApp: string | null
  exists: boolean
  appShimHostPath?: string | null
  appShimHostExists?: boolean
  appShimServerName?: string | null
  hasLegacyFrameworks?: boolean
  exec?: {
    path: string
    exists: boolean
    root: string | null
    rootExists: boolean
    origin: string
  } | null
}

export interface EventLogOptions {
  mirror?: boolean
  mirrorFilter?: (event: string) => boolean
  prefix?: string
}

export interface EventLog {
  log: LogFn
  recent: (n?: number) => Array<EventEntry>
  file: string
}

export interface InstallTiming {
  mark: (step: string, note?: string) => void
  report: (stage: string) => EventEntry
}

export interface DeviceIdentity {
  id: string
  name: string
}

export interface DeviceSyncState {
  workspace: string
  deviceId: string
  signedIn: boolean | null
  lastPollAt: string | null
  lastStatus: number | null
  lastError: string | null
  consecutiveErrors: number
  backoffMs: number
}

export interface DeviceSyncHandle {
  device: DeviceIdentity
  state: DeviceSyncState
  workspaceHost: string
  ours: (origin: string) => boolean
  canonical: (origin: string) => string
  registerNow: () => Promise<boolean>
  installing: (origin: string) => boolean
  syncNow: () => Promise<boolean>
  wakeAfterResume: () => void
  claimLocalInstall: (origin: string) => ((ok: boolean) => Promise<void>) | null
  removedHere: (origin: string) => Promise<void>
  stop: () => void
}

export interface FetchedDesktopMetadata {
  meta: AppMeta
  iconPng: Buffer | null
}

export type WindowTitlebarMode = "matched" | "hidden" | "native" | "floating"

export interface AppWindowEntry {
  win: BrowserWindow
  webContents: WebContents
  contentView?: WebContentsView | null
  titlebarMode: WindowTitlebarMode
  titlebarColor?: string | null
  titlebarTitle?: string | null
  titlebarFocused?: boolean
  titlebarReady?: boolean
  meta: AppMeta
  iconPng: Buffer | null
  tray: Tray | null
  trayTitle?: string | null
  trayDot?: string | null
  trayItems?: Array<{ id: string; label: string }>
  trayMenuLabels?: Array<string>
  appShim: AppShimHost | null
}

export interface PopoverEntry {
  tray: Tray
  win: BrowserWindow
  meta: AppMeta
  iconPng: Buffer | null
  path: string
  size: { width: number; height: number }
  shownAt: number
  hiddenAt: number
  anchor: Rectangle | null
  title: string
  tooltip: string
  trayDot?: string | null
}

export interface SheetPayload {
  meta: AppMeta
  reason: string
  previousVersion: string | null
  previousGrant: GrantRecord | null
  iconDataUrl: string | null
  platform: string
}

export interface OpenSheetEntry {
  payload: SheetPayload
  finish: (decision: string) => void
  resize: (rawHeight: number | string | null | undefined) => { ok: boolean; height?: number }
  win: BrowserWindow
  app: string
  version: string | null
  reason: string
  openedAt: string
}

export interface WarmSheetEntry {
  win: BrowserWindow
  ready: Promise<boolean>
}

export interface ShortcutEntry {
  origin: string
  webContents: WebContents
}

export interface PendingCaptureStream {
  sourceId: string | null
  audio: boolean
  expiresAt: number
}

export interface GrantStoreLike {
  configDir: string
  listWorkspaces(): Array<string>
  addWorkspace(origin: string): Array<string>
  loadPreferences(): DesktopPreferences
  updatePreferences(patch: DesktopPreferences): DesktopPreferences
  hasSeenIntro(): boolean
  markIntroSeen(reason?: string): DesktopPreferences
  loadGrants(): Record<string, GrantRecord>
  getGrant(origin: string): GrantRecord | null
  saveGrant(
    origin: string,
    opts: {
      version: string | null | undefined
      caps: Array<string>
      shortcuts: Array<string>
      mode: string
    },
  ): GrantRecord
  updateGrantCaps(
    origin: string,
    opts: {
      caps?: Array<string>
      shortcuts?: Array<string>
      mode?: string
    },
  ): GrantRecord | null
  revokeGrant(origin: string): void
  getWindowBounds(origin: string): Rectangle | null
  saveWindowBounds(origin: string, bounds: Rectangle): void
  removeWindowBounds(origin: string): void
  verifyGrant(opts: {
    origin: string
    cap: string
    liveVersion: string | null
    accelerator?: string
  }): VerifyGrantResult
  loadApps(): Record<string, AppRecord>
  getApp(origin: string): AppRecord | null
  saveApp(origin: string, record: Omit<AppRecord, "origin" | "updatedAt">): AppRecord
  removeApp(origin: string): void
  listApps(): Array<AppRecord>
}

export interface DesktopState {
  readonly desktopRoot: string
  readonly defaultPort: number
  readonly configDir: string
  readonly store: GrantStoreLike
  readonly hostVersion: string | null
  readonly events: EventLog
  readonly log: LogFn
  readonly hostDevice: DeviceIdentity
  readonly debugAct: boolean
  readonly maxQueuedInstalls: number
  readonly appWindows: Map<string, AppWindowEntry>
  readonly appPopovers: Map<string, PopoverEntry>
  readonly popoverWebContents: Set<number>
  readonly connectedShims: Map<string, AppShimHost>
  readonly prefetchCache: Map<string, { at: number; promise: Promise<FetchedDesktopMetadata> }>
  readonly justInstalledMeta: Map<string, { at: number; meta: AppMeta; iconPng: Buffer | null }>
  readonly activeInstallTimings: Map<string, InstallTiming>
  readonly activeInstallPromises: Map<string, Promise<{ ok: boolean; decision: string }>>
  readonly cancelledPendingInstalls: Set<string>
  readonly pendingSheetClosers: Map<string, () => void>
  readonly openingSheets: Set<number>
  readonly liveVersions: Map<number, string>
  readonly windowOrigins: Map<number, string>
  readonly registeredShortcuts: Map<string, ShortcutEntry>
  readonly activeNotifications: Map<
    string,
    { origin: string; webContentsId: number; notification: Notification }
  >
  readonly systemSubscribers: Map<number, WebContents>
  readonly appBadges: Map<string, string>
  readonly pendingCaptureStreams: Map<number, PendingCaptureStream>
  readonly pendingOpenPaths: Map<string, string>
  readonly openSheets: Map<number, OpenSheetEntry>
  readonly deviceSyncs: Map<string, DeviceSyncHandle>
  readonly studioRunners: Map<string, StudioRunnerHandle>
  readonly wiredSessions: WeakSet<Session>
  systemLocked: boolean
  sheetQueue: Promise<unknown>
  queuedInstalls: number
  warmSheet: WarmSheetEntry | null
  introWindow: BrowserWindow | null
  workspaceWindow: BrowserWindow | null
  workspaceWindowOrigin: string | null
  introFinishHandler: ((reason: string) => void) | null
  introProtocolRegistered: boolean
  startupComplete: boolean
  appQuitting: boolean
  hostTray: Tray | null
  updateReady: string | null
  helperServer: http.Server | null
  helperPort: number | null
  debugToken: string | null
  appShimServerActive: string | null
}

export interface InstallFlowResult {
  ok: boolean
  decision?: string
  cancelled?: boolean
  grant?: GrantRecord
  shim?: ShimResult
  meta?: AppMeta
}

export interface ShimResult {
  platform: string
  shimPath: string
  execName?: string
  wmClass?: string
  hostApp?: string
  bundleId?: string
  serverName?: string
  cdhash?: string | null
  signed?: boolean
  iconPath: string | null
  uniqueBytes: number
  logicalBytes: number
}

export interface RunInstallOptions {
  fromSync?: boolean
  launchAfter?: boolean
  clickAt?: number | null
  center?: Point | null
  fx?: { clickAt?: number | null; center?: Point | null } | null
  onShown?: ((ok: boolean) => void) | null
}

export interface ClaudeModelInfo {
  value: string
  displayName: string
}

export interface ClaudeProviderStatus {
  available: boolean
  executable: string | null
  email: string | null
  subscriptionType: string | null
  apiProvider: string | null
  models: Array<ClaudeModelInfo>
  latencyMs: number
  error: string | null
}

export interface CodexProviderStatus {
  available: boolean
  executable: string | null
  email: string | null
  planType: string | null
  latencyMs: number
  error: string | null
}

export interface StudioProviderSnapshot {
  probedAt: string
  defaultProvider: "claude" | "codex" | null
  claude: ClaudeProviderStatus
  codex: CodexProviderStatus
}

export interface StudioRunStep {
  label: string
  tool: string
  ok: boolean
  files?: Array<string>
}

export interface StudioRunnerConnectionState {
  workspace: string
  deviceId: string
  state:
    | "idle"
    | "connecting"
    | "connected"
    | "disconnected"
    | "signed_out"
    | "no_providers"
    | "error"
    | "stopped"
  connectedAt: string | null
  lastHelloAt: string | null
  lastError: string | null
  lastCloseCode: number | null
  runsDispatched: number
}

export interface StudioRunnerHandle {
  readonly workspace: string
  readonly wake: () => void
  readonly announceProviders: () => void
  readonly status: () => StudioRunnerConnectionState
  readonly stop: () => void
}

export type StudioRunnerEvent =
  | {
      kind: "meta"
      provider: string
      model: string | null
      sessionId: string | null
      apiKeySource?: string | null
      subscriptionType?: string | null
      toolsCount?: number
    }
  | { kind: "thinking_start" }
  | { kind: "thinking_delta"; text: string }
  | { kind: "tool_stream_start"; tool: string }
  | { kind: "tool_stream_delta"; partialJson: string }
  | { kind: "tool_stream_end" }
  | { kind: "text_delta"; text: string }
  | { kind: "tool_use"; toolUseId: string; tool: string; files?: Array<string> }
  | { kind: "tool_result"; toolUseId: string; tool: string; isError: boolean }
  | {
      kind: "done"
      status: "done" | "error" | "stopped"
      text: string
      error: string | null
      sessionId: string | null
      ttftMs?: number | null
      durationMs?: number | null
      numTurns?: number | null
      costUsd?: number | null
    }

export interface StudioMcpServerStatus {
  name: string
  status: string
  source?: string | null
}

export interface StudioUsageSummary {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface StudioRunRecord {
  id: string
  app: string | null
  prompt: string
  provider: string
  executable: string | null
  account: {
    email: string | null
    subscriptionType: string | null
    apiProvider: string | null
  } | null
  requestedModel: string | null
  model: string | null
  apiKeySource: string | null
  claudeCodeVersion: string | null
  permissionMode: string | null
  cwd: string | null
  tools: Array<string>
  mcpServers: Array<StudioMcpServerStatus>
  status: "running" | "done" | "error" | "stopped"
  startedAt: string
  ttftMs: number | null
  durationMs: number | null
  durationApiMs: number | null
  numTurns: number | null
  stopReason: string | null
  costUsd: number | null
  usage: StudioUsageSummary | null
  modelUsage: Record<string, Record<string, number>> | null
  text: string
  steps: Array<StudioRunStep>
  stderr: Array<string>
  sessionId: string | null
  error: string | null
}

export interface StudioAgentManager {
  logFile: string
  recentLogs: (n?: number) => Array<EventEntry>
  recordUiLog: (level: string, message: string) => void
  recordRunnerLog: (event: string, fields?: Record<string, EventFieldValue>) => void
  getEffectiveDefaultProvider: (snap?: StudioProviderSnapshot | null) => "claude" | "codex" | null
  getProviderOverride: () => "auto" | "claude" | "codex"
  setProviderOverride: (next: "auto" | "claude" | "codex") => {
    override: "auto" | "claude" | "codex"
    defaultProvider: "claude" | "codex" | null
  }
  refreshProviders: () => Promise<StudioProviderSnapshot>
  getProviders: () => Promise<StudioProviderSnapshot>
  getCachedProviders: () => StudioProviderSnapshot | null
  listRuns: () => Array<StudioRunRecord>
  runPrompt: (opts: {
    runId?: string
    prompt: string
    app?: string
    preview?: string
    instructions?: string
    provider?: "claude" | "codex" | "auto"
    resumeSessionId?: string
    workspaceOrigin?: string
    mcpUrl?: string
    mcpToken?: string
    model?: string
    onEvent?: (ev: StudioRunnerEvent) => void
  }) => Promise<StudioRunRecord>
  stopRun: (runId?: string) => boolean
  dispose: () => void
}
