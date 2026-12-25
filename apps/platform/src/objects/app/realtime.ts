// In-memory ephemeral presence and broadcast hub multiplexed over /_ws.
// Runs on the runtime's ephemeral WebSocket fast path: never touches SQLite, turns, settle(), or the journal.
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { DatasetName, Json } from "@openbelt/model"
import type { Audience } from "../../lib/public.ts"
import * as Runtime from "@openbelt/runtime"
import { openBinary } from "./realtime-binary.ts"

const REALTIME_LIMITS = {
  workspaceMaxPayloadBytes: 4096,
  publicMaxPayloadBytes: 1024,
  ratePerSec: 20,
  rateBurst: 40,
  roomBroadcastPerSec: 200,
  roomBroadcastBurst: 400,
  maxRoomsPerApp: 64,
  maxRoomsPerSocket: 8,
  maxViewersPerRoom: 1000,
  maxRoomNameLen: 128,
  maxEventNameLen: 64,
  coalesceThreshold: 12,
  coalesceMs: 33,
  maxBufferedBytes: 256 * 1024,
} as const

const REALTIME_TYPE =
  /"type"\s*:\s*"(?:presence_join|presence_set|presence_leave|broadcast_join|broadcast_leave|broadcast)"/

const LIVE_QUERY_TYPE = /"type"\s*:\s*"(?:watch|watch_aggregate|unwatch)"/

const RealtimeClientMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("presence_join"),
    compact: Schema.optionalKey(Schema.Boolean),
    room: Schema.String,
    state: Schema.optionalKey(Schema.Json),
  }),
  Schema.Struct({
    type: Schema.Literal("presence_set"),
    room: Schema.String,
    state: Schema.optionalKey(Schema.Json),
  }),
  Schema.Struct({
    type: Schema.Literal("presence_leave"),
    room: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("broadcast_join"),
    room: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("broadcast_leave"),
    room: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("broadcast"),
    room: Schema.String,
    event: Schema.optionalKey(Schema.String),
    payload: Schema.optionalKey(Schema.Json),
    self: Schema.optionalKey(Schema.Boolean),
  }),
])

const decodeClientMessage = Schema.decodeUnknownOption(Schema.fromJsonString(RealtimeClientMessage))

export type RealtimeIdentity = {
  readonly dataset: DatasetName
  readonly audience: Audience
  readonly email: string | null
  readonly name: string | null
}

type RealtimeViewer = {
  readonly id: string
  readonly dataset: DatasetName
  readonly audience: Audience
  readonly email: string | null
  readonly name: string | null
}

type StampedPeer = {
  readonly sid: number
  readonly id: string
  readonly email: string | null
  readonly name: string | null
  readonly state: Json
}

type TokenBucket = {
  tokens: number
  lastRefillMs: number
}

type SocketEntry = {
  readonly ws: Runtime.Socket
  readonly viewer: RealtimeViewer
  readonly binaryRooms: Set<string>
  readonly presenceRooms: Set<string>
  readonly broadcastRooms: Set<string>
  readonly errors: TokenBucket
  readonly bucket: TokenBucket
}

type RoomMember = {
  readonly socket: SocketEntry
  readonly compact: boolean
  readonly peer: StampedPeer
  readonly bytes: number
}

type Budget = ReturnType<typeof Runtime.realtimeBudget>

type RoomEntry = {
  readonly flow: ReturnType<Budget["room"]>
  readonly key: string
  readonly room: string
  readonly audience: Audience
  readonly members: Map<string, RoomMember>
  readonly listeners: Set<SocketEntry>
  readonly dirtyUpserts: Map<string, StampedPeer>
  readonly joined: Set<string>
  readonly compact: ReturnType<typeof Runtime.openTopic>
  readonly legacy: ReturnType<typeof Runtime.openTopic>
  nextSid: number
  legacyCount: number
  bytes: number
  timer?: ReturnType<typeof setTimeout> | undefined
  readonly broadcastBucket: TokenBucket
}

const roomKeyOf = (viewer: RealtimeViewer, room: string) =>
  `${viewer.dataset}\0${viewer.audience}\0${room}`

