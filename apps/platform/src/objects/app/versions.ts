import * as Runtime from "@openbelt/runtime"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { dataDiskFree, dataLimits } from "@openbelt/runtime/data-limits"
import { recordRefused } from "@openbelt/runtime/metrics"
import { SHA256_HEX, sizeOf } from "../../lib/files.ts"
import { applyEdits, type EditTarget } from "./edits.ts"
import type { AppLimits } from "./limits.ts"
import { skillProblems } from "../../lib/skills.ts"
import {
  Refused,
  type LogLine,
  type AppConfig,
  type AppEdit,
  type AppFile,
  type VersionEntry,
} from "@openbelt/model"
import type { RemixRef } from "./remix.ts"
import {
  anchorOf,
  asText,
  CONFIG,
  configProblem,
  differing,
  type Entry,
  type Files,
  fromBase64,
  fromLaterOpenBelt,
  functionProblems,
  pathProblem,
  reachAdded,
  reachRefusal,
  readConfig,
  settingsOf,
  sha256,
  type StoredConfig,
  versionOf,
} from "./versions-config.ts"
import { COLUMNS, encodeFiles, openVersionStore } from "./versions-store.ts"
import {
  isInlineControlPath,
  prepareExternalSpillover,
  readExternalBlobBytes,
} from "./versions-external.ts"
import { matchKey } from "@openbelt/model/rules"
import { openVersionFiles, type Review } from "./versions-files.ts"
import { bumpEpoch } from "./owner-schedules.ts"
import { functionPath } from "./functions-protocol.ts"
import { pageScriptProblems } from "./page-scripts.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"

export { fromLaterOpenBelt, settingsOf, type StoredConfig }

type Hooks = {
  readonly collections: (
    env: string | undefined,
  ) => Effect.Effect<ReadonlyArray<{ readonly name: string }>, never, HoldingTurn>
  readonly envVersion: (env: string) => Effect.Effect<string | undefined, never, HoldingTurn>
  readonly appId: string
  readonly workspaceId: () => string | undefined
  readonly limits: AppLimits
  readonly bookBlobGc: (afterMs?: number) => Effect.Effect<void, never, HoldingTurn>
  readonly checkStorage: (trace: string) => Effect.Effect<void, Refused, HoldingTurn>
  /** The app's name: a skill can't take it (its own skill, OpenBelt's, has it). */
  readonly name: () => string
  readonly log: (
    level: LogLine["level"],
    trace: string,
    message: string,
  ) => Effect.Effect<void, never, HoldingTurn>
  /** `from`: the version live before, when there was one and open pages may patch themselves from it. */
  readonly wentLive: (
    version: string,
    from: string | null,
  ) => Effect.Effect<void, never, HoldingTurn>
  readonly pinned: () => Effect.Effect<ReadonlyArray<string>, never, HoldingTurn>
  readonly vet: (
    functions: ReadonlyArray<{
      readonly name: string
      readonly hash: string
      readonly code: string
    }>,
  ) => Effect.Effect<ReadonlyMap<string, string>, never, HoldingTurn>
  readonly checkPublish: (by: string) => Effect.Effect<void, Refused, HoldingTurn>
  readonly notifyPublished: (by: string, version: string) => Effect.Effect<void, never, HoldingTurn>
}

export type DeployRequest = {
  readonly files: ReadonlyArray<AppFile> | undefined
  readonly confirmRuleRemoval?: ReadonlyArray<string>
  readonly seedLive?: boolean
  readonly keepOthers: boolean
  readonly remove: ReadonlyArray<string>
  readonly edits: ReadonlyArray<AppEdit>
  readonly base: string | undefined
  readonly env: string | undefined
  readonly by: string
  readonly trace: string
  /** Whether whoever asks may make live a version that reaches further than the live one (reachAdded): a person, an agent at level "all". */
  readonly reach: boolean
  /** Files named by their hash, whose bytes are already here (a remix's, written by blobsIn): each one must be. */
  readonly refs?: ReadonlyArray<RemixRef>
}

