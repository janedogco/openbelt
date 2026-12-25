/**
 * Bun's parser for code that is only read. Left to itself it runs a `with { type: "macro" }` import while it parses, in this process:
 * macros are off here, and the guard refuses a transpiler made anywhere else.
 */
export const parserOf = (options: Omit<Bun.TranspilerOptions, "macro">) =>
  // SAFETY: Bun takes false as "no macros" (scripts/verify/checks/parse-only.ts proves it); its types list only a map of them.
  new Bun.Transpiler({ ...options, macro: false as never })
