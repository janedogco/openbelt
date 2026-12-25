import { attachMobileSheet } from "../shared/sheet.ts"

const phone = matchMedia("(max-width:740px)")

const reduced = matchMedia("(prefers-reduced-motion: reduce)")

export const bindAppMenu = (launcher: Element, signal?: AbortSignal) => {
  const more = launcher.querySelector(".launch-more")
  const toggle = more?.querySelector("button")
  const menu = more?.querySelector<HTMLElement>("#launch-menu")

  if (!more || !toggle || !menu) return

  const dialog = document.createElement("dialog")
  const grip = document.createElement("div")

  dialog.className = "launch-options"
  dialog.setAttribute("aria-label", "More actions")
  grip.className = "launch-grip"
  grip.ariaHidden = "true"

  const close = () => {
    dialog.close()
    grip.remove()
    more.append(menu)
    dialog.remove()
    launcher
      .querySelector<HTMLElement>('#panel.open [data-act="back"]')
      ?.focus({ preventScroll: true })
  }

  const sheet = attachMobileSheet({ sheet: menu, grip, actions: toggle, onHidden: close })
  const hide = () => toggle.setAttribute("aria-expanded", "false")

  toggle.addEventListener("click", () => {
    if (toggle.getAttribute("aria-expanded") === "true") {
      hide()

      return
    }

    if (phone.matches) {
      menu.prepend(grip)
      dialog.append(menu)
      more.append(dialog)
      dialog.showModal()
    }

    toggle.setAttribute("aria-expanded", "true")
  })
  dialog.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true })
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault()
    e.stopPropagation()
    hide()
  })
  dialog.addEventListener("click", (e) => {
    if (e.target !== dialog) return

    e.stopPropagation()
    hide()
  })
  menu.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest("button,a")) hide()
  })
  launcher.addEventListener("click", (e) => {
    if (e.target instanceof Node && !more.contains(e.target)) hide()
  })
  more.addEventListener("focusout", (e) => {
    if (
      !dialog.open &&
      e instanceof FocusEvent &&
      !(e.relatedTarget instanceof Node && more.contains(e.relatedTarget))
    )
      hide()
  })
  more.addEventListener("keydown", (e) => {
    if (
      e instanceof KeyboardEvent &&
      e.key === "Escape" &&
      toggle.getAttribute("aria-expanded") === "true"
    ) {
      e.preventDefault()
      hide()
      toggle.focus()
    }
  })
  phone.addEventListener(
    "change",
    () => {
      hide()

      if (dialog.open) close()
    },
    signal ? { signal } : undefined,
  )
  signal?.addEventListener("abort", sheet.destroy)
}

export const bindPageMotion = (aside: HTMLElement) => {
  const content = aside.querySelector<HTMLElement>(".launch-content")

  if (!content) return undefined

  let depth = 0
  let start: Touch | undefined
  let offset = 0
  let animation: Animation | undefined
  let preview: HTMLElement | undefined
  let parent: Node | null = null

  const reveal = () => {
    if (!preview) {
      const source = depth === 1 ? content.querySelector(".launch-overview") : parent

      if (!source) return

      preview = document.createElement("div")
      preview.inert = true
      preview.className = "launch-preview"
      preview.style.top = aside.scrollTop + 30 + "px"
      preview.style.height = aside.clientHeight - 30 + "px"
      preview.append(depth === 1 ? source.cloneNode(true) : source)

      preview.querySelector("#launch-menu")?.remove()

      for (const node of preview.querySelectorAll("[id]")) node.removeAttribute("id")

      aside.append(preview)
    }

    const progress = Math.min(1, offset / aside.clientWidth)
    preview.style.clipPath = "inset(0 " + (1 - progress) * 100 + "% 0 0)"
    preview.style.opacity = String(0.55 + 0.45 * progress)
  }

  const animate = (x: number, opacity: number) => {
    animation?.cancel()
    content.style.transform = ""

    if (reduced.matches) return

    animation = content.animate(
      [
        { transform: "translateX(" + x + "px)", opacity },
        { transform: "translateX(0)", opacity: 1 },
      ],
      { duration: phone.matches ? 230 : 165, easing: "cubic-bezier(.2,.8,.2,1)" },
    )
  }

  const reset = () => {
    preview?.remove()
    preview = undefined

    if (offset) animate(offset, 1)
    offset = 0
    start = undefined
  }

  content.addEventListener(
    "touchstart",
    (e) => {
      reset()

      if (!phone.matches || !depth || e.touches.length !== 1) return

      if (
        e.target instanceof Element &&
        e.target.closest("input,textarea,select,pre,[contenteditable]")
      )
        return

      const touch = e.touches[0]

      if (touch && touch.clientX > 20) start = touch
    },
    { passive: true },
  )
  content.addEventListener(
    "touchmove",
    (e) => {
      const touch = e.touches[0]

      if (!start || !touch) return

      if (e.touches.length !== 1 || !e.cancelable) return reset()

      const dx = touch.clientX - start.clientX
      const dy = touch.clientY - start.clientY

      if (!offset && Math.abs(dx) < 7 && Math.abs(dy) < 7) return

      if (!offset && dx <= Math.abs(dy) * 1.2) return reset()

      e.preventDefault()
      e.stopPropagation()
      animation?.cancel()
      offset = Math.max(0, dx)

      if (!reduced.matches) {
        reveal()
        content.style.transform = "translateX(" + offset + "px)"
      }
    },
    { passive: false },
  )
  content.addEventListener("touchcancel", reset)
  content.addEventListener("touchend", () => {
    if (offset > Math.min(100, aside.clientWidth * 0.25)) {
      offset = 0
      content.querySelector<HTMLElement>('[data-act="back"]')?.click()
    }

    reset()
  })

  return {
    remember: () => {
      parent = phone.matches
        ? (content.querySelector("#panel.open")?.cloneNode(true) ?? null)
        : null
    },
    move: (next: number) => {
      const direction = next < depth ? -1 : 1
      depth = next

      if (!aside.offsetWidth) return

      const distance = phone.matches ? aside.clientWidth * (preview ? 0.08 : 0.24) : 24

      animate(distance * direction, preview ? 0.8 : 0.28)
    },
  }
}
