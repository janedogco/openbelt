/** Compute unified diff hunks (no file header) via Bun's native Myers diff (`Bun.diff.createPatch`). */
export const diffPatch = (before: string, after: string, context = 3): string =>
  Bun.diff.createPatch(before, after, { context })
