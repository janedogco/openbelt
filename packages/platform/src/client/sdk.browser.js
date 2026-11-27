// OpenBelt SDK: import { db, env, appUrl, theme, tools, device, desktop } from "/sdk.js"
/**
 * @typedef {Error & {
 *   status?: number | null
 *   code?: string | null
 *   trace?: string | null
 *   seq?: number
 *   fix?: string | null
 *   url?: string | null
 *   rule?: unknown
 *   tool?: string
 *   setting?: string | null
 *   result?: unknown
 *   openbeltReported?: boolean
 *   retryable?: boolean
 *   partialText?: string
 *   sources?: Array<{ title: string; url: string }>
 *   messages?: Array<Record<string, unknown>>
 * }} SdkError
 *
 * @typedef {{
 *   method?: string
 *   headers?: Record<string, string>
 *   body?: BodyInit | null
 *   signal?: AbortSignal | undefined
 *   send?: ((url: string, init: RequestInit) => Promise<Response>) | undefined
 * }} SdkRequestInit
 *
 * @typedef {{ id: string; seq: number; collection: string; [key: string]: unknown }} SdkDoc
 * @typedef {{ op: string; doc: SdkDoc }} SdkChange
 * @typedef {(change: SdkChange) => void} SdkChangeListener
 * @typedef {{
 *   name: string
 *   kind: "query" | "aggregate"
 *   input: unknown
 *   on: (message: { error?: string; code?: string; result?: unknown }) => void
 * }} SdkWatchedQuery
 *
 * @typedef {{
 *   listeners: Map<string, SdkChangeListener[]>
 *   queries: Map<string, SdkWatchedQuery>
 *   socket: WebSocket | null
 *   seq: number | null
 *   firstSeq: number | null
 *   replayed: Set<number> | null
 *   ready: Promise<void>
 *   opened: boolean
 *   hiddenMs: number | null
 *   parked: boolean
 * }} SdkConnection
 *
 * @typedef {{
 *   version?: string
 *   from?: string
 *   changed?: string[]
 *   pages?: Record<string, { before: string; after: string }>
 * }} DeployMessage
 */

const workspaceHost = __WORKSPACE_HOST__

// An app's host is <app>--<workspace host>, on the workspace's host and on the public one (<app>--<workspace>.<public host>).
const appSeparator = "--"

const own = location.host.endsWith(appSeparator + workspaceHost)
  ? location.host.slice(0, -workspaceHost.length - appSeparator.length)
  : null

const [, under, named] = location.pathname.split("/")

const SDK_VERSION = "__SDK_VERSION__"

export const env = under === "_preview" && named ? decodeURIComponent(named) : null

const previewPath = env === null ? "" : "/_preview/" + encodeURIComponent(env)

/**
 * @param {string} base
 * @param {string} path
 * @param {SdkRequestInit} [init]
 */
const request = async (base, path, init = {}) => {
  const method = init.method || "GET"
  const label = method + " " + (base === previewPath ? "" : base) + path

  /** @param {SdkError} error */
  const fail = (error) => {
    error.openbeltReported = true
    globalThis.__openbelt?.report(label + " failed: " + error.message, error.trace)

    return error
  }

  /** @type {Response} */
  let response

  try {
    // A busy OpenBelt refuses a request before doing any of it (x-openbelt-busy), so any request, a write too, can be sent again: after
    // Retry-After, spread out so the pages it refused don't all come back at once, three times at most.
    for (let attempt = 0; ; attempt++) {
      response = await (init.send || fetch)(base + path, /** @type {RequestInit} */ (init))

      if (response.status !== 503 || !response.headers.get("x-openbelt-busy") || attempt >= 3) break

      const after = Number(response.headers.get("retry-after")) || 1

      await new Promise((resolve) =>
        setTimeout(resolve, after * 1000 * (0.5 + Math.random()) * (attempt + 1)),
      )
    }
  } catch (cause) {
    const errCause = /** @type {{ name?: string; message?: string } | null | undefined} */ (cause)

    if (errCause && errCause.name === "AbortError") {
      /** @type {SdkError} */
      const error = new Error(label + " was cancelled (its signal aborted) (trace none)")

      error.status = 0
      error.code = "aborted"
      error.trace = null
      throw error
    }

    /** @type {SdkError} */
    const error = new Error(
      "couldn't reach OpenBelt: " + (errCause?.message ?? String(cause)) + " (trace none)",
    )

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
    /** @type {SdkError} */
    const error = new Error(message + hint + " (trace " + trace + ")")

    error.status = response.status
    error.code = (body && body.code) || null
    error.trace = trace

    if (body && body.seq !== undefined) error.seq = body.seq

    if (body && body.fix) error.fix = body.fix

    if (body && body.url) error.url = withReturn(body.url)

    if (body && typeof body.tool === "string" && body.tool) error.tool = body.tool

    if (
      (error.code === "needs_token" || error.code === "needs_consent") &&
      error.url &&
      path.startsWith("/_fn/")
    ) {
      /** @type {{ code: string; url: string; message: string; tool?: string }} */
      const sheet = {
        code: error.code,
        url: error.url,
        message: error.message,
      }

      if (error.tool) sheet.tool = error.tool

      showSheet(sheet).catch(() => {})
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

/** @param {Record<string, unknown> | undefined} options */
const queryOf = (options) => {
  const query = new URLSearchParams()

  for (const [key, value] of Object.entries(options ?? {})) {
    if (value !== undefined && value !== null) query.set(key, String(value))
  }

  return query.size > 0 ? "?" + query : ""
}

/**
 * @param {string} method
 * @param {unknown} data
 * @returns {{ method: string; headers: Record<string, string>; body: string }}
 */
const json = (method, data) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
})

/** @type {Map<string, SdkConnection>} */
const connections = new Map()

const autoUpdateEnabled = () => globalThis.__openbelt?.autoUpdate !== false

/** @type {{ version: string; message: DeployMessage | null } | null} */
let pendingUpdate = null

/** @type {string | null} */
let dismissedUpdate = null

/** @type {{ host: HTMLElement; close: () => void } | null} */
let updateToast = null

const closeUpdateToast = () => {
  if (!updateToast) return

  updateToast.close()
  updateToast = null
}

/**
 * @param {string} version
 * @param {DeployMessage | null} message
 */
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

  style.textContent = __SHEET_CSS__
  const toast = document.createElement("aside")

  toast.className = "toast toast-status"
  toast.setAttribute("role", "status")
  toast.innerHTML = __UPDATE_ICON__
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

  later.addEventListener("click", () => {
    dismissedUpdate = pendingUpdate ? pendingUpdate.version : version
    close()
  })
  reload.addEventListener("click", () => {
    reload.disabled = true
    later.disabled = true
    reload.setAttribute("aria-busy", "true")
    location.reload()
  })
  actions.append(reload, later)
  toast.append(title, actions)
  root.append(style, toast)
  syncTheme()
  addEventListener("openbelt:theme", syncTheme)
  document.body.append(host)
  updateToast = { host, close }
}

