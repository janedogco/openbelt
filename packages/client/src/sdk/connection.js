import { previewPath } from "./env.js"
import { autoUpdateEnabled, deployed, reloadForNewSdk, showUpdateToast } from "./updates.js"

/**
 * @typedef {import("./transport.js").SdkError} SdkError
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
 * @typedef {{ kind: "replaying"; socket: WebSocket }
 *   | { kind: "live"; socket: WebSocket }
 *   | { kind: "backoff"; timer: ReturnType<typeof setTimeout> }
 *   | { kind: "parked" }
 *   | { kind: "reloading" }
 * } SdkConnectionState
 *
 * @typedef {{
 *   id: string
 *   email: string | null
 *   name: string | null
 *   state: unknown
 *   self: boolean
 * }} SdkPresencePeer
 *
 * @typedef {{
 *   handles: number
 *   state: unknown
 *   selfId: string | null
 *   ids: Map<number, string>
 *   peers: Map<string, { sid?: number; id: string; email: string | null; name: string | null; state: unknown }>
 *   listeners: Set<(peers: SdkPresencePeer[]) => void>
 *   errors: Set<(error: SdkError) => void>
 * }} SdkPresenceRoom
 *
 * @typedef {{
 *   room: string
 *   event: string
 *   payload: unknown
 *   from: { id: string; email: string | null; name: string | null }
 * }} SdkBroadcastMessage
 *
 * @typedef {{
 *   listeners: Set<(message: SdkBroadcastMessage) => void>
 *   errors: Set<(error: SdkError) => void>
 * }} SdkBroadcastRoom
 *
 * @typedef {{
 *   listeners: Map<string, SdkChangeListener[]>
 *   queries: Map<string, SdkWatchedQuery>
 *   presenceRooms: Map<string, SdkPresenceRoom>
 *   binaryRooms: Map<number, import("./binary.js").Channel>
 *   binary: boolean
 *   broadcastRooms: Map<string, SdkBroadcastRoom>
 *   pendingSends: string[]
 *   state: SdkConnectionState
 *   seq: number | null
 *   firstSeq: number | null
 *   ready: Promise<void>
 *   opened: boolean
 *   hiddenMs: number | null
 * }} SdkConnection
 */

/** @type {Map<string, SdkConnection>} */
const connections = new Map()

/** @param {SdkPresenceRoom} entry */
export const notifyPresence = (entry) => {
  /** @type {SdkPresencePeer[]} */
  const list = [...entry.peers.values()].map((peer) => ({
    id: peer.id,
    email: peer.email,
    name: peer.name,
    state: peer.state,
    self: entry.selfId !== null && peer.id === entry.selfId,
  }))

  for (const listener of Array.from(entry.listeners)) listener(list)
}

