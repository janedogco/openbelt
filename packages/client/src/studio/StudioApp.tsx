// Solid 2.0 Studio island: live streaming agent chat, grouped tool steps, draft preview sync,
// Desktop/Phone width toggle, and one-click Save into live.
import { createEffect, createMemo, createSignal, flush, onSettled, Show } from "solid-js"
import { IconLeft } from "./icons.tsx"
import {
  deleteStagedStudioImage,
  encodeStudioImage,
  imageDisplayName,
  imageFilesFromClipboard,
  imageFilesFromDrop,
  MAX_STUDIO_IMAGES,
  uploadStudioImage,
} from "./images.ts"
import {
  createPreviewHost,
  type LoadDraftOptions,
  type LoadLiveOptions,
  type PreviewHost,
} from "./preview.ts"
import { attachMobileSheet, type SheetController } from "../shared/sheet.ts"
import { createStudioActions } from "./StudioActions.ts"
import { formatElapsed, groupFeed, StudioFeed } from "./StudioFeed.tsx"
import { StudioLightbox } from "./StudioLightbox.tsx"
import { StudioComposer, StudioToolbar } from "./StudioSheet.tsx"
import type {
  LightboxImage,
  LightboxState,
  OptimisticMessage,
  StagedImage,
  StudioActivity,
  StudioBootConfig,
  StudioToast,
  StudioView,
} from "./types.ts"