addEventListener("openbelt:autoUpdate", (event) => {
  const detail = /** @type {CustomEvent<boolean>} */ (event).detail

  if (!detail || pendingUpdate === null) return

  const next = pendingUpdate

  pendingUpdate = null
  dismissedUpdate = null
  closeUpdateToast()

  if (next.message) deployed(next.message)
  else location.reload()
})

const reloadForNewSdk = async () => {
  const health = await fetch("/_health", { cache: "no-store" }).then(
    (r) => (r.ok ? r.json() : null),
    () => null,
  )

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
/** @param {string} url */
const fileOf = (url) =>
  decodeURIComponent(new URL(url, location.href).pathname.slice(previewPath.length + 1))

const pageFile = () => {
  const file = fileOf(location.href)

  return file === "" || file.endsWith("/") ? file + "index.html" : file
}

/** @param {string} html */
const parsed = (html) => new DOMParser().parseFromString(html, "text/html").documentElement

/** @param {Element} element */
const textOnly = (element) =>
  [...element.childNodes].every((node) => node.nodeType === Node.TEXT_NODE)

// Fills patches with the changes from before to after this page can make itself; false when one can't be made in place.
/**
 * @param {Node} before
 * @param {Node} after
 * @param {Array<() => void>} patches
 * @returns {boolean}
 */
const patchable = (before, after, patches) => {
  if (before.nodeType !== after.nodeType) return false

  if (before.nodeType === Node.COMMENT_NODE) return true

  if (before.nodeType === Node.TEXT_NODE)
    return /** @type {Text} */ (before).data === /** @type {Text} */ (after).data

  if (before.nodeType !== Node.ELEMENT_NODE) return true

  const beforeEl = /** @type {Element} */ (before)
  const afterEl = /** @type {Element} */ (after)

  if (
    beforeEl.localName !== afterEl.localName ||
    beforeEl.attributes.length !== afterEl.attributes.length
  )
    return false

  for (const attribute of beforeEl.attributes)
    if (afterEl.getAttribute(attribute.name) !== attribute.value) return false

  if (beforeEl.textContent !== afterEl.textContent && textOnly(beforeEl) && textOnly(afterEl)) {
    if (beforeEl.localName === "script") return false

    const live =
      beforeEl.localName === "style"
        ? [...document.querySelectorAll("style")].find(
            (style) => style.textContent === beforeEl.textContent,
          )
        : beforeEl.localName === "title"
          ? document.querySelector("title")
          : beforeEl.id && document.getElementById(beforeEl.id)

    if (!live || live.textContent !== beforeEl.textContent) return false

    patches.push(() => {
      live.textContent = afterEl.textContent
    })

    return true
  }

  if (beforeEl.childNodes.length !== afterEl.childNodes.length) return false

  return [...beforeEl.childNodes].every((child, i) => {
    const nextChild = afterEl.childNodes[i]

    return nextChild !== undefined && patchable(child, nextChild, patches)
  })
}

/** @param {DeployMessage} message */
const patchedInPlace = async ({ version, from, changed, pages }) => {
  const ownHandle = globalThis.__openbelt

  if (
    ownHandle?.version === undefined ||
    ownHandle.version !== from ||
    !Array.isArray(changed) ||
    version === undefined
  )
    return false

  const page = pageFile()

  const sheets = /** @type {HTMLLinkElement[]} */ ([
    ...document.querySelectorAll('link[rel="stylesheet"]'),
  ]).filter(
    (link) => new URL(link.href).origin === location.origin && changed.includes(fileOf(link.href)),
  )

  if (changed.some((path) => path !== page && !sheets.some((link) => fileOf(link.href) === path)))
    return false

  /** @type {Array<() => void>} */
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
          const fresh = /** @type {HTMLLinkElement} */ (link.cloneNode())
          const url = new URL(link.href)

          url.search = "?v=" + encodeURIComponent(version)
          fresh.href = url.href
          fresh.addEventListener("load", () => {
            link.remove()
            resolve(undefined)
          })
          fresh.addEventListener("error", reject)
          link.after(fresh)
        }),
    ),
  )

  for (const patch of patches) patch()

  ownHandle.version = version

  return true
}

/** @type {Promise<unknown>} */
let deploys = Promise.resolve()

/** @param {DeployMessage} message */
const deployed = (message) => {
  if (message.version != null && !autoUpdateEnabled()) {
    showUpdateToast(message.version, message)

    return
  }

  deploys = deploys
    .then(() => patchedInPlace(message))
    .then(
      (patched) => {
        if (!patched) location.reload()

        return undefined
      },
      () => location.reload(),
    )
}

