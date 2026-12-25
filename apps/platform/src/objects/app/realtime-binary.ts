// A binary channel has one fixed record width. All integers are little endian.
// Client: version 1, op, room(u16), then width(u16) and token(u16) on join or bytes on update.
// Server: same prefix, then sid(u16) on ack/leave, or count(u16), width(u16)
// and repeated [server-assigned sid(u16), bytes] on a batch.
import * as Runtime from "@openbelt/runtime"

const binaryFrame = (op: number, room: number, value: number) => {
  const frame = new DataView(new ArrayBuffer(6))
  frame.setUint8(0, 1)
  frame.setUint8(1, op)
  frame.setUint16(2, room, true)
  frame.setUint16(4, value, true)

  return frame.buffer
}

type Member = { readonly sid: number; state?: Uint8Array }

const batch = (room: number, width: number, records: ReadonlyMap<number, Uint8Array>) => {
  const bytes = new Uint8Array(8 + records.size * (width + 2))
  bytes.set(new Uint8Array(binaryFrame(3, room, records.size)))
  const view = new DataView(bytes.buffer)
  view.setUint16(6, width, true)
  let offset = 8

  for (const [sid, state] of records) {
    view.setUint16(offset, sid, true)
    bytes.set(state, offset + 2)
    offset += width + 2
  }

  return bytes.buffer
}

export const openBinary = (
  room: number,
  width: number,
  budget: ReturnType<typeof Runtime.realtimeBudget>,
) => {
  const topic = Runtime.openTopic()
  const flow = budget.room()
  const peers = new Map<Runtime.Socket, Member>()
  const ids = new Set<number>()
  const dirty = new Map<number, Uint8Array>()
  let next = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = () => {
    timer = undefined

    if (!dirty.size) return

    const count = Math.min(
      dirty.size,
      Math.max(1, Math.floor((flow.batchBytes / peers.size - 8) / (width + 2))),
    )

    if (!flow.allow((8 + count * (width + 2)) * peers.size, flush)) return

    const records = new Map<number, Uint8Array>()

    for (const [sid, state] of dirty) {
      records.set(sid, state)
      dirty.delete(sid)

      if (records.size === count) break
    }

    topic.publish(batch(room, width, records))

    if (dirty.size) schedule(0)
  }

  const schedule = (ms: number) => {
    if (timer || flow.waiting) return
    timer = setTimeout(flush, ms)
    timer.unref()
  }

  return {
    peers,
    width,
    join(ws: Runtime.Socket, token: number) {
      const member = peers.get(ws)

      if (!member) {
        do next = (next % 65535) + 1
        while (ids.has(next))
      }

      const sid = member?.sid ?? next
      const ack = new Uint8Array(8)
      ack.set(new Uint8Array(binaryFrame(4, room, sid)))
      new DataView(ack.buffer).setUint16(6, token, true)
      const snapshot = new Map<number, Uint8Array>()

      for (const peer of peers.values()) {
        if (peer.state !== undefined) snapshot.set(peer.sid, peer.state)
      }

      // Pay for the acknowledgement, snapshot and one departure per pair on entry.
      const bytes =
        8 + (snapshot.size ? 8 + snapshot.size * (width + 2) : 0) + (member ? 0 : 6 * peers.size)

      if (!budget.take(bytes)) return false
      const frames = snapshot.size ? [ack.buffer, batch(room, width, snapshot)] : [ack.buffer]

      if (!Runtime.sendEphemeral(ws, ...frames)) return false

      peers.set(ws, member ?? { sid })
      ids.add(sid)
      topic.join(ws)

      return true
    },
    update(ws: Runtime.Socket, bytes: Uint8Array) {
      const peer = peers.get(ws)

      if (!peer) return
      peer.state = bytes
      dirty.set(peer.sid, bytes)

      schedule(peers.size > 250 ? 80 : 33)
    },
    leave(ws: Runtime.Socket) {
      const peer = peers.get(ws)

      if (!peer) return
      peers.delete(ws)
      ids.delete(peer.sid)
      dirty.delete(peer.sid)

      if (!dirty.size) flow.cancel()
      topic.leave(ws)

      if (peers.size) topic.publish(binaryFrame(6, room, peer.sid))
      else clearTimeout(timer)
    },
    stop() {
      flow.cancel()
      clearTimeout(timer)

      for (const ws of peers.keys()) topic.leave(ws)
    },
  }
}