export function StudioApp(props: {
  readonly config: StudioBootConfig
  readonly headerMount: HTMLElement
  readonly backMount: HTMLElement
  readonly onClose: (result?: "saved" | "discarded") => void
}) {
  const [view, setView] = createSignal<StudioView>({
    app: props.config.app,
    preview: props.config.preview,
    state: "idle",
    step: null,
    runningTool: null,
    startedAt: null,
    text: "",
    queued: [],
    items: [],
    draftVersion: null,
    ended: null,
    needsConnect: false,
    connectUrl: null,
  })

  const [liveVersion, setLiveVersion] = createSignal<string | null>(null)
  const [hasDraft, setHasDraft] = createSignal(false)
  const [draftUrl, setDraftUrl] = createSignal<string | null>(null)
  const [aiConnected, setAiConnected] = createSignal(true)
  const [connectUrl, setConnectUrl] = createSignal("/_ai/connect")
  const [loaded, setLoaded] = createSignal(false)
  const [prompt, setPrompt] = createSignal("")
  const [stagedImages, setStagedImages] = createSignal<ReadonlyArray<StagedImage>>([])
  const [isDragging, setIsDragging] = createSignal(false)
  const [lightbox, setLightbox] = createSignal<LightboxState | null>(null)
  const [optimisticMsg, setOptimisticMsg] = createSignal<OptimisticMessage | null>(null)
  const [sending, setSending] = createSignal(false)
  const [stopping, setStopping] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [archiveConfirm, setArchiveConfirm] = createSignal(false)
  const [archiving, setArchiving] = createSignal(false)
  const [discardConfirm, setDiscardConfirm] = createSignal(false)
  const [discarding, setDiscarding] = createSignal(false)
  const [isArchived, setIsArchived] = createSignal(false)
  const [restoring, setRestoring] = createSignal(false)
  const [widthMode, setWidthMode] = createSignal<"desktop" | "phone">("desktop")
  const [previewTarget, setPreviewTarget] = createSignal<"draft" | "live">("draft")
  const [errorText, setErrorText] = createSignal<string | null>(null)
  const [toast, setToast] = createSignal<StudioToast | null>(null)
  const [activity, setActivity] = createSignal<StudioActivity | null>(null)
  const [wsDisconnected, setWsDisconnected] = createSignal(false)
  const [isDesktop, setIsDesktop] = createSignal(!matchMedia("(max-width: 820px)").matches)

  const [nowMs, setNowMs] = createSignal(Date.now())

  let feedEl: HTMLDivElement | undefined = undefined
  let feedPadEl: HTMLDivElement | undefined = undefined
  let cardEl: HTMLDivElement | undefined = undefined
  let footEl: HTMLDivElement | undefined = undefined
  let gripEl: HTMLButtonElement | undefined = undefined
  let sheetCtl: SheetController | undefined = undefined
  let previewHost: PreviewHost | undefined = undefined
  let inputEl: HTMLTextAreaElement | undefined = undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined

  const isWorking = createMemo(() => view().state === "working")

  const hasUnsaved = createMemo(
    () => hasDraft() || (view().draftVersion !== null && view().draftVersion !== liveVersion()),
  )

  const canCompareLive = createMemo(() => liveVersion() !== null && hasUnsaved())
  const canSave = createMemo(() => !isWorking() && !saving() && hasUnsaved())
  const blocks = createMemo(() => groupFeed(view().items))

  const elapsedLabel = createMemo(() => {
    const start = view().startedAt

    if (!isWorking() || start === null) return ""

    return formatElapsed((nowMs() - start) / 1000)
  })

  const liveStepLabel = createMemo(() =>
    wsDisconnected() ? "Reconnecting…" : (activity()?.step ?? view().step),
  )

  const liveMetaLabel = createMemo(() => {
    if (wsDisconnected()) return ""
    const act = activity()
    const elapsed = elapsedLabel()

    if (act?.meta !== undefined && act.meta !== null) {
      return elapsed !== "" ? `${act.meta} · ${elapsed}` : act.meta
    }

    if (view().runningTool !== null) return view().runningTool ?? ""

    return elapsed
  })

  const liveHasDrawer = createMemo(() => {
    const act = activity()

    return act !== null && (act.thinking !== "" || act.detail !== "")
  })

  const showToast = (text: string, icon: StudioToast["icon"] = "check") => {
    setToast({ text, icon })
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => setToast(null), 4000)
  }

  const scrollFeed = () => {
    if (feedEl === undefined) return
    const nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 140

    if (nearBottom) {
      requestAnimationFrame(() => {
        if (feedEl !== undefined) feedEl.scrollTop = feedEl.scrollHeight
      })
    }
  }

  const ensurePreview = () => {
    previewHost ??= createPreviewHost(props.config.appOrigin)

    return previewHost
  }

  createEffect(liveStepLabel, (step) => {
    ensurePreview().setStep(step)
  })

  const syncIframeToDraft = (
    nextDraftUrl: string,
    version: string | null,
    options?: LoadDraftOptions,
  ) => {
    ensurePreview().loadDraft(nextDraftUrl, version, options)
  }

  const syncIframeToLive = (options?: LoadLiveOptions) => {
    ensurePreview().loadLive(props.config.liveSrc, options)
  }

  const resolvedDraftUrl = () =>
    draftUrl() ??
    `${props.config.appOrigin}/_preview/${encodeURIComponent(view().preview ?? props.config.preview)}/`

  const handleSetPreviewTarget = (target: "draft" | "live") => {
    if (target === previewTarget()) return

    if (target === "live" && !canCompareLive()) return

    const beforeSwap = () => {
      setPreviewTarget(target)
      flush()
    }

    if (target === "live") {
      syncIframeToLive({ animate: true, beforeSwap })
    } else {
      const url = resolvedDraftUrl()

      setDraftUrl(url)
      syncIframeToDraft(url, view().draftVersion, { force: true, animate: true, beforeSwap })
    }
  }

  const actions = createStudioActions({
    config: props.config,
    isWorking,
    prompt,
    stagedImages,
    sending,
    stopping,
    saving,
    archiving,
    discarding,
    restoring,
    setView: (next) => setView(next),
    patchView: (fn) => setView(fn),
    setLiveVersion,
    setHasDraft,
    setIsArchived,
    setDraftUrl,
    setAiConnected,
    setConnectUrl,
    setLoaded,
    setPrompt,
    setStagedImages,
    setOptimisticMsg,
    setSending,
    setStopping,
    setSaving,
    setArchiveConfirm,
    setArchiving,
    setDiscardConfirm,
    setDiscarding,
    setRestoring,
    previewTarget,
    setPreviewTarget,
    setErrorText,
    setActivity,
    setWsDisconnected,
    ensurePreview,
    syncIframeToDraft: (nextDraftUrl, version, options) =>
      syncIframeToDraft(nextDraftUrl, version, options),
    onClose: props.onClose,
    showToast,
    focusInput: () => inputEl?.focus(),
  })

  // Live clock while working
  createEffect(
    () => isWorking(),
    (active) => {
      if (!active) return undefined
      setNowMs(Date.now())
      const id = setInterval(() => setNowMs(Date.now()), 500)

      return () => clearInterval(id)
    },
  )

  // Reload draft preview iframe whenever a new draft version lands while Studio is open
  createEffect(
    () => view().draftVersion,
    (ver) => {
      if (ver === null) return

      if (ver !== liveVersion()) setHasDraft(true)

      const url = resolvedDraftUrl()

      setDraftUrl(url)
      setPreviewTarget("draft")

      syncIframeToDraft(url, ver, { animate: loaded() })
    },
  )

  // Reset previewTarget to draft if Live comparison is no longer available
  createEffect(
    () => canCompareLive(),
    (canCompare) => {
      if (!canCompare && previewTarget() !== "draft") setPreviewTarget("draft")
    },
  )

  // Apply Desktop / Phone canvas width toggle
  createEffect(
    () => widthMode(),
    (mode) => {
      const stage = document.querySelector(".stage")

      stage?.classList.toggle("studio-narrow", mode === "phone")
    },
  )

  createEffect(
    () => {
      const last = view().items.findLast((item) => item.kind === "you" || item.kind === "step")

      return last?.kind === "step" && last.tool === "find_apps" ? last.id : null
    },
    (lookup) => {
      if (lookup !== null) sheetCtl?.snapTo("full")
    },
  )

  createEffect(
    () => loaded() && !isWorking() && !hasUnsaved() && view().items.length > 0,
    (idle) => {
      const blank = document.getElementById("studio-blank")

      if (blank !== null && !hasUnsaved()) blank.classList.toggle("st-idle", idle)
    },
  )

  // Scroll feed on new messages/deltas
  createEffect(
    () => [blocks().length, view().text, view().step, optimisticMsg()] as const,
    () => {
      scrollFeed()
    },
  )

  const uploadControllers = new Map<string, AbortController>()

  const patchStagedImage = (id: string, patch: Partial<StagedImage>) => {
    setStagedImages((prev) =>
      prev.map((img) => (img.id === id ? Object.assign({}, img, patch) : img)),
    )
  }

  const startImageUpload = async (localId: string, file: File, name: string) => {
    const controller = new AbortController()

    uploadControllers.set(localId, controller)

    try {
      const encoded = await encodeStudioImage(file)

      if (controller.signal.aborted) return

      patchStagedImage(localId, {
        mimeType: encoded.mimeType,
        width: encoded.width,
        height: encoded.height,
        status: "uploading",
        progress: 20,
      })

      const uploaded = await uploadStudioImage({
        app: props.config.app,
        form: props.config.form,
        mimeType: encoded.mimeType,
        data: encoded.data,
        name,
        signal: controller.signal,
        onProgress: (pct) => {
          if (!controller.signal.aborted) patchStagedImage(localId, { progress: pct })
        },
      })

      if (controller.signal.aborted) {
        deleteStagedStudioImage(props.config.app, props.config.form, uploaded.id)

        return
      }

      patchStagedImage(localId, {
        status: "ready",
        progress: 100,
        uploadedId: uploaded.id,
      })
    } catch (err) {
      if (controller.signal.aborted) return

      const current = stagedImages().find((img) => img.id === localId)

      if (current !== undefined) URL.revokeObjectURL(current.url)

      setStagedImages((prev) => prev.filter((img) => img.id !== localId))
      setErrorText(err instanceof Error ? err.message : "Couldn't upload that image.")
    } finally {
      uploadControllers.delete(localId)
    }
  }

  const attachImageFiles = (files: ReadonlyArray<File>) => {
    if (files.length === 0) return

    setErrorText(null)

    const currentCount = stagedImages().length
    const remaining = MAX_STUDIO_IMAGES - currentCount

    if (remaining <= 0) {
      setErrorText(`You can attach up to ${MAX_STUDIO_IMAGES} images per message.`)

      return
    }

    const batch = files.slice(0, remaining)
    const placeholders: Array<{ readonly item: StagedImage; readonly file: File }> = []

    for (let i = 0; i < batch.length; i += 1) {
      const file = batch[i]

      if (file === undefined) continue
      const localId = `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const name = imageDisplayName(file, currentCount + i + 1)

      placeholders.push({
        file,
        item: {
          id: localId,
          name,
          mimeType:
            file.type === "image/png" ||
            file.type === "image/webp" ||
            file.type === "image/gif" ||
            file.type === "image/jpeg"
              ? file.type
              : "image/jpeg",
          url: URL.createObjectURL(file),
          width: 0,
          height: 0,
          status: "encoding",
          progress: 10,
        },
      })
    }

    if (placeholders.length > 0) {
      setStagedImages((prev) => [...prev, ...placeholders.map((entry) => entry.item)])

      if (!matchMedia("(max-width: 820px)").matches) inputEl?.focus()

      for (const entry of placeholders) {
        void startImageUpload(entry.item.id, entry.file, entry.item.name)
      }
    }

    if (files.length > remaining) {
      setErrorText(`Only the first ${MAX_STUDIO_IMAGES} images were attached.`)
    }
  }

  const removeStagedImage = (id: string) => {
    const controller = uploadControllers.get(id)

    if (controller !== undefined) {
      controller.abort()
      uploadControllers.delete(id)
    }

    const current = stagedImages()
    const target = current.find((img) => img.id === id)
    const next = current.filter((img) => img.id !== id)

    if (target !== undefined) {
      URL.revokeObjectURL(target.url)

      if (target.uploadedId !== undefined) {
        deleteStagedStudioImage(props.config.app, props.config.form, target.uploadedId)
      }
    }

    setStagedImages(next)

    const lb = lightbox()

    if (lb !== null && lb.source === "staged") {
      if (next.length === 0) {
        setLightbox(null)
      } else {
        setLightbox({
          source: "staged",
          images: next.map((img) => ({
            id: img.id,
            src: img.url,
            name: img.name,
            dim: img.width > 0 && img.height > 0 ? `${img.width}×${img.height}` : undefined,
          })),
          index: Math.min(lb.index, next.length - 1),
        })
      }
    }
  }

  const openStagedLightbox = (index: number) => {
    const imgs = stagedImages()

    if (imgs.length === 0) return

    setLightbox({
      source: "staged",
      images: imgs.map((img) => ({
        id: img.id,
        src: img.url,
        name: img.name,
        dim: img.width > 0 && img.height > 0 ? `${img.width}×${img.height}` : undefined,
      })),
      index: Math.max(0, Math.min(index, imgs.length - 1)),
    })
  }

  const openSentLightbox = (images: ReadonlyArray<LightboxImage>, index: number) => {
    if (images.length === 0) return

    setLightbox({
      source: "sent",
      images,
      index: Math.max(0, Math.min(index, images.length - 1)),
    })
  }

  const stepLightbox = (delta: number) => {
    setLightbox((prev) => {
      if (prev === null || prev.images.length <= 1) return prev
      const nextIndex = (prev.index + delta + prev.images.length) % prev.images.length

      return { ...prev, index: nextIndex }
    })
  }

  // Connect WebSocket + initial state load; reconnect cleanly on drop
  onSettled(() => {
    const mq = matchMedia("(max-width: 820px)")
    const onMq = () => setIsDesktop(!mq.matches)

    mq.addEventListener("change", onMq)

    const onPaste = (e: ClipboardEvent) => {
      const files = imageFilesFromClipboard(e.clipboardData)

      if (files.length === 0) return

      e.preventDefault()
      attachImageFiles(files)
    }

    let dragDepth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files")

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth += 1
      setIsDragging(true)
    }

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
    }

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepth = Math.max(0, dragDepth - 1)

      if (dragDepth === 0) setIsDragging(false)
    }

    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepth = 0
      setIsDragging(false)
      const files = imageFilesFromDrop(e.dataTransfer)

      if (files.length === 0) return
      e.preventDefault()
      attachImageFiles(files)
    }

    window.addEventListener("paste", onPaste)
    window.addEventListener("dragenter", onDragEnter)
    window.addEventListener("dragover", onDragOver)
    window.addEventListener("dragleave", onDragLeave)
    window.addEventListener("drop", onDrop)

    void actions.fetchState()
    const closeWs = actions.connectWs()

    // Focus composer on desktop only (avoid popping up the mobile keyboard immediately on open)
    if (!matchMedia("(max-width: 820px)").matches) setTimeout(() => inputEl?.focus(), 200)

    const sb = document.getElementById("ob-sb")

    if (
      sb !== null &&
      cardEl !== undefined &&
      feedEl !== undefined &&
      feedPadEl !== undefined &&
      footEl !== undefined &&
      gripEl !== undefined
    ) {
      sheetCtl = attachMobileSheet({
        sheet: sb,
        card: cardEl,
        feed: feedEl,
        feedPad: feedPadEl,
        foot: footEl,
        grip: gripEl,
      })
    }

    return () => {
      mq.removeEventListener("change", onMq)
      window.removeEventListener("paste", onPaste)
      window.removeEventListener("dragenter", onDragEnter)
      window.removeEventListener("dragover", onDragOver)
      window.removeEventListener("dragleave", onDragLeave)
      window.removeEventListener("drop", onDrop)

      for (const controller of uploadControllers.values()) controller.abort()
      uploadControllers.clear()

      for (const img of stagedImages()) URL.revokeObjectURL(img.url)

      clearTimeout(toastTimer)
      closeWs()
      sheetCtl?.destroy()
      sheetCtl = undefined
      previewHost?.destroy()
      previewHost = undefined
    }
  })

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      void actions.sendMessage()
    }
  }

  const handleClose = () => {
    if (props.config.draftOnly && liveVersion() === null) {
      location.href = "/"

      return
    }

    props.onClose()
  }

  const toggleSheet = () => {
    sheetCtl?.toggle()
  }

  return (
    <>
      <StudioToolbar
        isDesktop={isDesktop}
        backMount={props.backMount}
        headerMount={props.headerMount}
        widthMode={widthMode}
        canCompareLive={canCompareLive}
        previewTarget={previewTarget}
        hasUnsaved={hasUnsaved}
        liveVersion={liveVersion}
        isArchived={isArchived}
        archiveConfirm={archiveConfirm}
        discardConfirm={discardConfirm}
        canSave={canSave}
        saving={saving}
        archiving={archiving}
        discarding={discarding}
        restoring={restoring}
        toast={toast}
        onClose={handleClose}
        onSetWidthMode={setWidthMode}
        onSetPreviewTarget={handleSetPreviewTarget}
        onSetArchiveConfirm={setArchiveConfirm}
        onSetDiscardConfirm={setDiscardConfirm}
        onSave={() => void actions.saveDraft()}
        onArchive={() => void actions.archiveDraft()}
        onDiscard={() => void actions.discardDraft()}
        onRestore={() => void actions.restoreDraft()}
      />

      <div
        class="st-card"
        id="st-sheet-card"
        ref={(el) => {
          cardEl = el
        }}
      >
        <Show when={isDesktop()}>
          <div class="st-sb-head">
            <button
              class="btn btn-ghost st-done-btn"
              type="button"
              id="st-done"
              onClick={handleClose}
            >
              <IconLeft />
              Back
            </button>
          </div>
        </Show>

        <button
          type="button"
          class="st-grip"
          ref={(el) => {
            gripEl = el
          }}
          aria-label="Resize Studio sheet"
          onClick={toggleSheet}
        >
          <span class="st-grip-bar" aria-hidden="true" />
        </button>

        <StudioFeed
          app={props.config.app}
          aiConnected={aiConnected}
          connectUrl={connectUrl}
          blocks={blocks}
          isWorking={isWorking}
          optimisticMsg={optimisticMsg}
          view={view}
          liveStepLabel={liveStepLabel}
          liveMetaLabel={liveMetaLabel}
          liveHasDrawer={liveHasDrawer}
          activity={activity}
          errorText={errorText}
          onInspectSent={openSentLightbox}
          onFeedRef={(el) => {
            feedEl = el
          }}
          onFeedPadRef={(el) => {
            feedPadEl = el
          }}
        />

        <StudioComposer
          prompt={prompt}
          stagedImages={stagedImages}
          isDragging={isDragging}
          isWorking={isWorking}
          sending={sending}
          stopping={stopping}
          onInput={setPrompt}
          onKeyDown={handleKeyDown}
          onRemoveImage={removeStagedImage}
          onInspectImage={openStagedLightbox}
          onSend={() => void actions.sendMessage()}
          onStop={() => void actions.stopRun()}
          onFootRef={(el) => {
            footEl = el
          }}
          onInputRef={(el) => {
            inputEl = el
          }}
        />
      </div>

      <StudioLightbox
        state={lightbox}
        onClose={() => setLightbox(null)}
        onStep={stepLightbox}
        onRemoveStaged={removeStagedImage}
      />
    </>
  )
}
