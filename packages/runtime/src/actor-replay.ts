// Offline journal replay (scripts/ops/replay/index.ts): rebuilds an object from a recorded starting state and feeds recorded
// messages through the same local paths a live process runs them on (callHere, fetchHere, alarmHere, socketMessage/Close).
import { alarmHere, ensureLocal, instanceOf, putToSleep } from "./actor-lifecycle.ts"
import { socketClose, socketMessage } from "./actor-sockets.ts"
import { callHere, fetchHere, type Instance, localObjects, nameOf } from "./actor-state.ts"
import { wallNow } from "./clock.ts"

/** A recorded message, as the journal holds it (args decoded). */
export type ReplayMessage = {
  readonly kind: string
  readonly method?: string
  readonly args: ReadonlyArray<unknown>
  readonly socket?: string
  readonly parent?: string
}

/** The object's instance, started from its file if it isn't (its constructor runs). */
export const replayObject = async (cls: string, name: string) => {
  const object = await ensureLocal(cls, name)

  await instanceOf(object.ctx, cls)
}

/**
 * The instance's socket `id`, waiting up to 5 s for it: a page's message or close can be sent the moment the upgrade's event has the
 * turn, before its code reaches `upgrade()` (a preview's `_ws` reads its environment first). Live, the page can't send before the
 * 101; replayed, nothing orders the two but this wait.
 */
const socketIn = async (instance: Instance, id: string) => {
  const until = wallNow() + 5000

  for (;;) {
    const found = [...instance.sockets].find((s) => s.id === id)

    if (found !== undefined || wallNow() > until) return found

    // oxlint-disable-next-line no-await-in-loop -- polling for the upgrade's event to reach upgrade(), a replay only
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

/** Send the object one recorded message, on the path a live process runs it on. */
export const replayMessage = async (cls: string, name: string, message: ReplayMessage) => {
  const object = await ensureLocal(cls, name)
  const instance = await instanceOf(object.ctx, cls)

  switch (message.kind) {
    case "call":
      return await callHere(instance, message.method ?? "", message.args, message.parent)
    case "fetch":
      // SAFETY: a fetch's one argument is its request (decoded from the journal).
      return await fetchHere(instance, message.args[0] as Request)
    case "alarm":
      return await alarmHere(object, cls, name)
    case "socket-message":
    case "socket-close": {
      const socket = await socketIn(instance, message.socket ?? "")

      if (socket === undefined) throw new Error(`replay: no socket ${message.socket ?? "?"} here`)

      // SAFETY: a socket message's argument is its data; a close's are its code and reason (actor.ts wrote them).
      return message.kind === "socket-message"
        ? await socketMessage(instance, socket, message.args[0] as string | ArrayBuffer)
        : await socketClose(instance, socket, Number(message.args[0]), String(message.args[1]))
    }

    default:
      throw new Error(`replay: no way to send a "${message.kind}" message`)
  }
}

/** Put the replayed object to sleep (its file closed), so the next replay starts from its own copy. */
export const replayStop = async (cls: string, name: string) => {
  const key = nameOf(cls, name)
  const object = localObjects.get(key)

  if (object !== undefined) await putToSleep(key, object)
}
