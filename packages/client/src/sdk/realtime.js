import { connection, notifyPresence } from "./connection.js"
import { binary } from "./binary.js"
import { previewPath } from "./env.js"

/**
 * @typedef {import("./connection.js").SdkPresencePeer} SdkPresencePeer
 * @typedef {import("./connection.js").SdkBroadcastMessage} SdkBroadcastMessage
 * @typedef {import("./transport.js").SdkError} SdkError
 */

export const realtime = {
  binary,
  /**
   * Join an ephemeral presence room on this app's /_ws socket.
   * Calls onChange with server-stamped peers [{ id, email, name, state, self }] on sync, updates and disconnects.
   * @param {string} room
   * @param {unknown} initialState
   * @param {(peers: SdkPresencePeer[]) => void} onChange
   * @param {{ onError?: (error: SdkError) => void }} [options]
   */
  presence(room, initialState, onChange, options = {}) {
    const conn = connection(previewPath)
    const name = room
    let entry = conn.presenceRooms.get(name)
    const isNew = entry === undefined

    if (!entry) {
      entry = {
        handles: 0,
        state: initialState ?? null,
        selfId: null,
        peers: new Map(),
        ids: new Map(),
        listeners: new Set(),
        errors: new Set(),
      }
      conn.presenceRooms.set(name, entry)
    } else {
      entry.state = initialState ?? null
    }

    entry.handles += 1

    if (typeof onChange === "function") entry.listeners.add(onChange)

    if (typeof options.onError === "function") entry.errors.add(options.onError)

    const liveSocket = () =>
      conn.state.kind === "live" && conn.state.socket.readyState === 1 ? conn.state.socket : null

    if (isNew) {
      liveSocket()?.send(
        JSON.stringify({ type: "presence_join", compact: true, room: name, state: entry.state }),
      )
    } else {
      liveSocket()?.send(JSON.stringify({ type: "presence_set", room: name, state: entry.state }))

      if (entry.selfId !== null) {
        const existing = entry.peers.get(entry.selfId)

        if (existing) entry.peers.set(entry.selfId, { ...existing, state: entry.state })

        notifyPresence(entry)
      }
    }

    let left = false

    return {
      /** @param {unknown} nextState */
      update(nextState) {
        if (left) return

        const current = conn.presenceRooms.get(name)

        if (!current) return

        current.state = nextState ?? null
        liveSocket()?.send(
          JSON.stringify({ type: "presence_set", room: name, state: current.state }),
        )

        if (current.selfId !== null) {
          const existing = current.peers.get(current.selfId)

          if (existing) {
            current.peers.set(current.selfId, { ...existing, state: current.state })
            notifyPresence(current)
          }
        }
      },
      leave() {
        if (left) return

        left = true

        const current = conn.presenceRooms.get(name)

        if (!current) return

        current.handles -= 1

        if (typeof onChange === "function") current.listeners.delete(onChange)

        if (typeof options.onError === "function") current.errors.delete(options.onError)

        if (current.handles <= 0) {
          conn.presenceRooms.delete(name)
          liveSocket()?.send(JSON.stringify({ type: "presence_leave", room: name }))
        }
      },
    }
  },

  /**
   * Listen for ephemeral broadcasts in a room. Returns a stop function.
   * @param {string} room
   * @param {(message: SdkBroadcastMessage) => void} onMsg
   * @param {{ onError?: (error: SdkError) => void }} [options]
   */
  broadcast(room, onMsg, options = {}) {
    const conn = connection(previewPath)
    const name = room
    let entry = conn.broadcastRooms.get(name)
    const isNew = entry === undefined

    if (!entry) {
      entry = { listeners: new Set(), errors: new Set() }
      conn.broadcastRooms.set(name, entry)
    }

    if (typeof onMsg === "function") entry.listeners.add(onMsg)

    if (typeof options.onError === "function") entry.errors.add(options.onError)

    const liveSocket = () =>
      conn.state.kind === "live" && conn.state.socket.readyState === 1 ? conn.state.socket : null

    if (isNew) {
      liveSocket()?.send(JSON.stringify({ type: "broadcast_join", room: name }))
    }

    let stopped = false

    return () => {
      if (stopped) return

      stopped = true

      const current = conn.broadcastRooms.get(name)

      if (!current) return

      if (typeof onMsg === "function") current.listeners.delete(onMsg)

      if (typeof options.onError === "function") current.errors.delete(options.onError)

      if (current.listeners.size === 0) {
        conn.broadcastRooms.delete(name)
        liveSocket()?.send(JSON.stringify({ type: "broadcast_leave", room: name }))
      }
    }
  },

  /**
   * Send an ephemeral broadcast event to viewers in a room.
   * @param {string} room
   * @param {string} event
   * @param {unknown} [payload]
   * @param {{ self?: boolean }} [options]
   */
  send(room, event, payload = null, options = {}) {
    const conn = connection(previewPath)

    const frame = JSON.stringify({
      type: "broadcast",
      room,
      event,
      payload: payload ?? null,
      ...(options.self ? { self: true } : {}),
    })

    if (conn.state.kind === "live" && conn.state.socket.readyState === 1) {
      conn.state.socket.send(frame)
    } else if (conn.state.kind === "replaying" && conn.pendingSends.length < 32) {
      conn.pendingSends.push(frame)
    }
  },
}
