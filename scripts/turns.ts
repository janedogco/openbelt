// The turn kernel's promises, each shown on the real kernel (runtime/events.ts), in milliseconds, no platform:
//
//   1. fan-out              away(Effect.forEach(..., { concurrency: 8 })): 8 calls out side by side, another event runs meanwhile,
//                           nothing refused
//   2. prod 2026-11-22      the hang's shape, step by step: an event's wait A gives its turn up, another event takes it, A ends and
//                           its resume stands in line, then the same event starts wait B beside A. B is refused at once (one away per
//                           event), naming where it was made; every event ends. scripts/signout-hang.ts is the same on a platform.
//   3. tell                 runs after the turn that told it, holding nothing: its storage call is refused
//   4. journal              a recorder sees each turn's message, each away block's answer, each clock and randomness read; a
//                           replayer answers the away block and the reads from the record without running the block
//   5. restart              an event stuck holding its object (it never ends) and one queued behind it: putting the object to
//                           sleep refuses the queued one, cuts the stuck one off (its storage is refused), and the next instance
//                           answers at once. On 2026-11-22 only a process restart did.
//   6. break glass          releaseTurn hands a stuck object's turn to the next in line
//
//   bun scripts/turns.ts       exits 0 when every promise holds, 1 with the first that didn't; `bun run check` runs it
/* oxlint-disable no-await-in-loop -- the scenarios run one after another */
import * as Effect from "effect/Effect"

import type { Journal } from "../packages/platform/src/runtime/events.ts"
import type { DurableObjectStorage } from "../packages/platform/src/runtime/storage.ts"

process.env["OPENBELT_LOG_LEVEL"] ??= "fatal"

const events = await import("../packages/platform/src/runtime/events.ts")

const journal = await import("../packages/platform/src/runtime/journal.ts")

const { makeStorage } = await import("../packages/platform/src/runtime/storage.ts")

const Runtime = await import("../packages/platform/src/runtime/index.ts")

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

const results: Array<{ readonly name: string; readonly ok: boolean; readonly detail: string }> = []

const check = (name: string, ok: boolean, detail: string) => {
  results.push({ name, ok, detail })
}

const misuseOf = (actor: string) =>
  Object.entries(events.turnsReport().misuse).filter(([, v]) => v.actor === actor)

/** A fake database for an object: its storage is fenced by the object's mailbox once objectStarted binds it. */
const objectWithStorage = async (actorId: string) => {
  const db = { cls: "DemoDO", execute: async () => await Promise.resolve({}) }
  const stop = new AbortController()

  events.objectStarted(actorId, db, Promise.resolve(), stop.signal)

  return { db, stop, storage: await makeStorage(db) }
}

// ---- 1. fan-out ----
{
  const order: Array<string> = []

  const e1 = events.event("Demo-W1", "Demo", "w1", async () => {
    order.push("E1 starts")
    await Effect.runPromise(
      Runtime.away(
        Effect.forEach(
          Array.from({ length: 8 }, (_, i) => i),
          (i) =>
            Effect.promise(() =>
              events.event(`Demo-App${i}`, "Demo", `app${i}`, async () => {
                await tick()

                return i
              }),
            ),
          { concurrency: 8 },
        ),
      ),
    )
    order.push("E1 ends")
  })

  await tick()

  const e2 = events.event("Demo-W1", "Demo", "w1", async () => {
    order.push("E2 runs")
  })

  await Promise.all([e1, e2])
  check(
    "fan-out",
    order.join(", ") === "E1 starts, E2 runs, E1 ends" && misuseOf("Demo-W1").length === 0,
    `order: ${order.join(", ")}; misuse: ${misuseOf("Demo-W1").length}`,
  )
}

// ---- 2. prod 2026-11-22 ----
{
  const aDone = Promise.withResolvers<void>()
  const e2Done = Promise.withResolvers<void>()
  const e1Left = Promise.withResolvers<void>()
  let refusedB = ""

  const e1 = events.event(
    "Demo-W2",
    "WorkspaceDO",
    "w2",
    async () => {
      // 1. E1 starts wait A: it gives its turn up; E2 takes the turn and holds it.
      const a = events.away(async () => {
        e1Left.resolve()

        await aDone.promise
      })

      await e1Left.promise
      await tick()

      // 2. A ends while E2 has the turn: E1's resume stands in line behind it.
      aDone.resolve()

      await tick()

      // 3. E1 starts wait B beside A (WorkspaceDO's disconnect fan-out did, 8 at once): refused, not queued behind its own resume.
      const b = events
        .away(async () => undefined)
        .catch((error: Error) => {
          refusedB = error.message
        })

      await Promise.all([a, b])
    },
    undefined,
    "E1 (the fan-out)",
  )

  await e1Left.promise

  const e2 = events.event("Demo-W2", "WorkspaceDO", "w2", async () => await e2Done.promise)

  await Bun.sleep(20)
  e2Done.resolve()

  // 4. E2 ends: E1 gets its turn back and ends. On 2026-11-22 it never did, and the object answered no one.
  const ended = await Promise.race([
    Promise.all([e1, e2]).then(() => true),
    Bun.sleep(500).then(() => false),
  ])

  const counted = misuseOf("Demo-W2").reduce((sum, [, v]) => sum + v.count, 0)

  check(
    "prod 2026-11-22: a second away is refused, nothing hangs",
    ended && counted === 1 && refusedB.includes("one away per event"),
    `all ended: ${ended}; concurrent-leave refused ${counted}: "${refusedB.slice(0, 120)}"${ended ? "" : `; /_ops/turns: ${JSON.stringify(events.turnsNow())}`}`,
  )
}

