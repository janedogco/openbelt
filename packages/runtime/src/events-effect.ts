// Leaving and returning from an object's turn (away, pinTurn, tell), their Effect flavors (Runtime.away, Runtime.idle,
// Runtime.tell, Runtime.holdingTimeout), and fetch yielding.
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Option from "effect/Option"
import { wallNow } from "./clock.ts"
import { callsite, spanName, step } from "./events-diagnostics.ts"
import {
  als,
  type AwayInfo,
  type Ctx,
  ctxOf,
  deliver,
  flushes,
  getJournal,
  type Left,
  leftFree,
  NO_NOTES,
  noNotes,
  nothing,
  ObjectRestarted,
  type Rt,
  turnCtx,
  waitTurn,
} from "./events-state.ts"
import { setExitTurn, unyieldedFetch } from "./fetch.ts"
import { say } from "./observe.ts"
import type { HoldingTurn } from "./storage.ts"
import * as T from "./turn.ts"

/** The turn ended (the entity left or ended): its tells run now, after its writes are durable, holding nothing. */
export const turnEnded = (rt: Rt) => {
  const told = rt.tells

  if (told === undefined) return

  rt.tells = undefined

  if (rt.gen.box.retired) return

  for (const f of told) runTell(rt, f)
}

const runTell = (rt: Rt | undefined, f: () => unknown) => {
  if (rt !== undefined && T.tell(rt.gen.box, rt.e.id, "away") === "drop") return

  const ctx: Ctx | undefined = rt === undefined ? undefined : ctxOf(rt, "away", rt.e.gen, false)

  void (async () => {
    if (rt !== undefined) {
      await flushes.get(rt.actorId)?.()

      if (T.tell(rt.gen.box, rt.e.id, "away") === "drop") return
    }

    await (ctx === undefined ? f() : als.run(ctx, f))
  })().catch((error: unknown) => {
    say(
      "error",
      `turns: ${rt?.actorId ?? "?"}: a tell of ${rt?.what ?? "no event"} failed (tell)`,
      {
        cause: error instanceof Error ? (error.stack ?? error.message) : String(error),
      },
    )
  })
}

// ---- leaving and coming back ----

/** A second away of an event while one is out: refused, naming where it was made and how to write it. */
const awayRefusal = (rt: Rt, where: string) =>
  new Error(
    `${rt.what} started an away block while another is out, at ${where}: one away per event, so put the waits side by side inside one (Runtime.away(Effect.forEach(..., { concurrency })))`,
  )

/**
 * The entity in `ctx` leaves for an away block: its writes durable first (`flush`), then its turn to the next in line. The leave
 * itself when there is nothing to wait for first, else a promise of it chained on the flush: no async step of its own, which cost
 * every away a promise and a microtask.
 */
const leaveFrom = (ctx: Ctx, flush: boolean, span: string | undefined): Left | Promise<Left> => {
  const rt = ctx.rt

  // A second away: where it was made, while its callers are on the stack (after the flush's await they are gone).
  const early = rt.e.phase === "Away" || rt.e.phase === "Resuming" ? callsite(rt, span) : undefined
  const flushing = flush && !rt.ended ? flushes.get(rt.actorId)?.() : undefined

  return flushing === undefined
    ? leaveNow(ctx, early, span)
    : flushing.then(() => leaveNow(ctx, early, span))
}

const leaveNow = (ctx: Ctx, early: string | undefined, span: string | undefined): Left => {
  const rt = ctx.rt

  // Given up on while its writes were being made durable (a timeout during the flush): it holds nothing to leave. Leaving here gave
  // the event's turn away in the middle of its next read-modify-write (scripts/sim, write-after-timeout, seed 1769).
  if (ctx.abandoned) return { left: "free", gen: -1, notes: NO_NOTES, rt }

  const left = step(rt, () => T.leave(rt.gen.box, rt.e.id), leftFree)

  if (left.left === "retired") throw new ObjectRestarted(rt.actorId, true)

  if (left.left === "refused") throw awayRefusal(rt, early ?? callsite(rt, span))

  if (left.left === "released") {
    rt.awaySince = performance.now()
    turnEnded(rt)
  }

  deliver(left.notes)

  return { ...left, rt }
}

/**
 * The away block is over: its completion goes through the mailbox (or, given up on, the event resumes now). Answers the wait for its
 * turn back (none for a wait that kept it); the time it was away is booked when the turn is granted (deliver).
 */
const comeBack = (left: Left, interrupted: boolean): Promise<void> | undefined => {
  const { rt } = left

  if (left.left === "released") {
    rt.since = performance.now()
    rt.queuedAt = wallNow()
    rt.gen.moves++

    if (interrupted && rt.e.gen === left.gen)
      deliver(step(rt, () => T.abandon(rt.gen.box, rt.e.id), noNotes))
    else deliver(step(rt, () => T.complete(rt.gen.box, rt.e.id, left.gen), noNotes))
  }

  if (left.left === "in-turn") return undefined

  return waitTurn(rt)
}

