// One supervisor allocates bytes to waiting rooms. A worker sends one request per
// batch, never the records themselves. A room keeps only the latest state while it waits.
import { positive } from "./settings.ts"

const mbps = (key: string, fallback: number) => positive(key, fallback) * 125_000

const server = mbps("OPENBELT_REALTIME_MBPS", 800)

const workspace = Math.min(server, mbps("OPENBELT_REALTIME_WORKSPACE_MBPS", 600))

const app = Math.min(workspace, mbps("OPENBELT_REALTIME_APP_MBPS", 400))

const tick = 20

const immediate = 0.2

export type RealtimeRequest = {
  readonly t: "realtime"
  readonly id: number
  readonly workspace: string
  readonly app: string
  readonly bytes: number
}

export type RealtimeGrant = { readonly t: "realtime-grant"; readonly id: number }

type Pending = {
  readonly request: RealtimeRequest
  readonly send: (message: RealtimeGrant) => void
  left: number
}

const pending = new Set<Pending>()

let timer: ReturnType<typeof setInterval> | undefined

const distribute = () => {
  const workspaces = new Map<string, Set<string>>()
  const rooms = new Map<string, number>()

  for (const { request: r } of pending) {
    const apps = workspaces.get(r.workspace) ?? new Set<string>()
    apps.add(r.app)
    workspaces.set(r.workspace, apps)
    rooms.set(r.app, (rooms.get(r.app) ?? 0) + 1)
  }

  const perWorkspace = Math.min(workspace, server / workspaces.size)

  for (const item of pending) {
    const r = item.request
    const perApp = Math.min(app, perWorkspace / (workspaces.get(r.workspace)?.size ?? 1))
    item.left -= (perApp * (1 - immediate) * tick) / 1000 / (rooms.get(r.app) ?? 1)

    if (item.left <= 0) {
      pending.delete(item)
      item.send({ t: "realtime-grant", id: r.id })
    }
  }

  if (!pending.size) {
    clearInterval(timer)
    timer = undefined
  }
}

export const requestRealtime = (request: RealtimeRequest, send: Pending["send"]) => {
  if (request.bytes === 0) {
    for (const item of pending)
      if (item.send === send && item.request.id === request.id) pending.delete(item)

    return
  }

  pending.add({ request, send, left: request.bytes })
  timer ??= setInterval(distribute, tick)
}

export const forgetRealtime = (send: Pending["send"]) => {
  for (const item of pending) if (item.send === send) pending.delete(item)
}

const waiting = new Map<number, () => void>()

let next = 0

const granted = ({ id }: RealtimeGrant) => {
  const done = waiting.get(id)
  waiting.delete(id)
  done?.()
}

const submit = (request: RealtimeRequest) => {
  if (supervised) process.send?.(request)
  else requestRealtime(request, (grant) => queueMicrotask(() => granted(grant)))
}

const supervised = process.env["OPENBELT_PROCESS"] !== undefined && process.send !== undefined

if (supervised)
  process.on("message", (message: RealtimeGrant) => {
    if (message?.t === "realtime-grant") granted(message)
  })

// Keep a fifth available synchronously for room entry, broadcasts and light traffic.
// Each process gets a fixed slice, even if other processes are busy.
const workers = supervised ? Number(process.env["OPENBELT_PROCESSES"]) : 1

const quick = (rate: number) => ({ rate, until: 0 })

const host = quick(server / workers)

const tenants = new Map<string, ReturnType<typeof quick>>()

let sweep = 0

export const realtimeBudget = (appId: string, workspaceId: string) => {
  const local = quick(app)

  const take = (bytes: number) => {
    const now = performance.now()

    if (now > sweep) {
      for (const [key, b] of tenants) if (b.until <= now) tenants.delete(key)
      sweep = now + 60_000
    }

    const tenant = tenants.get(workspaceId) ?? quick(workspace / workers)
    tenants.set(workspaceId, tenant)
    const limits = [local, tenant, host]

    for (const b of limits) {
      const cost = (bytes * 1000) / (b.rate * immediate)

      if (Math.max(b.until - now, 0) + cost > 1000) return false
    }

    for (const b of limits) b.until = Math.max(now, b.until) + (bytes * 1000) / (b.rate * immediate)

    return true
  }

  // Recheck cost when a grant arrives. The room can grow, shrink or disappear while it waits.
  const room = () => {
    let credit = 0
    let pendingRequest: RealtimeRequest | undefined

    return {
      // Split a large fan-out so one batch cannot release seconds of traffic at once.
      batchBytes: Math.min(8_000_000, Math.floor((app * (1 - immediate) * 2 * tick) / 1000)),
      get waiting() {
        return pendingRequest !== undefined
      },
      allow(bytes: number, retry: () => void) {
        if (pendingRequest) return false

        if (credit >= bytes || (bytes <= 65536 && take(bytes))) {
          credit = 0

          return true
        }

        const request: RealtimeRequest = {
          t: "realtime",
          id: ++next,
          workspace: workspaceId,
          app: appId,
          bytes: bytes - credit,
        }

        pendingRequest = request
        waiting.set(request.id, () => {
          pendingRequest = undefined
          credit = bytes
          retry()
        })
        submit(request)

        return false
      },
      cancel() {
        if (pendingRequest) {
          waiting.delete(pendingRequest.id)
          submit({ ...pendingRequest, bytes: 0 })
          pendingRequest = undefined
        }

        credit = 0
      },
    }
  }

  return { take, room }
}
