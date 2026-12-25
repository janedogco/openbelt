{
  const init = () => {
    window.openbeltFrame?.abort()
    window.openbeltFrame = new AbortController()

    const signal = window.openbeltFrame.signal
    const launcher = document.querySelector("dialog.launcher")
    const frame = (launcher ?? document).querySelector("iframe")
    const controller = window.openbeltFrame
    launcher?.addEventListener("close", () => controller.abort(), { once: true })

    if (!frame) return

    const origin = frame.dataset.origin || new URL(frame.dataset.src ?? "", location.href).origin
    const app = location.pathname.split("/")[2] ?? ""
    const named = document.title

    const launchPath =
      launcher && location.pathname.startsWith("/_apps/")
        ? location.pathname + location.search
        : null

    // The frame's own focus() alone leaves the keys with this page in Chrome: its window's (one of the few calls another origin's window takes) moves them in.
    const focus = () => {
      if (document.activeElement === document.body || document.activeElement === frame) {
        frame.focus()
        frame.contentWindow?.focus()
      }
    }

    let revealed = false

    const reveal = () => {
      if (revealed) return

      revealed = true
      frame.classList.add("ready")
    }

    const targetSrc = (frame.dataset.src ?? "") + location.hash

    if (frame.getAttribute("src") !== targetSrc) {
      frame.src = targetSrc
    }

    focus()

    if (frame.dataset.obLoaded === "1") {
      reveal()
    }

    frame.addEventListener(
      "load",
      () => {
        frame.dataset.obLoaded = "1"
        reveal()
        focus()
      },
      { signal },
    )

    if (!launcher) {
      const fallbackReveal = setTimeout(reveal, 800)

      signal.addEventListener("abort", () => clearTimeout(fallbackReveal))
    } else if (!launcher.hasAttribute("data-from")) {
      // A direct link can finish loading its iframe before the host script runs.
      if (document.readyState === "complete") reveal()
      else addEventListener("load", reveal, { once: true, signal })
    }

    addEventListener(
      "openbelt:theme",
      (e) => {
        try {
          frame.contentWindow?.postMessage(
            { openbelt: "theme", value: /** @type {CustomEvent} */ (e).detail },
            origin,
          )
        } catch {}
      },
      { signal },
    )

    // WebMCP: agents read this page's tools, so the app's functions are registered here and each call goes to the app's /sdk.js,
    // which runs it as the viewer. A page that says hello replaces the tools of the page before it.
    const tools = document.modelContext || navigator.modelContext
    const registerTool = tools?.registerTool

    if (tools && typeof registerTool === "function") {
      /** @type {AbortController | null} */
      let current = null
      let calls = 0

      /** @type {Map<number, (value: object) => void>} */
      const waiting = new Map()

      /** @param {Record<string, unknown>} body */
      const send = (body) =>
        frame.contentWindow?.postMessage({ openbelt: "webmcp", ...body }, origin)

      /**
       * @param {string} name
       * @param {object | null} input
       * @returns {Promise<object>}
       */
      const call = (name, input) =>
        new Promise((resolve) => {
          const id = ++calls

          const late = setTimeout(() => {
            waiting.delete(id)
            resolve({
              error:
                name +
                " got no answer from the app's page in 60 s: it has left the page, or the page has no /sdk.js",
              code: "no_answer",
            })
          }, 60000)

          waiting.set(id, (value) => {
            clearTimeout(late)
            resolve(value)
          })
          send({ op: "call", id, name, input })
        })

      addEventListener(
        "message",
        (e) => {
          if (
            e.source !== frame.contentWindow ||
            e.origin !== origin ||
            !e.data ||
            e.data.openbelt !== "webmcp"
          ) {
            return
          }

          if (e.data.op === "hello") {
            if (current) current.abort()

            current = null
            send({ op: "list" })
          }

          if (e.data.op === "result") {
            const done = waiting.get(e.data.id)

            waiting.delete(e.data.id)

            if (done) done(e.data.value)
          }

          if (e.data.op !== "tools" || !Array.isArray(e.data.tools)) return

          if (current) current.abort()

          current = new AbortController()

          for (const t of e.data.tools) {
            try {
              Promise.resolve(
                registerTool.call(
                  tools,
                  {
                    name: String(t.name),
                    description: String(t.description),
                    inputSchema: t.inputSchema,
                    ...(t.readOnly ? { annotations: { readOnlyHint: true } } : {}),
                    execute: (input) => call(String(t.name), input),
                  },
                  { signal: current.signal },
                ),
              ).catch(() => {})
            } catch {}
          }
        },
        { signal },
      )
      signal.addEventListener("abort", () => {
        if (current) current.abort()

        current = null
      })
    }

    addEventListener(
      "message",
      (e) => {
        if (e.source !== frame.contentWindow || e.origin !== origin) return

        if (e.data && e.data.openbelt === "palette") {
          if (window.openbeltPalette) window.openbeltPalette.open()

          return
        }

        if (frame.parentElement?.dataset.previewing) return

        if (e.data?.openbelt === "paint") {
          reveal()

          return
        }

        const page = e.data && e.data.openbelt === "page" ? e.data : null

        if (page === null) return

        if (!launcher?.querySelector(".launch-splash")) {
          frame.dataset.obLoaded = "1"
          reveal()
        }

        if (!launchPath && typeof page.title === "string")
          document.title = page.title.trim().slice(0, 200) || named

        const at = page.at

        if (typeof at !== "string" || !at.startsWith("/") || at.startsWith("//")) return

        // The live preview can report its first page after Studio has opened.
        const base = (location.pathname.startsWith("/d/") ? "/d/" : "/a/") + app

        const to = new URL(
          base + (at.startsWith("/?") || at.startsWith("/#") || at === "/" ? at.slice(1) : at),
          location.href,
        )

        if (
          to.origin !== location.origin ||
          (to.pathname !== base && !to.pathname.startsWith(base + "/"))
        ) {
          return
        }

        const next = at === "/" && launchPath ? launchPath : to.pathname + to.search + to.hash

        if (next !== location.pathname + location.search + location.hash) {
          history.replaceState(history.state, "", next)
        }
      },
      { signal },
    )
  }

  init()
}
