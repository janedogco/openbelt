// Load Studio on the draft route and reuse its bundle when reopening the editor.
{
  const STUDIO_URL = __STUDIO_SCRIPT_URL__
  const shell = document.querySelector(".ob-shell")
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

    document.addEventListener(
      "keydown",
      (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
          e.preventDefault()
          document.getElementById("st-done")?.click()
        }
      },
      signal ? { signal } : undefined,
    )

    loadAndOpen()
  }
}
