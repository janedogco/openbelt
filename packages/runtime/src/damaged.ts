// A damaged object SQLite file refused (localdb-worker.ts): the error and finding it through wrapped causes.

/** An object's SQLite file found damaged (localdb-worker.ts): refused, not served, until restored. */
export class DamagedFile extends Error {
  override readonly name = "DamagedFile"
}

/** The DamagedFile behind an error, through the errors that wrapped it on its way (an RPC call's, an event's). */
export const damagedIn = (error: unknown): DamagedFile | undefined => {
  for (let at = error, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth++)
    if (at instanceof DamagedFile) return at

  return undefined
}
