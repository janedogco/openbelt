import baseCss from "../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../brand/css/tokens.css" with { type: "text" }
import { CONNECTION_LABELS } from "./home.ts"
import { TOAST_CSS } from "./toast.ts"
import wordmarkSvg from "../../../brand/logo/openbelt.svg" with { type: "text" }

const UPDATE_ICON =
  '<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>'

const SHEET_CSS = (() => {
  const blocks = [...tokensCss.matchAll(/:root(?:\[data-theme="light"\])? \{([^}]*)\}/g)]
  const dark = blocks[0]?.[1] ?? ""
  const light = blocks[1]?.[1] ?? ""

  const scrim = [...componentsCss.matchAll(/^\.scrim(?:\.open)? \{[^}]*\}/gm)]
    .map((m) => m[0])
    .join("\n")

  // The page's reduced motion (base.css) doesn't reach into the sheet's shadow root.
  const still =
    /^@media \(prefers-reduced-motion: reduce\) \{\n[^@]*?\n\}$/m.exec(baseCss)?.[0] ?? ""

  return `:host { all: initial; ${dark} }
@media (prefers-color-scheme: light) { :host { ${light} } }
:host([data-theme="dark"]) { ${dark} }
:host([data-theme="light"]) { ${light} }
${scrim}
.scrim { z-index: 2147483647; background: color-mix(in srgb, var(--openbelt-color-neutral) 64%, transparent); }
@media (prefers-color-scheme: light) { .scrim { background: color-mix(in srgb, var(--openbelt-color-primary) 32%, transparent); } }
${TOAST_CSS}
.toast { z-index: 2147483647; }
.toast.toast-status { box-shadow: 0 0 0 0.5px var(--openbelt-color-border-strong), 0 12px 32px rgb(0 0 0 / 0.22); }
.toast:focus { outline: none; }
${still}`
})()