/** @param {string} base */
const connection = (base) => {
  const existing = connections.get(base)

  if (existing) return existing

  /** @type {() => void} */
  let markReady = () => {}

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hiding

  /** @type {SdkConnection} */
  const conn = {
    listeners: new Map(),
    queries: new Map(),
    socket: null,
    seq: null,
    firstSeq: null,
    replayed: null,
    ready: new Promise((resolve) => {
      markReady = resolve
    }),
    opened: false,
    hiddenMs: null,
    parked: false,
  }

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

      if (Date.now() - heard > 40_000) {
        socket.close(4000, "silent")

        return
      }

      socket.send("ping")
    }, 15_000)

    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- preserve direct property assignment for WebSocket wrappers
    socket.onmessage = (event) => {
      heard = Date.now()

      if (event.data === "pong") return

      const data = JSON.parse(String(event.data))

      for (const message of data.type === "batch" ? data.messages : [data]) handle(message)
    }

    /** @param {Record<string, unknown>} message */
    const handle = (message) => {
      if (message.type === "hello") {
        const seq = /** @type {number} */ (message.seq)
        // Where the first socket's live changes start: a later socket asks for what it missed with ?since=, so only the first can leave a gap.
        conn.firstSeq ??= seq
        conn.seq = Math.max(conn.seq ?? 0, seq)
        conn.hiddenMs = /** @type {number | null} */ (message.hiddenMs ?? null)
        conn.replayed = null
        markReady()

        if (base === previewPath && conn.opened) {
          reloadForNewSdk().catch(() => {})

          if (
            typeof message.version === "string" &&
            globalThis.__openbelt?.version &&
            message.version !== globalThis.__openbelt.version &&
            !autoUpdateEnabled()
          ) {
            showUpdateToast(message.version, null)
          }
        }

        conn.opened = true

        for (const [sub, query] of conn.queries)
          socket.send(
            JSON.stringify({
              type: query.kind === "aggregate" ? "watch_aggregate" : "watch",
              sub,
              name: query.name,
              input: query.input,
            }),
          )
      }

      if (message.type === "query") conn.queries.get(String(message.sub))?.on(message)

      if (message.type === "reload" && base === previewPath) deployed(message)

      if (message.type === "change") {
        const doc = /** @type {SdkDoc} */ (message.doc)
        const op = String(message.op)

        if (conn.replayed !== null) {
          if (conn.replayed.has(doc.seq)) return

          conn.replayed.add(doc.seq)
        } else {
          conn.seq = Math.max(conn.seq ?? 0, doc.seq)
        }

        for (const listener of conn.listeners.get(doc.collection) ?? []) {
          listener({ op, doc })
        }
      }
    }

    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- preserve direct property assignment for WebSocket wrappers
    socket.onclose = (event) => {
      clearInterval(beat)

      if (event.code === 4403) {
        location.reload()

        return
      }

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

/**
 * @param {SdkDoc[]} docs
 * @param {SdkChange} change
 */
const applied = (docs, { op, doc }) => {
  const i = docs.findIndex((d) => d.id === doc.id)
  const existing = i === -1 ? undefined : docs[i]

  if (existing !== undefined && existing.seq >= doc.seq) return null

  if (op === "delete") return i === -1 ? null : docs.toSpliced(i, 1)

  return i === -1 ? [doc, ...docs] : docs.with(i, doc)
}

/** @param {string} base */
const appApi = (base) => ({
  /** @param {string} name */
  collection(name) {
    const path = "/_db/" + name
    /** @param {string} id */
    const one = (id) => path + "/" + encodeURIComponent(id)

    /** @param {SdkChangeListener} listener */
    const subscribe = (listener) => {
      const { listeners } = connection(base)

      listeners.set(name, [...(listeners.get(name) ?? []), listener])

      return () =>
        listeners.set(
          name,
          (listeners.get(name) ?? []).filter((l) => l !== listener),
        )
    }

    /** @param {Record<string, unknown>} [options] */
    const list = (options) => request(base, path + queryOf(options))

    return {
      /** @param {unknown} data */
      add: (data) => request(base, path, json("POST", data)),
      /** @param {string} id */
      get: (id) => request(base, one(id), { headers: { "x-openbelt-missing": "null" } }),
      /**
       * @param {string} id
       * @param {unknown} data
       * @param {Record<string, unknown>} [options]
       */
      set: (id, data, options) => request(base, one(id) + queryOf(options), json("PUT", data)),
      /**
       * @param {string} id
       * @param {unknown} patch
       * @param {Record<string, unknown>} [options]
       */
      update: (id, patch, options) =>
        request(base, one(id) + queryOf(options), json("PATCH", patch)),
      /**
       * @param {string} id
       * @param {Record<string, unknown>} [options]
       */
      delete: (id, options) => request(base, one(id) + queryOf(options), { method: "DELETE" }),
      list,
      subscribe,
      /**
       * @param {(docs: SdkDoc[], change: SdkChange | null) => void} listener
       * @param {{ onError?: (error: unknown) => void }} [options]
       */
      watch(listener, options = {}) {
        const onError =
          options.onError ??
          ((error) => console.error("watch(" + JSON.stringify(name) + ") failed:", error))

        /** @type {SdkDoc[] | null} */
        let docs = null
        /** @type {SdkChange[]} */
        let early = []
        let stopped = false

        const off = subscribe((change) => {
          if (docs === null) {
            early.push(change)

            return
          }

          const next = applied(docs, change)

          if (next !== null && !stopped) {
            docs = next
            listener(docs, change)
          }
        })

        // Every document, and the data's seq when the read began (x-openbelt-seq on its first page).
        const read = async () => {
          /** @type {SdkDoc[]} */
          let all = []
          /** @type {string | null} */
          let cursor = null
          /** @type {number | null} */
          let seq = null

          /**
           * @param {string} url
           * @param {RequestInit} init
           */
          const send = (url, init) =>
            fetch(url, init).then((response) => {
              seq ??= Number(response.headers.get("x-openbelt-seq") ?? NaN)

              return response
            })

          do {
            const page = await request(base, path + queryOf({ limit: 1000, cursor }), { send })

            all = all.concat(page.docs)
            cursor = page.cursor
            // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- stopped is set by the unsubscribe callback while awaiting pages
          } while (cursor !== null && !stopped)

          for (const change of early) all = applied(all, change) ?? all

          early = []

          return { all, seq }
        }

        /**
         * @param {SdkDoc[]} a
         * @param {SdkDoc[]} b
         */
        const same = (a, b) =>
          a.length === b.length &&
          a.every((doc, i) => {
            const other = b[i]

            return other !== undefined && doc.id === other.id && doc.seq === other.seq
          })

        // The read goes out while the socket opens, not after its hello: the page shows its documents a few round trips sooner. A
        // change made between the read and the first socket's hello reaches neither, so then it reads once more.
        const load = async () => {
          const conn = connection(base)
          const first = await read()

          if (stopped) return

          docs = first.all
          listener(docs, null)

          await conn.ready

          if (
            stopped ||
            (first.seq !== null && conn.firstSeq !== null && first.seq >= conn.firstSeq)
          )
            return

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
  /**
   * @param {string} name
   * @param {unknown} [input]
   * @param {{ key?: string | number }} [options]
   */
  fn: (name, input = null, options = {}) => {
    const init = json("POST", input)

    if (options.key !== undefined) init.headers["x-openbelt-key"] = String(options.key)

    return request(base, "/_fn/" + encodeURIComponent(name), init)
  },
  // A query (openbelt.json kind "query"): await it for its result once, or watch(cb) for every
  // result as the data it reads changes. Refused when the function isn't a query.
  /**
   * @param {string} name
   * @param {unknown} [input]
   */
  query: (name, input = null) => liveValue(base, name, input, "query"),
  /** @param {string} name */
  aggregate: (name) => liveValue(base, name, null, "aggregate"),
})

/**
 * @param {string} base
 * @param {string} name
 * @param {unknown} input
 * @param {"query" | "aggregate"} kind
 */
const liveValue = (base, name, input, kind) => {
  /** @type {Promise<unknown> | null} */
  let once = null
  const given = input === undefined ? null : JSON.parse(JSON.stringify(input))

  const run = () => {
    if (once !== null) return once

    if (kind === "aggregate") {
      once = request(base, "/_aggregates/" + encodeURIComponent(name))

      return once
    }

    const init = json("POST", given)

    init.headers["x-openbelt-kind"] = "query"
    once = request(base, "/_fn/" + encodeURIComponent(name), init)

    return once
  }

  return {
    /**
     * @param {(value: unknown) => unknown} [ok]
     * @param {(reason: unknown) => unknown} [fail]
     */
    // oxlint-disable-next-line unicorn/no-thenable -- db.query/aggregate is intentionally awaitable or watched
    then: (ok, fail) => run().then(ok, fail),
    /** @param {(reason: unknown) => unknown} [fail] */
    catch: (fail) => run().catch(fail),
    /** @param {() => void} [done] */
    finally: (done) => run().finally(done),
    /**
     * @param {(result: unknown) => void} listener
     * @param {{ onError?: (error: SdkError) => void }} [options]
     */
    watch(listener, options = {}) {
      const onError =
        options.onError ??
        ((error) => console.error(kind + "(" + JSON.stringify(name) + ").watch failed:", error))

      const conn = connection(base)
      const sub = "q" + ++watchCount
      /** @type {string | null} */
      let last = null

      conn.queries.set(sub, {
        name,
        kind,
        input: given,
        on(message) {
          if (message.error !== undefined) {
            /** @type {SdkError} */
            const error = Object.assign(new Error(message.error), {
              code: message.code ?? null,
              status: null,
              trace: null,
            })

            globalThis.__openbelt?.report(
              kind + "(" + JSON.stringify(name) + ").watch failed: " + message.error,
              null,
            )
            last = null
            onError(error)

            return
          }

          const text = JSON.stringify(message.result)

          if (text === last) return

          last = text
          listener(message.result)
        },
      })

      if (conn.socket?.readyState === 1)
        conn.socket.send(
          JSON.stringify({
            type: kind === "aggregate" ? "watch_aggregate" : "watch",
            sub,
            name,
            input: given,
          }),
        )

      return () => {
        conn.queries.delete(sub)

        if (conn.socket?.readyState === 1)
          conn.socket.send(JSON.stringify({ type: "unwatch", sub }))
      }
    },
  }
}

let watchCount = 0

const ownApi = appApi(previewPath)

/** @type {Promise<unknown> | null} */
let viewer = null

/** @type {Set<string | null>} */
const inEnv =
  env === null
    ? new Set()
    : await fetch("/_apps?env=" + encodeURIComponent(env))
        .then((r) => (r.ok ? r.json() : []))
        .then((/** @type {Array<{ app: string; env: string | null }>} */ apps) => {
          /** @type {Set<string | null>} */
          const names = new Set()

          for (const a of apps) if (a.env !== null) names.add(a.app)

          return names
        })
        .catch(() => new Set([own]))

/**
 * A page of an app (this one, or another), on its own host: in this page's environment when it's there.
 * @param {string} name
 * @param {string} [path]
 */
export const appUrl = (name, path = "") => {
  const page = path.replace(/^\//, "")
  const origin = location.protocol + "//" + name + appSeparator + workspaceHost

  return origin + (name === own || inEnv.has(name) ? previewPath : "") + "/" + page
}

/**
 * The person's OpenBelt theme, "light" or "dark", which OpenBelt also puts on the page's root as data-theme before it paints (unless
 * the page has its own). watch(listener) calls it now and on each change, and returns a stop function.
 */
export const theme = {
  get current() {
    return (
      globalThis.__openbeltTheme?.() ??
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    )
  },
  /** @param {(next: "light" | "dark") => void} listener */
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

/** @type {Map<number, (m: { heard?: boolean; ok?: boolean; value?: unknown; error?: { message: string; name: string } }) => void>} */
const deviceWaiting = new Map()

let deviceCalls = 0

addEventListener("message", (e) => {
  if (e.source === parent && e.origin === workspaceOrigin && e.data && e.data.openbelt === "device")
    deviceWaiting.get(e.data.id)?.(e.data)
})

/**
 * @param {string} op
 * @param {Record<string, unknown>} [fields]
 * @returns {Promise<{ id: number; value: unknown }>}
 */
const broker = (op, fields = {}) =>
  new Promise((resolve, reject) => {
    const id = ++deviceCalls

    const unheard = setTimeout(() => {
      deviceWaiting.delete(id)
      reject(
        Object.assign(
          new Error(
            "device." +
              op +
              ": this page is in a frame OpenBelt doesn't run; open the app in OpenBelt or in Fullscreen",
          ),
          { name: "NotSupportedError" },
        ),
      )
    }, 3000)

    deviceWaiting.set(id, (m) => {
      clearTimeout(unheard)

      if (m.heard) return

      deviceWaiting.delete(id)

      if (m.ok) resolve({ id, value: m.value })
      else
        reject(
          Object.assign(new Error(m.error?.message ?? "device error"), {
            name: m.error?.name ?? "Error",
          }),
        )
    })
    parent.postMessage({ openbelt: "device", id, op, ...fields }, workspaceOrigin)
  })

/** @param {GeolocationPosition} p */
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
/**
 * @param {MediaStream} stream
 * @param {number} media
 * @param {RTCPeerConnection | null} link
 */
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
  /**
   * Where the device is: { latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed, timestamp }.
   * @param {PositionOptions} [options]
   */
  async location(options = {}) {
    if (brokered) return (await broker("location", { options })).value

    const pos = await /** @type {Promise<GeolocationPosition>} */ (
      new Promise((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(
          resolve,
          (e) =>
            reject(
              Object.assign(new Error(e.message), {
                name: ["", "NotAllowedError", "NotFoundError", "TimeoutError"][e.code] || "Error",
              }),
            ),
          options,
        ),
      )
    )

    return positionOf(pos)
  },
  /**
   * The camera, the microphone or both, as getUserMedia's constraints ask: a MediaStream. Stop its tracks when done.
   * @param {MediaStreamConstraints} [constraints]
   */
  async media(constraints = { video: true }) {
    if (!brokered) return await navigator.mediaDevices.getUserMedia(constraints)

    const { id, value: rawValue } = await broker("media", {
      constraints: { video: constraints.video ?? false, audio: constraints.audio ?? false },
    })

    const value =
      /** @type {{ tracks?: MediaStreamTrack[]; kinds: number; offer: RTCSessionDescriptionInit }} */ (
        rawValue
      )

    if (value.tracks) return stopsTogether(new MediaStream(value.tracks), id, null)

    const pc = new RTCPeerConnection()
    /** @type {MediaStreamTrack[]} */
    const tracks = []

    const arrived = new Promise((resolve) => {
      pc.ontrack = (e) => {
        tracks.push(e.track)

        if (tracks.length === value.kinds) resolve(undefined)
      }
    })

    await pc.setRemoteDescription(value.offer)
    await pc.setLocalDescription(await pc.createAnswer())
    await new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") {
        resolve(undefined)

        return
      }

      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") resolve(undefined)
      })
      setTimeout(() => resolve(undefined), 3000)
    })
    const desc = pc.localDescription

    await broker("answer", {
      media: id,
      answer: { type: desc?.type, sdp: desc?.sdp },
    })
    await arrived

    return stopsTogether(new MediaStream(tracks), id, pc)
  },
  /**
   * The device's share sheet, from a tap: { title, text, url, files } as navigator.share takes them.
   * @param {ShareData} data
   */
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

const desktopBridge = () =>
  /** @type {Record<string, any> | null} */ (
    /** @type {any} */ (globalThis).openbeltDesktop ?? null
  )

const browserUnavailable = () => Promise.resolve({ ok: false, error: "BROWSER_MODE" })

/**
 * Progressive OpenBelt Desktop host API. Works inside an installed OpenBelt Desktop app window
 * after the viewer approves the app's version-pinned desktop permissions; safely reports
 * unavailable / no-ops in regular browsers.
 */
export const desktop = {
  get available() {
    return desktopBridge() !== null
  },
  async capabilities() {
    const bridge = desktopBridge()

    return bridge ? await bridge.capabilities() : []
  },
  /** @param {boolean} enabled */
  setClickThrough(enabled) {
    const bridge = desktopBridge()

    return bridge ? bridge.setClickThrough(enabled) : browserUnavailable()
  },
  /** @param {boolean} enabled */
  setAlwaysOnTop(enabled) {
    const bridge = desktopBridge()

    return bridge ? bridge.setAlwaysOnTop(enabled) : browserUnavailable()
  },
  /** @param {Record<string, unknown>} bounds */
  setBounds(bounds) {
    const bridge = desktopBridge()

    return bridge ? bridge.setBounds(bounds) : browserUnavailable()
  },
  /** @param {Record<string, unknown>} options */
  setTray(options) {
    const bridge = desktopBridge()

    return bridge ? bridge.setTray(options) : browserUnavailable()
  },
  popover: {
    show() {
      const bridge = desktopBridge()

      return bridge && bridge.popover && typeof bridge.popover.show === "function"
        ? bridge.popover.show()
        : browserUnavailable()
    },
    hide() {
      const bridge = desktopBridge()

      return bridge && bridge.popover && typeof bridge.popover.hide === "function"
        ? bridge.popover.hide()
        : browserUnavailable()
    },
    /** @param {{ width?: number; height?: number }} size */
    resize(size) {
      const bridge = desktopBridge()

      return bridge && bridge.popover && typeof bridge.popover.resize === "function"
        ? bridge.popover.resize(size)
        : browserUnavailable()
    },
  },
  /** @param {string} [path] */
  openWindow(path) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.openWindow === "function"
      ? bridge.openWindow(path)
      : browserUnavailable()
  },
  /** @param {(action: unknown) => void} handler */
  onTrayAction(handler) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.onTrayAction === "function"
      ? bridge.onTrayAction(handler)
      : () => {}
  },
  /**
   * @param {string} accelerator
   * @param {() => void} handler
   */
  onShortcut(accelerator, handler) {
    const bridge = desktopBridge()

    return bridge && typeof bridge.onShortcut === "function"
      ? bridge.onShortcut(accelerator, handler)
      : () => {}
  },
  /** @param {Record<string, unknown>} options */
  notify(options) {
    const bridge = desktopBridge()

    return bridge ? bridge.notify(options) : browserUnavailable()
  },
  capture: {
    /** @param {Record<string, unknown>} [options] */
    sources(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.sources === "function"
        ? bridge.capture.sources(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} [options] */
    screen(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.screen === "function"
        ? bridge.capture.screen(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} [options] */
    region(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.region === "function"
        ? bridge.capture.region(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} [options] */
    prepareStream(options) {
      const bridge = desktopBridge()

      return bridge && bridge.capture && typeof bridge.capture.prepareStream === "function"
        ? bridge.capture.prepareStream(options)
        : browserUnavailable()
    },
  },
  clipboard: {
    /** @param {Record<string, unknown>} [options] */
    read(options) {
      const bridge = desktopBridge()

      return bridge && bridge.clipboard && typeof bridge.clipboard.read === "function"
        ? bridge.clipboard.read(options)
        : browserUnavailable()
    },
    /** @param {Record<string, unknown>} payload */
    write(payload) {
      const bridge = desktopBridge()

      return bridge && bridge.clipboard && typeof bridge.clipboard.write === "function"
        ? bridge.clipboard.write(payload)
        : browserUnavailable()
    },
  },
  getDisplay() {
    const bridge = desktopBridge()

    return bridge && typeof bridge.getDisplay === "function"
      ? bridge.getDisplay()
      : browserUnavailable()
  },
  show() {
    const bridge = desktopBridge()

    return bridge && typeof bridge.show === "function" ? bridge.show() : browserUnavailable()
  },
  hide() {
    const bridge = desktopBridge()

    return bridge && typeof bridge.hide === "function" ? bridge.hide() : browserUnavailable()
  },
  requestPermissions() {
    const bridge = desktopBridge()

    return bridge ? bridge.requestPermissions() : browserUnavailable()
  },
}

// fetch can't tell how much of a body has gone out, so an upload whose page wants to know goes by XMLHttpRequest, answering as
// fetch would (a Response, or a rejection: TypeError when nothing answered, AbortError when its signal aborted).
/**
 * @param {(progress: { loaded: number; total: number }) => void} onProgress
 * @returns {(url: string, init: RequestInit) => Promise<Response>}
 */
const sendWithProgress = (onProgress) => (url, init) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const body = /** @type {Blob} */ (init.body)

    xhr.open(init.method ?? "POST", url)

    for (const [key, value] of Object.entries(init.headers || {}))
      xhr.setRequestHeader(key, String(value))

    xhr.upload.addEventListener("progress", (event) =>
      onProgress({
        loaded: event.loaded,
        total: event.lengthComputable ? event.total : body.size,
      }),
    )
    xhr.addEventListener("load", () => {
      const headers = new Headers()

      for (const line of xhr.getAllResponseHeaders().trim().split("\n")) {
        const at = line.indexOf(":")

        if (at > 0) headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim())
      }

      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status, headers }),
      )
    })
    xhr.addEventListener("error", () => reject(new TypeError("the connection failed")))
    xhr.addEventListener("abort", () =>
      reject(new DOMException("the upload was cancelled", "AbortError")),
    )

    if (init.signal) {
      if (init.signal.aborted) {
        reject(new DOMException("the upload was cancelled", "AbortError"))

        return
      }

      init.signal.addEventListener("abort", () => xhr.abort(), { once: true })
    }

    xhr.send(body)
  })

