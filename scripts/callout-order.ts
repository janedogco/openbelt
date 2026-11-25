// A run's call outs reach the platform in the order the run made them (runtime/turns.ts callOut), in milliseconds, no platform.
// A run that makes an unawaited ctx.call and then a db write must not have the write arrive first: the call would see a write its
// caller made after it and be refused ("a ctx.call doesn't see its caller's uncommitted writes"). A ctx.call used to go out a few
// microtasks late (it awaited the run taking its turn back even when nothing was being taken back) and a db call at once, so the
// two crossed whenever the sandbox's two messages were read in one go, as on a busy machine: verify's runs check "a caller that
// writes x while its unawaited ctx.call writes x too" failed 27 of 40 times with the platform on one CPU.
//
//   bun scripts/callout-order.ts      exits 0 when every case keeps the run's order; `bun run check` runs it
//
// A  nothing else going on
// B  the run makes them while it takes its turn back after an earlier ctx.call (another run of its workspace holds the turn)
import { type Turn, turnFor } from "../packages/platform/src/runtime/turns.ts"

const tick = () => Bun.sleep(5)

const never = () => new Promise<never>(() => {})

const signal = new AbortController().signal

const order = async (
  name: string,
  before: (run: Turn) => Promise<() => Promise<void>>,
): Promise<boolean> => {
  const reached: Array<string> = []
  const run = await turnFor(name, false, signal, "abandoned")
  const after = await before(run)

  const reach = (what: string) => {
    reached.push(what)

    return never()
  }

  void run.callOut(true, () => reach("ctx.call"))
  void run.callOut(false, () => reach("db write"))
  await tick()
  await after()
  await tick()
  run.end()

  const ok = reached.join() === "ctx.call,db write"

  console.log(
    `${name}: ${reached.join(", ")}: ${ok ? "ok" : "WRONG, the run made the ctx.call first"}`,
  )

  return ok
}

const quiet = await order("A", () => Promise.resolve(() => Promise.resolve()))

const retaking = await order("B", async (run) => {
  const answered = Promise.withResolvers<string>()
  const earlier = run.callOut(true, () => answered.promise)
  // OPENBELT_SANDBOX_TENANT_RUNS is 1 here: the other run gets the turn B gave up, and B waits for it after its call returns.
  const other = await turnFor("B", false, signal, "abandoned")

  answered.resolve("done")
  await tick()

  return async () => {
    other.end()

    await earlier
  }
})

process.exit(quiet && retaking ? 0 : 1)
