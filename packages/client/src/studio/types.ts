export type StudioImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif"

export type StudioItemImage = {
  readonly id: string
  readonly mimeType: string
}

export type StagedImage = {
  readonly id: string
  readonly name: string
  readonly mimeType: StudioImageMime
  readonly url: string
  readonly width: number
  readonly height: number
  readonly status: "encoding" | "uploading" | "ready" | "error"
  readonly progress: number
  readonly uploadedId?: string | undefined
}

export type OptimisticMessage = {
  readonly text: string
  readonly images: ReadonlyArray<{
    readonly id: string
    readonly url: string
    readonly name: string
  }>
}

export type LightboxImage = {
  readonly id: string
  readonly src: string
  readonly name: string
  readonly dim?: string | undefined
}

export type LightboxState = {
  readonly source: "staged" | "sent"
  readonly images: ReadonlyArray<LightboxImage>
  readonly index: number
}

export type StudioItem =
  | {
      readonly kind: "you"
      readonly id: string
      readonly text: string
      readonly images?: ReadonlyArray<StudioItemImage>
    }
  | { readonly kind: "thought"; readonly id: string; readonly text: string }
  | { readonly kind: "agent"; readonly id: string; readonly text: string }
  | {
      readonly kind: "step"
      readonly matches?: ReadonlyArray<{
        readonly name: string
        readonly title: string | null
        readonly description: string
        readonly shot: string | null
      }>
      readonly id: string
      readonly tool: string
      readonly label: string
      readonly failed: boolean
      readonly version?: string
      readonly files?: ReadonlyArray<string>
    }

export type StudioActivity = {
  readonly step: string
  readonly meta: string | null
  readonly thinking: string
  readonly detail: string
}

export type StudioView = {
  readonly app: string
  readonly preview: string | null
  readonly state: "idle" | "working"
  readonly step: string | null
  readonly runningTool: string | null
  readonly startedAt: number | null
  readonly text: string
  readonly queued: ReadonlyArray<string>
  readonly items: ReadonlyArray<StudioItem>
  readonly draftVersion: string | null
  readonly ended: string | null
  readonly needsConnect: boolean
  readonly connectUrl: string | null
}

export type StudioPayload = {
  readonly view: StudioView
  readonly liveVersion: string | null
  readonly hasDraft: boolean
  readonly archived?: boolean
  readonly draftUrl: string | null
  readonly liveUrl: string
  readonly aiConnected: boolean
  readonly connectUrl: string
}

export type StudioBootConfig = {
  readonly app: string
  readonly form: string
  readonly liveSrc: string
  readonly appOrigin: string
  readonly preview: string
  readonly draftOnly: boolean
}

export type WsFrame =
  | { readonly type: "view"; readonly view: StudioView }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "draft"; readonly html: string | null }
  | { readonly type: "activity"; readonly activity: StudioActivity | null }

/** A toast under Studio: its words and the icon beside them. */
export type StudioToast = { readonly text: string; readonly icon: "check" | "trash" }
