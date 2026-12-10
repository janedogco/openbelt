import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import {
  FILE_READ_BYTES,
  FILE_URL_MS,
  fileNameOf,
  fileUrlQuery,
  sizeOf,
  uploadTypeOf,
} from "../../lib/files.ts"
import { type Caller, FUNCTION_LIMITS, type Op } from "./functions.ts"
import { CALLBACK_URL_MS, callbackUrlQuery } from "./hooks.ts"
import { fetchPublicFile, HOLD_MS, putReservedFile } from "./uploads.ts"
import { appOrigin } from "@openbelt/model/hosts"
import {
  type AppConfig,
  type Doc,
  type Json,
  Missing,
  Refused,
  type RunAuthority,
} from "@openbelt/model"
import type { Tree } from "./trees.ts"
import type { AppBase } from "./context.ts"
import { docKey, inMs, type Seat, type Unseen, workspaceStub } from "./shared.ts"
import { findInternalAppCapabilityByOp } from "./app-messaging.ts"

export type AttemptRun = {
  readonly attemptId: string
  readonly fn: string
  readonly input: Json
  readonly kind: "function" | "query"
  readonly caller: Caller | null
  readonly via: string
  readonly authority: RunAuthority
  readonly trace: string
  readonly config: AppConfig
  readonly values: ReadonlyMap<string, string>
  readonly problems: ReadonlyMap<string, string>
  readonly unsigned: ReadonlyMap<string, string>
  readonly nonce: string
  readonly depth: number
  readonly tree: Tree
  readonly chain: ReadonlyArray<string>
  readonly sendsForReal: boolean
  readonly readonly: boolean
  readonly aiDbOnly?: boolean | undefined
  readonly unseen: Unseen
  readonly turn: boolean
  readonly seat: Seat | undefined
  readonly committed: () => void
  readonly laterBooking?: string | undefined
  readonly forceRefreshKey?: string | undefined
}

export type PendingWrite = {
  readonly collection: string
  readonly id: string
  readonly doc: Doc | null
  readonly born: boolean
}

export const unseenBy = (unseen: Unseen, op: Op) => {
  const { by, docs, collections } = unseen

  const what =
    op.op === "collections"
      ? docs.size > 0
        ? "db.collections()"
        : undefined
      : op.op === "list"
        ? collections.has(op.collection)
          ? `listing ${op.collection}`
          : undefined
        : op.op === "get" || op.op === "set" || op.op === "update" || op.op === "delete"
          ? docs.has(docKey(op.collection, op.id))
            ? `${op.op} ${op.collection}/${op.id}`
            : undefined
          : undefined

  return what === undefined
    ? undefined
    : `${what}: ${by}, which ctx.call'd this run, wrote there and hasn't committed it, and a ctx.call doesn't see its caller's uncommitted writes. In ${by}, make that write after the ctx.call returns, or pass what this function needs as its input`
}

export const overspent = (tree: Tree, op: Op) => {
  const limits = FUNCTION_LIMITS.tree
  const within = `${tree.root} and every run it ctx.call'd or its writes triggered, together`
  const most = `the most one call tree may${tree.reruns === 0 ? "" : ` (counting ${tree.reruns} ${tree.reruns === 1 ? "attempt" : "attempts"} run again because what they read changed)`}`

  const internalBudget =
    op.op === "internalCapability" ? findInternalAppCapabilityByOp(op.opName)?.budget : undefined

  if (op.op === "call") {
    if (tree.runs >= limits.runs)
      return `ctx.call("${op.fn}"): ${within}, made ${limits.runs} runs, ${most}. Call once with a list instead of once per item, or spread the work over runs of their own with ctx.later`

    tree.runs += 1
  } else if (
    op.op === "fetch" ||
    op.op === "fileFromUrl" ||
    op.op === "pluginCapability" ||
    internalBudget === "requests"
  ) {
    if (tree.requests >= limits.requests)
      return `${within}, made ${limits.requests} fetches and connection calls, ${most}: make fewer, or spread them over runs of their own with ctx.later`

    tree.requests += 1
  } else if (
    op.op !== "hmac" &&
    op.op !== "cachePut" &&
    op.op !== "cacheAbort" &&
    internalBudget !== "none"
  ) {
    if (tree.calls >= limits.calls)
      return `${within}, made ${limits.calls} db calls, ${most}: make fewer (list takes a limit up to 1000), or spread them over runs of their own with ctx.later`

    tree.calls += 1
  }

  return undefined
}

