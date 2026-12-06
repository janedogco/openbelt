declare module "electron" {
  export interface Rectangle {
    x: number
    y: number
    width: number
    height: number
  }

  export interface Size {
    width: number
    height: number
  }

  export interface Point {
    x: number
    y: number
  }

  export interface Display {
    id: number
    bounds: Rectangle
    workArea: Rectangle
    size: Size
    scaleFactor: number
  }

  export interface NativeImage {
    isEmpty(): boolean
    getSize(): Size
    resize(options: { width?: number; height?: number; quality?: string }): NativeImage
    crop(rect: Rectangle): NativeImage
    toPNG(): Buffer
    toBitmap(): Buffer
    toDataURL(): string
    setTemplateImage(option: boolean): void
  }

  export interface ElectronEvent {
    preventDefault(): void
  }

  export interface WebFrameMain {
    url: string
    webContents: WebContents
  }

  export interface IpcMainInvokeEvent {
    sender: WebContents
    senderFrame: WebFrameMain | null
  }

  export interface IpcMainEvent {
    sender: WebContents
    senderFrame: WebFrameMain | null
  }

  export type JsEvalResult = string | number | boolean | null | undefined | object

  export interface WebContents {
    readonly id: number
    isDestroyed(): boolean
    getURL(): string
    loadURL(url: string): Promise<void>
    send(channel: string, ...args: ReadonlyArray<string | number | boolean | null | object>): void
    focus(): void
    reload(): void
    reloadIgnoringCache(): void
    toggleDevTools(): void
    getZoomLevel(): number
    setZoomLevel(level: number): void
    executeJavaScript(code: string): Promise<JsEvalResult>
    insertCSS(css: string): Promise<string>
    capturePage(): Promise<NativeImage>
    startDrag(item: { file: string; icon: NativeImage }): void
    on(
      event: "will-navigate" | "will-redirect" | "did-navigate",
      listener: (event: ElectronEvent, url: string) => void,
    ): this
    on(
      event: "page-title-updated",
      listener: (event: ElectronEvent, title: string, explicitSet: boolean) => void,
    ): this
    on(event: "will-attach-webview", listener: (event: ElectronEvent) => void): this
    on(
      event: "console-message",
      listener: (
        details: ElectronEvent & {
          level?: string
          message?: string
          lineNumber?: number
          sourceId?: string
        },
      ) => void,
    ): this
    on(event: "destroyed" | "dom-ready", listener: () => void): this
    on(event: string, listener: (...args: ReadonlyArray<never>) => void): this
    once(event: "render-process-gone" | "did-finish-load", listener: () => void): this
    once(event: string, listener: (...args: ReadonlyArray<never>) => void): this
    setWindowOpenHandler(handler: (details: { url: string }) => { action: "allow" | "deny" }): void
  }

  export interface View {
    addChildView(view: View): void
    removeChildView(view: View): void
    setBounds(bounds: Rectangle): void
    getBounds(): Rectangle
  }

  export interface WebContentsViewConstructorOptions {
    webPreferences?: {
      preload?: string
      contextIsolation?: boolean
      sandbox?: boolean
      nodeIntegration?: boolean
      webSecurity?: boolean
      backgroundThrottling?: boolean
      session?: Session
    }
  }

  export class WebContentsView implements View {
    readonly webContents: WebContents
    constructor(options?: WebContentsViewConstructorOptions)
    addChildView(view: View): void
    removeChildView(view: View): void
    setBounds(bounds: Rectangle): void
    getBounds(): Rectangle
    setBackgroundColor(color: string): void
  }

  export interface AppShimHost {
    readonly bundleId: string
    readonly bundlePath: string
    readonly pid: number
    isConnected(): boolean
    quit(): void
    satisfiesCodeRequirement(requirement: string): boolean
    setApplicationMenu(menu: MenuInstance): void
    on(event: "activate" | "disconnected", listener: () => void): this
  }

  export interface BrowserWindowConstructorOptions {
    x?: number
    y?: number
    width?: number
    height?: number
    minWidth?: number
    minHeight?: number
    useContentSize?: boolean
    frame?: boolean
    transparent?: boolean
    hasShadow?: boolean
    roundedCorners?: boolean
    resizable?: boolean
    movable?: boolean
    minimizable?: boolean
    maximizable?: boolean
    fullscreenable?: boolean
    skipTaskbar?: boolean
    enableLargerThanScreen?: boolean
    autoHideMenuBar?: boolean
    alwaysOnTop?: boolean
    title?: string
    titleBarStyle?: "default" | "hidden" | "hiddenInset" | "customButtonsOnHover"
    titleBarOverlay?: boolean | { color?: string; symbolColor?: string; height?: number }
    trafficLightPosition?: Point
    icon?: NativeImage
    show?: boolean
    backgroundColor?: string
    appShim?: AppShimHost
    webPreferences?: {
      preload?: string
      contextIsolation?: boolean
      sandbox?: boolean
      nodeIntegration?: boolean
      webSecurity?: boolean
      backgroundThrottling?: boolean
      session?: Session
    }
  }

  export class BrowserWindow {
    readonly id: number
    readonly webContents: WebContents
    readonly contentView: View
    constructor(options?: BrowserWindowConstructorOptions)
    static getAllWindows(): Array<BrowserWindow>
    static fromWebContents(webContents: WebContents): BrowserWindow | null
    static fromId(id: number): BrowserWindow | null
    isDestroyed(): boolean
    isVisible(): boolean
    isFocused(): boolean
    isMinimized(): boolean
    isFullScreen(): boolean
    isAlwaysOnTop(): boolean
    getTitle(): string
    setTitle(title: string): void
    setBackgroundColor(backgroundColor: string): void
    getBounds(): Rectangle
    setBounds(bounds: Rectangle): void
    getContentSize(): [number, number]
    setContentSize(width: number, height: number): void
    setSize(width: number, height: number): void
    setAlwaysOnTop(flag: boolean, level?: string): void
    setContentProtection(enable: boolean): void
    setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): void
    setVisibleOnAllWorkspaces(
      visible: boolean,
      options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
    ): void
    capturePage(): Promise<NativeImage>
    show(): void
    showInactive(): void
    restore(): void
    hide(): void
    focus(): void
    close(): void
    destroy(): void
    loadURL(url: string): Promise<void>
    on(
      event:
        | "move"
        | "resize"
        | "close"
        | "closed"
        | "blur"
        | "focus"
        | "enter-full-screen"
        | "leave-full-screen",
      listener: () => void,
    ): this
    once(event: "ready-to-show" | "closed", listener: () => void): this
  }

  export interface MenuItemConstructorOptions {
    label?: string
    type?: "normal" | "separator" | "submenu" | "checkbox" | "radio"
    role?: string
    accelerator?: string
    enabled?: boolean
    checked?: boolean
    submenu?: ReadonlyArray<MenuItemConstructorOptions>
    click?: (menuItem: { checked: boolean }, browserWindow?: BrowserWindow) => void
  }

  export interface MenuInstance {
    readonly items?: ReadonlyArray<MenuItemConstructorOptions>
  }

  export const Menu: {
    buildFromTemplate(template: ReadonlyArray<MenuItemConstructorOptions>): MenuInstance
    setApplicationMenu(menu: MenuInstance | null): void
  }

  export class Tray {
    constructor(image: NativeImage)
    isDestroyed(): boolean
    destroy(): void
    setImage(image: NativeImage): void
    setToolTip(toolTip: string): void
    setTitle(title: string): void
    setContextMenu(menu: MenuInstance | null): void
    popUpContextMenu(menu?: MenuInstance): void
    getBounds(): Rectangle
    on(event: "click" | "right-click", listener: () => void): this
  }

  export interface NotificationAction {
    type: "button"
    text: string
  }

  export class Notification {
    constructor(options: {
      title?: string
      body?: string
      silent?: boolean
      urgency?: "normal" | "critical" | "low"
      actions?: Array<NotificationAction>
      hasReply?: boolean
      replyPlaceholder?: string
    })
    static isSupported(): boolean
    show(): void
    close(): void
    on(event: "click" | "close", listener: () => void): this
    on(event: "action", listener: (event: ElectronEvent, index: number) => void): this
    on(event: "reply", listener: (event: ElectronEvent, reply: string) => void): this
  }

  export interface DesktopCapturerSource {
    id: string
    name: string
    display_id: string
    thumbnail: NativeImage
    appIcon: NativeImage
  }

  export interface WebRequest {
    onBeforeSendHeaders(
      listener: (
        details: {
          url: string
          resourceType: string
          requestHeaders: Record<string, string>
        },
        callback: (response: { requestHeaders?: Record<string, string> }) => void,
      ) => void,
    ): void
    onHeadersReceived(
      listener: (
        details: {
          resourceType: string
          webContentsId?: number
          responseHeaders?: Record<string, Array<string>>
        },
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void
  }

  export interface Session {
    readonly webRequest: WebRequest
    fetch(
      input: string,
      init?: {
        method?: string
        credentials?: string
        headers?: Record<string, string>
        body?: string
      },
    ): Promise<Response>
    setDisplayMediaRequestHandler(
      handler: (
        request: { frame: WebFrameMain | null },
        callback: (streams: { video?: DesktopCapturerSource; audio?: string }) => void,
      ) => void,
    ): void
  }

  export interface ElectronClipboardItemInstance {
    readonly types: ReadonlyArray<string>
    getType(type: string): Promise<Blob>
  }

  export const ClipboardItem: {
    new (items: Record<string, string | Blob>): ElectronClipboardItemInstance
  }

  export const clipboard: {
    read(): Promise<ReadonlyArray<ElectronClipboardItemInstance>>
    readText(): Promise<string>
    write(items: ReadonlyArray<ElectronClipboardItemInstance>): Promise<void>
    writeText(text: string): Promise<void>
  }

  export const app: {
    readonly isPackaged: boolean
    readonly commandLine: {
      appendSwitch(flag: string, value?: string): void
    }
    readonly dock?: {
      hide(): void
      setBadge?(text: string): void
    }
    hide?(): void
    setBadgeCount?(count: number): boolean
    setName(name: string): void
    setPath(name: string, value: string): void
    getPath(name: string): string
    isReady(): boolean
    whenReady(): Promise<void>
    requestSingleInstanceLock(additionalData?: { argv?: ReadonlyArray<string> }): boolean
    focus(options?: { steal?: boolean }): void
    quit(): void
    setAsDefaultProtocolClient(protocol: string): boolean
    getLoginItemSettings(): { openAtLogin: boolean; wasOpenedAtLogin?: boolean }
    setLoginItemSettings(settings: { openAtLogin: boolean }): void
    startAppShimServer?: (options: { name: string }) => void
    stopAppShimServer?: () => void
    on(
      event: "render-process-gone",
      listener: (
        event: ElectronEvent,
        wc: WebContents,
        details: { reason: string; exitCode: number },
      ) => void,
    ): void
    on(
      event: "child-process-gone",
      listener: (
        event: ElectronEvent,
        details: { type: string; reason: string; exitCode: number; name?: string },
      ) => void,
    ): void
    on(event: "will-quit" | "before-quit" | "window-all-closed", listener: () => void): void
    on(event: "quit", listener: (event: ElectronEvent, exitCode: number) => void): void
    on(event: "open-url", listener: (event: ElectronEvent, url: string) => void): void
    on(
      event: "activate",
      listener: (event: ElectronEvent, hasVisibleWindows: boolean) => void,
    ): void
    on(
      event: "second-instance",
      listener: (event: ElectronEvent, argv: Array<string>) => void,
    ): void
    on(
      event: "app-shim-connected",
      listener: (event: ElectronEvent, shim: AppShimHost) => void,
    ): void
    on(
      event: "app-shim-version-mismatch",
      listener: (event: ElectronEvent, bundlePath: string) => void,
    ): void
  }

  export const autoUpdater: {
    setFeedURL(options: { url: string; serverType?: "default" | "json" }): void
    checkForUpdates(): void
    quitAndInstall(): void
    on(event: "error", listener: (error: Error) => void): void
    on(
      event: "update-downloaded",
      listener: (
        event: ElectronEvent,
        releaseNotes: string,
        releaseName: string,
        releaseDate: Date,
        updateURL: string,
      ) => void,
    ): void
    on(
      event: "checking-for-update" | "update-available" | "update-not-available",
      listener: () => void,
    ): void
  }

  export const crashReporter: {
    start(options: { uploadToServer: boolean }): void
  }

  export const desktopCapturer: {
    getSources(options: {
      types: Array<"screen" | "window">
      thumbnailSize?: Size
      fetchWindowIcons?: boolean
    }): Promise<Array<DesktopCapturerSource>>
  }

  export const dialog: {
    showMessageBoxSync(options: {
      type?: string
      buttons?: Array<string>
      defaultId?: number
      cancelId?: number
      title?: string
      message: string
      detail?: string
    }): number
  }

  export type IpcResult =
    | string
    | number
    | boolean
    | null
    | undefined
    | object
    | Promise<object | null | undefined>

  export const ipcMain: {
    handle(
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: Array<never>) => IpcResult,
    ): void
    on(channel: string, listener: (event: IpcMainEvent, ...args: Array<never>) => void): void
    removeListener(
      channel: string,
      listener: (event: IpcMainEvent, ...args: Array<never>) => void,
    ): void
  }

  export type IpcRendererArg = string | number | boolean | null | undefined | object

  export const ipcRenderer: {
    on(channel: string, listener: (event: ElectronEvent, ...args: Array<never>) => void): void
    removeListener?(
      channel: string,
      listener: (event: ElectronEvent, ...args: Array<never>) => void,
    ): void
    send(channel: string, ...args: Array<IpcRendererArg>): void
    invoke(channel: string, ...args: Array<IpcRendererArg>): Promise<IpcRendererArg>
  }

  export interface ExposedPreloadApi {
    readonly [key: string]:
      | ((...args: Array<never>) => IpcRendererArg | Promise<IpcRendererArg> | (() => void) | void)
      | ExposedPreloadApi
  }

  export const contextBridge: {
    exposeInMainWorld(apiKey: string, api: ExposedPreloadApi): void
  }

  export const globalShortcut: {
    register(accelerator: string, callback: () => void): boolean
    isRegistered(accelerator: string): boolean
    unregister(accelerator: string): void
    unregisterAll(): void
  }

  export const nativeImage: {
    createFromPath(filePath: string): NativeImage
    createFromBuffer(buffer: Buffer): NativeImage
    createFromBitmap(buffer: Buffer, options: { width: number; height: number }): NativeImage
    createFromDataURL(dataUrl: string): NativeImage
  }

  export const nativeTheme: {
    readonly shouldUseDarkColors: boolean
  }

  export type SystemIdleState = "active" | "idle" | "locked" | "unknown"

  export const powerMonitor: {
    getSystemIdleTime(): number
    getSystemIdleState(idleThreshold: number): SystemIdleState
    isOnBatteryPower(): boolean
    on(
      event: "suspend" | "resume" | "lock-screen" | "unlock-screen" | "on-battery" | "on-ac",
      listener: () => void,
    ): void
  }

  export const protocol: {
    registerSchemesAsPrivileged(
      schemes: Array<{
        scheme: string
        privileges?: Record<string, boolean>
      }>,
    ): void
    handle(scheme: string, handler: (request: Request) => Response | Promise<Response>): void
  }

  export const screen: {
    getPrimaryDisplay(): Display
    getAllDisplays(): Array<Display>
    getDisplayMatching(rect: Rectangle): Display
    getDisplayNearestPoint(point: Point): Display
    getCursorScreenPoint(): Point
  }

  export const session: {
    fromPartition(partition: string): Session
  }

  export const shell: {
    openExternal(url: string): Promise<void>
    openPath(filePath: string): Promise<string>
  }
}
