// Lazy loader for OpenBelt Studio: zero Solid JS is downloaded until the owner clicks Edit,
// presses Cmd/Ctrl+E, or arrives with ?edit=1.
{
  const STUDIO_URL = __STUDIO_SCRIPT_URL__
  const shell = document.querySelector(".ob-shell")
  const editBtn = document.getElementById("name-edit")
  const nameMenu = document.getElementById("name-menu")
  const nameBtn = document.getElementById("name-btn")
  const signal = window.openbeltPage?.signal

  if (shell) {
    const loadBundle = () => {
      if (window.openbeltStudioMount) return Promise.resolve()

      if (!window.__openbeltStudioLoad) {
        const pending = new Promise((resolve, reject) => {
          const s = document.createElement("script")

          s.src = STUDIO_URL
          s.addEventListener("load", () => resolve(undefined), { once: true })
          s.addEventListener("error", () => reject(new Error("Failed to load Studio")), {
            once: true,
          })
          document.head.appendChild(s)
        })

        window.__openbeltStudioLoad = pending
        pending.catch(() => {
          if (window.__openbeltStudioLoad === pending) window.__openbeltStudioLoad = null
        })
      }

      return window.__openbeltStudioLoad
    }

    const loadAndOpen = () => {
      if (signal?.aborted) return

      if (nameMenu) nameMenu.hidden = true
      nameBtn?.setAttribute("aria-expanded", "false")

      if (window.openbeltStudio) {
        window.openbeltStudio.open()

        return
      }

      shell.classList.add("ag-mode")
      shell.classList.remove("panel-open")
      document.getElementById("panel")?.classList.remove("open")
      const sb = document.getElementById("ob-sb")

      if (sb) sb.inert = false

      if (window.openbeltStudioMount) {
        window.openbeltStudioMount()

        return
      }

      void loadBundle()
        .then(() => {
          if (!signal?.aborted && !window.openbeltStudio) window.openbeltStudioMount?.()

          return undefined
        })
        .catch(() => {})
    }

    const toggle = () => {
      if (window.openbeltStudio) window.openbeltStudio.toggle()
      else if (shell.classList.contains("ag-mode")) shell.classList.remove("ag-mode")
      else loadAndOpen()
    }

    editBtn?.addEventListener("click", loadAndOpen, signal ? { signal } : undefined)
    document.addEventListener(
      "keydown",
      (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
          e.preventDefault()
          toggle()
        }
      },
      signal ? { signal } : undefined,
    )

    const cfgEl = document.getElementById("studio-config")

    if (cfgEl) {
      try {
        const cfg = JSON.parse(cfgEl.textContent || "{}")

        if (cfg.initialOpen) loadAndOpen()
      } catch {}
    }
  }
}