export const files = {
  /**
   * @param {Blob & { name?: string }} blob
   * @param {{ name?: string; onProgress?: (progress: { loaded: number; total: number }) => void; signal?: AbortSignal }} [options]
   */
  async put(blob, { name, onProgress, signal } = {}) {
    const fileName = name ?? blob.name
    /** @type {Record<string, string>} */
    const headers = { "content-type": blob.type || "application/octet-stream" }

    if (fileName) headers["x-openbelt-file-name"] = encodeURIComponent(fileName)

    return await request(previewPath, "/_files", {
      method: "POST",
      body: blob,
      headers,
      signal,
      send: onProgress ? sendWithProgress(onProgress) : undefined,
    })
  },
  /** @param {string} id */
  async delete(id) {
    await request(previewPath, "/_files/" + encodeURIComponent(id), { method: "DELETE" })
  },
}

export const db = {
  ...ownApi,
  /** @param {string} name */
  app(name) {
    if (name === own) return ownApi

    if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(name)) {
      throw new Error(
        "db.app(" +
          JSON.stringify(name) +
          '): an app name is lowercase letters, digits and dashes, like "lunch"; db.apps() lists them',
      )
    }

    return appApi("/a/" + name + previewPath)
  },
  apps: () => request("", "/_apps" + (env === null ? "" : "?env=" + encodeURIComponent(env))),
  // Asked once per page load unless refresh.
  /** @param {{ refresh?: boolean }} [options] */
  me(options = {}) {
    if (viewer === null || options.refresh) {
      viewer = fetch("/_me" + (env === null ? "" : "?env=" + encodeURIComponent(env)), {
        cache: "no-store",
      }).then((r) => (r.ok ? r.json() : null))
    }

    return viewer
  },
}

