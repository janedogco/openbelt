import { render } from "@solidjs/web"
import { StudioApp } from "./StudioApp.tsx"
import type { StudioBootConfig } from "./types.ts"

declare global {
  interface Window {
    openbeltStudio?: {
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

  if (cfgEl === null || rootEl === null || headerEl === null || backEl === null) return

  const config = JSON.parse(cfgEl.textContent ?? "{}") as StudioBootConfig

  const leave = (result?: "saved" | "discarded") => {
    if (window.openbeltStudio !== handle) return
    const target = new URL(location.href)
    target.pathname = target.pathname.replace(/^\/d\//, "/a/")

    if (result) target.searchParams.set("_ob_studio", result)
    location.replace(target.href)
  }

  const dispose = render(
    () => <StudioApp config={config} headerMount={headerEl} backMount={backEl} onClose={leave} />,
    rootEl,
  )

  const destroy = () => {
    if (window.openbeltStudio !== handle) return
    dispose()
    rootEl.innerHTML = ""
    headerEl.innerHTML = ""
    backEl.innerHTML = ""

    if (window.openbeltStudio === handle) delete window.openbeltStudio
  }

  const handle = { destroy }

  window.openbeltStudio = handle
  window.openbeltPage?.signal.addEventListener("abort", destroy, { once: true })
}

window.openbeltStudioMount = mount