export type PromoteUndo = {
  readonly version: string
  readonly promotedAt: string | null
  readonly promotedBy: string | null
  readonly n: number
}

export const openVersions = Effect.fn("Versions.open")(function* (
  storage: DurableObjectStorage,
  hooks: Hooks,
) {
  const { sql, kv } = storage
  const store = yield* openVersionStore(storage, hooks)

  const {
    forget,
    get,
    liveName,
    live,
    next,
    body,
    readAny,
    isExternal,
    activeExternal,
    waitForGcIfDeleting,
    bytesOf,
    storageUsage,
    markUnreferencedExternal,
    prune,
    sweepExternalBlobs,
    haveHashes,
    stageExternalBlob,
    externalBlobsIn,
    movedSince,
    history,
    config,
    blobsOut,
    blobsIn,
  } = store

  const { reviewDiff, conflict, contents, diff, patch } = openVersionFiles(store, hooks.log)

  const guardRules = Effect.fnUntraced(function* (
    target: AppConfig,
    confirmed: ReadonlyArray<string> = [],
    env?: string,
  ) {
    const previous = env === undefined ? liveName() : yield* hooks.envVersion(env)

    if (previous === undefined) return

    const rules = settingsOf(yield* config(previous)).rules ?? {}
    const missing = (key: string) => !Object.hasOwn(target.rules ?? {}, key)

    if (!Object.keys(rules).some(missing)) return

    const removed = (yield* hooks.collections(env))
      .map((c) => c.name)
      .filter((name) => {
        const rule = matchKey(rules, name)

        return rule !== undefined && missing(rule.key)
      })

    if (removed.some((name) => !confirmed.includes(name))) {
      yield* new Refused({
        message: `${hooks.name()} would remove access rules for existing documents in ${removed.join(", ")}. Other people may gain access. Keep the rules in openbelt.json or patch with keep_others: true. To remove them intentionally, review access and repeat for this app with confirm_rule_removal: ${JSON.stringify(removed)}.`,
      })
    }
  })

  const codeDigestOf = Effect.fnUntraced(function* (ver: string | undefined) {
    if (ver === undefined) return null

    const stored = yield* get(ver)
    const openbelt = yield* config(ver)

    if (stored === undefined || openbelt.kind === "unreadable") return null

    const configHash = stored.files.get(CONFIG)?.hash ?? "none"
    const fns = Object.keys(openbelt.config.functions ?? {}).toSorted()
    const lines = [`config:${configHash}`]

    for (const fn of fns) {
      lines.push(`fn:${fn}:${stored.files.get(functionPath(fn))?.hash ?? "none"}`)
    }

    return yield* sha256(new TextEncoder().encode(lines.join("\n")))
  })

  const deploy = Effect.fn("Versions.deploy")(function* (request: DeployRequest) {
    const { remove, edits, trace } = request
    const files = request.files ?? []
    const keepOthers = request.keepOthers || edits.length > 0
    const problems: Array<string> = []
    const maxFile = hooks.limits.maxFile().bytes
    const versionsCap = hooks.limits.versions().bytes
    const inlineCap = hooks.limits.inline().bytes
    const sent = new Map<string, Uint8Array>()
    const preUploaded = new Map<string, string>()

    if (request.files === undefined && !keepOthers) {
      problems.push(
        "send files (the whole app), or edits to change an existing app (read it with app_files first)",
      )
    }

    for (const file of files) {
      const problem = pathProblem(file.path)

      if (problem !== undefined) {
        problems.push(problem)
        continue
      }

      if (sent.has(file.path) || preUploaded.has(file.path))
        problems.push(`"${file.path}" is in files twice`)

      const sources =
        (file.content !== undefined ? 1 : 0) +
        (file.base64 !== undefined ? 1 : 0) +
        (file.blob !== undefined ? 1 : 0)

      if (sources !== 1) {
        problems.push(
          `"${file.path}": give it content (text), base64 (bytes), or blob (pre-uploaded sha256), not more than one or none`,
        )
        continue
      }

      if (file.blob !== undefined) {
        if (!SHA256_HEX.test(file.blob)) {
          problems.push(`"${file.path}": blob must be a 64-character lowercase sha256 hex digest`)
        } else {
          preUploaded.set(file.path, file.blob)
        }

        continue
      }

      const bytes =
        file.base64 !== undefined
          ? fromBase64(file.base64)
          : new TextEncoder().encode(file.content ?? "")

      if (bytes === undefined) {
        problems.push(`"${file.path}": base64 isn't valid base64`)
      } else if (bytes.length > maxFile) {
        problems.push(
          `"${file.path}" is ${bytes.length} bytes; files are limited to ${sizeOf(maxFile)}`,
        )
      } else {
        const invalid = file.path === CONFIG ? configProblem(bytes) : undefined

        if (invalid === undefined) sent.set(file.path, bytes)
        else problems.push(invalid)
      }
    }

    if (remove.length > 0 && !keepOthers) {
      problems.push(
        "delete goes with edits or keep_others: true; without them the new version is exactly files, so leave the file out instead",
      )
    }

    for (const path of new Set(edits.map((e) => e.path))) {
      const problem = pathProblem(path)

      if (problem !== undefined) problems.push(problem)

      if (sent.has(path) || preUploaded.has(path)) {
        problems.push(
          `"${path}" is both in files and in edits: edits change base_version's file, so send the whole file or edits to it, not both`,
        )
      }

      if (remove.includes(path)) problems.push(`"${path}" is both in edits and in delete`)
    }

    for (const path of remove) {
      if (sent.has(path) || preUploaded.has(path))
        problems.push(`"${path}" is both in files and in delete`)
    }

    const current = yield* live()
    const base = request.base === undefined ? current : yield* get(request.base)

    if (request.base !== undefined && base === undefined) {
      problems.push(
        `base_version "${request.base}" isn't one of this app's versions (app_info lists the last 20); use the version app_files returned`,
      )
    }

    if (problems.length > 0) {
      yield* hooks.log("warn", trace, `deploy refused: ${problems.join("; ")}`)

      return yield* new Refused({ message: problems.join("; ") })
    }

    const blobRefs: Array<RemixRef> = []

    for (const [path, hash] of preUploaded) {
      const [inlineRow] = yield* (yield* sql.exec<{ size: number }>(
        "SELECT length(body) AS size FROM blobs WHERE hash = ?",
        hash,
      )).toArray()

      const [extRow] =
        inlineRow !== undefined
          ? [undefined]
          : yield* (yield* sql.exec<{ size: number }>(
              "SELECT size FROM external_blobs WHERE hash = ?",
              hash,
            )).toArray()

      const size = inlineRow?.size ?? extRow?.size

      if (size === undefined) {
        return yield* new Refused({
          message: `"${path}" names blob ${hash.slice(0, 12)}, which isn't uploaded for this app; upload it to /_deploy/${hooks.name()}/blobs/${hash} first`,
        })
      }

      if (size > maxFile) {
        return yield* new Refused({
          message: `"${path}" is ${size} bytes; files are limited to ${sizeOf(maxFile)}`,
        })
      }

      if (isInlineControlPath(path) && inlineRow === undefined) {
        const ws = hooks.workspaceId()

        const loaded =
          ws === undefined
            ? undefined
            : yield* Runtime.away(
                readExternalBlobBytes(ws, hooks.appId, hash).pipe(
                  Effect.catch(() => Effect.succeed(undefined)),
                ),
              )

        if (loaded === undefined) {
          return yield* new Refused({
            message: `"${path}" names blob ${hash.slice(0, 12)}, which couldn't be read from the file store; upload it again`,
          })
        }

        if (path === CONFIG) {
          const invalid = configProblem(loaded)

          if (invalid !== undefined) return yield* new Refused({ message: invalid })
        }

        sent.set(path, loaded)
      } else {
        blobRefs.push({ path, hash, size })
      }
    }

    const texts = new Map<string, EditTarget>()

    for (const path of new Set(edits.map((e) => e.path))) {
      const entry = base?.files.get(path)
      const bytes = entry === undefined ? undefined : yield* readAny(entry.hash)
      const text = bytes === undefined ? undefined : asText(bytes)

      texts.set(
        path,
        bytes === undefined
          ? { kind: "missing", files: [...(base?.files.keys() ?? [])].toSorted() }
          : text === undefined
            ? { kind: "binary" }
            : { kind: "text", text },
      )
    }

    const edited = applyEdits(edits, (path) => texts.get(path) ?? { kind: "binary" })

    if (edited.problems.length > 0) {
      const of = `${edited.problems.length} of ${edits.length} edit${edits.length === 1 ? "" : "s"}`
      const at = base === undefined ? "" : ` at ${base.version}`

      yield* hooks.log("warn", trace, `deploy refused: ${of} can't be applied`)

      return yield* new Refused({
        message: `${of} can't be applied to the files${at}, so nothing was deployed:\n\n${edited.problems.join("\n\n")}\n\nFix those finds (copy the text from app_files; around: "<text>" returns just that part) and send all the edits again.`,
      })
    }

    for (const [path, text] of edited.files) {
      const bytes = new TextEncoder().encode(text)
      const invalid = path === CONFIG ? configProblem(bytes) : undefined

      if (invalid !== undefined) {
        return yield* new Refused({ message: `after your edits, ${invalid}` })
      }

      if (bytes.length > maxFile) {
        return yield* new Refused({
          message: `after your edits "${path}" is ${bytes.length} bytes; files are limited to ${sizeOf(maxFile)}`,
        })
      }

      sent.set(path, bytes)
    }

    const hashed = yield* Effect.forEach([...sent], ([path, bytes]) =>
      Effect.map(sha256(bytes), (hash) => ({ path, hash, bytes })),
    )

    const mine = new Map<string, Entry>(keepOthers ? (base?.files ?? []) : [])

    for (const file of hashed) mine.set(file.path, { hash: file.hash, size: file.bytes.length })

    for (const ref of [...(request.refs ?? []), ...blobRefs]) {
      const [here] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT 1 AS n FROM blobs WHERE hash = ? UNION ALL SELECT 1 AS n FROM external_blobs WHERE hash = ? LIMIT 1",
        ref.hash,
        ref.hash,
      )).toArray()

      if (here === undefined)
        return yield* new Refused({
          message: `"${ref.path}" was named by its hash (${ref.hash.slice(0, 12)}), and this app doesn't have those bytes; nothing was deployed`,
        })

      mine.set(ref.path, { hash: ref.hash, size: ref.size })
    }

    const missing = remove.filter((path) => !mine.has(path))

    if (missing.length > 0) {
      const from =
        base === undefined
          ? "the app has no version yet"
          : `${base.version} has ${[...base.files.keys()].toSorted().join(", ")}`

      return yield* new Refused({
        message: `delete lists ${missing.map((p) => `"${p}"`).join(", ")}, which isn't a file of the version you're changing (${from})`,
      })
    }

    for (const path of remove) mine.delete(path)

    const anchorName = base === undefined ? null : anchorOf(base)
    const anchor = anchorName === null ? undefined : yield* get(anchorName)
    let result: Map<string, Entry> = mine

    if (request.base !== undefined && current !== undefined && anchorName !== current.version) {
      if (anchorName !== null && anchor === undefined) {
        return yield* new Refused({
          message: `base_version ${request.base} is older than the versions this app keeps, so what changed since can't be worked out. Read the current files with app_files and deploy with base_version "${current.version}".`,
        })
      }

      const anchorFiles: Files = anchor?.files ?? new Map()
      const theirs = differing(anchorFiles, current.files)

      if (theirs.length > 0) {
        if (!keepOthers) {
          return yield* conflict(request.base, anchor, current, theirs, false, trace)
        }

        const changed = differing(anchorFiles, mine)

        const clashes = changed.filter(
          (path) => theirs.includes(path) && mine.get(path)?.hash !== current.files.get(path)?.hash,
        )

        if (clashes.length > 0) {
          return yield* conflict(request.base, anchor, current, clashes, true, trace)
        }

        result = new Map(current.files)

        for (const path of changed) {
          const entry = mine.get(path)

          if (entry === undefined) result.delete(path)
          else result.set(path, entry)
        }
      }
    }

    if (!result.has("index.html")) {
      return yield* new Refused({
        message: 'an app needs an "index.html" at its root (the page its host serves at /)',
      })
    }

    const configEntry = result.get(CONFIG)

    if (
      configEntry !== undefined &&
      !hashed.some((f) => f.path === CONFIG && f.hash === configEntry.hash)
    ) {
      const bytes = (yield* body(configEntry.hash)) ?? new Uint8Array()
      const kept = readConfig(asText(bytes) ?? "", (base ?? current)?.version ?? "kept")

      if (kept.kind === "unreadable") {
        yield* hooks.log("warn", trace, `deploy refused: the kept openbelt.json: ${kept.problem}`)

        return yield* new Refused({
          message: `the new version would keep openbelt.json as it is, and this OpenBelt can't read it (probably a later OpenBelt wrote it, before a rollback). Send a fixed openbelt.json in files (app_files shows the one there now) and deploy again. ${configProblem(bytes) ?? kept.problem}`,
        })
      }
    }

    const sentBytes = new Map(hashed.map((file) => [file.hash, file.bytes]))

    const nextBytes = yield* bytesOf(result, sentBytes, CONFIG)

    const nextConfig = settingsOf(
      readConfig(nextBytes === undefined ? "" : (asText(nextBytes) ?? ""), "new"),
    )

    if (
      !platformPlugins.connections().enabled &&
      (Object.keys(nextConfig.uses ?? {}).length > 0 ||
        Object.keys(nextConfig.tools ?? {}).length > 0)
    ) {
      const message =
        'External connections are disabled on this server; remove "uses" / "tools" from openbelt.json or enable the connections plugin.'

      yield* hooks.log("warn", trace, `deploy refused: ${message}`)

      return yield* new Refused({ message })
    }

    const unrunnable = [
      ...(yield* functionProblems(result, (path) => bytesOf(result, sentBytes, path), hooks.vet)),
      ...(yield* skillProblems(hooks.name(), result, (path) =>
        Effect.map(bytesOf(result, sentBytes, path), (bytes) =>
          bytes === undefined ? undefined : asText(bytes),
        ),
      )),
      ...(yield* pageScriptProblems(
        hashed.flatMap(({ path, hash }) => (base?.files.get(path)?.hash === hash ? [] : [path])),
        result,
        (path) =>
          Effect.map(bytesOf(result, sentBytes, path), (bytes) =>
            bytes === undefined ? undefined : asText(bytes),
          ),
      )),
    ]

    if (unrunnable.length > 0) {
      yield* hooks.log("warn", trace, `deploy refused: ${unrunnable.join("; ")}`)

      return yield* new Refused({ message: `nothing was deployed: ${unrunnable.join("; ")}` })
    }

    const preview = request.env !== undefined
    let newlyPublished = false

    if (!preview) {
      const liveSettings = settingsOf(yield* config())

      newlyPublished = nextConfig.public !== undefined && liveSettings.public === undefined

      if (!request.reach) {
        const added = reachAdded(liveSettings, nextConfig)

        if (added.length > 0) {
          yield* hooks.log("warn", trace, `deploy refused: it adds reach (${added.join(", ")})`)

          return yield* new Refused({ message: reachRefusal(added, request.by) })
        }
      }

      if (nextConfig.public !== undefined) {
        yield* hooks.checkPublish(request.by)

        if (liveName() !== current?.version) {
          return yield* new Refused({
            message: "another deploy landed while publish policy ran; try again",
          })
        }

        const carriedHashes = new Set<string>()

        for (const entry of result.values()) {
          if (!sentBytes.has(entry.hash)) carriedHashes.add(entry.hash)
        }

        for (const hash of carriedHashes) {
          const [exists] = yield* (yield* sql.exec<{ n: number }>(
            "SELECT 1 AS n FROM blobs WHERE hash = ? UNION ALL SELECT 1 AS n FROM external_blobs WHERE hash = ? LIMIT 1",
            hash,
            hash,
          )).toArray()

          if (exists === undefined) {
            return yield* new Refused({
              message: "referenced files were pruned while publish policy ran; deploy again",
            })
          }
        }
      }
    }

    const version = yield* versionOf(result)
    const now = new Date().toISOString()
    const kind: VersionEntry["kind"] = keepOthers ? "patch" : "full"

    const previousCodeDigest = preview ? null : yield* codeDigestOf(current?.version)

    const { chosenExternal, uploaded: freshlyUploaded } = yield* prepareExternalSpillover(
      {
        sql,
        appId: hooks.appId,
        workspaceId: hooks.workspaceId(),
        inlineCap,
        currentVersion: current?.version,
        liveName,
        getVersion: get,
        body,
        activeExternal,
        waitForGcIfDeleting,
        logError: (message) => hooks.log("error", trace, message),
      },
      result,
      hashed,
      sentBytes,
    )

    const uploaded = yield* storage
      .transaction(
        Effect.gen(function* () {
          yield* guardRules(nextConfig, request.confirmRuleRemoval, request.env)

          if (request.seedLive) yield* guardRules(nextConfig, request.confirmRuleRemoval)

          const before = yield* storageUsage()
          let fresh = 0

          for (const file of hashed) {
            if (chosenExternal.has(file.hash)) continue

            const control = isInlineControlPath(file.path)

            if (!control && (yield* isExternal(file.hash))) continue

            const cursor = yield* sql.exec(
              "INSERT OR IGNORE INTO blobs (hash, body) VALUES (?, ?)",
              file.hash,
              file.bytes,
            )

            fresh += (yield* cursor.rowsWritten) > 0 ? 1 : 0

            if (control) {
              yield* sql.exec(
                "UPDATE external_blobs SET deleted_at = ? WHERE hash = ? AND deleted_at IS NULL",
                new Date().toISOString(),
                file.hash,
              )
            }
          }

          for (const [hash, size] of chosenExternal) {
            const existed = yield* isExternal(hash)

            yield* sql.exec(
              `INSERT INTO external_blobs (hash, size, deleted_at) VALUES (?, ?, NULL)
             ON CONFLICT (hash) DO UPDATE SET size = excluded.size, deleted_at = NULL`,
              hash,
              size,
            )
            yield* sql.exec("DELETE FROM blobs WHERE hash = ?", hash)

            if (!existed) fresh += 1
          }

          // Resurrect any staged/soft-deleted external blobs referenced by this version (excluding hashes stored inline in blobs).
          const referencedHashes = [...new Set([...result.values()].map((e) => e.hash))]

          if (referencedHashes.length > 0) {
            const resurrected = yield* sql.exec(
              `UPDATE external_blobs SET deleted_at = NULL
             WHERE deleted_at IS NOT NULL
               AND hash IN (SELECT value FROM json_each(?))
               AND hash NOT IN (SELECT hash FROM blobs)`,
              JSON.stringify(referencedHashes),
            )

            fresh += yield* resurrected.rowsWritten
          }

          const listed = encodeFiles(
            [...result.keys()].toSorted().map((path) => ({
              path,
              hash: result.get(path)?.hash ?? "",
              size: result.get(path)?.size ?? 0,
            })),
          )

          yield* sql.exec(
            `INSERT INTO versions (${COLUMNS}, n) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (version) DO UPDATE SET kind = excluded.kind, anchor = excluded.anchor,
               deployed_at = excluded.deployed_at, deployed_by = excluded.deployed_by,
               promoted_at = COALESCE(excluded.promoted_at, promoted_at),
               promoted_by = COALESCE(excluded.promoted_by, promoted_by), n = excluded.n`,
            version,
            listed,
            kind,
            current?.version ?? null,
            now,
            request.by,
            preview ? null : now,
            preview ? null : request.by,
            yield* next(),
          )
          yield* forget

          if (!preview) {
            kv.put("live", version)

            const nextCodeDigest = yield* codeDigestOf(version)

            if (previousCodeDigest !== nextCodeDigest) bumpEpoch(kv)
          }

          yield* prune()

          if (versionsCap > 0 && (yield* storageUsage()).retainedBytes > versionsCap) {
            const protectedVersions = new Set([
              version,
              current?.version ?? "",
              ...(yield* hooks.pinned()),
            ])

            const older = yield* sql
              .exec<{ version: string }>("SELECT version FROM versions ORDER BY n")
              .pipe(Effect.flatMap((rows) => rows.toArray()))

            for (const old of older) {
              if ((yield* storageUsage()).retainedBytes <= versionsCap) break

              if (protectedVersions.has(old.version)) continue
              yield* sql.exec("DELETE FROM versions WHERE version = ?", old.version)
              yield* sql.exec(
                "DELETE FROM blobs WHERE hash NOT IN (SELECT json_extract(f.value, '$.hash') FROM versions, json_each(versions.files) AS f)",
              )
              yield* markUnreferencedExternal()
            }

            yield* forget
          }

          const after = yield* storageUsage()

          if (after.retainedBytes > before.retainedBytes) {
            const free = yield* Effect.promise(dataDiskFree)

            const diskDelta =
              Runtime.fileStore.kind === "disk"
                ? after.retainedBytes - before.retainedBytes
                : Math.max(0, after.inlineBytes - before.inlineBytes)

            const problem =
              versionsCap > 0 && after.retainedBytes > versionsCap
                ? `this app's retained deploy files would hold ${sizeOf(after.retainedBytes)}, over its ${sizeOf(versionsCap)} budget (OPENBELT_VERSIONS_APP_MB). Deploy fewer or smaller files, or ask the operator to raise the budget.`
                : diskDelta > 0 && (free === undefined || free - diskDelta < dataLimits.floor)
                  ? "the server cannot reserve disk space for these deploy files (OPENBELT_DATA_DISK_FLOOR_MB). Ask the operator to check disk space."
                  : undefined

            if (problem !== undefined) {
              recordRefused("storage", "versions")

              return yield* new Refused({
                message: `${problem} Nothing was deployed; live and preview versions are unchanged.`,
              })
            }
          }

          yield* hooks.checkStorage(request.trace)

          return fresh
        }),
      )
      .pipe(
        Effect.tapError(() =>
          freshlyUploaded.length === 0
            ? Effect.void
            : Effect.forEach(freshlyUploaded, (item) => stageExternalBlob(item.hash, item.size), {
                discard: true,
              }),
        ),
      )

    const changed = differing(base?.files ?? new Map(), result)

    const shown =
      changed.length > 10 ? `${changed.slice(0, 10).join(", ")}, ...` : changed.join(", ")

    yield* hooks.log(
      "info",
      trace,
      `${preview ? `deployed version ${version} into preview ${request.env}` : `deployed version ${version}`} (${kind}): ${result.size} files, ${uploaded} new, changed vs ${base?.version ?? "nothing"}: ${shown === "" ? "nothing" : shown}, by ${request.by}`,
    )

    if (!preview) {
      yield* hooks.wentLive(version, current?.version ?? null)

      if (newlyPublished) {
        yield* hooks.notifyPublished(request.by, version)
      }
    }

    const made = edited.files.size === 0 ? undefined : yield* get(version)
    const paths = [...edited.files.keys()].toSorted()

    const review: Review | undefined =
      made === undefined
        ? undefined
        : { from: base?.version ?? null, paths, text: yield* reviewDiff(base, made, paths) }

    return {
      review,
      version,
      live: !preview,
      previous: current?.version ?? null,
      changed,
      files: result.size,
      uploaded,
      bytes: hashed.reduce((sum, f) => sum + f.bytes.length, 0),
    }
  })

  const promote = Effect.fn("Versions.promote")(function* (
    version: string,
    by: string,
    trace: string,
    reach: boolean,
    confirmRuleRemoval?: ReadonlyArray<string>,
  ) {
    const target = yield* get(version)

    if (target === undefined) {
      return yield* new Refused({
        message: `this app has no version "${version}". Use the version deploy_app returned; app_info lists the last 20.`,
      })
    }

    const targetConfig = yield* config(version)

    if (targetConfig.kind === "unreadable") {
      yield* hooks.log("warn", trace, `promote refused: ${targetConfig.problem}`)

      return yield* new Refused({
        message: `version "${version}" can't be made live because this OpenBelt can't read its openbelt.json (probably a later OpenBelt wrote it, before a rollback). Deploy a new version with a valid openbelt.json instead. ${targetConfig.problem}`,
      })
    }

    if (!reach) {
      const added = reachAdded(settingsOf(yield* config()), settingsOf(targetConfig))

      if (added.length > 0) return yield* new Refused({ message: reachRefusal(added, by) })
    }

    let freshTarget = target

    if (settingsOf(targetConfig).public !== undefined) {
      const liveBefore = liveName()

      yield* hooks.checkPublish(by)

      if (liveName() !== liveBefore) {
        return yield* new Refused({
          message: "another deploy landed while publish policy ran; try again",
        })
      }

      const reloaded = yield* get(version)

      if (reloaded === undefined) {
        return yield* new Refused({
          message: `version "${version}" was pruned while publish policy ran; deploy again`,
        })
      }

      freshTarget = reloaded
    }

    const [prior] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT n FROM versions WHERE version = ?",
      version,
    )).toArray()

    const undo: PromoteUndo = {
      version,
      promotedAt: freshTarget.promotedAt,
      promotedBy: freshTarget.promotedBy,
      n: prior?.n ?? 0,
    }

    const previous = liveName() ?? null
    yield* guardRules(settingsOf(targetConfig), confirmRuleRemoval)

    const wasPublicLive = settingsOf(yield* config()).public !== undefined
    const previousCodeDigest = yield* codeDigestOf(previous ?? undefined)
    const now = new Date().toISOString()

    yield* sql.exec(
      "UPDATE versions SET promoted_at = ?, promoted_by = ?, n = ? WHERE version = ?",
      now,
      by,
      yield* next(),
      version,
    )
    yield* forget
    kv.put("live", version)

    const nextCodeDigest = yield* codeDigestOf(version)

    if (previousCodeDigest !== nextCodeDigest) bumpEpoch(kv)
    yield* hooks.log(
      "info",
      trace,
      `promoted version ${version} to live (was ${previous ?? "none"}), by ${by}`,
    )
    yield* hooks.wentLive(version, previous)

    if (settingsOf(targetConfig).public !== undefined && !wasPublicLive) {
      yield* hooks.notifyPublished(by, version)
    }

    return { version, previous, undo }
  })

  const restore = Effect.fnUntraced(function* (
    previous: string | null,
    trace: string,
    undo?: PromoteUndo,
  ) {
    if (undo !== undefined) {
      yield* sql.exec(
        "UPDATE versions SET promoted_at = ?, promoted_by = ?, n = ? WHERE version = ?",
        undo.promotedAt,
        undo.promotedBy,
        undo.n,
        undo.version,
      )
      yield* forget
    }

    const beforeRestoreDigest = yield* codeDigestOf(liveName())

    if (previous === null) kv.delete("live")
    else kv.put("live", previous)

    const afterRestoreDigest = yield* codeDigestOf(previous ?? undefined)

    if (beforeRestoreDigest !== afterRestoreDigest) bumpEpoch(kv)

    yield* hooks.log(
      "warn",
      trace,
      `put version ${previous ?? "none"} back live: the promote it was part of failed`,
    )

    if (previous !== null) yield* hooks.wentLive(previous, null)
  })

  return {
    blobsOut,
    blobsIn,
    externalBlobsIn,
    isExternal,
    storageUsage,
    sweepExternalBlobs,
    haveHashes,
    stageExternalBlob,
    get,
    live,
    liveName,
    body,
    readAny,
    patch,
    guardRules,
    deploy: (request: DeployRequest) => Effect.ensuring(deploy(request), forget),
    promote: (...args: Parameters<typeof promote>) => Effect.ensuring(promote(...args), forget),
    restore: (...args: Parameters<typeof restore>) => Effect.ensuring(restore(...args), forget),
    movedSince,
    history,
    contents,
    diff,
    config,
  }
})
