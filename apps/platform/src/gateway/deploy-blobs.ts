import { createHash } from "node:crypto"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isSlug, notInApps, type Workspace } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { externalBlobKey, SHA256_HEX, sizeOf, stagedBlobKey } from "../lib/files.ts"
import { bearer, json } from "../lib/http.ts"
import { tokenRefusal } from "../people/index.ts"
import { type GatewayContext, noToken } from "./context.ts"

const HaveBody = Schema.fromJsonString(
  Schema.Struct({
    hashes: Schema.Array(Schema.String.check(Schema.isPattern(SHA256_HEX))).check(
      Schema.isMaxLength(10_000),
    ),
  }),
)

const MAX_HAVE_BYTES = 1024 * 1024

export const openGatewayDeployBlobs = (ctx: GatewayContext) => {
  const { apps, workspaces } = ctx

  const authenticate = Effect.fnUntraced(function* (
    workspace: Workspace,
    origin: string,
    appName: string,
    route: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const token = bearer(request.headers["authorization"])

    if (token === undefined)
      return { ok: false as const, response: noToken(workspace.name, origin, route, trace) }

    const check = yield* workspaces.getByName(workspace.id).checkToken(token)

    if (check.kind !== "valid") {
      return {
        ok: false as const,
        response: json(
          {
            error: tokenRefusal(workspace.name, check, token) ?? "unauthorized",
            code: "unauthorized",
            trace,
          },
          401,
        ),
      }
    }

    if (!check.scopes.includes("mcp")) {
      return {
        ok: false as const,
        response: json(
          {
            error: 'deploy blob upload requires a token granted the "mcp" scope.',
            code: "denied",
            trace,
          },
          403,
        ),
      }
    }

    if (check.level === "look") {
      return {
        ok: false as const,
        response: json(
          {
            error: "this token is read-only and cannot upload deploy blobs",
            code: "denied",
            trace,
          },
          403,
        ),
      }
    }

    if (Array.isArray(check.apps) && !check.apps.includes(appName)) {
      return {
        ok: false as const,
        response: json({ error: notInApps(check.apps, appName), code: "denied", trace }, 403),
      }
    }

    const standing = yield* workspaces
      .getByName(workspace.id)
      .appStanding(appName, check.person.id, check.apps)

    if (standing !== null && (!standing.reached || standing.standing === "none")) {
      return {
        ok: false as const,
        response: json(
          { error: `you don't have access to deploy "${appName}"`, code: "denied", trace },
          403,
        ),
      }
    }

    return {
      ok: true as const,
      person: check.person,
      record: standing?.record ?? null,
    }
  })

  const routeDeployBlobs = Effect.fn("gateway.deployBlobs")(function* (
    workspace: Workspace,
    origin: string,
    path: string,
    trace: string,
  ) {
    const haveMatch = /^\/_deploy\/([^/]+)\/have$/.exec(path)

    if (haveMatch !== null) {
      const request = yield* HttpServerRequest
      const appName = haveMatch[1] ?? ""

      if (!isSlug(appName))
        return json({ error: `invalid app name "${appName}"`, code: "invalid", trace }, 400)

      if (request.method !== "POST")
        return json(
          { error: "POST /_deploy/<app>/have with { hashes }", code: "method", trace },
          405,
        )

      const auth = yield* authenticate(workspace, origin, appName, path, trace)

      if (!auth.ok) return auth.response

      const text = yield* request.text.pipe(Effect.orElseSucceed(() => ""))

      if (text.length > MAX_HAVE_BYTES)
        return json(
          { error: "request body too large for /_deploy/<app>/have", code: "invalid", trace },
          413,
        )

      const parsed = Schema.decodeUnknownOption(HaveBody)(text)

      if (Option.isNone(parsed))
        return json(
          { error: 'send JSON {"hashes": ["<64-char sha256 hex>", ...]}', code: "invalid", trace },
          400,
        )

      const unique = [...new Set(parsed.value.hashes)]

      if (auth.record === null) {
        return json({
          app: appName,
          appId: null,
          missing: unique,
          spillBytes: Runtime.blobLimits.spillBytes,
          maxFileBytes: Runtime.blobLimits.maxFile,
          trace,
        })
      }

      const target = apps.getByName(auth.record.id)

      const [missing, limitState] = yield* Effect.all([
        target.haveHashes(unique),
        target.getLimits(),
      ])

      return json({
        app: appName,
        appId: auth.record.id,
        missing,
        spillBytes: Runtime.blobLimits.spillBytes,
        maxFileBytes: limitState.limits.maxFile.bytes,
        trace,
      })
    }

    const putMatch = /^\/_deploy\/([^/]+)\/blobs\/([0-9a-f]{64})$/.exec(path)

    if (putMatch !== null) {
      const request = yield* HttpServerRequest
      const appName = putMatch[1] ?? ""
      const hash = putMatch[2] ?? ""

      if (!isSlug(appName))
        return json({ error: `invalid app name "${appName}"`, code: "invalid", trace }, 400)

      if (request.method !== "PUT")
        return json(
          { error: "PUT /_deploy/<app>/blobs/<sha256> with raw bytes", code: "method", trace },
          405,
        )

      const auth = yield* authenticate(workspace, origin, appName, path, trace)

      if (!auth.ok) return auth.response

      const length = Number(request.headers["content-length"] ?? Number.NaN)

      if (!Number.isInteger(length) || length < 0)
        return json(
          {
            error: "deploy blob PUT requires a non-negative integer Content-Length",
            code: "invalid",
            trace,
          },
          411,
        )

      const maxFileBytes =
        auth.record === null
          ? Runtime.blobLimits.maxFile
          : (yield* apps.getByName(auth.record.id).getLimits()).limits.maxFile.bytes

      if (length > maxFileBytes)
        return json(
          {
            error: `blob is ${sizeOf(length)}; deployed files for "${appName}" are limited to ${sizeOf(maxFileBytes)}`,
            code: "file_too_large",
            trace,
          },
          413,
        )

      const free = yield* Effect.promise(Runtime.diskFree)

      if (free !== undefined && free - length < Runtime.fileLimits.floor)
        return json(
          {
            error: `the server's disk has ${sizeOf(free)} free, below its floor (${sizeOf(Runtime.fileLimits.floor)})`,
            code: "disk_low",
            trace,
          },
          507,
        )

      const key =
        auth.record === null
          ? stagedBlobKey(workspace.id, hash)
          : externalBlobKey(workspace.id, auth.record.id, hash)

      const type = request.headers["content-type"] ?? "application/octet-stream"
      const sent = request.source instanceof Request ? request.source.body : null

      // Small/medium blobs read once so we verify SHA-256 before writing (never overwriting a valid key on mismatch)
      // and write through to the local NVMe cache cleanly; very large blobs stream to a temp staging key first.
      const WRITE_THROUGH_MAX = 16 * 1024 * 1024
      let putResult: Awaited<ReturnType<typeof Runtime.fileStore.put>>

      if (length <= WRITE_THROUGH_MAX) {
        const raw =
          sent === null
            ? new Uint8Array(0)
            : new Uint8Array(yield* Effect.promise(() => new Response(sent).arrayBuffer()))

        if (raw.byteLength !== length) {
          return json(
            {
              error: `${raw.byteLength} of ${length} bytes arrived, so nothing was kept: send it again`,
              code: "invalid",
              trace,
            },
            400,
          )
        }

        const actualHash = createHash("sha256").update(raw).digest("hex")

        if (actualHash !== hash) {
          return json(
            {
              error: `sha256 mismatch: URL named ${hash}, but uploaded bytes hashed to ${actualHash}`,
              code: "invalid",
              trace,
            },
            400,
          )
        }

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            if (raw.byteLength > 0) controller.enqueue(raw)
            controller.close()
          },
        })

        putResult = yield* Effect.promise(() =>
          Runtime.fileStore.put(key, stream, type, length, maxFileBytes),
        )

        if (!("error" in putResult)) {
          yield* Effect.promise(() => Runtime.blobCacheWrite(hash, raw))
        }
      } else {
        const tempKey = stagedBlobKey(workspace.id, `${hash}.${crypto.randomUUID()}`)

        putResult = yield* Effect.promise(() =>
          Runtime.fileStore.put(tempKey, sent ?? new Blob([]).stream(), type, length, maxFileBytes),
        )

        if (!("error" in putResult)) {
          if (putResult.sha256 !== hash) {
            yield* Effect.promise(() => Runtime.fileStore.remove(tempKey).catch(() => {}))

            return json(
              {
                error: `sha256 mismatch: URL named ${hash}, but uploaded bytes hashed to ${putResult.sha256}`,
                code: "invalid",
                trace,
              },
              400,
            )
          }

          const promoted = yield* Effect.tryPromise({
            try: async () => {
              await Runtime.copyFileInStore(tempKey, key)
              await Runtime.fileStore.remove(tempKey).catch(() => {})
            },
            catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
          }).pipe(
            Effect.match({
              onSuccess: () => undefined,
              onFailure: (message) => message,
            }),
          )

          if (promoted !== undefined) {
            Runtime.recordFileStoreError("put")
            yield* Effect.promise(() => Runtime.fileStore.remove(tempKey).catch(() => {}))

            return json({ error: promoted, code: "storage", trace }, 502)
          }
        }
      }

      if ("error" in putResult) {
        if (putResult.failed === "store_error") Runtime.recordFileStoreError("put")

        const status = Match.value(putResult.failed).pipe(
          Match.when("store_error", () => 502),
          Match.when("too_large", () => 413),
          Match.orElse(() => 400),
        )

        return json(
          {
            error: putResult.error,
            code: putResult.failed === "store_error" ? "storage" : "invalid",
            trace,
          },
          status,
        )
      }

      if (auth.record !== null) {
        yield* apps.getByName(auth.record.id).stageExternalBlob(hash, putResult.size)
      }

      return json({
        ok: true,
        hash,
        size: putResult.size,
        staged: auth.record === null,
        trace,
      })
    }

    return undefined
  })

  return { routeDeployBlobs }
}