const awayCtx = (left: Left): Ctx =>
  ctxOf(left.rt, left.left === "in-turn" ? "turn" : "away", left.gen, true)

const takeHanding = (rt: Rt) => {
  const host = rt.handing

  rt.handing = undefined

  return host
}

const journaled = (left: Left, flavor: AwayInfo["flavor"], run: () => Promise<unknown>) => {
  const hook = getJournal()?.away
  const rt = left.rt

  if (hook === undefined) return run()

  return hook(
    {
      actorId: rt.actorId,
      event: rt.e.id,
      turn: rt.turns - 1,
      index: rt.aways++,
      flavor,
      held: left.left === "in-turn",
      host: takeHanding(rt),
      late: rt.ended,
    },
    run,
  )
}

/**
 * Wait on something outside the object without keeping its turn: an away block. What the event wrote so far is durable first. From
 * an away block (or outside any event) it just runs: there is no turn to give up.
 */
export const away = async <A>(f: () => Promise<A>): Promise<A> => {
  const store = als.getStore()

  // An event whose object restarted under it runs on in JS, but sends nothing more (a call, a request): what it does is no longer
  // anyone's. Its writes are refused by the storage fence and its database's fence (actor.ts fenced).
  if (store?.rt.gen.box.retired === true) throw new ObjectRestarted(store.rt.actorId, true)

  const ctx = turnCtx()

  if (ctx === undefined) return await f()

  const leaving = leaveFrom(ctx, true, spanName())
  const left = leaving instanceof Promise ? await leaving : leaving

  if (left.rt.gen.box.retired) throw new ObjectRestarted(left.rt.actorId, true)

  try {
    // SAFETY: a journal's away hook answers what `run` answers (the block's value), or a recorded one in its place.
    return await als.run(awayCtx(left), () => journaled(left, "promise", f) as Promise<A>)
  } finally {
    const back = comeBack(left, false)

    if (back !== undefined) await back
  }
}

/**
 * Take the event's turn back now, whatever away block is still out (a timeout gave up on it): it resumes through the mailbox, and
 * the block's late completion is dropped.
 */
const reclaimTurn = async () => {
  const ctx = turnCtx()

  if (ctx === undefined) return

  const rt = ctx.rt

  rt.since = performance.now()
  rt.queuedAt = wallNow()
  rt.gen.moves++
  deliver(step(rt, () => T.abandon(rt.gen.box, rt.e.id), noNotes))
  await waitTurn(rt)
}

/** A transaction begins: the event's waits keep its turn until the function returned is called. */
export const pinTurn = (): (() => void) => {
  const ctx = turnCtx()
  const rt = ctx?.rt

  if (rt === undefined || rt.e.phase !== "Holding" || rt.gen.box.holder !== rt.e.id)
    return () => undefined

  step(rt, () => T.pin(rt.gen.box, rt.e.id), nothing)

  return () => step(rt, () => T.unpin(rt.gen.box, rt.e.id), nothing)
}

/**
 * Fire and forget: `f` runs once the turn it was told in ends (the event leaves or ends), after its writes are durable, holding
 * nothing (its storage is refused). Outside a turn it runs at once.
 */
export const tell = (f: () => unknown): void => {
  const store = als.getStore()

  if (store === undefined) {
    runTell(undefined, f)

    return
  }

  const action = T.tell(store.rt.gen.box, store.rt.e.id, store.abandoned ? "away" : store.where)

  if (action === "drop") return

  if (action === "defer") (store.rt.tells ??= []).push(f)
  else runTell(store.rt, f)
}

// ---- the Effect flavors (Runtime.away, Runtime.idle, Runtime.tell, Runtime.holdingTimeout) ----

