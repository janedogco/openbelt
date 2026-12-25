{
  /** @param {typeof __REPORTER_CFG__} cfg */
  const init = (cfg) => {
    if (window.__openbelt) return

    const parts = location.pathname.split("/")
    const base = parts[1] === "_preview" && parts[2] ? "/_preview/" + parts[2] : ""
    const root = location.origin + base + "/"
    const doc = location.href.split("#")[0] ?? ""

    /**
     * @param {string} url
     * @param {number} line
     * @param {number} col
     */
    const fix = (url, line, col) =>
      url === doc && line === cfg.at[0] && col >= cfg.at[1] + cfg.at[2] ? col - cfg.at[2] : col

    /** @param {string} url */
    const short = (url) => {
      const u = url.split(/[?#]/)[0] ?? ""

      if (!u.startsWith(root)) return u.replace(location.origin, "")

      const file = u.slice(root.length)

      return file === "" || file.endsWith("/") ? file + "index.html" : file
    }

    /**
     * @param {string} url
     * @param {number | string} line
     * @param {number | string} col
     */
    const place = (url, line, col) => short(url) + ":" + line + ":" + fix(url, +line, +col)

    /** @param {string | undefined} stack */
    const firstAt = (stack) => {
      const m = /(https?:\/\/[^\s()]+?):(\d+):(\d+)/.exec(stack || "")

      return m && m[1] && m[2] && m[3] ? place(m[1], m[2], m[3]) : ""
    }

    /** @param {unknown} v */
    const text = (v) => {
      if (v instanceof Error) return v.name + ": " + v.message

      if (typeof v === "string") return v

      try {
        return JSON.stringify(v)
      } catch {
        return String(v)
      }
    }

    /** @type {Set<string>} */
    const seen = new Set()

    /**
     * @param {string} kind
     * @param {string} message
     * @param {string} at
     * @param {string | null} [trace]
     */
    const send = (kind, message, at, trace) => {
      /** @type {{ kind: string; message: string; page: string; version: string; at?: string; trace?: string }} */
      const body = {
        kind,
        message: message.slice(0, 1000),
        page: location.pathname + location.search,
        version: cfg.v,
      }

      if (at) body.at = at

      if (trace) body.trace = trace

      const key = kind + " " + body.message + " " + at

      if (seen.has(key) || seen.size >= 20) return

      seen.add(key)

      try {
        fetch(base + "/_log", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          keepalive: true,
        }).catch(() => {})
      } catch {}
    }

    // The SDK brings an open page the next version. A page whose own script broke may never have loaded it, and would stay broken
    // through every fix: after its first error it loads it (again: nothing happens).
    const listen = () => {
      import(location.origin + "/sdk.js").catch(() => {})
    }

    window.__openbelt = {
      report: (message, trace) => send("sdk", message, "", trace),
      version: cfg.v,
      autoUpdate: cfg.au,
    }

    addEventListener(
      "error",
      (e) => {
        const t = e.target

        if (t && t !== window) {
          const url =
            "src" in t && typeof t.src === "string" && t.src
              ? t.src
              : "href" in t && typeof t.href === "string" && t.href
                ? t.href
                : ""

          if (url) {
            if ("src" in t) listen()

            return send("load", "failed to load " + short(url), "")
          }
        }

        listen()

        const at = e.filename ? place(e.filename, e.lineno, e.colno) : firstAt(e.error?.stack)

        send("error", e.message || "Uncaught error", at)
      },
      true,
    )

    addEventListener("unhandledrejection", (e) => {
      const r = /** @type {{ openbeltReported?: boolean; stack?: string } | null | undefined} */ (
        e.reason
      )

      if (r && r.openbeltReported) return

      listen()
      send("unhandledrejection", "Uncaught (in promise) " + text(r), firstAt(r?.stack))
    })

    const original = console.error

    console.error = function (...args) {
      original.apply(console, args)

      if (
        args.some(
          (a) => a && typeof a === "object" && "openbeltReported" in a && a.openbeltReported,
        )
      )
        return

      const err = args.find((a) => a instanceof Error)

      const at = firstAt(
        err ? err.stack : String(new Error().stack).split("\n").slice(2).join("\n"),
      )

      send("console.error", "console.error: " + args.map(text).join(" "), at)
    }
  }

  init(__REPORTER_CFG__)
}
