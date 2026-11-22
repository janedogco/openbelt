// The turn bug behind prod's 2026-11-22 hang, step by step, in milliseconds (no platform): one event of an object makes waits side
// by side (WorkspaceDO's disconnect fan-out: 8 calls at once), while another event of the object holds its turn.
//
//   bun scripts/turns.ts      exits 0 when every event ends, 1 when one is stuck (with /_ops/turns' view of it); `bun run check` runs it
//
// 1. E1 starts wait A: it gives its turn up; E2 takes the turn and holds it.
// 2. A ends: E1 goes in line to take its turn back, behind E2.
// 3. E1 starts wait B (it holds nothing, so it gives nothing up); B ends at once and goes in line too, behind A.
// 4. E2 ends: A gets the turn and E1 holds it again. B, in line for a turn its own event holds, never got it, and E1, waiting on B,
//    never ended: the object answered no one again. scripts/signout-hang.ts is the same on a launched platform.
import { event, outside, turnsNow } from "../packages/platform/src/runtime/events.ts"

const OBJECT = "WorkspaceDO-turns"

const tick = () => Bun.sleep(5)

const aDone = Promise.withResolvers<void>()

const e2Done = Promise.withResolvers<void>()

const e1HasGivenUp = Promise.withResolvers<void>()

const e1 = event(
  OBJECT,
  "WorkspaceDO",
  "turns",
  async () => {
    const a = outside(async () => {
      e1HasGivenUp.resolve()

      await aDone.promise
    })

    await e1HasGivenUp.promise
    await tick()

    // A ends while E2 has the turn: its take-back waits in line.
    aDone.resolve()

    await tick()

    // B starts and ends while A is in line.
    const b = outside(async () => undefined)

    await tick()
    await Promise.all([a, b])
  },
  undefined,
  "E1 (the fan-out)",
)

await e1HasGivenUp.promise

const e2 = event(
  OBJECT,
  "WorkspaceDO",
  "turns",
  async () => {
    await e2Done.promise
  },
  undefined,
  "E2 (another call)",
)

// A and B both get in line, then E2 ends.
await Bun.sleep(40)

e2Done.resolve()

await e2

const ended = await Promise.race([e1.then(() => true), Bun.sleep(500).then(() => false)])

if (!ended) {
  console.error("turns: an event never ended; /_ops/turns would show:")
  console.error(JSON.stringify(turnsNow(), null, 2))
  process.exit(1)
}
