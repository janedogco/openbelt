// Proves rolling-journal retention never yanks a live object's open segment out from under it:
//   1. An open segment untouched past WINDOW_MS survives sweep() with 0 dropped records.
//   2. Once the object closes (sink.end(o)), its segment is removed from p/<pid>.open and ages out cleanly.
//   3. Under a tight OPENBELT_JOURNAL_CAP_MB, closed segments are evicted before open segments.
//   4. OPENBELT_JOURNAL_CAP_MB sets CAP_BYTES (rather than silently defaulting to 8 GB).
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CAP_BYTES, WINDOW_MS } from "../packages/platform/src/runtime/journal-segment.ts"
import { capture } from "../packages/platform/src/runtime/journal-bundle.ts"
import { sweep } from "../packages/platform/src/runtime/journal-sweep.ts"
import { openWindowSink } from "../packages/platform/src/runtime/journal-window.ts"

const assert = (ok: boolean, message: string) => {
  if (!ok) {
    console.error(`journal-retention FAIL: ${message}`)
    process.exit(1)
  }
}

// Subprocess check: cross-process capture dedup via <dir>/bundles/.capture-state.json.
if (process.argv.includes("--capture-child")) {
  const dir = process.env["CAPTURE_DIR"] ?? ""
  const actor = process.env["CAPTURE_ACTOR"] ?? ""
  const why = process.env["CAPTURE_WHY"] ?? ""
  const result = await capture(dir, { why, actors: [actor], auto: true })

  process.stdout.write(result === undefined ? "SKIP" : "CAPTURED")
  process.exit(0)
}

