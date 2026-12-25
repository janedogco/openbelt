// Cross-origin 2-slot double-buffered preview host + scriptless in-place streaming draft overlay.
// On a new app's first build the blank pane is a dot orb (orb.ts) that builds the streamed draft in as it arrives.
// Keeps Slot 0 as the original server-rendered <iframe> so frame-host.browser.js stays intact on exit,
// swaps follow-up draft builds offscreen in Slot 1 with zero flash frames, and patches partial
// streaming HTML in place inside a persistent `sandbox="allow-same-origin"` (no allow-scripts) overlay.

import { mountDraftOrb } from "./orb.ts"

export type LoadLiveOptions = {
  readonly animate?: boolean
  readonly beforeSwap?: () => void
}

export type LoadDraftOptions = {
  readonly force?: boolean
  readonly animate?: boolean
  readonly beforeSwap?: () => void
}

export type PreviewHost = {
  readonly loadDraft: (draftUrl: string, version: string | null, options?: LoadDraftOptions) => void
  readonly loadLive: (liveSrc: string, options?: LoadLiveOptions) => void
  readonly patchStreamingHtml: (rawHtml: string) => void
  readonly clearStreamingHtml: () => void
  readonly setStep: (step: string | null) => void
  readonly destroy: () => void
}

const runViewTransition = (apply: () => void) => {
  if (
    typeof document.startViewTransition === "function" &&
    document.visibilityState === "visible" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    document.startViewTransition(apply)
  } else {
    apply()
  }
}

const DRAFT_SHELL_SRCDOC =
  '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src \'none\'"><style id="__ob_draft_style"></style></head><body></body></html>'

const SWAP_FALLBACK_MS = 3000

const stripScriptsAndHandlers = (raw: string): string =>
  raw
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")

type DraftOverlayState =
  | { readonly kind: "none" }
  | { readonly kind: "loading"; readonly frame: HTMLIFrameElement; pendingHtml: string | null }
  | { readonly kind: "ready"; readonly frame: HTMLIFrameElement }

type FrameState =
  | { readonly kind: "blank"; readonly loadingVersion: string | null }
  | { readonly kind: "live"; readonly loadingVersion: string | null }
  | {
      readonly kind: "draft"
      readonly activeSlot: 0 | 1
      readonly version: string | null
      readonly loadingVersion: string | null
    }

type Slot0State =
  | { readonly kind: "empty" }
  | { readonly kind: "live"; readonly src: string }
  | { readonly kind: "draft"; readonly key: string }

type Slot1State = { readonly kind: "empty" } | { readonly kind: "draft"; readonly key: string }