// Connection tools: the ones this app's openbelt.json "tools" binds, called on this host (so OpenBelt
// knows which app's page it is) as whoever is viewing. OpenBelt decides and holds every token.
const LABELS = __CONNECTION_LABELS__

/** @param {string} name */
const labelOf = (name) => LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1)

/** @param {string | null | undefined} url */
const withReturn = (url) =>
  url ? url + (url.includes("?") ? "&" : "?") + "return=" + encodeURIComponent(location.href) : null

/** @type {Set<string>} */
const sheetShown = new Set()

// One sheet per page: it names every account this app still needs the viewer to review (tools.list()), the refused one first.
/** @param {{ tool?: string; code?: string | null; url?: string | null; message?: string }} error */
const showSheet = async (error) => {
  const connectionName = error.tool ? (error.tool.split(".")[0] ?? "") : ""

  if (!error.url || sheetShown.size > 0 || !document.body) return

  sheetShown.add(connectionName || "__account__")

  let titleText
  let buttonText = "Review"

  if (connectionName === "chatgpt") {
    titleText = "This app wants to use your ChatGPT account"
    buttonText = "Connect"
  } else {
    let listed = null

    try {
      const res = await fetch(previewPath + "/_tools", { credentials: "same-origin" })

      if (res.ok) listed = await res.json()
    } catch {}

    /** @type {string[]} */
    const waiting = []

    for (const t of (listed && listed.tools) || []) {
      if (t.code === "needs_token" || t.code === "needs_consent") {
        const part = String(t.tool).split(".")[0]

        if (part) waiting.push(part)
      }
    }

    const names = [...new Set([...(connectionName ? [connectionName] : []), ...waiting])]

    if (names.length === 0) {
      titleText = "This app wants to connect an account"
      buttonText = "Connect"
    } else {
      const labels = names.map(labelOf)

      const accounts =
        labels.length === 1
          ? labels[0]
          : labels.slice(0, -1).join(", ") + " and " + labels[labels.length - 1]

      titleText = "This app wants to use your " + accounts
    }
  }

  const host = document.createElement("openbelt-sheet")
  const root = host.attachShadow({ mode: "closed" })

  /**
   * @template {keyof HTMLElementTagNameMap} K
   * @param {K} tag
   * @param {string} className
   * @param {string} [text]
   * @returns {HTMLElementTagNameMap[K]}
   */
  const el = (tag, className, text) => {
    const node = document.createElement(tag)

    if (className) node.className = className

    if (text) node.textContent = text

    return node
  }

  const style = el("style", "", __SHEET_CSS__)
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
  sheet.setAttribute("aria-label", title.textContent ?? "")
  scrim.setAttribute("aria-hidden", "true")
  brand.innerHTML = __OPENBELT_WORDMARK__
  go.href = error.url
  go.target = "_top"
  go.rel = "noopener"
  later.type = "button"

  const close = () => {
    host.remove()
    removeEventListener("keydown", onKey, true)
  }

  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    if (e.key === "Escape") close()
  }

  // Following the link leaves the page: the button shows it's on its way.
  go.addEventListener("click", () => go.setAttribute("aria-busy", "true"))
  later.addEventListener("click", close)
  scrim.addEventListener("click", close)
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
   * @param {string} name
   * @param {Record<string, unknown>} [input]
   * @param {{ fields?: string[]; prompt?: boolean }} [options]
   */
  async call(name, input = {}, options = {}) {
    const label = "tools.call(" + JSON.stringify(name) + ")"

    /**
     * @param {string} message
     * @param {Record<string, unknown>} fields
     * @returns {SdkError}
     */
    const failed = (message, fields) =>
      Object.assign(new Error(message), { tool: name, url: null, openbeltReported: true }, fields)

    /** @type {Response} */
    let response

    try {
      response = await fetch(
        previewPath + "/_tools/call",
        json(
          "POST",
          options.fields ? { tool: name, input, fields: options.fields } : { tool: name, input },
        ),
      )
    } catch (cause) {
      const errCause = /** @type {{ message?: string } | null | undefined} */ (cause)

      const error = failed(
        "couldn't reach OpenBelt: " + (errCause?.message ?? String(cause)) + " (trace none)",
        {
          status: 0,
          code: "unreachable",
          fix: "Check the network and try again",
          trace: null,
        },
      )

      globalThis.__openbelt?.report(label + " failed: " + error.message, null)
      throw error
    }

    const trace = response.headers.get("x-openbelt-trace")
    const body = await response.json().catch(() => null)

    if (!response.ok || body === null) {
      const error = failed(
        ((body && body.error) || response.status + " " + response.statusText) +
          " (trace " +
          trace +
          ")",
        {
          status: response.status,
          code: (body && body.code) || null,
          fix: (body && body.fix) || null,
          url: withReturn(body && body.url),
          setting: (body && body.setting) || null,
          trace,
        },
      )

      if (
        (error.code === "needs_token" || error.code === "needs_consent") &&
        options.prompt !== false
      )
        showSheet(error).catch(() => {})

      // A refusal is an answer, already in app_logs with its trace; a failure is reported too.
      if (response.status >= 500)
        globalThis.__openbelt?.report(label + " failed: " + error.message, trace)

      throw error
    }

    if (body.isError) {
      throw failed(
        name + " failed: " + (body.text || "the tool reported an error") + " (trace " + trace + ")",
        {
          status: 200,
          code: "tool_error",
          fix: "Check the input against the tool's input schema (tools.list() has it)",
          trace,
          result: body,
        },
      )
    }

    return body
  },
  /** The tools this app binds, each as the viewer may use it: usable, or why not (code, message, fix, url). */
  async list() {
    const body = await request(previewPath, "/_tools")
    const out = []

    for (const t of /** @type {Array<{ url?: string } & Record<string, unknown>>} */ (body.tools)) {
      out.push(t.url ? { ...t, url: withReturn(t.url) } : t)
    }

    return out
  },
}