const validRoomName = (room: string) =>
  room.length > 0 && room.length <= REALTIME_LIMITS.maxRoomNameLen && !room.includes("\0")

const takeToken = (
  bucket: TokenBucket,
  ratePerSec: number,
  burst: number,
  now: number,
  cost = 1,
) => {
  const elapsedSec = (now - bucket.lastRefillMs) / 1000

  if (elapsedSec > 0) {
    bucket.tokens = Math.min(burst, bucket.tokens + elapsedSec * ratePerSec)
    bucket.lastRefillMs = now
  }

  if (bucket.tokens < cost) return false

  bucket.tokens -= cost

  return true
}

const sendError = (
  ws: Runtime.Socket,
  code: string,
  message: string,
  extra?: Readonly<Record<string, Json>>,
) => {
  ws.trySend(
    JSON.stringify({ type: "realtime_error", code, message, ...extra }),
    REALTIME_LIMITS.maxBufferedBytes,
  )
}

const socketRoomCount = (entry: SocketEntry) => {
  let count = entry.presenceRooms.size + entry.binaryRooms.size

  for (const key of entry.broadcastRooms) if (!entry.presenceRooms.has(key)) count += 1

  return count
}

const socketInRoom = (entry: SocketEntry, key: string) =>
  entry.presenceRooms.has(key) || entry.broadcastRooms.has(key)

const roomViewerCount = (room: RoomEntry) => {
  let count = room.members.size

  for (const listener of room.listeners) if (!room.members.has(listener.viewer.id)) count += 1

  return count
}

const flushEntry = (entry: RoomEntry, exclude?: Runtime.Socket) => {
  clearTimeout(entry.timer)
  entry.timer = undefined

  if (!entry.dirtyUpserts.size || entry.flow.waiting) return

  const peers: StampedPeer[] = []
  let size = 0

  for (const peer of entry.dirtyUpserts.values()) {
    peers.push(peer)
    size += entry.members.get(peer.id)?.bytes ?? 0

    if (size * entry.members.size >= entry.flow.batchBytes) break
  }

  const base = { type: "presence_diff", room: entry.room }
  const upserts: StampedPeer[] = []
  const u: Array<[number, Json]> = []

  for (const peer of peers) {
    if (entry.joined.has(peer.id)) upserts.push(peer)
    else u.push([peer.sid, peer.state])
  }

  const compact = JSON.stringify({ ...base, upserts, u })
  const legacy = entry.legacyCount ? JSON.stringify({ ...base, upserts: peers, leaves: [] }) : ""

  const bytes =
    Buffer.byteLength(compact) * (entry.members.size - entry.legacyCount) +
    Buffer.byteLength(legacy) * entry.legacyCount

  if (!entry.flow.allow(bytes, () => flushEntry(entry))) return

  for (const peer of peers) {
    entry.joined.delete(peer.id)
    entry.dirtyUpserts.delete(peer.id)
  }

  if (entry.dirtyUpserts.size) scheduleFlush(entry, 0)

  if (exclude) {
    for (const member of entry.members.values()) {
      if (member.socket.ws !== exclude)
        Runtime.sendEphemeral(member.socket.ws, member.compact ? compact : legacy)
    }

    return
  }

  if (legacy) entry.legacy.publish(legacy)
  entry.compact.publish(compact)
}

const scheduleFlush = (entry: RoomEntry, delay: number = REALTIME_LIMITS.coalesceMs) => {
  if (entry.timer || entry.flow.waiting) return
  entry.timer = setTimeout(() => flushEntry(entry), delay)
  entry.timer.unref()
}