export const createPreviewHost = (appOrigin: string): PreviewHost => {
  const container = document.querySelector<HTMLElement>(".frame")
  const slot0 = container?.querySelector<HTMLIFrameElement>("iframe") ?? null

  const initialSrc = slot0?.getAttribute("src") ?? ""

  const initialIsLive =
    initialSrc !== "" && initialSrc !== "about:blank" && !initialSrc.includes("/_preview/")

  let slot1: HTMLIFrameElement | null = null
  let slot0State: Slot0State = initialIsLive ? { kind: "live", src: initialSrc } : { kind: "empty" }
  let slot1State: Slot1State = { kind: "empty" }
  let draftOverlay: DraftOverlayState = { kind: "none" }
  let frameState: FrameState = { kind: "blank", loadingVersion: null }
  let loadToken = 0

  const activeSlotOf = (): 0 | 1 => (frameState.kind === "draft" ? frameState.activeSlot : 0)

  const blankEl = document.getElementById("studio-blank")
  const orb = blankEl === null ? null : mountDraftOrb(blankEl)

  const hideBlank = () => {
    if (orb !== null) orb.finish()
    else if (blankEl !== null) blankEl.hidden = true
  }

  const ensureStacked = () => {
    if (container === null || slot0 === null) return
    container.classList.add("st-framed")
    slot0.classList.add("st-slot")
    slot0.classList.toggle("st-slot-active", activeSlotOf() === 0)
  }

  const ensureSlot1 = (): HTMLIFrameElement | null => {
    if (container === null || slot0 === null) return null

    if (slot1 !== null) return slot1
    ensureStacked()
    const el = document.createElement("iframe")

    el.title = slot0.title
    el.allow = slot0.allow
    el.allowFullscreen = slot0.allowFullscreen
    el.className = "st-slot ready"
    el.setAttribute("aria-hidden", "true")
    container.appendChild(el)
    slot1 = el

    return el
  }

  let heldClear: ReturnType<typeof setTimeout> | undefined

  const clearStreamingHtml = () => {
    // The orb's streamed page stays up when its stream ends, so the pane doesn't flash empty before the draft loads.
    if (orb?.active() === true && orb.building()) {
      heldClear ??= setTimeout(() => {
        heldClear = undefined
        clearNow()
      }, SWAP_FALLBACK_MS)

      return
    }

    clearNow()
  }

  const clearNow = () => {
    clearTimeout(heldClear)
    heldClear = undefined

    switch (draftOverlay.kind) {
      case "none":
        return

      case "loading":
        draftOverlay.pendingHtml = null
        draftOverlay.frame.classList.remove("visible")
        orb?.reset()

        return

      case "ready": {
        draftOverlay.frame.classList.remove("visible")
        orb?.reset()
        const doc = draftOverlay.frame.contentDocument

        if (doc !== null) {
          const styleEl = doc.getElementById("__ob_draft_style")

          if (styleEl !== null) styleEl.textContent = ""

          if (doc.body !== null) doc.body.innerHTML = ""
        }
      }
    }
  }

  const applyDraftPatch = (frame: HTMLIFrameElement, rawHtml: string) => {
    const doc = frame.contentDocument

    if (doc === null || doc.head === null || doc.body === null) return
    const safe = stripScriptsAndHandlers(rawHtml)
    const parsed = new DOMParser().parseFromString(safe, "text/html")

    const css = Array.from(parsed.querySelectorAll("style"))
      .map((el) => el.textContent ?? "")
      .join("\n")

    let styleEl = doc.getElementById("__ob_draft_style")

    if (styleEl === null) {
      styleEl = doc.createElement("style")
      styleEl.id = "__ob_draft_style"
      doc.head.appendChild(styleEl)
    }

    if (styleEl.textContent !== css) styleEl.textContent = css

    const rootClass = parsed.documentElement.className

    if (doc.documentElement.className !== rootClass) doc.documentElement.className = rootClass

    const rootTheme = parsed.documentElement.getAttribute("data-theme")

    if (rootTheme !== null) doc.documentElement.setAttribute("data-theme", rootTheme)
    else doc.documentElement.removeAttribute("data-theme")

    if (parsed.body !== null) {
      if (doc.body.className !== parsed.body.className) doc.body.className = parsed.body.className

      const bodyStyle = parsed.body.getAttribute("style")

      if (bodyStyle !== null) doc.body.setAttribute("style", bodyStyle)
      else doc.body.removeAttribute("style")

      doc.body.innerHTML = parsed.body.innerHTML
    }

    const hasBody = /<body[\s>]/i.test(safe)

    const hasVisible =
      hasBody && ((doc.body.textContent ?? "").trim().length > 0 || doc.body.childElementCount > 0)

    if (!hasVisible) return
    frame.classList.add("visible")

    if (orb?.active() === true) orb.patch(doc)
    else hideBlank()
  }

  const ensureDraftOverlay = (): DraftOverlayState => {
    if (container === null) return { kind: "none" }

    if (draftOverlay.kind !== "none") return draftOverlay

    ensureStacked()
    const el = document.createElement("iframe")

    el.className = "st-draft-frame"
    el.setAttribute("sandbox", "allow-same-origin")
    el.setAttribute("aria-label", "Live streaming draft preview")
    el.srcdoc = DRAFT_SHELL_SRCDOC

    const loading: Extract<DraftOverlayState, { readonly kind: "loading" }> = {
      kind: "loading",
      frame: el,
      pendingHtml: null,
    }

    el.addEventListener(
      "load",
      () => {
        if (draftOverlay !== loading) return

        const latest = loading.pendingHtml

        draftOverlay = { kind: "ready", frame: el }

        if (latest !== null) applyDraftPatch(el, latest)
      },
      { once: true },
    )
    container.appendChild(el)
    draftOverlay = loading

    return draftOverlay
  }

  const patchStreamingHtml = (rawHtml: string) => {
    clearTimeout(heldClear)
    heldClear = undefined
    const overlay = ensureDraftOverlay()

    switch (overlay.kind) {
      case "none":
        return

      case "loading":
        overlay.pendingHtml = rawHtml

        return

      case "ready":
        applyDraftPatch(overlay.frame, rawHtml)
    }
  }

  const revealSlot = (idx: 0 | 1, version: string | null) => {
    frameState = { kind: "draft", activeSlot: idx, version, loadingVersion: null }

    if (slot0 !== null) {
      slot0.classList.toggle("st-slot-active", idx === 0)
      slot0.setAttribute("aria-hidden", idx === 0 ? "false" : "true")
      slot0.classList.add("ready")
    }

    if (slot1 !== null) {
      slot1.classList.toggle("st-slot-active", idx === 1)
      slot1.setAttribute("aria-hidden", idx === 1 ? "false" : "true")
      slot1.classList.add("ready")
    }

    hideBlank()
    clearStreamingHtml()
  }

  const loadDraft = (draftUrl: string, version: string | null, options?: LoadDraftOptions) => {
    if (container === null || slot0 === null) return

    const force = options?.force === true
    const animate = options?.animate === true
    const beforeSwap = options?.beforeSwap
    const draftKey = `${draftUrl}::${version ?? ""}`

    // Instant warm flip back from Live -> Draft when the exact draft is already loaded in a slot.
    if (frameState.kind === "live") {
      if (slot1 !== null && slot1State.kind === "draft" && slot1State.key === draftKey) {
        container.dataset.previewing = "1"
        loadToken += 1

        const swap = () => {
          beforeSwap?.()
          revealSlot(1, version)
        }

        if (animate) runViewTransition(swap)
        else swap()

        return
      }

      if (slot0State.kind === "draft" && slot0State.key === draftKey) {
        container.dataset.previewing = "1"
        loadToken += 1

        const swap = () => {
          beforeSwap?.()
          revealSlot(0, version)
        }

        if (animate) runViewTransition(swap)
        else swap()

        return
      }
    }

    const currentTarget =
      frameState.loadingVersion ?? (frameState.kind === "draft" ? frameState.version : null)

    if (!force && version !== null && version === currentTarget) return

    beforeSwap?.()
    frameState = { ...frameState, loadingVersion: version }
    container.dataset.previewing = "1"
    const sep = draftUrl.includes("?") ? "&" : "?"
    const nextUrl = `${draftUrl}${sep}_st=${encodeURIComponent(version ?? String(Date.now()))}`
    const token = ++loadToken

    // First real draft load on a draft-only app: populate Slot 0 directly so `.frame iframe` reflects the draft URL.
    if (frameState.kind === "blank" && slot0State.kind === "empty") {
      ensureStacked()
      let settled = false

      const finish = () => {
        if (settled || token !== loadToken) return
        settled = true
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (token !== loadToken) return

            if (animate) runViewTransition(() => revealSlot(0, version))
            else revealSlot(0, version)
          })
        })
      }

      slot0State = { kind: "draft", key: draftKey }
      slot0.addEventListener("load", finish, { once: true })
      setTimeout(finish, SWAP_FALLBACK_MS)
      slot0.classList.add("ready")
      slot0.src = nextUrl

      return
    }

    // Keep Slot 0 warm with Live when entering Draft from Live (or on a saved app's first draft load);
    // otherwise double-buffer follow-up draft builds into the inactive slot (zero flash).
    const nextIdx: 0 | 1 =
      frameState.kind === "live" || (frameState.kind === "blank" && slot0State.kind === "live")
        ? 1
        : activeSlotOf() === 0
          ? 1
          : 0

    const target = nextIdx === 0 ? slot0 : ensureSlot1()

    if (target === null) return

    if (nextIdx === 0) slot0State = { kind: "draft", key: draftKey }
    else slot1State = { kind: "draft", key: draftKey }

    let settled = false

    const finish = () => {
      if (settled || token !== loadToken) return
      settled = true
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (token !== loadToken) return

          if (animate) runViewTransition(() => revealSlot(nextIdx, version))
          else revealSlot(nextIdx, version)
        })
      })
    }

    target.addEventListener("load", finish, { once: true })
    setTimeout(finish, SWAP_FALLBACK_MS)
    target.src = nextUrl
  }

  const revealLive = () => {
    if (slot0 === null) return

    if (slot1 !== null) {
      slot1.classList.remove("st-slot-active")
      slot1.setAttribute("aria-hidden", "true")
    }

    frameState = { kind: "live", loadingVersion: null }
    slot0.classList.add("st-slot-active", "ready")
    slot0.setAttribute("aria-hidden", "false")
    hideBlank()
  }

  const loadLive = (liveSrc: string, options?: LoadLiveOptions) => {
    if (container === null || slot0 === null) return

    const animate = options?.animate === true
    const beforeSwap = options?.beforeSwap
    const warm = slot0State.kind === "live" && slot0State.src === liveSrc

    delete container.dataset.previewing
    const token = ++loadToken

    clearStreamingHtml()

    if (warm) {
      const swap = () => {
        beforeSwap?.()
        revealLive()
      }

      if (animate) runViewTransition(swap)
      else swap()

      return
    }

    // Cold Live load while animating from Draft in Slot 1: keep Slot 1 visible until Slot 0 finishes loading.
    if (animate && slot1 !== null && frameState.kind === "draft" && frameState.activeSlot === 1) {
      beforeSwap?.()
      slot0State = { kind: "live", src: liveSrc }
      let settled = false

      const finish = () => {
        if (settled || token !== loadToken) return
        settled = true
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (token === loadToken) runViewTransition(revealLive)
          })
        })
      }

      slot0.addEventListener("load", finish, { once: true })
      setTimeout(finish, SWAP_FALLBACK_MS)
      slot0.src = liveSrc

      return
    }

    beforeSwap?.()
    slot0.src = liveSrc
    slot0State = { kind: "live", src: liveSrc }
    revealLive()
  }

  const onTheme = (ev: Event) => {
    if (activeSlotOf() !== 1 || slot1 === null) return

    try {
      slot1.contentWindow?.postMessage(
        { openbelt: "theme", value: (ev as CustomEvent).detail },
        appOrigin,
      )
    } catch {
      // ignore cross-origin postMessage failures before load
    }
  }

  addEventListener("openbelt:theme", onTheme)

  const destroy = () => {
    removeEventListener("openbelt:theme", onTheme)
    orb?.destroy()
    loadToken += 1
    clearNow()

    if (draftOverlay.kind !== "none") draftOverlay.frame.remove()

    draftOverlay = { kind: "none" }
    frameState = { kind: "blank", loadingVersion: null }
    slot1?.remove()
    slot1 = null
    slot0State = { kind: "empty" }
    slot1State = { kind: "empty" }
    slot0?.classList.remove("st-slot", "st-slot-active")
    slot0?.removeAttribute("aria-hidden")
    container?.classList.remove("st-framed")
  }

  return {
    loadDraft,
    loadLive,
    patchStreamingHtml,
    clearStreamingHtml,
    setStep: (step) => orb?.setStep(step),
    destroy,
  }
}
