// A page's WebSocket bridged to an object awake in this process.
import {
  execute,
  here,
  type Instance,
  type LocalPeer,
  member,
  nothing,
  type PageEnd,
  settle,
} from "./actor-state.ts"
import { event } from "./events.ts"
import { claimSocket, type Socket } from "./socket.ts"

/** A page's message to the object, as one event (settled: a booked job armed, its writes durable). */
export const socketMessage = async (
  instance: Instance,
  socket: Socket,
  data: string | ArrayBuffer,
) =>
  await event(
    instance.ctx.actorId,
    instance.cls,
    instance.name,
    async () => {
      await execute(instance, member(instance, "webSocketMessage", [socket, data]))
      await settle(instance.ctx, instance)
    },
    undefined,
    `${instance.cls}.webSocketMessage`,
    { kind: "socket-message", args: [data], socket: socket.id },
  )

/** The page went away: the socket is let go, and the object hears of it as one event. */
export const socketClose = async (
  instance: Instance,
  socket: Socket,
  code: number,
  reason: string,
) => {
  socket.disconnected()
  instance.sockets.delete(socket)

  await event(
    instance.ctx.actorId,
    instance.cls,
    instance.name,
    async () => {
      await execute(instance, member(instance, "webSocketClose", [socket, code, reason, true]))
      await settle(instance.ctx, instance)
    },
    undefined,
    `${instance.cls}.webSocketClose`,
    { kind: "socket-close", args: [code, reason], socket: socket.id },
  )
}

/**
 * Bridge a page's socket to an object awake in this process. The object is kept awake while the page is open (keepAwake).
 * Undefined when the object or the socket isn't here.
 */
export const attachHere = (
  cls: string,
  name: string,
  sid: string,
  page: PageEnd,
): LocalPeer | undefined => {
  const instance = here(cls, name)

  if (instance === undefined) return undefined

  const socket = claimSocket(sid)

  if (socket === undefined) return undefined

  const c = instance.ctx

  let release: () => void = nothing

  const open = new Promise<void>((resolve) => {
    release = resolve
  })

  const end = { page, ended: () => release() }

  instance.pages.add(end)

  try {
    void c.keepAwake(open)
  } catch {
    // a context already stopping: its pages close with it
  }

  socket.connect({
    send: (data) => page.send(data),
    close: (code, reason) => page.close(code, reason),
    ...(page.bufferedAmount === undefined ? {} : { bufferedAmount: page.bufferedAmount }),
  })

  return {
    message: (data) => {
      if (instance.autoResponse !== undefined && data === instance.autoResponse.request) {
        page.send(instance.autoResponse.response)

        return
      }

      if (instance.ephemeralHandler?.onMessage(socket, data) === true) return

      void socketMessage(instance, socket, data).catch(() => undefined)
    },
    close: (code, reason) => {
      instance.pages.delete(end)
      release()
      instance.ephemeralHandler?.onClose?.(socket)
      void socketClose(instance, socket, code, reason).catch(() => undefined)
    },
  }
}
