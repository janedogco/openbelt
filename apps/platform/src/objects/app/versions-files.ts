import type { HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { unifiedDiff } from "./diff.ts"
import { clipDiff, CUT_NOTE, excerpts } from "./edits.ts"
import { Refused, type FileContent, type LogLine } from "@openbelt/model"
import { asText, differing, type Version } from "./versions-config.ts"
import type { VersionStore } from "./versions-store.ts"

const MAX_EXPORT = 400_000

const MAX_FILE_DIFF = 3000

const MAX_DIFF = 10_000

/** How much changed page text a deploy sends open pages to patch themselves with (before and after); past it they reload. */
const MAX_PATCH = 64_000

export type Review = {
  readonly from: string | null
  readonly paths: ReadonlyArray<string>
  readonly text: string
}

type Part = {
  readonly lines: string | undefined
  readonly around: string | undefined
  readonly context: number
}

export const openVersionFiles = (
  store: Pick<VersionStore, "get" | "live" | "body" | "readAny">,
  log: (
    level: LogLine["level"],
    trace: string,
    message: string,
  ) => Effect.Effect<void, never, HoldingTurn>,
) => {
  const { get, live, body, readAny } = store

  const fileDiff = Effect.fnUntraced(function* (
    path: string,
    before: Version | undefined,
    after: Version,
    max: number,
  ) {
    const a = before?.files.get(path)
    const b = after.files.get(path)
    const label = (v: Version | undefined) => `${path} (${v?.version ?? "no version"})`

    if (b === undefined) return `--- ${label(before)}\n(deleted in ${after.version})`

    const oldBytes = a === undefined ? new Uint8Array() : yield* readAny(a.hash)
    const newBytes = yield* readAny(b.hash)
    const oldText = oldBytes === undefined ? undefined : asText(oldBytes)
    const newText = newBytes === undefined ? undefined : asText(newBytes)

    if (oldText === undefined || newText === undefined) {
      return `${path}: binary file changed (${a?.size ?? 0} → ${b.size} bytes)`
    }

    return unifiedDiff({ before: label(before), after: label(after) }, oldText, newText, max)
  })

  const reviewDiff = Effect.fnUntraced(function* (
    before: Version | undefined,
    after: Version,
    paths: ReadonlyArray<string>,
  ) {
    const parts = yield* Effect.forEach(paths, (path) =>
      fileDiff(path, before, after, Number.POSITIVE_INFINITY),
    )

    const text = parts
      .filter((part) => part !== "")
      .map(clipDiff)
      .join("\n")

    return text.includes("⟪… ") ? `${text}\n${CUT_NOTE}` : text
  })

  const conflict = Effect.fnUntraced(function* (
    base: string,
    anchor: Version | undefined,
    current: Version,
    paths: ReadonlyArray<string>,
    patch: boolean,
    trace: string,
  ) {
    const diffs = yield* Effect.forEach(paths, (path) =>
      fileDiff(path, anchor, current, MAX_FILE_DIFF),
    )

    let shown = diffs.join("\n\n")

    if (shown.length > MAX_DIFF) shown = `${shown.slice(0, MAX_DIFF)}\n... (diff cut short)`

    const who = `${current.promotedBy ?? current.deployedBy} at ${current.promotedAt ?? current.deployedAt}`

    const what = patch
      ? `It changed files you change too: ${paths.join(", ")}.`
      : `A full deploy would undo their changes to ${paths.join(", ")}. To change only some files, send just those with keep_others: true.`

    yield* log(
      "warn",
      trace,
      `deploy refused: base_version ${base} is behind live ${current.version} (${paths.join(", ")})`,
    )

    return yield* new Refused({
      message: `the live app changed since base_version ${base}: the live version is now ${current.version}, made live by ${who}. ${what} Nothing was deployed. Read the current files with app_files, re-apply your change to them, and deploy again with base_version "${current.version}". What changed since your base:\n\n${shown}`,
    })
  })

  const contents = Effect.fn("Versions.contents")(function* (
    version: string | undefined,
    paths: ReadonlyArray<string> | undefined,
    part: Part | undefined,
  ) {
    const target = version === undefined ? yield* live() : yield* get(version)

    if (target === undefined) {
      return yield* new Refused({
        message:
          version === undefined
            ? "this app has no live version yet; pass version (a preview's, from deploy_app or app_info)"
            : `this app has no version "${version}"; app_info lists the last 20`,
      })
    }

    const all = [...target.files.keys()].toSorted()
    const unknown = (paths ?? []).filter((path) => !target.files.has(path))

    if (unknown.length > 0) {
      return yield* new Refused({
        message: `version ${target.version} has no ${unknown.map((p) => `"${p}"`).join(", ")}; its files are ${all.join(", ")}`,
      })
    }

    const out: Array<FileContent> = []
    let total = 0

    for (const path of paths ?? all) {
      const entry = target.files.get(path)

      if (entry === undefined) continue

      const tooMuch: FileContent = {
        path,
        size: entry.size,
        omitted: `past the ${MAX_EXPORT / 1000} KB one result carries; ask for it with paths: ["${path}"]`,
      }

      if (part === undefined && total + entry.size > MAX_EXPORT && out.length > 0) {
        out.push(tooMuch)
        continue
      }

      const bytes = (yield* readAny(entry.hash)) ?? new Uint8Array()
      const text = asText(bytes)

      if (part === undefined) {
        total += entry.size
        out.push(
          text === undefined
            ? { path, size: entry.size, base64: bytes.toBase64() }
            : { path, size: entry.size, content: text },
        )
        continue
      }

      if (text === undefined) {
        if (paths !== undefined) {
          out.push({
            path,
            size: entry.size,
            omitted: "not text, so it has no lines; ask without around and lines for its base64",
          })
        }

        continue
      }

      const found = excerpts(text, part)

      if (found.excerpts.length === 0 && paths === undefined) continue

      const size = found.excerpts.reduce((sum, e) => sum + e.text.length, 0)

      if (total + size > MAX_EXPORT && out.length > 0) {
        out.push(tooMuch)
        continue
      }

      const file: FileContent = {
        path,
        size: entry.size,
        lineCount: found.lineCount,
        excerpts: found.excerpts,
      }

      total += size
      out.push(found.more === undefined ? file : { ...file, omitted: found.more })
    }

    return { version: target.version, files: out }
  })

  const diff = Effect.fn("Versions.diff")(function* (
    from: string,
    to: string | undefined,
    paths: ReadonlyArray<string> | undefined,
  ) {
    const before = yield* get(from)
    const after = to === undefined ? yield* live() : yield* get(to)

    if (before === undefined || after === undefined) {
      return yield* new Refused({
        message: `this app has no version "${before === undefined ? from : (to ?? "live")}"; app_info lists the last 20 (older ones aren't kept)`,
      })
    }

    const changed = differing(before.files, after.files)
    const unknown = (paths ?? []).filter((path) => !changed.includes(path))

    if (unknown.length > 0) {
      return yield* new Refused({
        message: `${unknown.map((p) => `"${p}"`).join(", ")} didn't change from ${before.version} to ${after.version}; what changed is ${changed.join(", ") || "nothing"}`,
      })
    }

    return {
      from: before.version,
      to: after.version,
      changed,
      text: yield* reviewDiff(before, after, paths ?? changed),
    }
  })

  /**
   * What an open page showing `from` needs to become `to` in place (sdk.ts): the files that differ, and each changed HTML page's
   * text before and after. null: unknown, or a page too big or not text, so open pages reload.
   */
  const patch = Effect.fnUntraced(function* (from: string | null, to: string) {
    const before = from === null ? undefined : yield* get(from)
    const after = yield* get(to)

    if (before === undefined || after === undefined) return { from, changed: null, pages: null }

    const changed = differing(before.files, after.files)
    const pages: Record<string, { before: string; after: string }> = {}
    let room = MAX_PATCH

    for (const path of changed.filter((p) => p.endsWith(".html"))) {
      const a = before.files.get(path)
      const b = after.files.get(path)

      if (a === undefined || b === undefined || a.size + b.size > room)
        return { from, changed, pages: null }

      room -= a.size + b.size

      const aBytes = yield* body(a.hash)
      const bBytes = yield* body(b.hash)
      const aText = aBytes === undefined ? undefined : asText(aBytes)
      const bText = bBytes === undefined ? undefined : asText(bBytes)

      if (aText === undefined || bText === undefined) return { from, changed, pages: null }

      pages[path] = { before: aText, after: bText }
    }

    return { from, changed, pages }
  })

  return { reviewDiff, conflict, contents, diff, patch }
}