// Subprocess check: OPENBELT_JOURNAL_CAP_MB overrides the 8 GB default and evicts closed before open.
if (process.argv.includes("--cap-child")) {
  assert(
    CAP_BYTES === 0.004 * 1024 ** 2,
    `expected CAP_BYTES=${0.004 * 1024 ** 2} from OPENBELT_JOURNAL_CAP_MB=0.004, got ${CAP_BYTES}`,
  )

  const dir = mkdtempSync(join(tmpdir(), "ob-journal-cap-"))

  try {
    const dbDir = join(dir, "db")

    mkdirSync(dbDir, { recursive: true })

    const fileA = join(dbDir, "AppDO-closed-11111111.sqlite")
    const fileB = join(dbDir, "AppDO-open-22222222.sqlite")

    writeFileSync(fileA, "sqlite-a")
    writeFileSync(fileB, "sqlite-b")

    const sink = openWindowSink(dir, {
      gap: (o, n, why) => JSON.stringify({ t: "gap", o, n, why }),
      dropped: () => undefined,
      cut: () => undefined,
    })

    const snapA = sink.snapshot(1, fileA)
    const snapB = sink.snapshot(2, fileB)

    // Incompressible payload (~3 KB each after zstd): combined (~6 KB) exceeds the 4 KB cap, single (~3 KB) fits under it.
    sink.append(1, JSON.stringify({ t: "log", pad: randomBytes(3000).toString("base64") }))
    sink.append(2, JSON.stringify({ t: "log", pad: randomBytes(3000).toString("base64") }))
    await sink.drain()

    // Close A so B is the only open segment.
    sink.end(1)
    await sink.drain()

    const pathA = join(dir, snapA.snap ?? "")
    const pathB = join(dir, snapB.snap ?? "")

    assert(existsSync(pathA) && existsSync(pathB), "both segments should exist before cap sweep")

    const report = await sweep(dir, Date.now())

    assert(report !== undefined, "cap sweep returned undefined")
    assert(!existsSync(pathA), "closed segment should be evicted first under tight cap")
    assert(
      existsSync(pathB),
      "open segment should remain when evicting closed segment brings total under cap",
    )

    sink.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  process.exit(0)
}

const dir = mkdtempSync(join(tmpdir(), "ob-journal-ret-"))

try {
  const dbDir = join(dir, "db")

  mkdirSync(dbDir, { recursive: true })

  const file = join(dbDir, "AppDO-live-33333333.sqlite")

  writeFileSync(file, "sqlite-live")

  const dropped: Array<{ readonly why: string; readonly actor?: string }> = []

  const sink = openWindowSink(dir, {
    gap: (o, n, why) => JSON.stringify({ t: "gap", o, n, why }),
    dropped: (why, _records, _chars, actor) => {
      dropped.push(actor === undefined ? { why } : { why, actor })
    },
    cut: () => undefined,
  })

  const snap = sink.snapshot(1, file)
  const segPath = join(dir, snap.snap ?? "")

  sink.append(1, JSON.stringify({ t: "ev", n: 1 }))
  await sink.drain()
  assert(existsSync(segPath), "open segment should be created on disk")

  // Simulate an open browser tab sitting quiet past WINDOW_MS (2x window age).
  const future = Date.now() + 2 * WINDOW_MS
  const first = await sweep(dir, future)

  assert(
    first !== undefined && first.aged === 0,
    `open segment must not age out: ${JSON.stringify(first)}`,
  )
  assert(existsSync(segPath), "open segment disappeared during age sweep")

  // Subsequent writes after >WINDOW_MS of quiet must succeed with 0 evicted drops.
  sink.append(1, JSON.stringify({ t: "ev", n: 2 }))
  await sink.drain()
  assert(dropped.length === 0, `unexpected drops on open segment: ${JSON.stringify(dropped)}`)
  assert(sink.dropped().records === 0, "sink.dropped() should stay 0")

  // Once the instance sleeps (end), sweep ages out the closed segment cleanly.
  sink.end(1)
  await sink.drain()

  const second = await sweep(dir, future)

  assert(
    second !== undefined && second.aged === 1,
    `closed segment should age out: ${JSON.stringify(second)}`,
  )
  assert(!existsSync(segPath), "closed segment still on disk after age sweep")

  sink.close()
  assert(
    !existsSync(join(dir, "p", `${process.pid}.open`)),
    "p/<pid>.open should be removed on close",
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const child = Bun.spawnSync(["bun", import.meta.path, "--cap-child"], {
  env: { ...process.env, OPENBELT_JOURNAL_CAP_MB: "0.004" },
  stdout: "inherit",
  stderr: "inherit",
})

assert(child.exitCode === 0, `cap-child exited with ${child.exitCode}`)

// Cross-process capture dedup: 1 per `why` per 10 min, 4 total per 10 min, shared via <dir>/bundles/.capture-state.json.
{
  const cdir = mkdtempSync(join(tmpdir(), "ob-journal-cap-dedup-"))

  try {
    const dbDir = join(cdir, "db")

    mkdirSync(dbDir, { recursive: true })

    const sink = openWindowSink(cdir, {
      gap: (o, n, why) => JSON.stringify({ t: "gap", o, n, why }),
      dropped: () => undefined,
      cut: () => undefined,
    })

    const actors = [1, 2, 3, 4, 5].map((i) => `AppDO-dedup${i}-0000000${i}`)

    for (const [idx, actor] of actors.entries()) {
      const f = join(dbDir, `${actor}.sqlite`)

      writeFileSync(f, `db-${actor}`)
      sink.snapshot(idx + 1, f)
      sink.append(idx + 1, JSON.stringify({ t: "ev", n: 1 }))
    }

    await sink.drain()

    const runCapture = (actor: string, why: string) => {
      const res = Bun.spawnSync(["bun", import.meta.path, "--capture-child"], {
        env: { ...process.env, CAPTURE_DIR: cdir, CAPTURE_ACTOR: actor, CAPTURE_WHY: why },
        stderr: "inherit",
      })

      assert(res.exitCode === 0, `capture-child failed for ${actor}/${why}`)

      return res.stdout.toString().trim()
    }

    const [a0 = "", a1 = "", a2 = "", a3 = "", a4 = ""] = actors

    assert(
      runCapture(a0, "turn:storage-not-holding") === "CAPTURED",
      "first capture should succeed",
    )
    assert(
      runCapture(a1, "turn:storage-not-holding") === "SKIP",
      "second process with same why within 10 min must be skipped",
    )
    assert(runCapture(a1, "why-2") === "CAPTURED", "distinct why #2 should succeed")
    assert(runCapture(a2, "why-3") === "CAPTURED", "distinct why #3 should succeed")
    assert(runCapture(a3, "why-4") === "CAPTURED", "distinct why #4 should succeed")
    assert(
      runCapture(a4, "why-5") === "SKIP",
      "5th auto capture within 10 min must hit the 4/10m cross-process cap",
    )
    assert(
      existsSync(join(cdir, "bundles", ".capture-state.json")),
      ".capture-state.json should be persisted in bundles/",
    )

    sink.close()
  } finally {
    rmSync(cdir, { recursive: true, force: true })
  }
}

console.log(
  "journal-retention: ok (open-segment protection, close age-out, CAP_MB eviction order, cross-process capture dedup)",
)
