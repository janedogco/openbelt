export type StudioItem =
  | { readonly kind: "you"; readonly id: string; readonly text: string }
  | { readonly kind: "thought"; readonly id: string; readonly text: string }
  | { readonly kind: "agent"; readonly id: string; readonly text: string }
  | {
      readonly kind: "step"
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
  readonly initialOpen: boolean
}

export type WsFrame =
  | { readonly type: "view"; readonly view: StudioView }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "draft"; readonly html: string | null }
  | { readonly type: "activity"; readonly activity: StudioActivity | null }

/** A toast under Studio: its words and the icon beside them. */
export type StudioToast = { readonly text: string; readonly icon: "check" | "trash" }
