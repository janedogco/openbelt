// Studio HTTP action endpoints and live WebSocket stream controller.
import type { PreviewHost } from "./preview.ts"
import type {
  StudioActivity,
  StudioBootConfig,
  StudioPayload,
  StudioView,
  WsFrame,
} from "./types.ts"

type StudioActionDeps = {
  readonly config: StudioBootConfig
  readonly isOpen: () => boolean
  readonly isWorking: () => boolean
  readonly prompt: () => string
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
  readonly setOptimisticMsg: (next: string | null) => void
  readonly setSending: (next: boolean) => void
  readonly setStopping: (next: boolean) => void
  readonly setSaving: (next: boolean) => void
  readonly setArchiveConfirm: (next: boolean) => void
  readonly setArchiving: (next: boolean) => void
  readonly setDiscardConfirm: (next: boolean) => void
  readonly setDiscarding: (next: boolean) => void
  readonly setRestoring: (next: boolean) => void
  readonly setWidthMode: (next: "desktop" | "phone") => void
  readonly setErrorText: (next: string | null) => void
  readonly setActivity: (next: StudioActivity | null) => void
  readonly setWsDisconnected: (next: boolean) => void
  readonly ensurePreview: () => PreviewHost
  readonly syncIframeToDraft: (
    nextDraftUrl: string,
    version: string | null,
    force?: boolean,
  ) => void
  readonly syncIframeToLive: () => void
  readonly onClose: () => void
  readonly showToast: (msg: string) => void
  readonly focusInput: () => void
}

export const createStudioActions = (deps: StudioActionDeps) => {
  const appPath = `/_studio/${encodeURIComponent(deps.config.app)}`

  const applyPayload = (data: StudioPayload) => {
    deps.setView(data.view)
    deps.setLiveVersion(data.liveVersion)
    deps.setHasDraft(data.hasDraft)
    deps.setIsArchived(data.archived === true)
    deps.setDraftUrl(data.draftUrl)
    deps.setAiConnected(data.aiConnected)
    deps.setConnectUrl(data.connectUrl)
    deps.setLoaded(true)

    if (
      deps.isOpen() &&
      data.draftUrl !== null &&
      (data.hasDraft || (data.liveVersion === null && data.view.draftVersion !== null))
    ) {
      deps.syncIframeToDraft(data.draftUrl, data.view.draftVersion)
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
            if (msg.html === null) deps.ensurePreview().clearStreamingHtml()
            else deps.ensurePreview().patchStreamingHtml(msg.html)
          } else if (msg.type === "activity") {
            deps.setActivity(msg.activity)
          } else if (msg.type === "view") {
            deps.setView(msg.view)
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

    if (text === "" || deps.sending()) return

    deps.setErrorText(null)
    deps.setSending(true)
    deps.setOptimisticMsg(text)
    deps.setPrompt("")

    try {
      const res = await fetch(`${appPath}/say`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text,
          requestId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          busy: deps.isWorking() ? "steer" : "queue",
          form: deps.config.form,
        }),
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

        if (data.code === "needs_token") {
          deps.setAiConnected(false)

          if (data.connectUrl) deps.setConnectUrl(data.connectUrl)
        }

        deps.setErrorText(data.message ?? data.error ?? "Couldn't send message.")
      } else {
        deps.setIsArchived(false)
      }
    } catch {
      deps.setOptimisticMsg(null)
      deps.setErrorText("Network error sending message.")
    } finally {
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

      deps.setArchiveConfirm(false)
      deps.setDiscardConfirm(false)
      deps.setIsArchived(false)
      deps.setLiveVersion(data.version ?? null)
      deps.setHasDraft(false)
      deps.setWidthMode("desktop")
      deps.syncIframeToLive()
      deps.onClose()
      deps.showToast(`${deps.config.app} saved`)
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

      deps.setDiscardConfirm(false)
      deps.setHasDraft(false)
      deps.setDraftUrl(null)
      deps.setOptimisticMsg(null)
      deps.setActivity(null)
      deps.patchView((prev) => ({
        ...prev,
        state: "idle",
        step: null,
        runningTool: null,
        startedAt: null,
        text: "",
        queued: [],
        items: [],
        draftVersion: null,
        ended: null,
      }))
      deps.setWidthMode("desktop")
      deps.syncIframeToLive()
      deps.onClose()
      deps.showToast(`${deps.config.app} draft discarded`)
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
