/// <reference types="emscripten" />
import * as duck from "@duckdb/duckdb-wasm/blocking"
import { readSync, writeSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { Predicate, Schema } from "effect"
import { serve } from "../wasm/serve.ts"
import { Job } from "./schema.ts"

type Source = { slot: number; size: number }

const inputs = new Map<string, Source>()

let bytes = 0

let requests = 0

function source(m: duck.DuckDBModule, id: number) {
  const key = duck.NODE_RUNTIME.resolveFileInfo(m, id)?.dataUrl

  return key ? inputs.get(key) : undefined
}

function denied(): never {
  throw new Error("DuckDB input files are read-only")
}

// DuckDB calls these hooks synchronously. Only the parent can resolve a slot to
// a storage key. Neither SQL nor the worker receives a URL or a host file path.
const runtime: duck.DuckDBRuntime = {
  _udfFunctions: new Map(),
  getDefaultDataProtocol: (m) => duck.NODE_RUNTIME.getDefaultDataProtocol(m),
  testPlatformFeature: (m, f) => duck.NODE_RUNTIME.testPlatformFeature(m, f),
  progressUpdate() {},
  checkFile() {
    return false
  },
  checkDirectory() {
    return false
  },
  glob() {},
  listDirectoryEntries() {
    return false
  },
  syncFile() {},
  dropFile() {},
  writeFile: denied,
  truncateFile: denied,
  moveFile: denied,
  removeFile: denied,
  createDirectory: denied,
  removeDirectory: denied,
  callScalarUDF: denied,
  openFile(m, id) {
    const file = source(m, id)

    if (!file) return 0
    const ptr = m["_malloc"](16)
    m.HEAPF64[ptr >> 3] = file.size
    m.HEAPF64[(ptr >> 3) + 1] = 0

    return ptr
  },
  closeFile(_m, id) {
    duck.NODE_RUNTIME["_fileInfoCache"].delete(id)
  },
  getLastFileModificationTime() {
    return 0
  },
  readFile(m, id, ptr, len, offset) {
    const file = source(m, id)

    if (!file || !Number.isSafeInteger(offset) || offset < 0) throw new Error("Unknown file")
    let n = 0

    while (n < len && offset + n < file.size) {
      const start = offset + n
      const length = Math.min(1048576, len - n, file.size - start)
      writeSync(1, JSON.stringify({ slot: file.slot, start, length }) + "\n")
      requests++
      let received = 0

      while (received < length) {
        const count = readSync(0, m.HEAPU8, ptr + n + received, length - received, null)

        if (!count) throw new Error("Incomplete file")
        received += count
      }

      bytes += length
      n += length
    }

    return n
  },
}

const mainModule = join(
  import.meta.dir,
  "../../../../../node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm",
)

const bundle = { mainModule, mainWorker: "" }

const db = await duck.createDuckDB({ mvp: bundle, eh: bundle }, new duck.VoidLogger(), runtime)

await db.instantiate()

function decimal(raw: string, scale: number) {
  if (scale === 0) return BigInt(raw)
  const digits = raw.replace(/^-/, "").padStart(scale + 1, "0")

  return (raw.startsWith("-") ? "-" : "") + digits.slice(0, -scale) + "." + digits.slice(-scale)
}

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

const readers = { parquet: "read_parquet", csv: "read_csv_auto", json: "read_json_auto" }

serve(async (raw) => {
  const { sql, params = [], files } = Schema.decodeUnknownSync(Job)(raw)
  const started = performance.now()
  db.open({})
  const con = db.connect()
  bytes = 0
  requests = 0
  let statement

  try {
    for (const [slot, file] of files.entries()) {
      const path = randomUUID() + "." + file.format
      inputs.set(path, { slot, size: file.size })
      db.registerFileURL(path, path, duck.DuckDBDataProtocol.NODE_FS, true)
    }

    if (files.some((f) => f.format === "parquet")) con.query("LOAD parquet")

    if (files.some((f) => f.format === "json")) con.query("LOAD json")
    const paths = Array.from(inputs.keys())

    if (paths.length) con.query("SET allowed_paths=['" + paths.join("','") + "']")
    con.query(`SET threads=1;
 SET memory_limit='192MB';
 SET temp_directory='';
 SET autoinstall_known_extensions=false;
 SET autoload_known_extensions=false;
 SET enable_external_access=false;
 SET lock_configuration=true`)

    for (const [slot, file] of files.entries()) {
      con.query(
        `CREATE VIEW "${file.name}" AS SELECT * FROM ${readers[file.format]}('${paths[slot]}')`,
      )
    }

    if (params.length) statement = con.prepare(sql)
    const stream = statement ? statement.send(...params) : await con.send(sql, true)
    const rows: Schema.Json[] = []
    let resultBytes = 0

    for (const batch of stream) {
      if (rows.length + batch.numRows > 2000)
        throw new Error("Reduce the query result to 2000 rows or fewer")

      const decimals = batch.schema.fields.flatMap((f) =>
        "scale" in f.type ? [{ name: f.name, scale: f.type.scale }] : [],
      )

      for (const row of batch) {
        const record = row.toJSON()

        for (const { name, scale } of decimals) {
          if (record[name] != null) record[name] = decimal(String(record[name]), scale)
        }

        const encoded = JSON.stringify(record, (_, value) =>
          Predicate.isBigInt(value)
            ? Number.isSafeInteger(Number(value))
              ? Number(value)
              : String(value)
            : value,
        )

        resultBytes += Buffer.byteLength(encoded)

        if (resultBytes > 240000)
          throw new Error("Reduce the query result to 240000 bytes or fewer")
        rows.push(decode(encoded))
      }
    }

    return {
      rows,
      engine: db.getVersion(),
      queryMs: Math.round(performance.now() - started),
      bytes,
      requests,
    }
  } finally {
    statement?.close()
    con.close()

    for (const path of inputs.keys()) db.dropFile(path)
    inputs.clear()
  }
})
