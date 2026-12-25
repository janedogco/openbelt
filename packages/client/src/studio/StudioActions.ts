// Studio HTTP action endpoints and live WebSocket stream controller.
import type { LoadDraftOptions, PreviewHost } from "./preview.ts"
import type {
  OptimisticMessage,
  StagedImage,
  StudioActivity,
  StudioBootConfig,
  StudioPayload,
  StudioToast,
  StudioView,
  WsFrame,
} from "./types.ts"

type StudioActionDeps = {
  readonly config: StudioBootConfig
  readonly isWorking: () => boolean
  readonly prompt: () => string
  readonly stagedImages: () => ReadonlyArray<StagedImage>
  readonly sending: () => boolean
  readonly stopping: () => boolean
  readonly saving: () => boolean
  readonly archiving: () => boolean
  readonly discarding: () => boolean
  readonly restoring: () => boolean
  readonly setView: (next: StudioView) => void
  readonly patchView: (fn: (prev: StudioView) => StudioView) => void
  readonly setLiveVersion: (next: string | null) => void
  readonly setHasDraft: (next: boolean) => void
  readonly setIsArchived: (next: boolean) => void
  readonly setDraftUrl: (next: string | null) => void
  readonly setAiConnected: (next: boolean) => void
  readonly setConnectUrl: (next: string) => void
  readonly setLoaded: (next: boolean) => void
  readonly setPrompt: (next: string) => void
  readonly setStagedImages: (next: ReadonlyArray<StagedImage>) => void
  readonly setOptimisticMsg: (next: OptimisticMessage | null) => void
  readonly setSending: (next: boolean) => void
  readonly setStopping: (next: boolean) => void
  readonly setSaving: (next: boolean) => void
  readonly setArchiveConfirm: (next: boolean) => void
  readonly setArchiving: (next: boolean) => void
  readonly setDiscardConfirm: (next: boolean) => void
  readonly setDiscarding: (next: boolean) => void
  readonly setRestoring: (next: boolean) => void
  readonly previewTarget: () => "draft" | "live"
  readonly setPreviewTarget: (next: "draft" | "live") => void
  readonly setErrorText: (next: string | null) => void
  readonly setActivity: (next: StudioActivity | null) => void
  readonly setWsDisconnected: (next: boolean) => void
  readonly ensurePreview: () => PreviewHost
  readonly syncIframeToDraft: (
    nextDraftUrl: string,
    version: string | null,
    options?: LoadDraftOptions,
  ) => void
  readonly onClose: (result?: "saved" | "discarded") => void
  readonly showToast: (msg: string, icon?: StudioToast["icon"]) => void
  readonly focusInput: () => void
}