// Built-in AI primitives: ai.stream, ai.run, ai.status.
// Streaming runs directly against /_ai/step on the host (bypassing QuickJS) and drives multi-step
// tool calls from the browser so onToolCall can pause arbitrarily long for human approval.
/** @param {Uint8Array} bytes */
const bytesToBase64 = (bytes) => {
  let binary = ""
  const chunk = 0x8000

  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }

  return btoa(binary)
}

/** @param {unknown} f */
const encodeAiFile = async (f) => {
  if (typeof f === "string") return { id: f }

  if (f && typeof f === "object" && "id" in f && typeof f.id === "string" && !(f instanceof Blob))
    return { id: f.id }

  if (f instanceof Blob) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    const namedBlob = /** @type {Blob & { name?: string }} */ (f)

    return {
      name: typeof namedBlob.name === "string" && namedBlob.name ? namedBlob.name : "attachment",
      type: f.type || "application/octet-stream",
      data: bytesToBase64(bytes),
    }
  }

  return f
}

/**
 * @typedef {{
 *   prompt?: string
 *   files?: unknown[]
 *   messages?: Array<Record<string, unknown>>
 *   system?: string
 *   schema?: unknown
 *   functions?: unknown
 *   toolChoice?: unknown
 *   webSearch?: boolean
 *   tier?: string
 *   model?: string
 *   maxSteps?: number
 *   signal?: AbortSignal
 *   connectPrompt?: boolean
 *   onToolCall?: (call: { id: string; name: string; input: unknown; readOnly: boolean }, ctx: { signal: AbortSignal | undefined }) => unknown
 * }} AiRequest
 */

