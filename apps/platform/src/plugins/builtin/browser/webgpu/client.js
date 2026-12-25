import { db } from "../../../../../../../packages/client/src/sdk/db.js"

/** Get a device when the browser has an adapter, otherwise return null. */
async function device() {
  const adapter = await navigator.gpu?.requestAdapter()

  return adapter ? adapter.requestDevice() : null
}

/**
 * Run only the app's named handler. The caller owns the device.
 * @param {string} name
 * @param {(input:unknown)=>Promise<unknown>} compute
 * @param {string} [fn]
 */
async function run(name, compute, fn = "gpu") {
  const job = await db.fn(fn, { op: "read" })

  if (job?.error) throw new Error(job.error)

  if (!job || job.name !== name) return false
  const result = await compute(job.input)
  const receipt = await db.fn(fn, { op: "report", id: job.id, result })

  if (receipt?.error) throw new Error(receipt.error)

  return receipt?.id === job.id
}

export const gpu = { device, run }