export const createAttemptHostOps = (
  base: AppBase,
  bookSweep: () => Effect.Effect<void, never, Runtime.HoldingTurn>,
) => {
  const { state, sql, config, name, workspaceOf, log } = base
  const { secretsKey, reach, uploads } = config

  return (ctx: {
    readonly env: string | undefined
    readonly run: AttemptRun
    readonly effects: Array<string>
  }) => {
    const { env, run, effects } = ctx

    /** ctx.files.read(id): the file's record and bytes; ctx.files.url(id): a url anyone who has it reads the file at, until it expires. */
    const fileOp = Effect.fnUntraced(function* (op: Extract<Op, { op: "fileRead" | "fileUrl" }>) {
      const what = op.op === "fileRead" ? "ctx.files.read" : "ctx.files.url"
      const { workspace, origin } = workspaceOf()

      const [file] = yield* (yield* sql.exec<{
        id: string
        name: string | null
        type: string
        size: number
      }>(
        "SELECT id, name, type, size FROM files WHERE id = ? AND env = ?",
        op.id,
        env ?? "",
      )).toArray()

      if (workspace === undefined || file === undefined)
        return yield* new Missing({
          message: `${what}("${op.id.slice(0, 80)}"): there's no file with that id in ${name()} (files.put on its pages gives { id, url }; only this app's own files are read)`,
        })

      const key = `${workspace}/${state.id.toString()}/${file.id}`

      if (op.op === "fileUrl") {
        if (!URL.canParse(origin))
          return yield* new Refused({
            message: `${what}: ${name()} doesn't know its address yet: deploy it again (deploy_app), then call this again`,
          })

        const ms = op.expiresIn === undefined ? FILE_URL_MS.default : inMs(op.expiresIn)

        if (ms === undefined || ms <= 0 || ms > FILE_URL_MS.most)
          return yield* new Refused({
            message: `${what}'s expiresIn is ms, or a string like "10m", "2h", "7d", up to 7 days; "${String(op.expiresIn).slice(0, 40)}" isn't one`,
          })

        const expires = Math.floor((Date.now() + ms) / 1000)

        yield* log(
          "info",
          run.trace,
          `function ${run.fn}: files.url ${file.id} until ${new Date(expires * 1000).toISOString()}`,
        )

        return {
          url: `${appOrigin(origin, name())}/_files/${file.id}?${fileUrlQuery(secretsKey, key, expires)}`,
          expires: new Date(expires * 1000).toISOString(),
        }
      }

      if (file.size > FILE_READ_BYTES)
        return yield* new Refused({
          message: `${what}: ${file.id} is ${sizeOf(file.size)}, and a function reads at most ${sizeOf(FILE_READ_BYTES)}: hand the service a link instead (ctx.files.url(id))`,
        })

      // The store is outside the object (its blobs aren't in the object's file): read as an away block, so the journal keeps
      // what it answered and a replay is answered the same bytes (at most FILE_READ_BYTES).
      const bytes = yield* Runtime.away(
        Effect.tryPromise(() => new Response(Runtime.fileStore.read(key)).bytes()),
      ).pipe(
        Effect.tapError(() => Effect.sync(() => Runtime.recordFileStoreError("read"))),
        Effect.mapError(
          (error) =>
            new Refused({
              message: `${what}: the file store failed reading ${file.id}: ${error.message}`,
            }),
        ),
      )

      Runtime.recordFileDownload(bytes.byteLength)

      yield* log(
        "info",
        run.trace,
        `function ${run.fn}: files.read ${file.id}${file.name === null ? "" : ` "${file.name}"`} (${file.type}, ${sizeOf(bytes.byteLength)})`,
      )

      return {
        id: file.id,
        name: file.name,
        type: file.type,
        size: bytes.byteLength,
        bytes: bytes.toBase64(),
      }
    })

    /** ctx.files.fromUrl(url, { name?, type? }): streams a public https URL into this app's files without crossing QuickJS memory. */
    const fileFromUrlOp = Effect.fnUntraced(function* (op: Extract<Op, { op: "fileFromUrl" }>) {
      if (!uploads)
        return yield* new Refused({
          message:
            "ctx.files.fromUrl: this OpenBelt doesn't take uploads (OPENBELT_UPLOADS is off)",
        })

      const { workspace } = workspaceOf()

      if (workspace === undefined)
        return yield* new Refused({
          message: `ctx.files.fromUrl: ${name()} has no workspace configured yet; deploy it again`,
        })

      if (env !== undefined && !run.sendsForReal) {
        return {
          previewed: true,
          url: op.url,
          name: op.name ?? null,
          message: `not fetched: preview environment "${env}" blocks external writes until preview_side_effects enables them`,
        }
      }

      effects.push("ctx.files.fromUrl")

      const fetched = yield* Runtime.away(fetchPublicFile(op.url, reach))
      const fileEnv = env ?? ""
      const fileId = crypto.randomUUID()

      const rawName =
        op.name ?? fileNameOf(new URL(fetched.at).pathname.split("/").pop() ?? "") ?? ""

      const named = rawName === "" ? null : rawName.slice(0, 255)
      const type = uploadTypeOf(op.type ?? fetched.contentType, named)

      const author =
        run.caller?.testFor ??
        run.caller?.email ??
        (run.authority.kind === "person" ? run.authority.email : `app:${name()}`)

      // Not renewed: a fetch slower than HOLD_MS just stops holding room, and still settles below.
      const room = yield* workspaceStub(workspace).filesReserve(
        state.id.toString(),
        fileId,
        fetched.length,
        Runtime.fileLimits.workspace,
        HOLD_MS,
      )

      if (!room.ok) {
        yield* Runtime.away(Effect.promise(() => fetched.body?.cancel() ?? Promise.resolve()))

        return yield* new Refused({
          code: "storage_full",
          message:
            room.message ??
            `ctx.files.fromUrl: the workspace has used ${sizeOf(room.used)} of its ${sizeOf(Runtime.fileLimits.workspace)} for files, and this one is ${sizeOf(fetched.length)}`,
        })
      }

      const key = `${workspace}/${state.id.toString()}/${fileId}`
      const stored = yield* Runtime.away(putReservedFile(key, fetched.body, type, fetched.length))

      if (!stored.ok) {
        yield* workspaceStub(workspace).filesUnhold(fileId)

        return yield* new Refused({
          message: `ctx.files.fromUrl: ${stored.error}`,
        })
      }

      yield* sql.exec(
        "INSERT INTO files (id, env, name, type, size, sha256, author, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        fileId,
        fileEnv,
        named,
        type,
        stored.size,
        stored.sha256,
        author,
        new Date().toISOString(),
      )
      yield* workspaceStub(workspace).filesSettle(fileId, stored.size)
      yield* bookSweep()

      const path = `/a/${name()}${fileEnv === "" ? "" : `/_preview/${encodeURIComponent(fileEnv)}`}/_files/${fileId}`

      yield* log(
        "info",
        run.trace,
        `function ${run.fn}: files.fromUrl ${fileId}${named === null ? "" : ` "${named}"`} (${type}, ${sizeOf(stored.size)}) in ${stored.ms}ms on ${Runtime.fileStore.kind}`,
      )

      return {
        id: fileId,
        url: path,
        name: named,
        type,
        size: stored.size,
        sha256: stored.sha256,
      }
    })

    /** ctx.webhooks.url(fn, { key?, expiresIn? }): mints a signed, time-limited callback URL for one of this app's declared webhooks. */
    const webhookUrlOp = Effect.fnUntraced(function* (op: Extract<Op, { op: "webhookUrl" }>) {
      const { workspace, origin } = workspaceOf()
      const hooks = run.config.webhooks ?? {}

      if (!Object.hasOwn(hooks, op.fn)) {
        const listed = Object.keys(hooks)

        return yield* new Refused({
          message: `ctx.webhooks.url("${op.fn.slice(0, 40)}"): "${name()}" has no webhook "${op.fn}" in openbelt.json "webhooks" (configured: ${listed.length === 0 ? "none" : listed.join(", ")})`,
        })
      }

      if (workspace === undefined || !URL.canParse(origin))
        return yield* new Refused({
          message: `ctx.webhooks.url: ${name()} doesn't know its address yet: deploy it again (deploy_app), then call this again`,
        })

      if (op.key !== undefined && (op.key.length === 0 || op.key.length > 200))
        return yield* new Refused({
          message: "ctx.webhooks.url's key must be 1-200 characters",
        })

      const ms = op.expiresIn === undefined ? CALLBACK_URL_MS.default : inMs(op.expiresIn)

      if (ms === undefined || ms <= 0 || ms > CALLBACK_URL_MS.most)
        return yield* new Refused({
          message: `ctx.webhooks.url's expiresIn is ms, or a string like "10m", "2h", "7d", up to 7 days; "${String(op.expiresIn).slice(0, 40)}" isn't one`,
        })

      const expires = Math.floor((Date.now() + ms) / 1000)
      const scope = `${workspace}/${state.id.toString()}/${env ?? ""}/${op.fn}`
      const query = callbackUrlQuery(secretsKey, scope, expires, op.key)
      const prefix = env === undefined ? "" : `/_preview/${encodeURIComponent(env)}`
      const url = `${appOrigin(origin, name())}${prefix}/_hook/${encodeURIComponent(op.fn)}?${query}`

      yield* log(
        "info",
        run.trace,
        `function ${run.fn}: webhooks.url ${op.fn}${op.key === undefined ? "" : ` key=${op.key}`} until ${new Date(expires * 1000).toISOString()}`,
      )

      return {
        url,
        expires: new Date(expires * 1000).toISOString(),
        key: op.key ?? null,
      }
    })

    return { fileOp, fileFromUrlOp, webhookUrlOp }
  }
}
