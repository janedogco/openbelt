import { createInterface } from "node:readline"
import type { Readable, Writable } from "node:stream"
import * as Runtime from "@openbelt/runtime"
import { Schema } from "effect"

export type InputFile = { key: string; size: number }

const request = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      slot: Schema.Int,
      start: Schema.Int,
      length: Schema.Int,
    }),
  ),
)

export function ranges(requests: Readable, output: Writable, stop: (reason: string) => void) {
  let files: readonly InputFile[] = []
  let busy = false
  let bytes = 0
  let count = 0

  const read = async (line: string) => {
    const { slot, start, length } = request(line)
    const file = files[slot]

    if (
      !file ||
      busy ||
      start < 0 ||
      length <= 0 ||
      length > 1048576 ||
      start + length > file.size ||
      ++count > 512 ||
      (bytes += length) > 128 * 1048576
    )
      throw new Error("Read outside WASM input limits")
    busy = true

    // Response.bytes() in Bun can return the whole backing file for a sliced stream.
    const data = Buffer.alloc(length)
    let offset = 0

    for await (const chunk of Runtime.fileStore.read(file.key, start, start + length - 1)) {
      data.set(chunk, offset)
      offset += chunk.length
    }

    if (offset !== length) throw new Error("Short read")
    busy = false
    output.write(data)
  }

  createInterface({ input: requests }).on("line", (line) => {
    if (!files.length) return
    void read(line).catch(() => stop("Cannot read WASM input file or range limit reached"))
  })
  output.on("error", () => stop("WASM file channel closed"))

  return (inputs: readonly InputFile[]) => {
    files = inputs
    bytes = 0
    count = 0
  }
}