const TEMPLATE = `// OpenBelt SDK: import { db, env, appUrl, theme, tools, device } from "/sdk.js"
const workspaceHost = __WORKSPACE_HOST__
// An app's host is <app>--<workspace host>, on the workspace's host and on the public one (<app>--<workspace>.<public host>).
const appSeparator = "--"
const own = location.host.endsWith(appSeparator + workspaceHost) ? location.host.slice(0, -workspaceHost.length - appSeparator.length) : null
const [, under, named] = location.pathname.split("/")

const SDK_VERSION = "__SDK_VERSION__"

export const env = under === "_preview" && named ? decodeURIComponent(named) : null

const previewPath = env === null ? "" : "/_preview/" + encodeURIComponent(env)

const request = async (base, path, init = {}) => {
  const method = init.method || "GET"
  const label = method + " " + (base === previewPath ? "" : base) + path
  const fail = (error) => {
    error.openbeltReported = true
    globalThis.__openbelt?.report(label + " failed: " + error.message, error.trace)

    return error
  }
  let response

  try {
    // A busy OpenBelt refuses a request before doing any of it (x-openbelt-busy), so any request, a write too, can be sent again: after
    // Retry-After, spread out so the pages it refused don't all come back at once, three times at most.
    for (let attempt = 0; ; attempt++) {
      response = await (init.send || fetch)(base + path, init)

      if (response.status !== 503 || !response.headers.get("x-openbelt-busy") || attempt >= 3) break

      const after = Number(response.headers.get("retry-after")) || 1

      await new Promise((resolve) => setTimeout(resolve, after * 1000 * (0.5 + Math.random()) * (attempt + 1)))
    }
  } catch (cause) {
    if (cause && cause.name === "AbortError") {
      const error = new Error(label + " was cancelled (its signal aborted) (trace none)")

      error.status = 0
      error.code = "aborted"
      error.trace = null
      throw error
    }

    const error = new Error("couldn't reach OpenBelt: " + cause.message + " (trace none)")

    error.status = 0
    error.code = "unreachable"
    error.trace = null
    throw fail(error)
  }

  const trace = response.headers.get("x-openbelt-trace")
  const body = await response.json().catch(() => null)

  if (!response.ok) {
    const message = (body && body.error) || response.status + " " + response.statusText
    const rule = response.status === 403 && body && body.rule
    const hint = body && body.hint ? " (" + body.hint + ")" : ""
    const error = new Error(message + hint + " (trace " + trace + ")")

    error.status = response.status
    error.code = (body && body.code) || null
    error.trace = trace

    if (body && body.seq !== undefined) error.seq = body.seq
    if (body && body.fix) error.fix = body.fix
    if (body && body.url) error.url = withReturn(body.url)

    if ((error.code === "needs_token" || error.code === "needs_consent") && error.url && path.startsWith("/_fn/")) {
      showSheet({ ...error, tool: "chatgpt" })
    }

    if (rule) {
      error.rule = rule
      error.openbeltReported = true
      throw error
    }

    throw fail(error)
  }

  return body
}

const queryOf = (options) => {
  const query = new URLSearchParams()

  for (const [key, value] of Object.entries(options ?? {})) {
    if (value !== undefined && value !== null) query.set(key, String(value))
  }

  return query.size > 0 ? "?" + query : ""
}

const json = (method, data) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
})

const connections = new Map()

const autoUpdateEnabled = () => globalThis.__openbelt?.autoUpdate !== false

let pendingUpdate = null
let dismissedUpdate = null
let updateToast = null

const closeUpdateToast = () => {
  if (!updateToast) return

  updateToast.close()
  updateToast = null
}

const showUpdateToast = (version, message) => {
  pendingUpdate = { version, message }

  if (dismissedUpdate === version) return

  if (!document.body) {
    addEventListener(
      "DOMContentLoaded",
      () => {
        if (pendingUpdate) showUpdateToast(pendingUpdate.version, pendingUpdate.message)
      },
      { once: true },
    )

    return
  }

  if (updateToast) return

  const host = document.createElement("openbelt-update")
  const root = host.attachShadow({ mode: "open" })
  const syncTheme = () => {
    host.dataset.theme = theme.current
  }
  const style = document.createElement("style")
  style.textContent = ${JSON.stringify(SHEET_CSS)}
  const toast = document.createElement("aside")
  toast.className = "toast toast-status"
  toast.setAttribute("role", "status")
  toast.innerHTML = ${JSON.stringify(UPDATE_ICON)}
  const title = document.createElement("span")
  title.className = "toast-title"
  title.textContent = "Update available"
  const actions = document.createElement("div")
  actions.className = "toast-actions"
  const later = document.createElement("button")
  later.type = "button"
  later.className = "btn btn-ghost"
  later.textContent = "Later"
  const reload = document.createElement("button")
  reload.type = "button"
  reload.className = "btn btn-primary"
  reload.textContent = "Reload"
  const close = () => {
    removeEventListener("openbelt:theme", syncTheme)
    host.remove()
    if (updateToast && updateToast.host === host) updateToast = null
  }

  later.onclick = () => {
    dismissedUpdate = pendingUpdate ? pendingUpdate.version : version
    close()
  }
  reload.onclick = () => {
    reload.disabled = true
    later.disabled = true
    reload.setAttribute("aria-busy", "true")
    location.reload()
  }
  actions.append(later, reload)
  toast.append(title, actions)
  root.append(style, toast)
  syncTheme()
  addEventListener("openbelt:theme", syncTheme)
  document.body.append(host)
  updateToast = { host, close }
}

addEventListener("openbelt:autoUpdate", (event) => {
  if (event.detail !== true || pendingUpdate === null) return

  const next = pendingUpdate

  pendingUpdate = null
  dismissedUpdate = null
  closeUpdateToast()

  if (next.message) deployed(next.message)
  else location.reload()
})

const reloadForNewSdk = async () => {
  const health = await fetch("/_health", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null), () => null)
  const served = health?.sdk

  if (served === undefined || served === SDK_VERSION) return

  if (!autoUpdateEnabled()) {
    showUpdateToast("sdk:" + served, null)

    return
  }

  try {
    if (sessionStorage.getItem("openbelt-sdk-reload") === served) return

    sessionStorage.setItem("openbelt-sdk-reload", served)
  } catch {
    return
  }

  location.reload()
}

// A deploy that changed only this page's linked stylesheets, or only the text of elements with an id in its HTML, is applied in
// place, keeping what was typed, the scripts' state and the scroll. Anything else (scripts, structure, other files, a page that
// isn't on the version the deploy replaced) reloads. The deploy's message carries the changed files and the page's text before and after.
const fileOf = (url) => decodeURIComponent(new URL(url, location.href).pathname.slice(previewPath.length + 1))

const pageFile = () => {
  const file = fileOf(location.href)

  return file === "" || file.endsWith("/") ? file + "index.html" : file
}

const parsed = (html) => new DOMParser().parseFromString(html, "text/html").documentElement

const textOnly = (element) => [...element.childNodes].every((node) => node.nodeType === Node.TEXT_NODE)

// Fills patches with the changes from before to after this page can make itself; false when one can't be made in place.
const patchable = (before, after, patches) => {
  if (before.nodeType !== after.nodeType) return false

  if (before.nodeType === Node.COMMENT_NODE) return true

  if (before.nodeType === Node.TEXT_NODE) return before.data === after.data

  if (before.nodeType !== Node.ELEMENT_NODE) return true

  if (before.localName !== after.localName || before.attributes.length !== after.attributes.length) return false

  for (const attribute of before.attributes) if (after.getAttribute(attribute.name) !== attribute.value) return false

  if (before.textContent !== after.textContent && textOnly(before) && textOnly(after)) {
    if (before.localName === "script") return false

    const live =
      before.localName === "style"
        ? [...document.querySelectorAll("style")].find((style) => style.textContent === before.textContent)
        : before.localName === "title"
          ? document.querySelector("title")
          : before.id && document.getElementById(before.id)

    if (!live || live.textContent !== before.textContent) return false

    patches.push(() => (live.textContent = after.textContent))

    return true
  }

  if (before.childNodes.length !== after.childNodes.length) return false

  return [...before.childNodes].every((child, i) => patchable(child, after.childNodes[i], patches))
}

const patchedInPlace = async ({ version, from, changed, pages }) => {
  const own = globalThis.__openbelt

  if (own?.version === undefined || own.version !== from || !Array.isArray(changed)) return false

  const page = pageFile()
  const sheets = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(
    (link) => new URL(link.href).origin === location.origin && changed.includes(fileOf(link.href)),
  )

  if (changed.some((path) => path !== page && !sheets.some((link) => fileOf(link.href) === path))) return false

  const patches = []

  if (changed.includes(page)) {
    const text = pages?.[page]

    if (!text || !patchable(parsed(text.before), parsed(text.after), patches)) return false
  }

  // The new stylesheet loads beside the old one, which goes once it has: no flash of an unstyled page.
  await Promise.all(
    sheets.map(
      (link) =>
        new Promise((resolve, reject) => {
          const fresh = link.cloneNode()

          const url = new URL(link.href)

          url.search = "?v=" + encodeURIComponent(version)
          fresh.href = url.href
          fresh.onload = () => resolve(link.remove())
          fresh.onerror = reject
          link.after(fresh)
        }),
    ),
  )

  for (const patch of patches) patch()

  own.version = version

  return true
}

let deploys = Promise.resolve()

const deployed = (message) => {
  if (message.version != null && !autoUpdateEnabled()) {
    showUpdateToast(message.version, message)

    return
  }

  deploys = deploys
    .then(() => patchedInPlace(message))
    .then(
      (patched) => patched || location.reload(),
      () => location.reload(),
    )
}

const connection = (base) => {
  const existing = connections.get(base)

  if (existing) return existing

  const conn = { listeners: new Map(), queries: new Map(), socket: null, seq: null, firstSeq: null, replayed: null, ready: null, opened: false, hiddenMs: null, parked: false }
  let markReady
  let hiding = null

  conn.ready = new Promise((resolve) => (markReady = resolve))
  connections.set(base, conn)

  const connect = () => {
    if (conn.parked) return

    const scheme = location.protocol === "https:" ? "wss:" : "ws:"
    // batch=1: messages sent together arrive as one {type: "batch", messages} frame (a replay of thousands, as few frames).
    const since = conn.seq === null ? "?batch=1" : "?batch=1&since=" + conn.seq
    const socket = new WebSocket(scheme + "//" + location.host + base + "/_ws" + since)

    conn.socket = socket

    conn.replayed = conn.replayed ?? new Set()

    // A socket that stops hearing anything is ended and opened again with ?since=: the server answers "ping" with "pong" without
    // waking the app, so silence means the connection is gone without a close (an engine dropping a stream it cancelled, a proxy
    // forgetting it). The pings also keep a proxy that closes idle connections (a minute, often) from closing this one.
    let heard = Date.now()

    const beat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return

      if (Date.now() - heard > 40_000) return socket.close(4000, "silent")

      socket.send("ping")
    }, 15_000)

    socket.onmessage = (event) => {
      heard = Date.now()

      if (event.data === "pong") return

      const parsed = JSON.parse(event.data)

      for (const message of parsed.type === "batch" ? parsed.messages : [parsed]) handle(message)
    }

    const handle = (message) => {
      if (message.type === "hello") {
        // Where the first socket's live changes start: a later socket asks for what it missed with ?since=, so only the first can leave a gap.
        conn.firstSeq ??= message.seq
        conn.seq = Math.max(conn.seq ?? 0, message.seq)
        conn.hiddenMs = message.hiddenMs ?? null
        conn.replayed = null
        markReady()

        if (base === previewPath && conn.opened) {
          reloadForNewSdk()

          if (
            message.version &&
            globalThis.__openbelt?.version &&
            message.version !== globalThis.__openbelt.version &&
            !autoUpdateEnabled()
          ) {
            showUpdateToast(message.version, null)
          }
        }

        conn.opened = true

        for (const [sub, query] of conn.queries) socket.send(JSON.stringify({ type: query.kind === "aggregate" ? "watch_aggregate" : "watch", sub, name: query.name, input: query.input }))
      }

      if (message.type === "query") conn.queries.get(message.sub)?.on(message)

      if (message.type === "reload" && base === previewPath) deployed(message)

      if (message.type === "change") {
        if (conn.replayed !== null) {
          if (conn.replayed.has(message.doc.seq)) return

          conn.replayed.add(message.doc.seq)
        } else {
          conn.seq = Math.max(conn.seq ?? 0, message.doc.seq)
        }

        for (const listener of conn.listeners.get(message.doc.collection) ?? []) {
          listener({ op: message.op, doc: message.doc })
        }
      }
    }
    socket.onclose = (event) => {
      clearInterval(beat)

      if (event.code === 4403) return location.reload()

      if (!conn.parked) setTimeout(connect, 1000)
    }
  }

  // An open socket keeps its app in memory on the server. A tab hidden for a while (hiddenMs, from the hello) lets it go; shown
  // again, it connects with ?since= and gets what changed meanwhile, as after a dropped connection.
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hiding)

    if (document.visibilityState === "hidden") {
      if (conn.hiddenMs === null) return

      hiding = setTimeout(() => {
        conn.parked = true
        conn.socket?.close(1000, "the tab is hidden")
      }, conn.hiddenMs)

      return
    }

    if (conn.parked) {
      conn.parked = false
      connect()
    }
  })

  connect()

  return conn
}

if (own !== null) connection(previewPath)

const applied = (docs, { op, doc }) => {
  const i = docs.findIndex((d) => d.id === doc.id)

  if (i !== -1 && docs[i].seq >= doc.seq) return null

  if (op === "delete") return i === -1 ? null : docs.toSpliced(i, 1)

  return i === -1 ? [doc, ...docs] : docs.with(i, doc)
}

const appApi = (base) => ({
  collection(name) {
    const path = "/_db/" + name
    const one = (id) => path + "/" + encodeURIComponent(id)

    const subscribe = (listener) => {
      const { listeners } = connection(base)

      listeners.set(name, [...(listeners.get(name) ?? []), listener])

      return () => listeners.set(name, (listeners.get(name) ?? []).filter((l) => l !== listener))
    }

    const list = (options) => request(base, path + queryOf(options))

    return {
      add: (data) => request(base, path, json("POST", data)),
      get: (id) => request(base, one(id), { headers: { "x-openbelt-missing": "null" } }),
      set: (id, data, options) => request(base, one(id) + queryOf(options), json("PUT", data)),
      update: (id, patch, options) => request(base, one(id) + queryOf(options), json("PATCH", patch)),
      delete: (id, options) => request(base, one(id) + queryOf(options), { method: "DELETE" }),
      list,
      subscribe,
      watch(listener, options = {}) {
        const onError =
          options.onError ?? ((error) => console.error("watch(" + JSON.stringify(name) + ") failed:", error))
        let docs = null
        let early = []
        let stopped = false

        const off = subscribe((change) => {
          if (docs === null) return void early.push(change)

          const next = applied(docs, change)

          if (next !== null && !stopped) {
            docs = next
            listener(docs, change)
          }
        })

        // Every document, and the data's seq when the read began (x-openbelt-seq on its first page).
        const read = async () => {
          let all = []
          let cursor = null
          let seq = null

          const send = (url, init) =>
            fetch(url, init).then((response) => {
              seq ??= Number(response.headers.get("x-openbelt-seq") ?? NaN)

              return response
            })

          do {
            const page = await request(base, path + queryOf({ limit: 1000, cursor }), { send })

            all = all.concat(page.docs)
            cursor = page.cursor
          } while (cursor !== null && !stopped)

          for (const change of early) all = applied(all, change) ?? all

          early = []

          return { all, seq }
        }

        const same = (a, b) => a.length === b.length && a.every((doc, i) => doc.id === b[i].id && doc.seq === b[i].seq)

        // The read goes out while the socket opens, not after its hello: the page shows its documents a few round trips sooner. A
        // change made between the read and the first socket's hello reaches neither, so then it reads once more.
        const load = async () => {
          const conn = connection(base)
          const first = await read()

          if (stopped) return

          docs = first.all
          listener(docs, null)

          await conn.ready

          if (stopped || first.seq >= conn.firstSeq) return

          const shown = docs

          docs = null

          const again = await read()

          docs = again.all

          if (!stopped && !same(shown, docs)) listener(docs, null)
        }

        load().catch((error) => {
          off()

          if (!stopped) onError(error)
        })

        return () => {
          stopped = true
          off()
        }
      },
    }
  },
  collections: () => request(base, "/_db"),
  // The app's function (functions/<name>.js), run on OpenBelt for whoever is viewing: its result.
  // key: an idempotency key (the same key within 24h answers from the first run that went ok).
  fn: (name, input = null, options = {}) => {
    const init = json("POST", input)

    if (options.key !== undefined) init.headers["x-openbelt-key"] = String(options.key)

    return request(base, "/_fn/" + encodeURIComponent(name), init)
  },
  // A query (openbelt.json kind "query"): await it for its result once, or watch(cb) for every
  // result as the data it reads changes. Refused when the function isn't a query.
  query: (name, input = null) => liveValue(base, name, input, "query"),
  aggregate: (name) => liveValue(base, name, null, "aggregate"),
})

const liveValue = (base, name, input, kind) => {
  let once = null
  const given = input === undefined ? null : JSON.parse(JSON.stringify(input))
  const run = () => {
    if (once !== null) return once
    if (kind === "aggregate") return once = request(base, "/_aggregates/" + encodeURIComponent(name))
    const init = json("POST", given)

    init.headers["x-openbelt-kind"] = "query"
    once = request(base, "/_fn/" + encodeURIComponent(name), init)
    return once
  }

  return {
    then: (ok, fail) => run().then(ok, fail),
    catch: (fail) => run().catch(fail),
    finally: (done) => run().finally(done),
    watch(listener, options = {}) {
      const onError =
        options.onError ?? ((error) => console.error(kind + "(" + JSON.stringify(name) + ").watch failed:", error))
      const conn = connection(base)
      const sub = "q" + ++watchCount
      let last = null

      conn.queries.set(sub, {
        name,
        kind,
        input: given,
        on(message) {
          if (message.error !== undefined) {
            const error = Object.assign(new Error(message.error), { code: message.code, status: null, trace: null })

            globalThis.__openbelt?.report(kind + "(" + JSON.stringify(name) + ").watch failed: " + message.error, null)
            last = null
            return void onError(error)
          }

          const text = JSON.stringify(message.result)

          if (text === last) return

          last = text
          listener(message.result)
        },
      })

      if (conn.socket?.readyState === 1) conn.socket.send(JSON.stringify({ type: kind === "aggregate" ? "watch_aggregate" : "watch", sub, name, input: given }))

      return () => {
        conn.queries.delete(sub)

        if (conn.socket?.readyState === 1) conn.socket.send(JSON.stringify({ type: "unwatch", sub }))
      }
    },
  }
}

let watchCount = 0

const ownApi = appApi(previewPath)
let viewer = null

const inEnv = env === null
  ? new Set()
  : await fetch("/_apps?env=" + encodeURIComponent(env))
      .then((r) => (r.ok ? r.json() : []))
      .then((apps) => new Set(apps.filter((a) => a.env !== null).map((a) => a.app)))
      .catch(() => new Set([own]))

/** A page of an app (this one, or another), on its own host: in this page's environment when it's there. */
export const appUrl = (name, path = "") => {
  const page = String(path).replace(/^\\//, "")
  const origin = location.protocol + "//" + name + appSeparator + workspaceHost

  return origin + (name === own || inEnv.has(name) ? previewPath : "") + "/" + page
}

/**
 * The person's OpenBelt theme, "light" or "dark", which OpenBelt also puts on the page's root as data-theme before it paints (unless
 * the page has its own). watch(listener) calls it now and on each change, and returns a stop function.
 */
export const theme = {
  get current() {
    return globalThis.__openbeltTheme?.() ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
  },
  watch(listener) {
    const changed = () => listener(theme.current)

    addEventListener("openbelt:theme", changed)
    changed()

    return () => removeEventListener("openbelt:theme", changed)
  },
}

// Device features: the browser's own where this page has them (opened on its own, in check_app, in Fullscreen, on the public
// host). In the workspace's app frame, which grants an app none of them, the frame's page asks the person for this app and calls
// the browser for it (frame-device.ts). The frame's page says it heard at once; nothing does in a frame OpenBelt doesn't run.
const brokered = (() => {
  if (window.top === window) return false

  try {
    return parent.location.origin !== location.origin
  } catch {
    return true
  }
})()
const workspaceOrigin = location.protocol + "//" + workspaceHost
const deviceWaiting = new Map()
let deviceCalls = 0

addEventListener("message", (e) => {
  if (e.source === parent && e.origin === workspaceOrigin && e.data && e.data.openbelt === "device") deviceWaiting.get(e.data.id)?.(e.data)
})

const broker = (op, fields = {}) =>
  new Promise((resolve, reject) => {
    const id = ++deviceCalls
    const unheard = setTimeout(() => {
      deviceWaiting.delete(id)
      reject(Object.assign(new Error("device." + op + ": this page is in a frame OpenBelt doesn't run; open the app in OpenBelt or in Fullscreen"), { name: "NotSupportedError" }))
    }, 3000)

    deviceWaiting.set(id, (m) => {
      clearTimeout(unheard)

      if (m.heard) return

      deviceWaiting.delete(id)

      if (m.ok) resolve({ id, value: m.value })
      else reject(Object.assign(new Error(m.error.message), { name: m.error.name }))
    })
    parent.postMessage({ openbelt: "device", id, op, ...fields }, workspaceOrigin)
  })

const positionOf = (p) => ({
  latitude: p.coords.latitude,
  longitude: p.coords.longitude,
  accuracy: p.coords.accuracy,
  altitude: p.coords.altitude,
  altitudeAccuracy: p.coords.altitudeAccuracy,
  heading: p.coords.heading,
  speed: p.coords.speed,
  timestamp: p.timestamp,
})

// A brokered stream's tracks: stopping the last one stops the camera in the frame's page too.
const stopsTogether = (stream, media, link) => {
  let live = stream.getTracks().length

  for (const track of stream.getTracks()) {
    const stop = track.stop.bind(track)
    let stopped = false

    track.stop = () => {
      stop()

      if (stopped) return

      stopped = true

      if (--live > 0) return

      link?.close()
      broker("mediaStop", { media }).catch(() => {})
    }
  }

  return stream
}

export const device = {
  /** Where the device is: { latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed, timestamp }. */
  async location(options = {}) {
    if (brokered) return (await broker("location", { options })).value

    return positionOf(await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, (e) => reject(Object.assign(new Error(e.message), { name: ["", "NotAllowedError", "NotFoundError", "TimeoutError"][e.code] || "Error" })), options)))
  },
  /** The camera, the microphone or both, as getUserMedia's constraints ask: a MediaStream. Stop its tracks when done. */
  async media(constraints = { video: true }) {
    if (!brokered) return await navigator.mediaDevices.getUserMedia(constraints)

    const { id, value } = await broker("media", { constraints: { video: constraints.video ?? false, audio: constraints.audio ?? false } })

    if (value.tracks) return stopsTogether(new MediaStream(value.tracks), id, null)

    const pc = new RTCPeerConnection()
    const tracks = []
    const arrived = new Promise((resolve) => {
      pc.ontrack = (e) => {
        tracks.push(e.track)

        if (tracks.length === value.kinds) resolve()
      }
    })

    await pc.setRemoteDescription(value.offer)
    await pc.setLocalDescription(await pc.createAnswer())
    await new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve()

      pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && resolve())
      setTimeout(resolve, 3000)
    })
    await broker("answer", { media: id, answer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } })
    await arrived

    return stopsTogether(new MediaStream(tracks), id, pc)
  },
  /** The device's share sheet, from a tap: { title, text, url, files } as navigator.share takes them. */
  async share(data) {
    if (brokered) await broker("share", { data })
    else await navigator.share(data)
  },
  /** Keeps the screen on while the page is shown: { release() }. */
  async wakeLock() {
    if (!brokered) {
      const lock = await navigator.wakeLock.request("screen")

      return { release: () => lock.release() }
    }

    const { id } = await broker("wakeLock")

    return { release: () => broker("wakeLockRelease", { lock: id }).then(() => undefined) }
  },
}

// fetch can't tell how much of a body has gone out, so an upload whose page wants to know goes by XMLHttpRequest, answering as
// fetch would (a Response, or a rejection: TypeError when nothing answered, AbortError when its signal aborted).
const sendWithProgress = (onProgress) => (url, init) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()

    xhr.open(init.method, url)
    for (const [key, value] of Object.entries(init.headers || {})) xhr.setRequestHeader(key, value)
    xhr.upload.onprogress = (event) => onProgress({ loaded: event.loaded, total: event.lengthComputable ? event.total : init.body.size })
    xhr.onload = () => {
      const headers = new Headers()

      for (const line of xhr.getAllResponseHeaders().trim().split("\\n")) {
        const at = line.indexOf(":")

        if (at > 0) headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim())
      }

      resolve(new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status, headers }))
    }
    xhr.onerror = () => reject(new TypeError("the connection failed"))
    xhr.onabort = () => reject(new DOMException("the upload was cancelled", "AbortError"))

    if (init.signal) {
      if (init.signal.aborted) return xhr.onabort()

      init.signal.addEventListener("abort", () => xhr.abort(), { once: true })
    }

    xhr.send(init.body)
  })

export const files = {
  async put(blob, { name, onProgress, signal } = {}) {
    const named = name ?? blob.name
    const headers = { "content-type": blob.type || "application/octet-stream" }

    if (named) headers["x-openbelt-file-name"] = encodeURIComponent(named)

    return await request(previewPath, "/_files", {
      method: "POST",
      body: blob,
      headers,
      signal,
      send: onProgress ? sendWithProgress(onProgress) : undefined,
    })
  },
  async delete(id) {
    await request(previewPath, "/_files/" + encodeURIComponent(id), { method: "DELETE" })
  },
}

export const db = {
  ...ownApi,
  app(name) {
    if (name === own) return ownApi

    if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(String(name))) {
      throw new Error("db.app(" + JSON.stringify(name) + "): an app name is lowercase letters, digits and dashes, like \\"lunch\\"; db.apps() lists them")
    }

    return appApi("/a/" + name + previewPath)
  },
  apps: () => request("", "/_apps" + (env === null ? "" : "?env=" + encodeURIComponent(env))),
  // Asked once per page load unless refresh.
  me(options = {}) {
    if (viewer === null || options.refresh) {
      viewer = fetch("/_me" + (env === null ? "" : "?env=" + encodeURIComponent(env)), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
    }

    return viewer
  },
}

// Connection tools: the ones this app's openbelt.json "tools" binds, called on this host (so OpenBelt
// knows which app's page it is) as whoever is viewing. OpenBelt decides and holds every token.
const LABELS = ${JSON.stringify(Object.fromEntries(CONNECTION_LABELS))}
const labelOf = (name) => LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1)
const withReturn = (url) => (url ? url + "&return=" + encodeURIComponent(location.href) : null)
const sheetShown = new Set()

// One sheet per page: it names every account this app still needs the viewer to review (tools.list()), the refused one first.
const showSheet = async (error) => {
  const connection = String(error.tool || "chatgpt").split(".")[0]

  if (!error.url || sheetShown.size > 0 || !document.body) return

  sheetShown.add(connection)

  let titleText
  let buttonText = "Review"
  if (connection === "chatgpt") {
    titleText = "This app wants to use your ChatGPT account"
    buttonText = "Connect"
  } else {
    const listed = await fetch(previewPath + "/_tools", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
    const waiting = ((listed && listed.tools) || [])
      .filter((t) => t.code === "needs_token" || t.code === "needs_consent")
      .map((t) => String(t.tool).split(".")[0])
    const labels = [...new Set([connection, ...waiting])].map(labelOf)
    const accounts = labels.length === 1 ? labels[0] : labels.slice(0, -1).join(", ") + " and " + labels[labels.length - 1]
    titleText = "This app wants to use your " + accounts
  }

  const host = document.createElement("openbelt-sheet")
  const root = host.attachShadow({ mode: "closed" })
  const el = (tag, className, text) => {
    const node = document.createElement(tag)

    if (className) node.className = className
    if (text) node.textContent = text

    return node
  }
  const style = el("style", "", ${JSON.stringify(SHEET_CSS)})
  const sheet = el("div", "toast")
  const brand = el("div", "toast-brand")
  const title = el("h2", "toast-title", titleText)
  const scrim = el("div", "scrim")
  const actions = el("div", "toast-actions")
  const go = el("a", "btn btn-primary", buttonText)
  const later = el("button", "btn btn-ghost", "Not now")

  sheet.setAttribute("role", "dialog")
  sheet.setAttribute("aria-modal", "true")
  sheet.tabIndex = -1
  sheet.setAttribute("aria-label", title.textContent)
  scrim.setAttribute("aria-hidden", "true")
  brand.innerHTML = ${JSON.stringify(wordmarkSvg.trim())}
  go.href = error.url
  go.target = "_top"
  go.rel = "noopener"
  later.type = "button"
  const close = () => {
    host.remove()
    removeEventListener("keydown", onKey, true)
  }
  const onKey = (e) => {
    if (e.key === "Escape") close()
  }
  // Following the link leaves the page: the button shows it's on its way.
  go.onclick = () => go.setAttribute("aria-busy", "true")
  later.onclick = close
  scrim.onclick = close
  addEventListener("keydown", onKey, true)
  actions.append(go, later)
  sheet.append(brand, title, actions)
  root.append(style, scrim, sheet)
  document.body.append(host)
  requestAnimationFrame(() => scrim.classList.add("open"))
  sheet.focus({ preventScroll: true })
}

export const tools = {
  /**
   * Call "<connection>.<tool>" with input: resolves to { text, content, structuredContent, ms, runsAs, trace }.
   * options.fields: only those parts of the answer, by dot path (["name", "types.type.name"]).
   */
  async call(name, input = {}, options = {}) {
    const label = "tools.call(" + JSON.stringify(name) + ")"
    const failed = (message, fields) => Object.assign(new Error(message), { tool: name, url: null, openbeltReported: true }, fields)
    let response

    try {
      response = await fetch(previewPath + "/_tools/call", json("POST", options.fields ? { tool: name, input, fields: options.fields } : { tool: name, input }))
    } catch (cause) {
      const error = failed("couldn't reach OpenBelt: " + cause.message + " (trace none)", {
        status: 0,
        code: "unreachable",
        fix: "Check the network and try again",
        trace: null,
      })

      globalThis.__openbelt?.report(label + " failed: " + error.message, null)
      throw error
    }

    const trace = response.headers.get("x-openbelt-trace")
    const body = await response.json().catch(() => null)

    if (!response.ok || body === null) {
      const error = failed(((body && body.error) || response.status + " " + response.statusText) + " (trace " + trace + ")", {
        status: response.status,
        code: (body && body.code) || null,
        fix: (body && body.fix) || null,
        url: withReturn(body && body.url),
        setting: (body && body.setting) || null,
        trace,
      })

      if ((error.code === "needs_token" || error.code === "needs_consent") && options.prompt !== false) showSheet(error)

      // A refusal is an answer, already in app_logs with its trace; a failure is reported too.
      if (response.status >= 500) globalThis.__openbelt?.report(label + " failed: " + error.message, trace)

      throw error
    }

    if (body.isError) {
      throw failed(name + " failed: " + (body.text || "the tool reported an error") + " (trace " + trace + ")", {
        status: 200,
        code: "tool_error",
        fix: "Check the input against the tool's input schema (tools.list() has it)",
        trace,
        result: body,
      })
    }

    return body
  },
  /** The tools this app binds, each as the viewer may use it: usable, or why not (code, message, fix, url). */
  async list() {
    const body = await request(previewPath, "/_tools")

    return body.tools.map((t) => (t.url ? { ...t, url: withReturn(t.url) } : t))
  },
}

// Built-in AI primitives: ai.stream, ai.run, ai.status.
// Streaming runs directly against /_ai/step on the host (bypassing QuickJS) and drives multi-step
// tool calls from the browser so onToolCall can pause arbitrarily long for human approval.
const bytesToBase64 = (bytes) => {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

const encodeAiFile = async (f) => {
  if (typeof f === "string") return { id: f }
  if (f && typeof f === "object" && typeof f.id === "string" && !(f instanceof Blob)) return { id: f.id }
  if (f instanceof Blob) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    return {
      name: typeof f.name === "string" && f.name ? f.name : "attachment",
      type: f.type || "application/octet-stream",
      data: bytesToBase64(bytes),
    }
  }
  return f
}

const normalizeAiMessages = async (req) => {
  const raw = Array.isArray(req.messages)
    ? req.messages
    : [{ role: "user", content: String(req.prompt ?? ""), ...(req.files ? { files: req.files } : {}) }]

  const out = []
  for (const m of raw) {
    if (m.role === "user" && Array.isArray(m.files) && m.files.length > 0) {
      const files = []
      for (const f of m.files) files.push(await encodeAiFile(f))
      out.push({ role: "user", content: String(m.content ?? ""), files })
    } else if (m.role === "user") {
      out.push({ role: "user", content: String(m.content ?? "") })
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: String(m.content ?? ""),
        ...(Array.isArray(m.calls) && m.calls.length > 0 ? { calls: m.calls } : {}),
      })
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        callId: String(m.callId ?? ""),
        name: String(m.name ?? ""),
        result: m.result ?? null,
        ...(m.isError ? { isError: true } : {}),
      })
    }
  }
  return out
}

const withAiReturn = (url) => {
  if (!url) return null
  return url + (url.includes("?") ? "&" : "?") + "return=" + encodeURIComponent(location.href)
}

export const ai = {
  async status() {
    let response

    try {
      response = await fetch(previewPath + "/_ai/status", { cache: "no-store", credentials: "same-origin" })
    } catch (cause) {
      return {
        ready: false,
        provider: null,
        code: "unreachable",
        message: "Could not reach OpenBelt: " + (cause?.message || String(cause)),
        fix: "Check the network and try again",
        capabilities: { vision: false, pdf: false, webSearch: false, webSearchWithTools: false, jsonSchema: false, tools: false },
        tiers: { fast: "", balanced: "", deep: "" },
        contextWindow: 128000,
      }
    }

    const body = await response.json().catch(() => null)

    if (!body || typeof body !== "object") {
      return {
        ready: false,
        provider: null,
        code: "provider_error",
        message: response.status + " " + response.statusText,
        capabilities: { vision: false, pdf: false, webSearch: false, webSearchWithTools: false, jsonSchema: false, tools: false },
        tiers: { fast: "", balanced: "", deep: "" },
        contextWindow: 128000,
      }
    }

    return body.url ? { ...body, url: withAiReturn(body.url) } : body
  },

  async *stream(req = {}) {
    const signal = req.signal
    const maxSteps = Math.min(Math.max(Number(req.maxSteps ?? 5), 1), 20)
    const connectPrompt = req.connectPrompt !== false
    const onToolCall = typeof req.onToolCall === "function" ? req.onToolCall : null
    const allSources = []
    const seenSources = new Set()
    const allCalls = []
    const newMessages = []
    let partialText = ""
    let usage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, costUsd: null }
    let sawNonZeroCost = false
    let sawSubscriptionCost = false

    const makeError = (code, message, extra = {}) => {
      const url = extra.url ? withAiReturn(extra.url) : null
      if ((code === "needs_token" || code === "needs_consent") && url && connectPrompt) {
        showSheet({ tool: "chatgpt", code, url, message })
      }
      return {
        type: "error",
        code,
        message,
        fix: extra.fix ?? null,
        url,
        retryable: Boolean(extra.retryable),
        partialText,
        sources: [...allSources],
        messages: [...newMessages],
        usage: usage.totalTokens > 0 ? { ...usage } : undefined,
      }
    }

    let history
    try {
      history = await normalizeAiMessages(req)
    } catch (e) {
      yield makeError("invalid", e instanceof Error ? e.message : String(e))
      return
    }

    let currentToolChoice = req.toolChoice

    for (let step = 0; step < maxSteps; step += 1) {
      if (signal && signal.aborted) {
        yield makeError("aborted", "Request was cancelled")
        return
      }

      yield { type: "step", index: step }

      const body = {
        messages: history,
        ...(req.system !== undefined ? { system: req.system } : {}),
        ...(req.schema !== undefined ? { schema: req.schema } : {}),
        ...(req.functions !== undefined ? { functions: req.functions } : {}),
        ...(currentToolChoice !== undefined ? { toolChoice: currentToolChoice } : {}),
        ...(req.webSearch !== undefined ? { webSearch: Boolean(req.webSearch) } : {}),
        ...(req.tier !== undefined ? { tier: req.tier } : {}),
        ...(req.model !== undefined ? { model: req.model } : {}),
        step,
      }

      let response
      try {
        response = await fetch(previewPath + "/_ai/step", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify(body),
          signal,
        })
      } catch (cause) {
        if ((cause && cause.name === "AbortError") || (signal && signal.aborted)) {
          yield makeError("aborted", "Request was cancelled")
          return
        }
        yield makeError("provider_error", "Could not reach OpenBelt AI: " + (cause?.message || String(cause)), { retryable: true })
        return
      }

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => null)
        yield makeError(
          (errBody && errBody.code) || (response.status === 401 ? "needs_token" : "provider_error"),
          (errBody && errBody.error) || response.status + " " + response.statusText,
          { fix: errBody && errBody.fix, url: errBody && errBody.url, retryable: response.status >= 500 || response.status === 429 },
        )
        return
      }

      const reader = response.body.getReader()
      const dec = new TextDecoder()
      let buf = ""
      let stepText = ""
      let stepData = undefined
      let stepDone = false
      const stepToolCalls = []

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          let nl = buf.indexOf("\\n")
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line.startsWith("data: ")) {
              let ev
              try {
                ev = JSON.parse(line.slice(6))
              } catch {
                ev = null
              }
              if (ev && typeof ev === "object") {
                if (ev.type === "delta" && typeof ev.text === "string") {
                  stepText += ev.text
                  partialText += ev.text
                  yield { type: "delta", text: ev.text }
                } else if (ev.type === "status") {
                  yield { type: "status", stage: ev.stage, ...(ev.detail ? { detail: ev.detail } : {}) }
                } else if (ev.type === "source" && typeof ev.url === "string") {
                  if (!seenSources.has(ev.url)) {
                    seenSources.add(ev.url)
                    const src = { title: ev.title || ev.url, url: ev.url }
                    allSources.push(src)
                    yield { type: "source", ...src }
                  }
                } else if (ev.type === "tool_call") {
                  stepToolCalls.push({ id: ev.id, name: ev.name, input: ev.input ?? {}, readOnly: Boolean(ev.readOnly) })
                } else if (ev.type === "tool_call_raw_error") {
                  stepToolCalls.push({
                    id: ev.id,
                    name: ev.name,
                    input: {},
                    readOnly: false,
                    rawError: "Invalid tool arguments: not valid JSON (" + String(ev.raw || "") + ")",
                  })
                } else if (ev.type === "step_done") {
                  stepDone = true
                  if ("data" in ev) stepData = ev.data
                  if (ev.usage) {
                    usage.inputTokens += ev.usage.inputTokens || 0
                    usage.outputTokens += ev.usage.outputTokens || 0
                    usage.reasoningTokens += ev.usage.reasoningTokens || 0
                    usage.totalTokens += ev.usage.totalTokens || 0
                    if (ev.usage.costUsd === 0) sawSubscriptionCost = true
                    else if (typeof ev.usage.costUsd === "number") sawNonZeroCost = true
                    usage.costUsd = sawNonZeroCost ? null : sawSubscriptionCost ? 0 : null
                  }
                } else if (ev.type === "error") {
                  yield makeError(ev.code || "provider_error", ev.message || "AI request failed", {
                    fix: ev.fix,
                    url: ev.url,
                    retryable: ev.retryable,
                  })
                  return
                }
              }
            }
            nl = buf.indexOf("\\n")
          }
        }
      } catch (cause) {
        if ((cause && cause.name === "AbortError") || (signal && signal.aborted)) {
          yield makeError("aborted", "Request was cancelled")
          return
        }
        yield makeError("stream_interrupted", cause?.message || "Stream interrupted", { retryable: true })
        return
      }

      if (!stepDone) {
        yield makeError("stream_interrupted", "The AI stream ended before completion", { retryable: true })
        return
      }

      const assistantMsg = {
        role: "assistant",
        content: stepText,
        ...(stepToolCalls.length > 0
          ? { calls: stepToolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })) }
          : {}),
      }

      if (stepToolCalls.length === 0) {
        history.push(assistantMsg)
        newMessages.push(assistantMsg)
        yield {
          type: "done",
          text: stepText,
          ...(stepData !== undefined ? { data: stepData } : {}),
          sources: [...allSources],
          calls: [...allCalls],
          messages: [...newMessages],
          usage: { ...usage },
        }
        return
      }

      if (currentToolChoice !== undefined && currentToolChoice !== "auto") {
        currentToolChoice = "auto"
      }

      const stepToolMessages = []

      for (const call of stepToolCalls) {
        if (signal && signal.aborted) {
          yield makeError("aborted", "Request was cancelled")
          return
        }

        yield { type: "tool_call", id: call.id, name: call.name, input: call.input, readOnly: call.readOnly }

        let result
        let isError = false

        if (call.rawError) {
          result = { error: call.rawError }
          isError = true
        } else {
          let effectiveInput = call.input
          let deniedReason = null

          if (onToolCall) {
            try {
              const decision = await onToolCall(
                { id: call.id, name: call.name, input: call.input, readOnly: call.readOnly },
                { signal },
              )
              if (signal && signal.aborted) {
                yield makeError("aborted", "Request was cancelled")
                return
              }
              if (decision === "deny") {
                deniedReason = "User denied tool call"
              } else if (decision && typeof decision === "object" && "deny" in decision) {
                deniedReason = String(decision.deny || "User denied tool call")
              } else if (decision && typeof decision === "object" && "run" in decision) {
                effectiveInput = decision.run
              }
            } catch (e) {
              if ((e && e.name === "AbortError") || (signal && signal.aborted)) {
                yield makeError("aborted", "Request was cancelled")
                return
              }
              deniedReason = e instanceof Error ? e.message : String(e)
            }
          }

          if (deniedReason !== null) {
            result = { denied: true, reason: deniedReason }
            isError = true
          } else {
            try {
              result = await ownApi.fn(call.name, effectiveInput)
            } catch (e) {
              result = { error: e instanceof Error ? e.message : String(e), ...(e?.code ? { code: e.code } : {}) }
              isError = true
            }
          }
        }

        allCalls.push({ id: call.id, name: call.name, input: call.input, result, isError })
        yield { type: "tool_result", id: call.id, name: call.name, result, isError }

        stepToolMessages.push({ role: "tool", callId: call.id, name: call.name, result, isError })
      }

      // Commit the assistant tool-call turn and all of its tool results atomically so an abort
      // mid-approval never leaves an orphan tool call in error.messages.
      history.push(assistantMsg, ...stepToolMessages)
      newMessages.push(assistantMsg, ...stepToolMessages)
    }

    yield makeError("provider_error", "AI loop reached maxSteps (" + maxSteps + ") without finishing")
  },

  async run(req = {}) {
    for await (const ev of ai.stream(req)) {
      if (ev.type === "done") {
        return {
          text: ev.text,
          ...(ev.data !== undefined ? { data: ev.data } : {}),
          sources: ev.sources,
          calls: ev.calls,
          messages: ev.messages,
          usage: ev.usage,
        }
      }
      if (ev.type === "error") {
        const err = new Error(ev.message)
        err.code = ev.code
        err.fix = ev.fix
        err.url = ev.url
        err.retryable = ev.retryable
        err.partialText = ev.partialText
        err.sources = ev.sources
        err.messages = ev.messages
        throw err
      }
    }
    const err = new Error("AI stream ended without a terminal event")
    err.code = "stream_interrupted"
    err.retryable = true
    throw err
  },
}

// WebMCP: the app's functions as tools an agent in the person's browser calls, as whoever is viewing (docs/functions.md). Agents read
// the top page's tools, so in the workspace's app frame the frame's page registers them and passes each call here (frame.ts).
// Chrome drops a thrown error's message, so a refusal comes back as the result the agent reads.
const runTool = (name, input) =>
  ownApi.fn(name, input ?? null).catch((e) => ({ error: e.message, code: e.code, fix: e.fix }))
const webmcpTools = () => request(previewPath, "/_webmcp").catch(() => [])

if (brokered) {
  addEventListener("message", async (e) => {
    if (e.source !== parent || e.origin !== workspaceOrigin || !e.data || e.data.openbelt !== "webmcp") return
    const reply = (body) => parent.postMessage({ openbelt: "webmcp", ...body }, workspaceOrigin)
    if (e.data.op === "list") reply({ op: "tools", tools: await webmcpTools() })
    if (e.data.op === "call") reply({ op: "result", id: e.data.id, value: await runTool(String(e.data.name), e.data.input) })
  })
  parent.postMessage({ openbelt: "webmcp", op: "hello" }, workspaceOrigin)
} else {
  // Under the public host's bar (a frame of the same origin) the top page is reachable: the tools go there, and leave with this page.
  const top = (() => {
    try {
      return window.top.document
    } catch {
      return document
    }
  })()
  const modelContext = top.modelContext ?? (top === document ? navigator.modelContext : undefined)

  if (typeof modelContext?.registerTool === "function") {
    const leaving = new AbortController()

    addEventListener("pagehide", () => leaving.abort())
    webmcpTools().then((list) => {
      for (const t of list) {
        const { readOnly, ...tool } = t

        // Current Chrome returns a promise; a refused tool mustn't stop the others.
        try {
          Promise.resolve(
            modelContext.registerTool(
              {
                ...tool,
                ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
                execute: (input) => runTool(t.name, input),
              },
              { signal: leaving.signal },
            ),
          ).catch(() => {})
        } catch {}
      }
    })
  }
}
`

const fnv1a = (text: string) => {
  let hash = 0x811c9dc5

  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)

  return (hash >>> 0).toString(16).padStart(8, "0")
}

export const SDK_VERSION = fnv1a(TEMPLATE)

export const SDK_JS = TEMPLATE.replace("__SDK_VERSION__", SDK_VERSION)