// ---- 3. tell ----
{
  const { storage } = await objectWithStorage("Demo-T")
  const order: Array<string> = []
  const before = events.fenceTotal()

  await events.event("Demo-T", "Demo", "t", async () => {
    events.tell(async () => {
      order.push("tell runs")
      storage.kv.get("n")
    })
    await Effect.runPromise(Runtime.tell(Effect.sync(() => order.push("Effect tell runs"))))
    order.push("turn goes on")
    storage.kv.put("n", 1)
    await tick()
    order.push("turn ends")
  })

  for (let i = 0; i < 5; i++) await tick()

  check(
    "tell",
    order.join(", ") === "turn goes on, turn ends, tell runs, Effect tell runs" &&
      events.fenceTotal() === before + 1,
    `order: ${order.join(", ")}; storage refused: ${events.fenceTotal() - before} (the tell's kv.get)`,
  )
}

// ---- 4. journal ----
{
  const turns: Array<string> = []
  const methods: Array<string | undefined> = []
  const answers: Array<unknown> = []
  const reads: Array<number | string> = []

  const recorder: Journal = {
    turn: (info) => {
      turns.push(`turn ${info.turn} by ${info.by}`)
      methods.push(info.message?.method)
    },
    away: async (_info, run) => {
      const answer = await run()

      answers.push(answer)

      return answer
    },
    read: (_info, value) => {
      reads.push(value)

      return value
    },
  }

  const body = async () => {
    const at = events.now()
    const id = events.uuid()
    const answer = await events.away(async () => 40 + Math.floor(events.random() * 2))

    return `${at}/${id}/${answer}`
  }

  events.attachJournal(recorder)

  const first = await events.event("Demo-J", "Demo", "j", body, undefined, "Demo.j", {
    kind: "call",
    method: "j",
    args: [],
  })

  events.attachJournal(undefined)

  // Replay: the same event against the record, its away block not run (it would throw), its reads answered from the record.
  const replayReads = [...reads]
  let ran = false

  const replayer: Journal = {
    away: async () => await Promise.resolve(answers[0]),
    read: (_info, value) => replayReads.shift() ?? value,
  }

  events.attachJournal(replayer)

  const again = await events.event("Demo-J", "Demo", "j", async () => {
    const at = events.now()
    const id = events.uuid()

    const answer = await events.away(async () => {
      ran = true

      throw new Error("replay ran the away block")
    })

    return `${at}/${id}/${String(answer)}`
  })

  events.attachJournal(undefined)

  check(
    "journal (record, replay)",
    turns.join(", ") === "turn 0 by start, turn 1 by resume" &&
      methods[0] === "j" &&
      again === first &&
      !ran,
    `turns: ${turns.join(", ")}; first message: ${String(methods[0])}; recorded ${answers.length} away answer and ${reads.length} reads; replayed ${again === first ? "the same" : "a different"} answer (${first}), block run on replay: ${ran}`,
  )
}

// ---- 5. restart ----
{
  const { storage, stop } = await objectWithStorage("Demo-R")
  const stuck = Promise.withResolvers<void>()
  let stuckWrote = "no"

  const e1 = events.event("Demo-R", "Demo", "r", async () => {
    // Holds the object and never ends by itself (2026-11-22's event, whatever its cause).
    await stuck.promise

    try {
      storage.kv.put("late", 1)
      stuckWrote = "let through"
    } catch {
      stuckWrote = "refused"
    }
  })

  await tick()

  const e2 = events.event("Demo-R", "Demo", "r", async () => "E2 ran")

  await tick()

  const before = events.turnsNow().find((t) => t.actorId === "Demo-R")

  // The object is put to sleep (actor.ts sleepLocal: its abort signal), and starts again: a new instance, a new mailbox.
  stop.abort()

  const refused = await e2.then(
    () => "ran",
    (error: Error) => error.message,
  )

  await objectWithStorage("Demo-R")

  const e3 = await Promise.race([
    events.event("Demo-R", "Demo", "r", async () => "E3 ran"),
    Bun.sleep(500).then(() => "E3 still waiting"),
  ])

  stuck.resolve()
  await e1
  check(
    "restart frees a stuck object",
    before?.queued === 1 &&
      refused.includes("stopped") &&
      e3 === "E3 ran" &&
      stuckWrote === "refused" &&
      Object.keys(events.turnsReport().fenced).some((k) => k.startsWith("stale-generation")),
    `before: ${before?.owner?.who ?? "-"} held it, ${before?.queued ?? 0} in line; queued one: "${refused.slice(0, 60)}..."; next instance: ${e3}; the stuck event's late write: ${stuckWrote} (stale-generation)`,
  )
}

