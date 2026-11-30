// In-memory ephemeral presence and broadcast hub multiplexed over /_ws.
// Runs on the runtime's ephemeral WebSocket fast path: never touches SQLite, turns, settle(), or the journal.
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { DatasetName, Json } from "@openbelt/model"
import type { Audience } from "../../lib/public.ts"
import type * as Runtime from "@openbelt/runtime"

const REALTIME_LIMITS = {
  workspaceMaxPayloadBytes: 4096,
  publicMaxPayloadBytes: 1024,
  ratePerSec: 20,
  rateBurst: 40,
  roomBroadcastPerSec: 200,
  roomBroadcastBurst: 400,
  maxRoomsPerApp: 64,
  maxRoomsPerSocket: 8,
  maxViewersPerRoom: 200,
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
  readonly presenceRooms: Set<string>
  readonly broadcastRooms: Set<string>
  readonly bucket: TokenBucket
}

type RoomMember = {
  readonly socket: SocketEntry
  state: Json
}

type RoomEntry = {
  readonly key: string
  readonly room: string
  readonly audience: Audience
  readonly members: Map<string, RoomMember>
  readonly listeners: Set<SocketEntry>
  readonly dirtyUpserts: Map<string, StampedPeer>
  readonly dirtyLeaves: Set<string>
  readonly broadcastBucket: TokenBucket
}

const roomKeyOf = (viewer: RealtimeViewer, room: string) =>
  `${viewer.dataset}\0${viewer.audience}\0${room}`

const validRoomName = (room: string) =>
  room.length > 0 && room.length <= REALTIME_LIMITS.maxRoomNameLen && !room.includes("\0")

const takeToken = (bucket: TokenBucket, ratePerSec: number, burst: number, now: number) => {
  const elapsedSec = (now - bucket.lastRefillMs) / 1000

  if (elapsedSec > 0) {
    bucket.tokens = Math.min(burst, bucket.tokens + elapsedSec * ratePerSec)
    bucket.lastRefillMs = now
  }

  if (bucket.tokens < 1) return false

  bucket.tokens -= 1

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
  let count = entry.presenceRooms.size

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

export const openRealtime = () => {
  const sockets = new Map<Runtime.Socket, SocketEntry>()
  const rooms = new Map<string, RoomEntry>()
  let publicEnabled = false
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  const flushEntry = (entry: RoomEntry) => {
    if (entry.dirtyUpserts.size === 0 && entry.dirtyLeaves.size === 0) return

    const frame = JSON.stringify({
      type: "presence_diff",
      room: entry.room,
      upserts: [...entry.dirtyUpserts.values()],
      leaves: [...entry.dirtyLeaves.values()],
    })

    entry.dirtyUpserts.clear()
    entry.dirtyLeaves.clear()

    for (const member of entry.members.values()) {
      member.socket.ws.trySend(frame, REALTIME_LIMITS.maxBufferedBytes)
    }
  }

  const flushAll = () => {
    flushTimer = null

    for (const entry of rooms.values()) flushEntry(entry)
  }

  const scheduleFlush = () => {
    if (flushTimer !== null) return

    flushTimer = setTimeout(flushAll, REALTIME_LIMITS.coalesceMs)
    flushTimer.unref()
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

    const removed = entry.members.delete(sock.viewer.id)

    sock.presenceRooms.delete(key)

    if (!removed) return

    entry.dirtyUpserts.delete(sock.viewer.id)
    entry.dirtyLeaves.delete(sock.viewer.id)

    if (entry.members.size > 0) {
      const frame = JSON.stringify({
        type: "presence_diff",
        room: entry.room,
        upserts: [],
        leaves: [sock.viewer.id],
      })

      for (const member of entry.members.values()) {
        member.socket.ws.trySend(frame, REALTIME_LIMITS.maxBufferedBytes)
      }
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

    if (rooms.size >= REALTIME_LIMITS.maxRoomsPerApp) {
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
      key,
      room,
      audience: sock.viewer.audience,
      members: new Map(),
      listeners: new Set(),
      dirtyUpserts: new Map(),
      dirtyLeaves: new Set(),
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
    if (!Predicate.isString(data)) return false

    const sock = sockets.get(ws)

    if (sock === undefined) return false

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

      const isNewMember = !entry.members.has(sock.viewer.id)

      if (isNewMember && !checkJoinCapacity(sock, entry, msg.room)) {
        pruneRoom(entry)

        return true
      }

      const nextState: Json = msg.state ?? null

      entry.members.set(sock.viewer.id, { socket: sock, state: nextState })
      sock.presenceRooms.add(key)

      const stamped: StampedPeer = {
        id: sock.viewer.id,
        email: sock.viewer.email,
        name: sock.viewer.name,
        state: nextState,
      }

      if (isNewMember) {
        const peers: Array<StampedPeer> = []

        for (const [id, member] of entry.members) {
          peers.push({
            id,
            email: member.socket.viewer.email,
            name: member.socket.viewer.name,
            state: member.state,
          })
        }

        ws.trySend(
          JSON.stringify({
            type: "presence_sync",
            room: msg.room,
            self: sock.viewer.id,
            peers,
          }),
          REALTIME_LIMITS.maxBufferedBytes,
        )
      }

      if (entry.members.size <= REALTIME_LIMITS.coalesceThreshold) {
        // If the room just shrank from coalesced mode, flush any residual pending diffs first.
        flushEntry(entry)

        const frame = JSON.stringify({
          type: "presence_diff",
          room: msg.room,
          upserts: [stamped],
          leaves: [],
        })

        for (const [peerId, member] of entry.members) {
          if (peerId === sock.viewer.id) continue

          member.socket.ws.trySend(frame, REALTIME_LIMITS.maxBufferedBytes)
        }
      } else {
        entry.dirtyLeaves.delete(sock.viewer.id)
        entry.dirtyUpserts.set(sock.viewer.id, stamped)
        scheduleFlush()
      }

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

    for (const key of Array.from(sock.presenceRooms)) leavePresence(sock, key)

    for (const key of Array.from(sock.broadcastRooms)) leaveBroadcast(sock, key)
  }

  return {
    register: (ws: Runtime.Socket, identity: RealtimeIdentity) => {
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
        presenceRooms: new Set(),
        broadcastRooms: new Set(),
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

        for (const key of Array.from(sock.presenceRooms)) leavePresence(sock, key)

        for (const key of Array.from(sock.broadcastRooms)) leaveBroadcast(sock, key)
      }
    },
    stop: () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer)
        flushTimer = null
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
