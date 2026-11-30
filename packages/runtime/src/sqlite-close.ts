// Shared SQLite close/rollback lifecycle used by both the real file thread (localdb-worker.ts) and the simulator's in-memory
// database (scripts/proofs/sim/simdb.ts), so closing a handle mid-transaction (a restart or forced sleep) always rolls back first and
// never leaves the handle or EXCLUSIVE lock behind.
import type { Database } from "bun:sqlite"

const rollbackOpenTransaction = (db: Database) => {
  if (!db.inTransaction) return

  try {
    db.exec("ROLLBACK")
  } catch {
    // already rolled back
  }
}

export const closeSqlite = (
  db: Database,
  options: { readonly beforeClose?: () => void; readonly keepOpen?: boolean } = {},
) => {
  rollbackOpenTransaction(db)

  try {
    options.beforeClose?.()

    if (options.keepOpen !== true) db.close(false)
  } finally {
    if (options.keepOpen !== true)
      try {
        db.close(false)
      } catch {
        // already closed
      }
  }
}