// ---- 6. break glass ----
{
  const stuck = Promise.withResolvers<void>()

  const e1 = events.event(
    "Demo-B",
    "Demo",
    "b",
    async () => await stuck.promise,
    undefined,
    "Demo.stuck",
  )

  await tick()

  const e2 = events.event("Demo-B", "Demo", "b", async () => "E2 ran")

  await tick()

  const was = events.releaseTurn("Demo-B")
  const answer = await Promise.race([e2, Bun.sleep(500).then(() => "E2 still waiting")])

  stuck.resolve()
  await e1
  check(
    "break glass",
    was === "Demo.stuck" && answer === "E2 ran",
    `released ${String(was)}; ${answer}`,
  )
}

// ---- 7 & 8. unyieldedFetch does not steal turns; yieldOnFetch does not double-record streamed bodies ----
{
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      new Response("streamed-body-payload", { headers: { "content-type": "text/plain" } }),
  })

  try {
    events.yieldOnFetch()

    const { storage } = await objectWithStorage("Demo-F")
    const beforeFence = events.fenceTotal()
    const bgDone = Promise.withResolvers<string>()

    await events.event("Demo-F", "Demo", "f", async () => {
      // Background runtime fetch (OTLP flush, peer admin) launched from inside an actor's ALS context must never leave its turn.
      void events
        .unyieldedFetch(server.url.href)
        .then(async (r) => await r.text())
        .then(bgDone.resolve, () => bgDone.resolve("err"))

      await tick()
      storage.kv.put("k", 42)
      await tick()
      const got = storage.kv.get<number>("k")

      if (got !== 42) throw new Error(`expected 42, got ${String(got)}`)
    })

    const bgText = await bgDone.promise

    check(
      "unyieldedFetch keeps actor turn",
      bgText === "streamed-body-payload" &&
        events.fenceTotal() === beforeFence &&
        misuseOf("Demo-F").length === 0,
      `bg: ${bgText}; fenced delta: ${events.fenceTotal() - beforeFence}; misuse: ${misuseOf("Demo-F").length}`,
    )

    // yieldOnFetch records the outer Response body as { $stream: 1 } while bodyAway records chunks; replay reproduces the text.
    const encodedAways: Array<unknown> = []

    const recorder: Journal = {
      away: async (_info, run) => {
        const answer = await run()

        encodedAways.push(await journal.encodeAsync(answer))

        return answer
      },
    }

    events.attachJournal(recorder)

    const liveText = await events.event("Demo-S", "Demo", "s", async () => {
      const r = await fetch(server.url.href)

      return await r.text()
    })

    events.attachJournal(undefined)

    const outerJson = JSON.stringify(encodedAways[0])
    const outerIsStream = outerJson.includes('"$stream":1')

    let replayIdx = 0

    const replayer: Journal = {
      away: async () => await Promise.resolve(journal.decode(encodedAways[replayIdx++])),
    }

    events.attachJournal(replayer)

    const replayText = await events.event("Demo-S", "Demo", "s", async () => {
      const r = await fetch("http://127.0.0.1:1/unreachable-on-replay")

      return await r.text()
    })

    events.attachJournal(undefined)

    check(
      "yieldOnFetch streams body without double-recording",
      liveText === "streamed-body-payload" &&
        outerIsStream &&
        replayText === liveText &&
        replayIdx === encodedAways.length,
      `live=${liveText}; outer=${outerJson}; replay=${replayText}; aways=${encodedAways.length}`,
    )
  } finally {
    await server.stop(true)
  }
}

// Compile-time check: HoldingTurn forbids SQL and transactions inside Runtime.away, Runtime.idle, and Runtime.tell.
const holdingTurnCompileProof = (storage: DurableObjectStorage) => {
  // @ts-expect-error -- sql.exec requires HoldingTurn, which Runtime.away forbids
  const badAwaySql = Runtime.away(storage.sql.exec("SELECT 1"))
  // @ts-expect-error -- transaction requires HoldingTurn, which Runtime.away forbids
  const badAwayTx = Runtime.away(storage.transaction(Effect.void))
  // @ts-expect-error -- sql.exec requires HoldingTurn, which Runtime.idle forbids
  const badIdleSql = Runtime.idle(storage.sql.exec("SELECT 1"))
  // @ts-expect-error -- sql.exec requires HoldingTurn, which Runtime.tell forbids
  const badTellSql = Runtime.tell(storage.sql.exec("SELECT 1"))
  // @ts-expect-error -- transaction requires HoldingTurn, which Runtime.tell forbids
  const badTellTx = Runtime.tell(storage.transaction(Effect.void))

  return [badAwaySql, badAwayTx, badIdleSql, badTellSql, badTellTx]
}

void holdingTurnCompileProof

const violations = events.turnViolations()

check("no kernel bugs", Object.keys(violations).length === 0, JSON.stringify(violations))

for (const r of results) console.log(`turns: ${r.ok ? "ok    " : "FAILED"} ${r.name}: ${r.detail}`)

if (results.some((r) => !r.ok)) process.exit(1)
