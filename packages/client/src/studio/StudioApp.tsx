// Solid 2.0 Studio island: live streaming agent chat, grouped tool steps, draft preview sync,
// Desktop/Phone width toggle, and one-click Save into live.
import { createEffect, createMemo, createSignal, flush, onSettled, Show } from "solid-js"
import { IconLeft } from "./icons.tsx"
import {
  createPreviewHost,
  type LoadDraftOptions,
  type LoadLiveOptions,
  type PreviewHost,
} from "./preview.ts"
import { attachMobileSheet, type SheetController } from "./sheet.ts"
import { createStudioActions } from "./StudioActions.ts"
import { formatElapsed, groupFeed, StudioFeed } from "./StudioFeed.tsx"
import { StudioComposer, StudioMobilePreviewBar, StudioToolbar } from "./StudioSheet.tsx"
import type { StudioActivity, StudioBootConfig, StudioToast, StudioView } from "./types.ts"

export function StudioApp(props: {
  readonly config: StudioBootConfig
  readonly headerMount: HTMLElement
  readonly backMount: HTMLElement
  readonly bannerMount: HTMLElement | null
  readonly isOpen: () => boolean
  readonly onClose: () => void
  readonly registerClose?: (fn: () => void) => void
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
  const [optimisticMsg, setOptimisticMsg] = createSignal<string | null>(null)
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
  const [sbNameEl, setSbNameEl] = createSignal<HTMLDivElement | null>(null)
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
    isOpen: props.isOpen,
    isWorking,
    prompt,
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
    setOptimisticMsg,
    setSending,
    setStopping,
    setSaving,
    setArchiveConfirm,
    setArchiving,
    setDiscardConfirm,
    setDiscarding,
    setRestoring,
    setWidthMode,
    previewTarget,
    setPreviewTarget,
    setErrorText,
    setActivity,
    setWsDisconnected,
    ensurePreview,
    syncIframeToDraft: (nextDraftUrl, version, options) =>
      syncIframeToDraft(nextDraftUrl, version, options),
    syncIframeToLive: (forceReload) =>
      syncIframeToLive(forceReload === true ? { forceReload: true } : undefined),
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

      if (props.isOpen()) syncIframeToDraft(url, ver, { animate: loaded() })
    },
  )

  // Reset previewTarget to draft if Live comparison is no longer available
  createEffect(
    () => canCompareLive(),
    (canCompare) => {
      if (!canCompare && previewTarget() !== "draft") setPreviewTarget("draft")
    },
  )

  // Immediately restore draft preview when re-opening Studio after pressing Back (<)
  createEffect(
    () => props.isOpen(),
    (open) => {
      if (!open) return

      setPreviewTarget("draft")
      const ver = view().draftVersion

      if (hasUnsaved() || (liveVersion() === null && ver !== null)) {
        const url = resolvedDraftUrl()

        syncIframeToDraft(url, ver, { force: true })
      }

      if (loaded()) void actions.fetchState()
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

  // Scroll feed on new messages/deltas
  createEffect(
    () => [blocks().length, view().text, view().step, optimisticMsg()] as const,
    () => {
      scrollFeed()
    },
  )

  // Move the app's real .namemenu into the left Studio sidebar header on desktop, and restore on mobile/close
  const nameMenuEl = document.querySelector<HTMLElement>("header.head .namemenu")

  createEffect(
    () => [props.isOpen(), isDesktop(), sbNameEl()] as const,
    ([open, desktop, slot]) => {
      if (nameMenuEl === null) return

      if (open && desktop && slot !== null) {
        slot.appendChild(nameMenuEl)
      } else {
        props.backMount.after(nameMenuEl)
      }
    },
  )

  // Connect WebSocket + initial state load; reconnect cleanly on drop
  onSettled(() => {
    const mq = matchMedia("(max-width: 820px)")
    const onMq = () => setIsDesktop(!mq.matches)

    mq.addEventListener("change", onMq)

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

      if (nameMenuEl !== null) props.backMount.after(nameMenuEl)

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

    setPreviewTarget("draft")
    setWidthMode("desktop")
    syncIframeToLive()
    props.onClose()
  }

  props.registerClose?.(handleClose)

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

      <StudioMobilePreviewBar
        bannerMount={props.bannerMount}
        headerMount={props.headerMount}
        isOpen={props.isOpen}
        canCompareLive={canCompareLive}
        previewTarget={previewTarget}
        onSetPreviewTarget={handleSetPreviewTarget}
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
              class="btn btn-ghost btn-square st-done-btn"
              type="button"
              id="st-done"
              aria-label="Done"
              title="Done"
              onClick={handleClose}
            >
              <IconLeft />
            </button>
            <div
              class="st-sb-name"
              ref={(el) => {
                setSbNameEl(el)
              }}
            />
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
          onFeedRef={(el) => {
            feedEl = el
          }}
          onFeedPadRef={(el) => {
            feedPadEl = el
          }}
        />

        <StudioComposer
          prompt={prompt}
          isWorking={isWorking}
          sending={sending}
          stopping={stopping}
          onInput={setPrompt}
          onKeyDown={handleKeyDown}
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
    </>
  )
}