/** @param {AiRequest} req */
const normalizeAiMessages = async (req) => {
  const raw = Array.isArray(req.messages)
    ? req.messages
    : [
        {
          role: "user",
          content: req.prompt ?? "",
          ...(req.files ? { files: req.files } : {}),
        },
      ]

  /** @type {Array<Record<string, unknown>>} */
  const out = []

  for (const m of raw) {
    if (m.role === "user" && Array.isArray(m.files) && m.files.length > 0) {
      const encodedFiles = []

      for (const f of m.files) encodedFiles.push(await encodeAiFile(f))

      out.push({ role: "user", content: String(m.content ?? ""), files: encodedFiles })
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

/** @param {string | null | undefined} url */
const withAiReturn = (url) => {
  if (!url) return null

  return url + (url.includes("?") ? "&" : "?") + "return=" + encodeURIComponent(location.href)
}

export const ai = {
  async status() {
    /** @type {Response} */
    let response

    try {
      response = await fetch(previewPath + "/_ai/status", {
        cache: "no-store",
        credentials: "same-origin",
      })
    } catch (cause) {
      const errCause = /** @type {{ message?: string } | null | undefined} */ (cause)

      return {
        ready: false,
        provider: null,
        code: "unreachable",
        message: "Could not reach OpenBelt: " + (errCause?.message || String(cause)),
        fix: "Check the network and try again",
        capabilities: {
          vision: false,
          pdf: false,
          webSearch: false,
          webSearchWithTools: false,
          jsonSchema: false,
          tools: false,
        },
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
        capabilities: {
          vision: false,
          pdf: false,
          webSearch: false,
          webSearchWithTools: false,
          jsonSchema: false,
          tools: false,
        },
        tiers: { fast: "", balanced: "", deep: "" },
        contextWindow: 128000,
      }
    }

    return body.url ? { ...body, url: withAiReturn(body.url) } : body
  },

  /** @param {AiRequest} [req] */
  async *stream(req = {}) {
    const signal = req.signal
    const maxSteps = Math.min(Math.max(req.maxSteps ?? 5, 1), 20)
    const connectPrompt = req.connectPrompt !== false
    const onToolCall = typeof req.onToolCall === "function" ? req.onToolCall : null
    /** @type {Array<{ title: string; url: string }>} */
    const allSources = []
    /** @type {Set<string>} */
    const seenSources = new Set()
    /** @type {Array<{ id: string; name: string; input: unknown; result: unknown; isError: boolean }>} */
    const allCalls = []
    /** @type {Array<Record<string, unknown>>} */
    const newMessages = []
    let partialText = ""

    /** @type {{ inputTokens: number; outputTokens: number; reasoningTokens: number; totalTokens: number; costUsd: number | null }} */
    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      costUsd: null,
    }

    let sawNonZeroCost = false
    let sawSubscriptionCost = false

    /**
     * @param {string} code
     * @param {string} message
     * @param {{ fix?: string | null; url?: string | null; retryable?: boolean }} [extra]
     */
    const makeError = (code, message, extra = {}) => {
      const url = extra.url ? withAiReturn(extra.url) : null

      if ((code === "needs_token" || code === "needs_consent") && url && connectPrompt) {
        showSheet({ tool: "chatgpt", code, url, message }).catch(() => {})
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

    /** @type {Array<Record<string, unknown>>} */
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
        ...(req.webSearch !== undefined ? { webSearch: req.webSearch } : {}),
        ...(req.tier !== undefined ? { tier: req.tier } : {}),
        ...(req.model !== undefined ? { model: req.model } : {}),
        step,
      }

      /** @type {Response} */
      let response

      try {
        response = await fetch(previewPath + "/_ai/step", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify(body),
          ...(signal === undefined ? {} : { signal }),
        })
      } catch (cause) {
        const errCause = /** @type {{ name?: string; message?: string } | null | undefined} */ (
          cause
        )

        if ((errCause && errCause.name === "AbortError") || (signal && signal.aborted)) {
          yield makeError("aborted", "Request was cancelled")

          return
        }

        yield makeError(
          "provider_error",
          "Could not reach OpenBelt AI: " + (errCause?.message || String(cause)),
          { retryable: true },
        )

        return
      }

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => null)

        yield makeError(
          (errBody && errBody.code) || (response.status === 401 ? "needs_token" : "provider_error"),
          (errBody && errBody.error) || response.status + " " + response.statusText,
          {
            fix: errBody && errBody.fix,
            url: errBody && errBody.url,
            retryable: response.status >= 500 || response.status === 429,
          },
        )

        return
      }

      const reader = response.body.getReader()
      const dec = new TextDecoder()
      let buf = ""
      let stepText = ""
      /** @type {unknown} */
      let stepData
      let stepDone = false
      /** @type {Array<{ id: string; name: string; input: unknown; readOnly: boolean; rawError?: string }>} */
      const stepToolCalls = []

      try {
        while (true) {
          const { done, value } = await reader.read()

          if (done) break

          buf += dec.decode(value, { stream: true })
          let nl = buf.indexOf("\n")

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
                  yield {
                    type: "status",
                    stage: ev.stage,
                    ...(ev.detail ? { detail: ev.detail } : {}),
                  }
                } else if (ev.type === "source" && typeof ev.url === "string") {
                  if (!seenSources.has(ev.url)) {
                    seenSources.add(ev.url)
                    const src = { title: ev.title || ev.url, url: ev.url }

                    allSources.push(src)
                    yield { type: "source", ...src }
                  }
                } else if (ev.type === "tool_call") {
                  stepToolCalls.push({
                    id: ev.id,
                    name: ev.name,
                    input: ev.input ?? {},
                    readOnly: Boolean(ev.readOnly),
                  })
                } else if (ev.type === "tool_call_raw_error") {
                  stepToolCalls.push({
                    id: ev.id,
                    name: ev.name,
                    input: {},
                    readOnly: false,
                    rawError:
                      "Invalid tool arguments: not valid JSON (" + String(ev.raw || "") + ")",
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

            nl = buf.indexOf("\n")
          }
        }
      } catch (cause) {
        const errCause = /** @type {{ name?: string; message?: string } | null | undefined} */ (
          cause
        )

        if ((errCause && errCause.name === "AbortError") || (signal && signal.aborted)) {
          yield makeError("aborted", "Request was cancelled")

          return
        }

        yield makeError("stream_interrupted", errCause?.message || "Stream interrupted", {
          retryable: true,
        })

        return
      }

      if (!stepDone) {
        yield makeError("stream_interrupted", "The AI stream ended before completion", {
          retryable: true,
        })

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

        yield {
          type: "tool_call",
          id: call.id,
          name: call.name,
          input: call.input,
          readOnly: call.readOnly,
        }

        /** @type {unknown} */
        let result
        let isError = false

        if (call.rawError) {
          result = { error: call.rawError }
          isError = true
        } else {
          let effectiveInput = call.input
          /** @type {string | null} */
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
              const errObj = /** @type {{ name?: string } | null | undefined} */ (e)

              if ((errObj && errObj.name === "AbortError") || (signal && signal.aborted)) {
                yield makeError("aborted", "Request was cancelled")

                return
              }

              deniedReason = e instanceof Error ? e.message : String(e)
            }
          }

          const allowedFunctions = new Set(Array.isArray(req.functions) ? req.functions : [])

          if (!allowedFunctions.has(call.name)) {
            result = {
              error: `function "${call.name}" was not declared in ai request functions`,
              code: "not_allowed",
            }
            isError = true
          } else if (deniedReason !== null) {
            result = { denied: true, reason: deniedReason }
            isError = true
          } else {
            try {
              result = await ownApi.fn(call.name, effectiveInput)
            } catch (e) {
              const errObj = /** @type {{ code?: string } | null | undefined} */ (e)

              result = {
                error: e instanceof Error ? e.message : String(e),
                ...(errObj?.code ? { code: errObj.code } : {}),
              }
              isError = true
            }
          }
        }

        allCalls.push({ id: call.id, name: call.name, input: call.input, result, isError })
        yield { type: "tool_result", id: call.id, name: call.name, result, isError }

        stepToolMessages.push({
          role: "tool",
          callId: call.id,
          name: call.name,
          result,
          isError,
        })
      }

      // Commit the assistant tool-call turn and all of its tool results atomically so an abort
      // mid-approval never leaves an orphan tool call in error.messages.
      history.push(assistantMsg, ...stepToolMessages)
      newMessages.push(assistantMsg, ...stepToolMessages)
    }

    yield makeError(
      "provider_error",
      "AI loop reached maxSteps (" + maxSteps + ") without finishing",
    )
  },

  /** @param {AiRequest} [req] */
  async run(req = {}) {
    for await (const ev of ai.stream(req)) {
      if (
        ev.type === "done" &&
        "text" in ev &&
        "sources" in ev &&
        "calls" in ev &&
        "messages" in ev &&
        "usage" in ev
      ) {
        return {
          text: ev.text,
          ...("data" in ev && ev.data !== undefined ? { data: ev.data } : {}),
          sources: ev.sources,
          calls: ev.calls,
          messages: ev.messages,
          usage: ev.usage,
        }
      }

      if (ev.type === "error" && "code" in ev) {
        /** @type {SdkError} */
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

    /** @type {SdkError} */
    const err = new Error("AI stream ended without a terminal event")

    err.code = "stream_interrupted"
    err.retryable = true
    throw err
  },
}

// WebMCP: the app's functions as tools an agent in the person's browser calls, as whoever is viewing (docs/functions.md). Agents read
// the top page's tools, so in the workspace's app frame the frame's page registers them and passes each call here (frame.ts).
// Chrome drops a thrown error's message, so a refusal comes back as the result the agent reads.
/**
 * @param {string} name
 * @param {unknown} input
 */
const runTool = (name, input) =>
  ownApi.fn(name, input ?? null).catch((e) => ({ error: e.message, code: e.code, fix: e.fix }))

const webmcpTools = () => request(previewPath, "/_webmcp").catch(() => [])

if (brokered) {
  addEventListener("message", (e) => {
    if (
      e.source !== parent ||
      e.origin !== workspaceOrigin ||
      !e.data ||
      e.data.openbelt !== "webmcp"
    )
      return

    /** @param {Record<string, unknown>} body */
    const reply = (body) => parent.postMessage({ openbelt: "webmcp", ...body }, workspaceOrigin)

    if (e.data.op === "list")
      webmcpTools()
        .then((toolList) => reply({ op: "tools", tools: toolList }))
        .catch(() => {})

    if (e.data.op === "call")
      runTool(String(e.data.name), e.data.input)
        .then((value) => reply({ op: "result", id: e.data.id, value }))
        .catch(() => {})
  })
  parent.postMessage({ openbelt: "webmcp", op: "hello" }, workspaceOrigin)
} else {
  // Under the public host's bar (a frame of the same origin) the top page is reachable: the tools go there, and leave with this page.
  const top = (() => {
    try {
      return window.top?.document ?? document
    } catch {
      return document
    }
  })()

  const modelContext = top.modelContext ?? (top === document ? navigator.modelContext : undefined)

  if (typeof modelContext?.registerTool === "function") {
    const leaving = new AbortController()

    addEventListener("pagehide", () => leaving.abort())
    webmcpTools()
      .then(
        (
          /** @type {Array<{ name: string; readOnly?: boolean } & Record<string, unknown>>} */ list,
        ) => {
          for (const t of list) {
            const { readOnly, ...tool } = t

            // Current Chrome returns a promise; a refused tool mustn't stop the others.
            try {
              Promise.resolve(
                modelContext.registerTool?.(
                  {
                    ...tool,
                    ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
                    execute: (/** @type {unknown} */ input) => runTool(t.name, input),
                  },
                  { signal: leaving.signal },
                ),
              ).catch(() => {})
            } catch {}
          }

          return undefined
        },
      )
      .catch(() => {})
  }
}
