import type { ReadableStreamDefaultReader } from "node:stream/web"
import { createHash } from "node:crypto"
import type { PluginFileStore, PluginFileStoreFailure } from "@openbelt/plugin"
import type * as Effect from "effect/Effect"
import { type AssetDO, registerAssetRemoval } from "../../../../lib/asset-owners.ts"

const asset = (key: string) => {
  const [, workspace, app, hash] =
    /^blobs\/([^/]+)\/(?!_staged\/)([^/]+)\/([a-f0-9]{64})$/.exec(key) ?? []

  return workspace && app && hash ? { workspace, app, hash } : undefined
}

export const sharedAssets = (
  {
    store: raw,
    probe,
    failure,
  }: {
    store: PluginFileStore
    failure: (error: Error) => PluginFileStoreFailure
    probe: (key: string) => Promise<number | null>
  },
  owners: Effect.Success<typeof AssetDO>,
  run: <A>(effect: Effect.Effect<A>) => Promise<A>,
): PluginFileStore => {
  registerAssetRemoval(raw.remove)

  const resolve = async (key: string) => {
    const id = asset(key)

    if (!id) return key
    const path = await run(owners.getByName(id.workspace).locate(id.app, id.hash))

    if (!path) throw new Error("asset no longer belongs to this app")

    return path
  }

  const prepare = async (
    id: NonNullable<ReturnType<typeof asset>>,
    key: string,
    expected?: number,
  ) => {
    const registry = owners.getByName(id.workspace)
    const { app, hash } = id
    const candidate = await run(registry.candidate(app, hash))
    let current = candidate.path
    let size: number | null = null

    // Direct uploads can predate the registry. Adopt their original key in place.
    if (candidate.legacy && expected !== undefined) {
      size = await probe(key)

      if (size !== null) current = key
    }

    if (current) {
      size ??= await probe(current)

      if (size === null || (expected !== undefined && size !== expected))
        return { broken: current, reused: false }

      if (expected !== undefined && (await run(registry.reuse(app, hash, current))))
        return { broken: null, reused: true }
    }

    return { broken: null, reused: false }
  }

  return {
    ...raw,
    open: async (key) => raw.open(await resolve(key)),
    head: async (key) => raw.head(await resolve(key)),
    read: (key, start, end) => {
      if (!asset(key)) return raw.read(key, start, end)
      let reader: ReadableStreamDefaultReader<Uint8Array>

      return new ReadableStream<Uint8Array>({
        async start() {
          reader = raw.read(await resolve(key), start, end).getReader()
        },
        async pull(controller) {
          const next = await reader.read()

          if (next.done) controller.close()
          else controller.enqueue(next.value)
        },
        async cancel(reason) {
          await reader?.cancel(reason)
        },
      })
    },
    put: async (key, body, type, expected, max) => {
      const id = asset(key)

      if (!id) return raw.put(key, body, type, expected, max)

      try {
        const registry = owners.getByName(id.workspace)
        // App deploys and the binary upload route already verified the bytes before naming this key.
        const { broken, reused } = await prepare(id, key, expected)

        if (reused) {
          const digest = createHash("sha256")
          let size = 0

          for await (const part of body) {
            size += part.byteLength

            if (size > expected || size > max)
              return { failed: "too_large", error: "asset too large" }
            digest.update(part)
          }

          if (size !== expected || digest.digest("hex") !== id.hash)
            return { failed: "cut_off", error: "unexpected asset bytes" }

          return { size, sha256: id.hash }
        }

        const path = await run(registry.begin(id.hash))
        const result = await raw.put(path, body, type, expected, max)

        if ("error" in result) return result

        if (
          result.sha256 !== id.hash ||
          !(await run(registry.finish(id.app, id.hash, path, broken)))
        )
          return { failed: "store_error", error: "asset upload expired or hash mismatch" }

        return result
      } catch (error) {
        return failure(error instanceof Error ? error : new Error(String(error)))
      }
    },
    copy: async (from, to) => {
      if (!raw.copy) throw new Error("S3 copy unavailable")
      const source = await resolve(from)
      const id = asset(to)

      if (!id) return raw.copy(source, to)
      // A staging key or another workspace must supply its own bytes even on a digest hit.
      const registry = owners.getByName(id.workspace)
      const temp = from.startsWith(`blobs/${id.workspace}/_staged/${id.hash}.`)
      const size = temp ? (await raw.head(source))?.size : undefined
      const { broken, reused } = await prepare(id, to, size)

      if (reused) return
      const path = await run(registry.begin(id.hash))
      await raw.copy(source, path)

      if (!(await run(registry.finish(id.app, id.hash, path, broken))))
        throw new Error("asset copy expired")
    },
    remove: async (key) => {
      const id = asset(key)

      if (!id) return raw.remove(key)
      await run(owners.getByName(id.workspace).release(id.app, [id.hash], false))
    },
  }
}