export const createStudioActions = (deps: StudioActionDeps) => {
  const appPath = `/_studio/${encodeURIComponent(deps.config.app)}`
  let hasAppliedPayload = false

  const publishDebugHandle = () => {
    const g = globalThis as unknown as {
      __openbeltStudioDebug?: {
        readonly app: string
        readonly debug: () => Promise<unknown>
      }
    }

    g.__openbeltStudioDebug = {
      app: deps.config.app,
      debug: async () => {
        const res = await fetch(`${appPath}/debug`, { headers: { accept: "application/json" } })

        return res.json()
      },
    }
  }

  publishDebugHandle()

  const applyPayload = (data: StudioPayload) => {
    const isUpdate = hasAppliedPayload

    hasAppliedPayload = true
    deps.setView(data.view)
    deps.setLiveVersion(data.liveVersion)
    deps.setHasDraft(data.hasDraft)
    deps.setIsArchived(data.archived === true)
    deps.setDraftUrl(data.draftUrl)
    deps.setAiConnected(data.aiConnected)
    deps.setConnectUrl(data.connectUrl)
    deps.setLoaded(true)

    if (
      deps.previewTarget() === "draft" &&
      data.draftUrl !== null &&
      (data.hasDraft || (data.liveVersion === null && data.view.draftVersion !== null))
    ) {
      deps.syncIframeToDraft(data.draftUrl, data.view.draftVersion, { animate: isUpdate })
    }
  }

  const fetchState = async () => {
    try {
      const res = await fetch(appPath, {
        headers: { accept: "application/json" },
      })

      if (!res.ok) return
      const data = (await res.json()) as StudioPayload

      applyPayload(data)
    } catch {
      // keep existing view on transient fetch failure
    }
  }

  const connectWs = () => {
    let closed = false
    let connectedOnce = false
    let ws: WebSocket | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    const open = () => {
      if (closed) return
      const proto = location.protocol === "https:" ? "wss:" : "ws:"
      const url = `${proto}//${location.host}${appPath}/ws`

      ws = new WebSocket(url)

      ws.addEventListener("open", () => {
        deps.setWsDisconnected(false)

        if (connectedOnce) void fetchState()
        connectedOnce = true
      })

      ws.addEventListener("message", (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as WsFrame

          if (msg.type === "text") {
            deps.patchView((prev) => ({ ...prev, text: msg.text }))
          } else if (msg.type === "draft") {
            if (msg.html === null) {
              deps.ensurePreview().clearStreamingHtml()
            } else {
              if (deps.previewTarget() !== "draft") deps.setPreviewTarget("draft")
              deps.ensurePreview().patchStreamingHtml(msg.html)
            }
          } else if (msg.type === "activity") {
            deps.setActivity(msg.activity)
          } else if (msg.type === "view") {
            const finished = deps.isWorking() && msg.view.state === "idle"
            deps.setView(msg.view)

            if (finished) void fetchState()
            deps.setOptimisticMsg(null)

            if (msg.view.state === "idle") deps.setActivity(null)

            if (msg.view.needsConnect) {
              deps.setAiConnected(false)

              if (msg.view.connectUrl !== null) deps.setConnectUrl(msg.view.connectUrl)
            }
          }
        } catch {
          // ignore malformed frame
        }
      })

      ws.addEventListener("close", () => {
        if (closed) return
        deps.setWsDisconnected(true)
        retryTimer = setTimeout(open, 1500)
      })
    }

    open()

    return () => {
      closed = true
      clearTimeout(retryTimer)
      ws?.close()
    }
  }

  const sendMessage = async () => {
    const text = deps.prompt().trim()
    const images = deps.stagedImages()
    const pending = images.some((img) => img.status === "encoding" || img.status === "uploading")

    if (pending || deps.sending()) return

    const readyImages = images.filter(
      (img): img is StagedImage & { readonly uploadedId: string } =>
        img.status === "ready" && img.uploadedId !== undefined,
    )

    if (text === "" && readyImages.length === 0) return

    deps.setErrorText(null)
    deps.setSending(true)
    deps.setPreviewTarget("draft")
    deps.setOptimisticMsg({
      text,
      images: readyImages.map((img) => ({ id: img.id, url: img.url, name: img.name })),
    })
    deps.setPrompt("")
    deps.setStagedImages([])

    let succeeded = false

    try {
      const payload: Record<string, unknown> = {
        text,
        requestId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        busy: deps.isWorking() ? "steer" : "queue",
        form: deps.config.form,
      }

      if (readyImages.length > 0) {
        payload.imageIds = readyImages.map((img) => img.uploadedId)
      }

      const res = await fetch(`${appPath}/say`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      })

      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly error?: string
        readonly message?: string
        readonly code?: string
        readonly connectUrl?: string | null
        readonly view?: StudioView
      }

      if (data.view !== undefined) deps.setView(data.view)

      if (!res.ok || data.ok === false) {
        deps.setOptimisticMsg(null)
        deps.setPrompt(text)
        deps.setStagedImages(images)

        if (data.code === "needs_token") {
          deps.setAiConnected(false)

          if (data.connectUrl) deps.setConnectUrl(data.connectUrl)
        }

        deps.setErrorText(data.message ?? data.error ?? "Couldn't send message.")
      } else {
        succeeded = true
        deps.setOptimisticMsg(null)
        deps.setIsArchived(false)
      }
    } catch {
      deps.setOptimisticMsg(null)
      deps.setPrompt(text)
      deps.setStagedImages(images)
      deps.setErrorText("Network error sending message.")
    } finally {
      if (succeeded) {
        for (const img of images) URL.revokeObjectURL(img.url)
      }

      deps.setSending(false)
      deps.focusInput()
    }
  }

  const stopRun = async () => {
    if (deps.stopping()) return
    deps.setStopping(true)

    try {
      const res = await fetch(`${appPath}/stop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: deps.config.form }),
      })

      if (res.ok) {
        const data = (await res.json()) as { readonly view?: StudioView }

        if (data.view !== undefined) deps.setView(data.view)
      }
    } finally {
      deps.setStopping(false)
    }
  }

  const saveDraft = async () => {
    if (deps.saving()) return
    deps.setSaving(true)
    deps.setErrorText(null)

    try {
      const res = await fetch(`${appPath}/save`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: deps.config.form }),
      })

      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly version?: string
        readonly error?: string
      }

      if (!res.ok || data.ok === false) {
        deps.setErrorText(data.error ?? "Couldn't save draft.")

        return
      }

      deps.onClose("saved")
    } catch {
      deps.setErrorText("Network error saving draft.")
    } finally {
      deps.setSaving(false)
    }
  }

  const archiveDraft = async () => {
    if (deps.archiving()) return
    deps.setArchiving(true)
    deps.setErrorText(null)

    try {
      const res = await fetch(`${appPath}/archive`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: deps.config.form }),
      })

      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly error?: string
      }

      if (!res.ok || data.ok === false) {
        deps.setArchiveConfirm(false)
        deps.setErrorText(data.error ?? "Couldn't archive draft.")

        return
      }

      location.href = `/?archived=${encodeURIComponent(deps.config.app)}`
    } catch {
      deps.setArchiveConfirm(false)
      deps.setErrorText("Network error archiving draft.")
    } finally {
      deps.setArchiving(false)
    }
  }

  const discardDraft = async () => {
    if (deps.discarding()) return
    deps.setDiscarding(true)
    deps.setErrorText(null)

    try {
      const res = await fetch(`${appPath}/discard`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: deps.config.form }),
      })

      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly error?: string
      }

      if (!res.ok || data.ok === false) {
        deps.setDiscardConfirm(false)
        deps.setErrorText(data.error ?? "Couldn't discard draft.")

        return
      }

      deps.onClose("discarded")
    } catch {
      deps.setDiscardConfirm(false)
      deps.setErrorText("Network error discarding draft.")
    } finally {
      deps.setDiscarding(false)
    }
  }

  const restoreDraft = async () => {
    if (deps.restoring()) return
    deps.setRestoring(true)
    deps.setErrorText(null)

    try {
      const res = await fetch(`${appPath}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: deps.config.form }),
      })

      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly error?: string
      }

      if (!res.ok || data.ok === false) {
        deps.setErrorText(data.error ?? "Couldn't restore draft.")

        return
      }

      deps.setIsArchived(false)
      window.dispatchEvent(new CustomEvent("openbelt:studio-refresh"))
      deps.showToast(`${deps.config.app} restored`)
    } catch {
      deps.setErrorText("Network error restoring draft.")
    } finally {
      deps.setRestoring(false)
    }
  }

  return {
    fetchState,
    connectWs,
    sendMessage,
    stopRun,
    saveDraft,
    archiveDraft,
    discardDraft,
    restoreDraft,
  }
}
