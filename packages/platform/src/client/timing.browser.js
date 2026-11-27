{
  const init = () => {
    if (
      window.__openbeltTiming ||
      !window.performance ||
      !performance.getEntriesByType ||
      !window.fetch
    )
      return

    window.__openbeltTiming = true
    let hidden = document.visibilityState !== "visible"

    addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") hidden = true
    })

    /** @param {number} n */
    const ms = (n) => Math.max(0, Math.round((n || 0) * 10) / 10)

    /** @param {string} url */
    const named = (url) => {
      const u = url.split(/[?#]/)[0] ?? ""

      return u.startsWith(location.origin) ? u.slice(location.origin.length) || "/" : u
    }

    /** @param {PerformanceResourceTiming} e */
    const traced = (e) => {
      const s = (e.serverTiming || []).find((t) => t.name === "traceparent")

      return s ? s.description.slice(0, 60) : undefined
    }

    /** @param {PerformanceResourceTiming} e */
    const entry = (e) => ({
      name: named(e.name).slice(0, 300),
      kind: (e.initiatorType || "navigation").slice(0, 30),
      protocol: e.nextHopProtocol ? e.nextHopProtocol.slice(0, 20) : undefined,
      at: [
        e.startTime,
        e.redirectStart,
        e.redirectEnd,
        e.fetchStart,
        e.domainLookupStart,
        e.domainLookupEnd,
        e.connectStart,
        e.secureConnectionStart,
        e.connectEnd,
        e.requestStart,
        e.responseStart,
        e.responseEnd,
      ].map(ms),
      bytes: typeof e.transferSize === "number" ? e.transferSize : undefined,
      trace: traced(e),
    })

    let sent = false

    const send = () => {
      const nav = /** @type {PerformanceNavigationTiming | undefined} */ (
        performance.getEntriesByType("navigation")[0]
      )

      if (sent || !nav) return

      sent = true
      const c = navigator.connection || {}
      const paint = performance.getEntriesByName("first-contentful-paint")[0]

      const resources = /** @type {PerformanceResourceTiming[]} */ (
        performance.getEntriesByType("resource")
      )

      const body = {
        now: ms(performance.now()),
        page: named(location.href).slice(0, 300),
        hidden,
        nav: Object.assign(entry(nav), {
          type: nav.type.slice(0, 20),
          redirects: nav.redirectCount || 0,
          interactive: ms(nav.domInteractive),
          ready: ms(nav.domContentLoadedEventEnd),
          loaded: ms(nav.loadEventEnd),
          paint: paint ? ms(paint.startTime) : undefined,
        }),
        resources: resources.slice(0, 150).map(entry),
        connection: typeof c.effectiveType === "string" ? c.effectiveType.slice(0, 10) : undefined,
        rtt: typeof c.rtt === "number" ? c.rtt : undefined,
        downlink: typeof c.downlink === "number" ? c.downlink : undefined,
      }

      try {
        fetch("/_timing", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          keepalive: true,
          credentials: "same-origin",
        }).catch(() => {})
      } catch {}
    }

    let seen = -1
    let still = 0
    let waited = 0

    const settle = () => {
      const now = performance.getEntriesByType("resource").length

      still = now === seen ? still + 1 : 0
      seen = now
      waited += 500

      if (still >= 2 || waited >= 15000) send()
      else setTimeout(settle, 500)
    }

    const start = () => setTimeout(settle, 500)

    if (document.readyState === "complete") start()
    else addEventListener("load", start, { once: true })

    addEventListener("pagehide", send, { once: true })
  }

  init()
}
