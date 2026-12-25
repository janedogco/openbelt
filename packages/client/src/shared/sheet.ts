// Native-feel iOS-Safari-safe mobile bottom sheet controller.
// Runs purely on GPU translate3d transforms (zero pointer-events: none on scrollable ancestors,
// zero layout reflows during drag), with velocity-projected detents (Peek / Half / Full),
// logarithmic rubber-banding, interruptible critically-damped spring physics, nested chat-feed
// scroll handoff, and visualViewport keyboard avoidance.

export type SheetController = {
  readonly toggle: () => void
  readonly snapTo: (detent: "peek" | "half" | "full") => void
  readonly destroy: () => void
}

const MOBILE_QUERY = "(max-width: 820px)"

/** iOS-style logarithmic rubber-band resistance past a drag boundary. */
const rubberBand = (overshoot: number, limit: number) =>
  (overshoot * limit) / (overshoot + limit * 2.2)

type StudioSheet = {
  readonly sheet: HTMLElement
  readonly card: HTMLElement
  readonly feed: HTMLElement
  readonly feedPad: HTMLElement
  readonly foot: HTMLElement
  readonly grip: HTMLElement
}

type AppSheet = {
  readonly sheet: HTMLElement
  readonly grip: HTMLElement
  readonly actions: HTMLElement
  readonly onHidden?: () => void
}