/** @param {string} base */
export const connection = (base) => {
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
    presenceRooms: new Map(),
    binaryRooms: new Map(),
    binary: false,
    broadcastRooms: new Map(),
    pendingSends: [],
    state: { kind: "parked" },
    seq: null,
    firstSeq: null,
    ready: new Promise((resolve) => {
      markReady = resolve
    }),
    opened: false,
    hiddenMs: null,
  }

  connections.set(base, conn)

  const connect = () => {
    if (
      conn.state.kind === "replaying" ||
      conn.state.kind === "live" ||
      conn.state.kind === "reloading"
    )
      return

    if (conn.state.kind === "backoff") clearTimeout(conn.state.timer)

    const scheme = location.protocol === "https:" ? "wss:" : "ws:"
    // batch=1: messages sent together arrive as one {type: "batch", messages} frame (a replay of thousands, as few frames).
    const since = conn.seq === null ? "?batch=1" : "?batch=1&since=" + conn.seq
    const socket = new WebSocket(scheme + "//" + location.host + base + "/_ws" + since)

    socket.binaryType = "arraybuffer"
    conn.state = { kind: "replaying", socket }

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

    const isCurrent = () =>
      (conn.state.kind === "replaying" || conn.state.kind === "live") &&
      conn.state.socket === socket

    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- preserve direct property assignment for WebSocket wrappers
    socket.onmessage = (event) => {
      if (!isCurrent()) return

      heard = Date.now()

      if (event.data === "pong") return

      if (event.data instanceof ArrayBuffer) {
        if (event.data.byteLength >= 6) {
          const frame = new DataView(event.data)
          conn.binaryRooms.get(frame.getUint16(2, true))?.receive(frame)
        }

        return
      }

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
        conn.state = { kind: "live", socket }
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

        conn.binary = message.binary === true

        for (const entry of conn.binaryRooms.values()) entry.join()

        for (const [room, entry] of conn.presenceRooms) {
          entry.selfId = null
          entry.peers.clear()
          socket.send(
            JSON.stringify({ type: "presence_join", compact: true, room, state: entry.state }),
          )
        }

        for (const room of conn.broadcastRooms.keys()) {
          socket.send(JSON.stringify({ type: "broadcast_join", room }))
        }

        for (const frame of conn.pendingSends.splice(0)) socket.send(frame)
      }

      if (message.type === "query") conn.queries.get(String(message.sub))?.on(message)

      if (message.type === "presence_sync" || message.type === "presence_diff") {
        const entry = conn.presenceRooms.get(String(message.room ?? ""))

        if (!entry) return
        const sync = message.type === "presence_sync"

        if (sync) {
          entry.selfId = typeof message.self === "string" ? message.self : null
          entry.peers.clear()
          entry.ids.clear()
        }

        const peers = sync ? message.peers : message.upserts

        if (Array.isArray(peers)) {
          for (const peer of peers) {
            if (!peer || typeof peer.id !== "string") continue

            if (typeof peer.sid === "number") entry.ids.set(peer.sid, peer.id)
            entry.peers.set(peer.id, {
              sid: peer.sid,
              id: peer.id,
              email: typeof peer.email === "string" ? peer.email : null,
              name: typeof peer.name === "string" ? peer.name : null,
              state: peer.id === entry.selfId ? entry.state : (peer.state ?? null),
            })
          }
        }

        if (Array.isArray(message.u)) {
          for (const [sid, state] of message.u) {
            const id = entry.ids.get(sid)

            if (id === undefined || id === entry.selfId) continue
            const peer = entry.peers.get(id)

            if (peer) entry.peers.set(id, { ...peer, state })
          }
        }

        if (Array.isArray(message.leaves)) {
          for (const id of message.leaves) {
            const sid = entry.peers.get(id)?.sid

            if (sid !== undefined) entry.ids.delete(sid)
            entry.peers.delete(id)
          }
        }

        notifyPresence(entry)
      }

      if (message.type === "broadcast") {
        const room = String(message.room ?? "")
        const entry = conn.broadcastRooms.get(room)

        if (entry) {
          const rawFrom =
            message.from && typeof message.from === "object"
              ? /** @type {Record<string, unknown>} */ (message.from)
              : {}

          /** @type {SdkBroadcastMessage} */
          const eventMsg = {
            room,
            event: typeof message.event === "string" ? message.event : "message",
            payload: message.payload ?? null,
            from: {
              id: typeof rawFrom.id === "string" ? rawFrom.id : "",
              email: typeof rawFrom.email === "string" ? rawFrom.email : null,
              name: typeof rawFrom.name === "string" ? rawFrom.name : null,
            },
          }

          for (const listener of Array.from(entry.listeners)) listener(eventMsg)
        }
      }

      if (message.type === "realtime_error") {
        const room = typeof message.room === "string" ? message.room : null

        /** @type {SdkError} */
        const err = Object.assign(
          new Error(
            typeof message.message === "string"
              ? message.message
              : "realtime error: " + String(message.code ?? "invalid"),
          ),
          {
            code: typeof message.code === "string" ? message.code : "invalid",
            status: null,
            trace: null,
          },
        )

        let handled = false

        if (room !== null) {
          if (message.binary === true) {
            conn.binaryRooms.get(Number(room))?.error(err)

            return
          }

          const pRoom = conn.presenceRooms.get(room)

          if (pRoom && pRoom.errors.size > 0) {
            handled = true

            for (const onError of Array.from(pRoom.errors)) onError(err)
          }

          const bRoom = conn.broadcastRooms.get(room)

          if (bRoom && bRoom.errors.size > 0) {
            handled = true

            for (const onError of Array.from(bRoom.errors)) onError(err)
          }
        }

        if (!handled) console.error("realtime error:", err)
      }

      if (message.type === "reload" && base === previewPath) deployed(message)

      if (message.type === "change") {
        const doc = /** @type {SdkDoc} */ (message.doc)
        const op = String(message.op)

        // Replay is ordered by sequence. Resume a cut-short replay after its last delivered document.
        conn.seq = Math.max(conn.seq ?? 0, doc.seq)

        for (const listener of conn.listeners.get(doc.collection) ?? []) {
          listener({ op, doc })
        }
      }
    }

    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- preserve direct property assignment for WebSocket wrappers
    socket.onclose = (event) => {
      clearInterval(beat)

      if (!isCurrent()) return

      if (event.code === 4403) {
        conn.state = { kind: "reloading" }
        location.reload()

        return
      }

      conn.state = { kind: "backoff", timer: setTimeout(connect, 1000) }
    }
  }

  const park = () => {
    const prev = conn.state

    if (prev.kind === "parked" || prev.kind === "reloading") return

    conn.state = { kind: "parked" }

    if (prev.kind === "backoff") clearTimeout(prev.timer)
    else prev.socket.close(1000, "the tab is hidden")
  }

  // An open socket keeps its app in memory on the server. A tab hidden for a while (hiddenMs, from the hello) lets it go; shown
  // again, it connects with ?since= and gets what changed meanwhile, as after a dropped connection.
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hiding)

    if (document.visibilityState === "hidden") {
      if (conn.hiddenMs === null) return

      hiding = setTimeout(park, conn.hiddenMs)

      return
    }

    if (conn.state.kind === "parked") connect()
  })

  connect()

  return conn
}
