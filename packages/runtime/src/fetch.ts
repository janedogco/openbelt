// Captured before events.ts patches globalThis.fetch, so runtime background work (OTLP export, journal uploads, peer admin)
// never enters an actor's away() or steals an actor's turn.

const rawFetch = globalThis.fetch

let exitTurn = <A>(run: () => A): A => run()

/** Registered by events.ts so background fetches also drop any inherited actor AsyncLocalStorage context. */
export const setExitTurn = (exit: <A>(run: () => A) => A) => {
  exitTurn = exit
}

/** Unpatched fetch outside any actor's async context: for runtime background work (OTLP export, journal uploads, peer admin). */
export const unyieldedFetch: typeof fetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    exitTurn(() => rawFetch(input, init)),
  rawFetch,
)
