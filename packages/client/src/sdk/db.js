import { connection } from "./connection.js"
import { env, own, previewPath } from "./env.js"
import { json, queryOf, request } from "./transport.js"

/**
 * @typedef {import("./connection.js").SdkDoc} SdkDoc
 * @typedef {import("./connection.js").SdkChange} SdkChange
 * @typedef {import("./connection.js").SdkChangeListener} SdkChangeListener
 * @typedef {import("./transport.js").SdkError} SdkError
 */

let watchCount = 0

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

      const openSocket = () =>
        (conn.state.kind === "live" || conn.state.kind === "replaying") &&
        conn.state.socket.readyState === 1
          ? conn.state.socket
          : null

      openSocket()?.send(
        JSON.stringify({
          type: kind === "aggregate" ? "watch_aggregate" : "watch",
          sub,
          name,
          input: given,
        }),
      )

      return () => {
        conn.queries.delete(sub)

        openSocket()?.send(JSON.stringify({ type: "unwatch", sub }))
      }
    },
  }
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
      /** @param {unknown[]} docs */
      addMany: (docs) => request(base, path + "/_batch", json("POST", docs)),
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

        /**
         * @type {{ kind: "loading"; early: SdkChange[] }
         *   | { kind: "live"; docs: SdkDoc[] }
         *   | { kind: "stopped" }
         * }
         */
        let watchState = { kind: "loading", early: [] }

        const off = subscribe((change) => {
          if (watchState.kind === "stopped") return

          if (watchState.kind === "loading") {
            watchState.early.push(change)

            return
          }

          const next = applied(watchState.docs, change)

          if (next !== null) {
            watchState = { kind: "live", docs: next }
            listener(next, change)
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
          } while (cursor !== null && watchState.kind === "loading")

          if (watchState.kind === "loading") {
            for (const change of watchState.early) all = applied(all, change) ?? all

            watchState.early = []
          }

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

        const currentWatch = () => watchState

        // The read goes out while the socket opens, not after its hello: the page shows its documents a few round trips sooner. A
        // change made between the read and the first socket's hello reaches neither, so then it reads once more.
        const load = async () => {
          const conn = connection(base)
          const first = await read()

          if (currentWatch().kind === "stopped") return

          watchState = { kind: "live", docs: first.all }
          listener(first.all, null)

          await conn.ready

          const afterReady = currentWatch()

          if (
            afterReady.kind !== "live" ||
            (first.seq !== null && conn.firstSeq !== null && first.seq >= conn.firstSeq)
          )
            return

          const shown = afterReady.docs

          watchState = { kind: "loading", early: [] }

          const again = await read()

          if (currentWatch().kind === "stopped") return

          watchState = { kind: "live", docs: again.all }

          if (!same(shown, again.all)) listener(again.all, null)
        }

        load().catch((error) => {
          off()

          if (watchState.kind !== "stopped") onError(error)
        })

        return () => {
          watchState = { kind: "stopped" }
          off()
        }
      },
    }
  },
  collections: () => request(base, "/_db"),
  schedules: () => request(base, "/_schedules"),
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

export const ownApi = appApi(previewPath)

/** @type {Promise<unknown> | null} */
let viewer = null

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