export const attachMobileSheet = (opts: StudioSheet | AppSheet): SheetController => {
  const { sheet, grip } = opts
  const app = "actions" in opts ? opts : null
  const studio = "foot" in opts ? opts : null
  const card = studio?.card ?? sheet
  const feed = studio?.feed ?? sheet
  const mq = matchMedia(app ? "(max-width: 740px)" : MOBILE_QUERY)
  let travel = 0
  let active = false
  let y = 0
  let v = 0
  let rafId = 0
  let dragging = false
  let gestureMode: "none" | "pending" | "sheet" | "feed" = "none"
  let startClientY = 0
  let startClientX = 0
  let startY = 0
  let lastClientY = 0
  let lastTime = 0
  let moved = false
  let lastDragEndAt = 0
  let currentDetent: "peek" | "half" | "full" = "peek"
  let keyboardLift = 0
  let activeTouchId: number | null = null
  let activePointerId: number | null = null

  const metrics = () => {
    const fullH = Math.max(320, sheet.getBoundingClientRect().height)
    const gripH = grip.getBoundingClientRect().height || 22
    const footH = studio?.foot.getBoundingClientRect().height || 92
    const peekH = Math.min(fullH - 40, Math.ceil(gripH + footH + 4))
    const peekY = Math.max(0, fullH - peekH)
    const halfY = Math.max(0, Math.round(fullH * 0.42))

    return { fullH, peekH, peekY, halfY }
  }

  const applyTransform = (nextY: number) => {
    y = nextY

    if (!active) return

    const rounded = Math.round(nextY * 10) / 10
    const kbOffset = Math.round(keyboardLift * 10) / 10
    const sheetY = rounded - kbOffset

    sheet.style.transform = `translate3d(0, ${sheetY}px, 0)`

    if (!studio) {
      sheet.parentElement?.style.setProperty(
        "--sheet-dim",
        String(1 - Math.max(0, y) / Math.max(1, travel)),
      )

      return
    }

    const { foot, feedPad } = studio

    // Counter-translate composer so it stays pinned pixel-perfect to the bottom of the viewport
    // at every frame of Peek -> Half -> Full without layout reflows.
    const footCounter = Math.max(0, rounded)

    foot.style.transform = `translate3d(0, ${-footCounter}px, 0)`
    // Inner spacer inside the scrollable feed lets the user scroll to the last message at Half
    // without inflating feed's outer flex height (which would push foot off-screen at Peek).
    feedPad.style.height = `${Math.round(footCounter)}px`
  }

  const clearTransforms = () => {
    cancelAnimationFrame(rafId)
    rafId = 0
    sheet.style.transform = ""

    if (studio) {
      studio.foot.style.transform = ""
      studio.feedPad.style.height = ""
    } else {
      sheet.parentElement?.style.removeProperty("--sheet-dim")
      delete sheet.dataset.closing
    }
  }

  const cancelSpring = () => {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  const animateTo = (targetY: number, initialVelocityPxPerMs: number) => {
    cancelSpring()

    const settle = () => {
      applyTransform(targetY)
      rafId = 0

      if (app && targetY > 0) {
        clearTransforms()
        app.onHidden?.()
      }
    }

    if (app && matchMedia("(prefers-reduced-motion: reduce)").matches) {
      settle()

      return
    }

    const stiffness = 360
    const damping = 34
    let vel = initialVelocityPxPerMs * 1000
    let prevTs = performance.now()

    const step = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - prevTs) / 1000))

      prevTs = now

      const displacement = y - targetY
      const force = -stiffness * displacement - damping * vel

      vel += force * dt

      const nextY = y + vel * dt

      applyTransform(nextY)

      if (Math.abs(nextY - targetY) < 0.4 && Math.abs(vel) < 8) {
        settle()

        return
      }

      rafId = requestAnimationFrame(step)
    }

    rafId = requestAnimationFrame(step)
  }

  const targetFor = (detent: "peek" | "half" | "full") => {
    const m = metrics()

    return detent === "full" ? 0 : detent === "half" ? m.halfY : m.peekY
  }

  const snapTo = (detent: "peek" | "half" | "full", velPxPerMs = 0) => {
    if (!active) return
    currentDetent = detent
    animateTo(targetFor(detent), velPxPerMs)
  }

  const toggle = () => {
    if (!active || performance.now() - lastDragEndAt < 250) return
    snapTo(currentDetent === "peek" ? "full" : "peek")
  }

  const syncMode = () => {
    const mobile = mq.matches

    if (app) {
      active = mobile

      if (!mobile) clearTransforms()

      return
    }

    if (mobile && !active) {
      active = true
      const m = metrics()

      currentDetent = "peek"
      applyTransform(m.peekY)
    } else if (!mobile && active) {
      active = false
      keyboardLift = 0
      clearTransforms()
    } else if (mobile && active && !dragging && rafId === 0) {
      applyTransform(targetFor(currentDetent))
    }
  }

  let open = false

  const syncOpen = () => {
    if (!app || !mq.matches) return

    const opening = app.actions.getAttribute("aria-expanded") === "true"

    if (opening === open) return
    open = opening

    const reversing = sheet.hasAttribute("data-closing")

    if (opening) {
      delete sheet.dataset.closing
      travel = sheet.offsetHeight + 16

      if (!reversing) applyTransform(travel)
      animateTo(0, 0)
    } else {
      sheet.dataset.closing = ""
      travel = sheet.offsetHeight + 16
      animateTo(travel, Math.max(0, v))
    }

    v = 0
  }

  const beginDrag = (clientX: number, clientY: number, target: EventTarget | null) => {
    if (!active || (app && app.actions.getAttribute("aria-expanded") !== "true")) return false

    if (target instanceof Element && target.closest(app ? "a, input, textarea, select" : "a"))
      return false

    if (!app) cancelSpring()
    startClientX = clientX
    startClientY = clientY
    lastClientY = clientY
    lastTime = performance.now()
    startY = y
    v = 0
    moved = false

    const onHandle = target instanceof Node && grip.contains(target)
    gestureMode = onHandle && !app ? "sheet" : "pending"
    dragging = gestureMode === "sheet"

    return true
  }

  const moveDrag = (
    clientX: number,
    clientY: number,
    target: EventTarget | null,
    preventDefault: () => void,
  ) => {
    if (!active || gestureMode === "none" || gestureMode === "feed") return

    const dx = clientX - startClientX
    const dy = clientY - startClientY

    if (gestureMode === "pending") {
      if (Math.abs(dy) < 7 && Math.abs(dx) < 7) return

      // Horizontal swipe: let browser handle it
      if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        gestureMode = "feed"

        return
      }

      const inFeed = target instanceof Node && feed.contains(target) && !grip.contains(target)

      if (inFeed) {
        const atFull = app || y <= 4
        const atFeedTop = feed.scrollTop <= 1

        if (atFull && (dy < 0 || !atFeedTop)) {
          // User is scrolling inside the chat feed while sheet is expanded
          gestureMode = "feed"

          return
        }
      }

      if (app) {
        cancelSpring()
        travel = sheet.offsetHeight + 16
      }

      // Take over as a sheet drag from this exact point (zero jump!)
      gestureMode = "sheet"
      dragging = true
      startClientY = clientY
      startY = y
      lastClientY = clientY
      lastTime = performance.now()
    }

    if (gestureMode !== "sheet") return

    preventDefault()
    moved = true

    const now = performance.now()
    const dt = Math.max(1, now - lastTime)
    const instV = (clientY - lastClientY) / dt

    v = v * 0.45 + instV * 0.55
    lastClientY = clientY
    lastTime = now

    const peekY = app ? travel : metrics().peekY
    const rawY = startY + (clientY - startClientY)

    let clampedY = rawY

    if (rawY < 0) clampedY = -rubberBand(-rawY, 96)
    else if (rawY > peekY) clampedY = peekY + rubberBand(rawY - peekY, 56)

    applyTransform(clampedY)
  }

  const endDrag = (cancelled = false) => {
    if (!active) return

    const wasSheet = gestureMode === "sheet" && moved

    gestureMode = "none"
    dragging = false
    activeTouchId = null
    activePointerId = null

    if (!wasSheet) return

    lastDragEndAt = performance.now()

    if (app) {
      if (lastDragEndAt - lastTime > 90) v = 0

      if (!cancelled && (v > 0.55 || y + v * 160 > travel * 0.35)) {
        app.actions.setAttribute("aria-expanded", "false")
        app.actions.focus({ preventScroll: true })

        return
      }

      animateTo(0, v)

      v = 0

      return
    }

    const { peekY, halfY } = metrics()

    const stops: ReadonlyArray<{ readonly name: "full" | "half" | "peek"; readonly pos: number }> =
      [
        { name: "full", pos: 0 },
        { name: "half", pos: halfY },
        { name: "peek", pos: peekY },
      ]

    // Fast fling moves decisively one detent in the fling direction; otherwise project with velocity
    let chosen: "full" | "half" | "peek" = currentDetent

    if (v < -0.55) {
      chosen = y > halfY + 24 ? "half" : "full"
    } else if (v > 0.55) {
      chosen = y < halfY - 24 ? "half" : "peek"
    } else {
      const projected = y + v * 160
      let bestDist = Infinity

      for (const s of stops) {
        const d = Math.abs(projected - s.pos)

        if (d < bestDist) {
          bestDist = d
          chosen = s.name
        }
      }
    }

    snapTo(chosen, v)
  }

  // Touch events (iOS Safari + Android Chrome)
  const onTouchStart = (e: TouchEvent) => {
    if (activeTouchId !== null || e.touches.length !== 1) return
    const t = e.touches[0]

    if (t === undefined) return

    if (beginDrag(t.clientX, t.clientY, e.target)) activeTouchId = t.identifier
  }

  const onTouchMove = (e: TouchEvent) => {
    if (activeTouchId === null) return

    if (app && (e.touches.length !== 1 || !e.cancelable)) {
      endDrag(true)

      return
    }

    let match: Touch | undefined

    for (let i = 0; i < e.touches.length; i += 1) {
      const t = e.touches[i]

      if (t !== undefined && t.identifier === activeTouchId) {
        match = t
        break
      }
    }

    if (match === undefined) return
    moveDrag(match.clientX, match.clientY, e.target, () => e.preventDefault())
  }

  const onTouchEnd = (e: TouchEvent) => endDrag(e.type === "touchcancel")

  // Mouse pointer fallback (desktop narrow window / DevTools / Playwright mouse drag)
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "touch" || e.button !== 0 || activePointerId !== null) return

    if (app && !(e.target instanceof Node && grip.contains(e.target))) return

    if (beginDrag(e.clientX, e.clientY, e.target)) {
      activePointerId = e.pointerId

      if (app || gestureMode === "sheet") {
        try {
          ;(app ? grip : card).setPointerCapture(e.pointerId)
        } catch {}
      }
    }
  }

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "touch" || e.pointerId !== activePointerId) return
    moveDrag(e.clientX, e.clientY, e.target, () => e.preventDefault())
  }

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === "touch" || e.pointerId !== activePointerId) return
    endDrag(e.type === "pointercancel")
  }

  // Keep sheet cleanly above the iOS Safari virtual keyboard
  const syncViewport = () => {
    if (!active || app) return
    const vv = window.visualViewport

    if (vv === null) return
    const lift = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)

    keyboardLift = lift > 40 ? lift : 0
    applyTransform(y)
  }

  const observer = app ? new MutationObserver(syncOpen) : null

  if (app) {
    observer?.observe(app.actions, { attributes: true, attributeFilter: ["aria-expanded"] })
    syncMode()
  }

  const footResize =
    studio && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          if (active && !dragging && currentDetent === "peek") {
            cancelSpring()
            applyTransform(metrics().peekY)
          }
        })
      : null

  if (studio) footResize?.observe(studio.foot)

  card.addEventListener("touchstart", onTouchStart, { passive: true })
  card.addEventListener("touchmove", onTouchMove, { passive: false })
  card.addEventListener("touchend", onTouchEnd, { passive: true })
  card.addEventListener("touchcancel", onTouchEnd, { passive: true })
  card.addEventListener("pointerdown", onPointerDown)
  window.addEventListener("pointermove", onPointerMove)
  window.addEventListener("pointerup", onPointerUp)
  window.addEventListener("pointercancel", onPointerUp)
  mq.addEventListener("change", syncMode)
  window.addEventListener("resize", syncMode)
  window.visualViewport?.addEventListener("resize", syncViewport)
  window.visualViewport?.addEventListener("scroll", syncViewport)

  // Initial sync after layout settles
  requestAnimationFrame(syncMode)

  return {
    toggle,
    snapTo: (detent) => {
      if (!active) syncMode()
      snapTo(detent)
    },
    destroy: () => {
      observer?.disconnect()
      footResize?.disconnect()
      cancelSpring()
      clearTransforms()
      card.removeEventListener("touchstart", onTouchStart)
      card.removeEventListener("touchmove", onTouchMove)
      card.removeEventListener("touchend", onTouchEnd)
      card.removeEventListener("touchcancel", onTouchEnd)
      card.removeEventListener("pointerdown", onPointerDown)
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", onPointerUp)
      window.removeEventListener("pointercancel", onPointerUp)
      mq.removeEventListener("change", syncMode)
      window.removeEventListener("resize", syncMode)
      window.visualViewport?.removeEventListener("resize", syncViewport)
      window.visualViewport?.removeEventListener("scroll", syncViewport)
    },
  }
}
