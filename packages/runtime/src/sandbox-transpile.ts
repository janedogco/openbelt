// Host-side TypeScript stripping and JavaScript syntax checking for deployed sandbox modules.

type Problem = { message?: string; position?: { line: number; column: number } }

const tsTranspiler = new Bun.Transpiler({ loader: "ts", trimUnusedImports: false })

export type Transpiled =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly message: string; readonly line: number | undefined }

/** Strip TypeScript types from `code`, or report the first syntax error with its 1-based line. */
export const stripTypeScript = (code: string): Transpiled => {
  try {
    return { ok: true, code: tsTranspiler.transformSync(code) }
  } catch (error) {
    // SAFETY: Bun throws an AggregateError of BuildMessages (or one): a message and the position of the first problem.
    const thrown = error as { errors?: ReadonlyArray<Problem> } & Problem
    const found = thrown.errors?.[0] ?? thrown

    return {
      ok: false,
      message: found.message ?? String(error),
      line: found.position?.line,
    }
  }
}

/**
 * Whether `code` parses as a JavaScript module, and where it doesn't, worded as an engine words it: `SyntaxError: <what>` and the
 * position as the stack says it (`at <path>:<line>:<column>`). A sandbox's engine names the file of a module that fails to import,
 * not the line in it, so a deploy asks the host's parser.
 */
export const syntaxProblem = (code: string, path: string): string | undefined => {
  try {
    new Bun.Transpiler({ loader: "js" }).transformSync(code)

    return undefined
  } catch (error) {
    // SAFETY: Bun throws an AggregateError of BuildMessages (or one): a message and the position of the first problem.
    const thrown = error as { errors?: ReadonlyArray<Problem> } & Problem
    const found = thrown.errors?.[0] ?? thrown

    return `SyntaxError: ${found.message ?? "it doesn't parse"}${
      found.position === undefined
        ? ""
        : `\n    at ${path}:${found.position.line}:${found.position.column}`
    }`
  }
}