const awayEffect =
  (flush: boolean) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, Exclude<R, HoldingTurn>>,
  ): Effect.Effect<A, E, Exclude<R, HoldingTurn>> =>
    Effect.suspend(() => {
      const store = als.getStore()

      if (store?.rt.gen.box.retired === true)
        return Effect.die(new ObjectRestarted(store.rt.actorId, true))

      const ctx = turnCtx()

      if (ctx === undefined) return effect

      const span = spanName()

      // One async step, not three (acquire, use, release): each was a promise and a suspension of the fiber, a third of an away's cost.
      // Interrupted, it does what a release would: once the leave is done, the event resumes now (abandon) without waiting for the
      // block, whose late completion is dropped.
      return Effect.flatMap(Effect.context<Exclude<R, HoldingTurn>>(), (context) =>
        Effect.callback<A, E>((resume, signal) => {
          let left: Left | undefined = undefined
          let back: Promise<void> | undefined = undefined

          const goBack = (from: Left, interrupted: boolean) =>
            (back ??= comeBack(from, interrupted) ?? Promise.resolve())

          // A promise, even of a leave made at once or refused: the cancel below waits on it.
          const leaving = (async () => await leaveFrom(ctx, flush, span))()

          const run = async () => {
            const from = await leaving

            left = from

            // Interrupted while it left: the block never starts (the cancel below brings the event back).
            if (signal.aborted) return

            if (from.rt.gen.box.retired) {
              resume(Effect.die(new ObjectRestarted(from.rt.actorId, true)))

              return
            }

            // SAFETY: the journal's away hook answers what `run` answered (this Exit), or a recorded one of the same block.
            const exit = (await als.run(awayCtx(from), () =>
              journaled(
                from,
                "effect",
                async () =>
                  await Effect.runPromiseExit(Effect.provideContext(effect, context), {
                    signal,
                  }),
              ),
            )) as Exit.Exit<A, E>

            await goBack(from, Exit.hasInterrupts(exit))
            resume(exit)
          }

          run().catch((error: unknown) => {
            resume(Effect.die(error))
          })

          return Effect.promise(async () => {
            await leaving.catch(() => undefined)

            if (left !== undefined) await goBack(left, true)
          })
        }),
      )
    })

/**
 * `effect` as an away block: the event's writes durable first, then it runs holding nothing, and the event goes on in a fresh
 * turn. One per event at a time: waits side by side go inside it (`away(Effect.forEach(ids, call, { concurrency: 8 }))`), where
 * the code may not touch the object.
 */
export const awayE = awayEffect(true)

/** An away block for waiting on another event of the object (a latch, a turn of the retries): nothing is sent, so nothing to flush. */
export const idleE = awayEffect(false)

/**
 * Fire and forget: `effect` runs after the turn, holding nothing (its storage is refused). For work that touches only other
 * objects; work that touches this one is an event of its own (ObjectState.ownEvent).
 */
export const tellE = <A, E, R>(
  effect: Effect.Effect<A, E, Exclude<R, HoldingTurn>>,
): Effect.Effect<void, never, Exclude<R, HoldingTurn>> =>
  Effect.flatMap(Effect.context<Exclude<R, HoldingTurn>>(), (context) =>
    Effect.sync(() =>
      tell(async () => await Effect.runPromise(Effect.provideContext(effect, context))),
    ),
  )

/**
 * Effect.timeoutOption for code that may run in an object's event (the guard allows no other in packages/platform/src): `effect`
 * runs in a context of its own, and once the timeout gives up on it, what's left of it (a promise still going, a call's
 * continuation) leaves nothing and touches nothing: the event takes its turn back and goes on. Without that, a stub call given up
 * on while its callee was starting (callOwned's await ensureLocal) left the event's turn when it reached `away`, in the middle of the
 * event's next read-modify-write (scripts/sim, write-after-timeout).
 */
export const holdingTimeoutE =
  (duration: Duration.Input) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<Option.Option<A>, E, R> =>
    Effect.suspend(() => {
      const ctx = turnCtx()

      if (ctx === undefined) return Effect.timeoutOption(effect, duration)

      const sub: Ctx = { ...ctx, abandoned: false }

      return Effect.flatMap(Effect.context<R>(), (context) =>
        Effect.promise((signal) => {
          signal.addEventListener("abort", () => {
            sub.abandoned = true
          })

          return als.run(
            sub,
            async () =>
              await Effect.runPromiseExit(Effect.provideContext(effect, context), { signal }),
          )
        }).pipe(
          Effect.flatMap((exit) => exit),
          Effect.timeoutOption(duration),
          Effect.ensuring(Effect.promise(reclaimTurn)),
        ),
      )
    })

export { unyieldedFetch }

setExitTurn((run) => als.exit(run))

/** Marks a fetch Response whose body is read through `bodyAway` (journal.ts skips duplicating the body on the outer fetch record). */
export const STREAMED_BODY: unique symbol = Symbol("openbelt.streamedBody")

const markStreamed = (response: Response): Response => {
  if (
    response.body !== null &&
    response.status !== 204 &&
    response.status !== 205 &&
    response.status !== 304
  )
    Object.defineProperty(response, STREAMED_BODY, { value: true })

  return response
}

/**
 * Every request the platform sends (a connection's server, a webhook's sender) is a wait outside the object: an away of that one
 * wait, so an upstream that takes twenty seconds holds up that one call and not every page of the workspace.
 */
export const yieldOnFetch = () => {
  const sent = globalThis.fetch

  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      away(() => sent(input, init).then(markStreamed)).then(bodyAway),
    sent,
  )
}

/** The answer's body is a wait outside the object too: each read of it is an away, so a slow stream (SSE) holds up no one else. */
const bodyAway = (response: Response): Response => {
  const body = response.body

  if (body === null) return response

  const reader = body.getReader()

  const stream = new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        const { done, value } = await away(() => reader.read())

        if (done) controller.close()
        else controller.enqueue(value)
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  )

  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}
