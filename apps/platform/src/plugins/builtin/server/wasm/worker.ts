import { ConsoleStdout, File, OpenFile, PreopenDirectory, WASI } from "@bjorn3/browser_wasi_shim"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { Predicate, Schema } from "effect"
import { Command, Request } from "./schema.ts"
import { serve } from "./serve.ts"

const job = Schema.decodeUnknownSync(Schema.Struct({ command: Command, request: Request }))

let cached: { digest: string; module: WebAssembly.Module } | undefined

// Require one bounded wasm32 memory. Imported memories have no host binding.
function checkMemory(bytes: Uint8Array) {
  let i = 8

  function u32() {
    let n = 0

    for (let shift = 0; shift <= 28; shift += 7) {
      const b = bytes[i++]

      if (b === undefined) break
      n += (b & 127) * 2 ** shift

      if (b < 128) return n
    }

    throw new Error("Invalid WASM section")
  }

  while (i < bytes.length) {
    const section = bytes[i++]
    const length = u32()

    if (section === 5) {
      if (u32() === 1 && u32() === 1) {
        u32()

        if (u32() <= 4096) return
      }

      break
    }

    i += length
  }

  throw new Error("Link the module with --max-memory=268435456 or smaller")
}

serve(async (raw) => {
  const { command, request } = job(raw)

  if (cached?.digest !== command.sha256) {
    const bytes = readFileSync(command.path)

    if (createHash("sha256").update(bytes).digest("hex") !== command.sha256)
      throw new Error("WASM digest mismatch")
    checkMemory(bytes)
    cached = { digest: command.sha256, module: await WebAssembly.compile(bytes) }
  }

  const input =
    request.binary && Predicate.isString(request.input)
      ? Buffer.from(request.input, "base64")
      : Buffer.from(JSON.stringify(request.input))

  const file = new File(input, { readonly: true })
  const chunks: Buffer[] = []
  let size = 0

  const stdout = new ConsoleStdout((bytes) => {
    size += bytes.length

    if (size > 240000) throw new Error("WASM output too large")
    chunks.push(Buffer.from(bytes))
  })

  const args = command.args ?? []

  const wasi = new WASI(
    ["module", ...args],
    [],
    [
      new OpenFile(file),
      stdout,
      new ConsoleStdout(() => {}),
      ...(args.includes("input.json")
        ? [new PreopenDirectory(".", new Map([["input.json", file]]))]
        : []),
    ],
    { debug: false },
  )

  const instance = await WebAssembly.instantiate(cached.module, {
    wasi_snapshot_preview1: wasi.wasiImport,
  })

  const { memory, _start } = instance.exports

  if (!(memory instanceof WebAssembly.Memory) || !Predicate.isFunction(_start))
    throw new Error("Expected a WASI preview 1 command")

  if (wasi.start({ exports: { memory, _start: () => _start() } }) !== 0)
    throw new Error("WASI command failed")
  const output = Buffer.concat(chunks)

  if (request.format === "base64") return output.toString("base64")

  if (request.format === "text") return output.toString()

  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(output.toString())
})
