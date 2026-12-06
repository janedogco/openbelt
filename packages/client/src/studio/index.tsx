import { createSignal } from "solid-js"
import { render } from "@solidjs/web"
import { StudioApp } from "./StudioApp.tsx"
import type { StudioBootConfig } from "./types.ts"

declare global {
  interface Window {
    openbeltStudio?: {
      open: () => void
      close: () => void
      toggle: () => void
      destroy: () => void
    }
    openbeltStudioMount?: () => void
    openbeltPage?: AbortController
  }
}

const mount = () => {
  window.openbeltStudio?.destroy()

  const cfgEl = document.getElementById("studio-config")
  const rootEl = document.getElementById("studio-root")
  const headerEl = document.getElementById("studio-header")
  const backEl = document.getElementById("studio-back")
  const bannerEl = document.getElementById("studio-banner")
  const shell = document.querySelector(".ob-shell")

  if (cfgEl === null || rootEl === null || headerEl === null || backEl === null || shell === null)
    return

  const config = JSON.parse(cfgEl.textContent ?? "{}") as StudioBootConfig
  const [isOpen, setIsOpen] = createSignal(false)
  let dispose: (() => void) | undefined
  let requestClose: (() => void) | undefined
  let destroyed = false

  // The address says what is shown: /d/<app> while Studio (the viewer's draft) is open, /a/<app> (live) once it closes.
  const addressAs = (prefix: "a" | "d") => {
    const next = location.pathname.replace(/^\/[ad]\//, `/${prefix}/`)

    if (next !== location.pathname)
      history.replaceState(history.state, "", next + location.search + location.hash)
  }

  const open = () => {
    if (destroyed) return

    shell.classList.add("ag-mode")
    shell.classList.remove("panel-open")
    document.getElementById("panel")?.classList.remove("open")

    const sb = document.getElementById("ob-sb")

    if (sb !== null) sb.inert = false
    setIsOpen(true)
    addressAs("d")

    if (dispose === undefined) {
      dispose = render(
        () => (
          <StudioApp
            config={config}
            headerMount={headerEl}
            backMount={backEl}
            bannerMount={bannerEl}
            isOpen={isOpen}
            onClose={closeRaw}
            registerClose={(fn) => {
              requestClose = fn
            }}
          />
        ),
        rootEl,
      )
    }
  }

  const closeRaw = () => {
    if (destroyed) return

    setIsOpen(false)
    shell.classList.remove("ag-mode")
    document.querySelector(".stage")?.classList.remove("studio-narrow")

    addressAs("a")
    window.dispatchEvent(new CustomEvent("openbelt:studio-refresh"))
  }

  const close = () => {
    if (destroyed) return

    if (requestClose !== undefined) requestClose()
    else closeRaw()
  }

  const toggle = () => {
    if (destroyed) return

    if (shell.classList.contains("ag-mode")) close()
    else open()
  }

  const destroy = () => {
    if (destroyed) return
    destroyed = true
    requestClose = undefined
    setIsOpen(false)
    dispose?.()
    dispose = undefined
    rootEl.innerHTML = ""
    headerEl.innerHTML = ""
    backEl.innerHTML = ""

    if (bannerEl !== null) bannerEl.innerHTML = ""

    if (window.openbeltStudio === handle) delete window.openbeltStudio
  }

  const handle = { open, close, toggle, destroy }

  window.openbeltStudio = handle
  window.openbeltPage?.signal.addEventListener("abort", destroy, { once: true })
  open()
}

window.openbeltStudioMount = mount