export const openRealtime = (appId: string) => {
  let budget: Budget
  const sockets = new Map<Runtime.Socket, SocketEntry>()
  const rooms = new Map<string, RoomEntry>()
  const binary = new Map<string, ReturnType<typeof openBinary>>()
  const sync = { tokens: 128 * 1024 * 1024, lastRefillMs: performance.now() }
  const broadcasts = { tokens: 128 * 1024 * 1024, lastRefillMs: performance.now() }
  let publicEnabled = false

  const leaveBinary = (sock: SocketEntry, key: string) => {
    const channel = binary.get(key)
    sock.binaryRooms.delete(key)

    if (!channel) return
    channel.leave(sock.ws)

    if (!channel.peers.size) binary.delete(key)
  }

  const onBinary = (sock: SocketEntry, data: ArrayBuffer) => {
    const ws = sock.ws
    const now = performance.now()
    const view = new DataView(data)
    const roomId = data.byteLength >= 4 ? view.getUint16(2, true) : -1
    const room = String(roomId)

    const error = (code: string, message: string) => {
      if (takeToken(sock.errors, 10, 20, now)) sendError(ws, code, message, { room, binary: true })
    }

    if (sock.viewer.audience === "public" && !publicEnabled)
      return error("public_disabled", "public realtime is disabled")

    if (roomId < 0 || view.getUint8(0) !== 1) return error("invalid", "invalid binary frame")
    const key = roomKeyOf(sock.viewer, room)
    const channel = binary.get(key)
    const op = view.getUint8(1)

    if (op === 5 && data.byteLength === 4) return leaveBinary(sock, key)

    if (!takeToken(sock.bucket, REALTIME_LIMITS.ratePerSec, REALTIME_LIMITS.rateBurst, now)) {
      return error("rate_limited", "realtime connection rate limit exceeded")
    }

    if (op === 2) {
      if (!channel?.peers.has(ws))
        return error("not_joined", "join the binary room before updating")

      if (data.byteLength !== 4 + channel.width) return error("invalid", "wrong binary record size")

      channel.update(ws, new Uint8Array(data, 4))

      return
    }

    if (op !== 1 || data.byteLength !== 8) return error("invalid", "invalid binary join")
    const width = view.getUint16(4, true)

    if (!width || width > 256 || (channel && channel.width !== width))
      return error("invalid", "use the same 1-256 byte record size as the other members")

    if (!channel && rooms.size + binary.size >= REALTIME_LIMITS.maxRoomsPerApp)
      return error("room_cap", "too many active rooms")

    if (!sock.binaryRooms.has(key) && socketRoomCount(sock) >= REALTIME_LIMITS.maxRoomsPerSocket)
      return error("socket_room_cap", "too many rooms on this socket")
    const target = channel ?? openBinary(roomId, width, budget)

    if (
      !target.peers.has(ws) &&
      (target.peers.size >= REALTIME_LIMITS.maxViewersPerRoom ||
        (target.peers.size + 1) * (width + 2) > 65528)
    )
      return error("room_full", "binary room reached its viewer or 64 KiB batch limit")

    if (
      !takeToken(
        sync,
        32 * 1024 * 1024,
        128 * 1024 * 1024,
        now,
        8 + target.peers.size * (width + 2),
      )
    )
      return error("rate_limited", "too many simultaneous room snapshots")

    if (!target.join(ws, view.getUint16(6, true)))
      return error("rate_limited", "wait before retrying the room join")
    binary.set(key, target)
    sock.binaryRooms.add(key)
  }

  const pruneRoom = (entry: RoomEntry) => {
    if (entry.members.size === 0 && entry.listeners.size === 0) rooms.delete(entry.key)
  }

  const leavePresence = (sock: SocketEntry, key: string) => {
    const entry = rooms.get(key)

    if (entry === undefined) {
      sock.presenceRooms.delete(key)

      return
    }

    const member = entry.members.get(sock.viewer.id)
    sock.presenceRooms.delete(key)

    if (!member) return
    entry.members.delete(sock.viewer.id)
    entry.bytes -= member.bytes
    entry.dirtyUpserts.delete(sock.viewer.id)

    if (!entry.dirtyUpserts.size) entry.flow.cancel()
    entry.joined.delete(sock.viewer.id)

    if (!member.compact) entry.legacyCount--
    const topic = member.compact ? entry.compact : entry.legacy
    topic.leave(sock.ws)

    if (entry.members.size > 0) {
      const frame = JSON.stringify({
        type: "presence_diff",
        room: entry.room,
        upserts: [],
        leaves: [sock.viewer.id],
      })

      entry.compact.publish(frame)

      if (entry.legacyCount) entry.legacy.publish(frame)
    } else {
      clearTimeout(entry.timer)
      entry.timer = undefined
    }

    pruneRoom(entry)
  }

  const leaveBroadcast = (sock: SocketEntry, key: string) => {
    sock.broadcastRooms.delete(key)

    const entry = rooms.get(key)

    if (entry === undefined) return

    entry.listeners.delete(sock)
    pruneRoom(entry)
  }

  const getOrCreateRoom = (sock: SocketEntry, key: string, room: string): RoomEntry | undefined => {
    const existing = rooms.get(key)

    if (existing !== undefined) return existing

    if (rooms.size + binary.size >= REALTIME_LIMITS.maxRoomsPerApp) {
      sendError(
        sock.ws,
        "room_cap",
        `this app already has ${REALTIME_LIMITS.maxRoomsPerApp} active realtime rooms`,
        { room },
      )

      return undefined
    }

    const now = performance.now()

    const created: RoomEntry = {
      flow: budget.room(),
      key,
      room,
      audience: sock.viewer.audience,
      members: new Map(),
      listeners: new Set(),
      dirtyUpserts: new Map(),
      joined: new Set(),
      compact: Runtime.openTopic(),
      legacy: Runtime.openTopic(),
      nextSid: 0,
      legacyCount: 0,
      bytes: 0,
      broadcastBucket: {
        tokens: REALTIME_LIMITS.roomBroadcastBurst,
        lastRefillMs: now,
      },
    }

    rooms.set(key, created)

    return created
  }

  const checkJoinCapacity = (sock: SocketEntry, entry: RoomEntry, room: string): boolean => {
    if (
      !socketInRoom(sock, entry.key) &&
      socketRoomCount(sock) >= REALTIME_LIMITS.maxRoomsPerSocket
    ) {
      sendError(
        sock.ws,
        "socket_room_cap",
        `one connection can join at most ${REALTIME_LIMITS.maxRoomsPerSocket} realtime rooms`,
        { room },
      )

      return false
    }

    const alreadyInRoom = entry.members.has(sock.viewer.id) || entry.listeners.has(sock)

    if (!alreadyInRoom && roomViewerCount(entry) >= REALTIME_LIMITS.maxViewersPerRoom) {
      sendError(
        sock.ws,
        "room_full",
        `realtime room "${room}" is full (limit ${REALTIME_LIMITS.maxViewersPerRoom} viewers)`,
        { room },
      )

      return false
    }

    return true
  }

  const onMessage = (ws: Runtime.Socket, data: string | ArrayBuffer): boolean => {
    const sock = sockets.get(ws)

    if (sock === undefined || ws.closed()) return true

    if (!Predicate.isString(data)) {
      onBinary(sock, data)

      return true
    }

    if (data.length === 0 || data.charCodeAt(0) !== 123) return false

    if (!REALTIME_TYPE.test(data)) return false

    if (sock.viewer.audience === "public" && !publicEnabled) {
      sendError(
        ws,
        "public_disabled",
        'realtime is disabled on the public host: set "realtime": true in openbelt.json "public" to enable it',
      )

      return true
    }

    const maxBytes =
      sock.viewer.audience === "public"
        ? REALTIME_LIMITS.publicMaxPayloadBytes
        : REALTIME_LIMITS.workspaceMaxPayloadBytes

    const byteLen = Buffer.byteLength(data)

    if (byteLen > maxBytes) {
      sendError(
        ws,
        "payload_too_large",
        `realtime message is ${byteLen} bytes, over the ${maxBytes}-byte limit`,
        { maxBytes },
      )

      return true
    }

    const parsed = decodeClientMessage(data)

    if (Option.isNone(parsed)) {
      if (LIVE_QUERY_TYPE.test(data)) return false

      sendError(ws, "invalid", "invalid realtime message shape")

      return true
    }

    const msg = parsed.value

    if (!validRoomName(msg.room)) {
      sendError(
        ws,
        "invalid",
        `realtime room name must be 1-${REALTIME_LIMITS.maxRoomNameLen} characters`,
      )

      return true
    }

    const key = roomKeyOf(sock.viewer, msg.room)

    if (msg.type === "presence_leave") {
      leavePresence(sock, key)

      return true
    }

    if (msg.type === "broadcast_leave") {
      leaveBroadcast(sock, key)

      return true
    }

    const now = performance.now()

    if (!takeToken(sock.bucket, REALTIME_LIMITS.ratePerSec, REALTIME_LIMITS.rateBurst, now)) {
      sendError(
        ws,
        "rate_limited",
        `realtime rate limit exceeded (${REALTIME_LIMITS.ratePerSec} messages/sec per connection)`,
        { room: msg.room, limitPerSec: REALTIME_LIMITS.ratePerSec },
      )

      return true
    }

    if (msg.type === "broadcast_join") {
      const entry = getOrCreateRoom(sock, key, msg.room)

      if (entry === undefined) return true

      if (!checkJoinCapacity(sock, entry, msg.room)) {
        pruneRoom(entry)

        return true
      }

      entry.listeners.add(sock)
      sock.broadcastRooms.add(key)

      return true
    }

    if (msg.type === "presence_join" || msg.type === "presence_set") {
      const entry = getOrCreateRoom(sock, key, msg.room)

      if (entry === undefined) return true

      const previous = entry.members.get(sock.viewer.id)
      const isNewMember = previous === undefined

      if (isNewMember && !checkJoinCapacity(sock, entry, msg.room)) {
        pruneRoom(entry)

        return true
      }

      const compact = previous?.compact ?? (msg.type === "presence_join" && msg.compact === true)

      const peer: StampedPeer = {
        sid: previous?.peer.sid ?? ++entry.nextSid,
        id: sock.viewer.id,
        email: sock.viewer.email,
        name: sock.viewer.name,
        state: msg.state ?? null,
      }

      const bytes = Buffer.byteLength(JSON.stringify(peer)) + 1
      const total = entry.bytes + bytes - (previous?.bytes ?? 0)

      if (total > 1024 * 1024) {
        sendError(ws, "room_memory_cap", "room presence exceeds 1 MiB", { room: msg.room })
        pruneRoom(entry)

        return true
      }

      if (isNewMember) {
        if (!takeToken(sync, 32 * 1024 * 1024, 128 * 1024 * 1024, now, total)) {
          sendError(ws, "rate_limited", "too many simultaneous room snapshots", { room: msg.room })
          pruneRoom(entry)

          return true
        }

        const peers = Array.from(entry.members.values(), (member) => member.peer)
        peers.push(peer)

        const snapshot = JSON.stringify({
          type: "presence_sync",
          room: msg.room,
          self: peer.id,
          peers,
        })

        const leave = JSON.stringify({
          type: "presence_diff",
          room: msg.room,
          upserts: [],
          leaves: [peer.id],
        })

        if (
          !budget.take(Buffer.byteLength(snapshot) + Buffer.byteLength(leave) * entry.members.size)
        ) {
          sendError(ws, "rate_limited", "wait before retrying the room join", { room: msg.room })
          pruneRoom(entry)

          return true
        }

        if (!Runtime.sendEphemeral(ws, snapshot)) {
          pruneRoom(entry)

          return true
        }

        sock.presenceRooms.add(key)

        if (!compact) entry.legacyCount++
        const topic = compact ? entry.compact : entry.legacy
        topic.join(ws)
      }

      entry.bytes = total
      entry.members.set(peer.id, { socket: sock, compact, peer, bytes })

      if (isNewMember) entry.joined.add(peer.id)
      entry.dirtyUpserts.set(peer.id, peer)

      if (entry.members.size <= REALTIME_LIMITS.coalesceThreshold)
        flushEntry(entry, entry.dirtyUpserts.size === 1 ? ws : undefined)
      else scheduleFlush(entry)

      return true
    }

    const eventName = msg.event ?? "message"

    if (eventName.length === 0 || eventName.length > REALTIME_LIMITS.maxEventNameLen) {
      sendError(
        ws,
        "invalid",
        `broadcast event name must be 1-${REALTIME_LIMITS.maxEventNameLen} characters`,
        { room: msg.room },
      )

      return true
    }

    const entry = rooms.get(key)

    if (entry === undefined) return true

    if (
      !takeToken(
        entry.broadcastBucket,
        REALTIME_LIMITS.roomBroadcastPerSec,
        REALTIME_LIMITS.roomBroadcastBurst,
        now,
      )
    ) {
      sendError(
        ws,
        "room_rate_limited",
        `room "${msg.room}" broadcast rate limit exceeded (${REALTIME_LIMITS.roomBroadcastPerSec} messages/sec)`,
        { room: msg.room, limitPerSec: REALTIME_LIMITS.roomBroadcastPerSec },
      )

      return true
    }

    const includeSelf = msg.self === true

    const frame = JSON.stringify({
      type: "broadcast",
      room: msg.room,
      from: {
        id: sock.viewer.id,
        email: sock.viewer.email,
        name: sock.viewer.name,
      },
      event: eventName,
      payload: msg.payload ?? null,
    })

    const bytes = Buffer.byteLength(frame) * roomViewerCount(entry)

    if (
      !takeToken(broadcasts, 64 * 1024 * 1024, 128 * 1024 * 1024, now, bytes) ||
      !budget.take(bytes)
    ) {
      sendError(ws, "room_rate_limited", "broadcast byte budget exceeded", { room: msg.room })

      return true
    }

    const delivered = new Set<string>()

    for (const [peerId, member] of entry.members) {
      if (peerId === sock.viewer.id && !includeSelf) continue

      delivered.add(peerId)
      member.socket.ws.trySend(frame, REALTIME_LIMITS.maxBufferedBytes)
    }

    for (const listener of entry.listeners) {
      if (delivered.has(listener.viewer.id)) continue

      if (listener.viewer.id === sock.viewer.id && !includeSelf) continue

      listener.ws.trySend(frame, REALTIME_LIMITS.maxBufferedBytes)
    }

    return true
  }

  const onClose = (ws: Runtime.Socket) => {
    const sock = sockets.get(ws)

    if (sock === undefined) return

    sockets.delete(ws)

    for (const key of sock.binaryRooms) leaveBinary(sock, key)

    for (const key of Array.from(sock.presenceRooms)) leavePresence(sock, key)

    for (const key of Array.from(sock.broadcastRooms)) leaveBroadcast(sock, key)
  }

  return {
    detach: onClose,
    register: (ws: Runtime.Socket, workspaceId: string, identity: RealtimeIdentity) => {
      budget ??= Runtime.realtimeBudget(appId, workspaceId)

      const viewer: RealtimeViewer =
        identity.audience === "public"
          ? {
              id: ws.id,
              dataset: identity.dataset,
              audience: "public",
              email: null,
              name: null,
            }
          : {
              id: ws.id,
              dataset: identity.dataset,
              audience: "workspace",
              email: identity.email,
              name: identity.name,
            }

      sockets.set(ws, {
        ws,
        viewer,
        binaryRooms: new Set(),
        presenceRooms: new Set(),
        broadcastRooms: new Set(),
        errors: { tokens: 20, lastRefillMs: performance.now() },
        bucket: {
          tokens: REALTIME_LIMITS.rateBurst,
          lastRefillMs: performance.now(),
        },
      })
    },
    setPublicEnabled: (enabled: boolean) => {
      publicEnabled = enabled
    },
    revokePublic: () => {
      for (const sock of Array.from(sockets.values())) {
        if (sock.viewer.audience !== "public") continue

        for (const key of sock.binaryRooms) leaveBinary(sock, key)

        for (const key of Array.from(sock.presenceRooms)) leavePresence(sock, key)

        for (const key of Array.from(sock.broadcastRooms)) leaveBroadcast(sock, key)
      }
    },
    stop: () => {
      for (const channel of binary.values()) channel.stop()
      binary.clear()

      for (const entry of rooms.values()) {
        entry.flow.cancel()
        clearTimeout(entry.timer)

        for (const { socket } of entry.members.values()) {
          entry.compact.leave(socket.ws)
          entry.legacy.leave(socket.ws)
        }
      }

      rooms.clear()
      sockets.clear()
    },
    handler: {
      onMessage,
      onClose,
    },
  }
}

export type AppRealtime = ReturnType<typeof openRealtime>
