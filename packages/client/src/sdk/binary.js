import { connection } from "./connection.js"
import { previewPath } from "./env.js"

/**
 * @typedef {{
 *   join: () => void
 *   receive: (frame: DataView) => void
 *   error: (e: Error) => void
 * }} Channel
 */
let nextToken = 0

/**
 * @param {number} room
 * @param {(sid: number, data: Uint8Array) => void} onUpdate
 * @param {{bytes?: number, onLeave?: (sid: number) => void, onReset?: () => void, onError?: (e: Error) => void}} [options]
 */
export const binary = (room, onUpdate, options = {}) => {
  const width = options.bytes ?? 16

  if (!Number.isInteger(room) || room < 0 || room > 65535)
    throw new RangeError("invalid binary room")

  if (!Number.isInteger(width) || width < 1 || width > 256)
    throw new RangeError("invalid record size")

  const conn = connection(previewPath)

  if (conn.binaryRooms.has(room)) throw new Error("already joined this binary room")

  const token = ++nextToken & 65535
  /** @type {number | null} */
  let self = null
  /** @type {Uint8Array | undefined} */
  let latest
  let left = false

  /** @param {number} op @param {Uint8Array} [payload] */
  const send = (op, payload) => {
    if (conn.state.kind !== "live" || conn.state.socket.readyState !== 1) return
    const data = new Uint8Array(4 + (payload?.length ?? 0))
    data[0] = 1
    data[1] = op
    new DataView(data.buffer).setUint16(2, room, true)

    if (payload) data.set(payload, 4)
    conn.state.socket.send(data)
  }

  /** @type {Channel} */
  const channel = {
    error: options.onError ?? ((error) => console.error(error)),
    join() {
      self = null

      if (!conn.binary) {
        channel.error(new Error("binary realtime is unavailable on this server"))

        return
      }

      const join = new DataView(new ArrayBuffer(4))
      join.setUint16(0, width, true)
      join.setUint16(2, token, true)
      send(1, new Uint8Array(join.buffer))
    },
    receive(frame) {
      const op = frame.getUint8(1)
      const value = frame.getUint16(4, true)

      if (op === 4 && frame.byteLength === 8 && frame.getUint16(6, true) === token) {
        self = value

        if (latest) send(2, latest)
        options.onReset?.()
      } else if (self !== null && op === 6) options.onLeave?.(value)
      else if (self !== null && op === 3 && frame.byteLength === 8 + value * (width + 2)) {
        for (let i = 8; i < frame.byteLength; i += width + 2) {
          if (left) return
          onUpdate(frame.getUint16(i, true), new Uint8Array(frame.buffer, i + 2, width))
        }
      }
    },
  }

  conn.binaryRooms.set(room, channel)

  if (conn.state.kind === "live") channel.join()

  return {
    get self() {
      return self
    },
    /** @param {Uint8Array} data */
    update(data) {
      if (left) return

      if (!(data instanceof Uint8Array) || data.length !== width)
        throw new RangeError("wrong binary record size")
      latest = new Uint8Array(data)

      if (self !== null) send(2, latest)
    },
    leave() {
      if (left) return
      left = true
      self = null
      conn.binaryRooms.delete(room)

      if (conn.binary) send(5)
    },
  }
}
