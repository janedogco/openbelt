import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { forget, hmacHex, howToSet, outbound, scrub } from "./capabilities.ts"
import type { Moved, RunReads } from "./data.ts"
import type { Op } from "./functions.ts"
import { type Missing, Refused, secretsOf as declaredSecrets } from "@openbelt/model"
import type { AppBase } from "./context.ts"
import {
  docKey,
  MAX_CALL_DEPTH,
  type Outcome,
  type RerunGate,
  type RunSpec,
  type Unseen,
} from "./shared.ts"
import type { AttemptRun, PendingWrite } from "./attempt-context.ts"

export const createAttemptOutside = (
  base: AppBase,
  deps: {
    readonly execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>
    readonly reruns: RerunGate
  },
) => {
  const { config, name, workspaceOf, log, nonces } = base
  const { reach } = config
  const { execute, reruns } = deps

  return (ctx: {
    readonly env: string | undefined
    readonly run: AttemptRun
    readonly pending: ReadonlyMap<string, PendingWrite>
    readonly effects: Array<string>
    readonly rebase: (moved: Moved) => void
    readonly absorb: (read: RunReads) => void
    readonly setOverwrote: (message: string) => void
  }) => {
    const { env, run, pending, effects, rebase, absorb, setOverwrote } = ctx

    return Effect.fnUntraced(function* (op: Extract<Op, { op: "fetch" | "hmac" | "call" }>) {
      const { origin } = workspaceOf()

      if (op.op === "hmac") {
        const unavailable = run.problems.get(op.secret)

        if (unavailable !== undefined && !run.values.has(op.secret))
          return yield* new Refused({ message: `secrets.hmac: ${unavailable}` })

        const value = declaredSecrets(run.config).has(op.secret)
          ? run.values.get(op.secret)
          : undefined

        if (value === undefined)
          return yield* new Refused({
            message: `secrets.hmac: ${name()}'s secret ${op.secret} isn't set yet: ${howToSet(name(), op.secret, origin)}`,
          })

        const unsigned = run.unsigned.get(op.secret)

        if (unsigned !== undefined) {
          yield* log(
            "warn",
            run.trace,
            `function ${run.fn}: secrets.hmac(${op.secret}) refused: ${unsigned}`,
          )

          return yield* new Refused({ message: unsigned })
        }

        return yield* hmacHex(value, op.text)
      }

      if (op.op === "fetch") {
        const outcome = yield* outbound(
          op,
          {
            app: name(),
            origin,
            network: run.config.network ?? [],
            secrets: {
              declared: declaredSecrets(run.config),
              values: run.values,
              problems: run.problems,
            },
            reach,
            preview: env === undefined ? null : { env, live: run.sendsForReal },
            nonce: run.nonce,
            nonces,
          },
          run.fn,
        )

        yield* log(
          outcome.ok ? "info" : "warn",
          run.trace,
          scrub(forget(outcome.line, nonces), run.values),
        )

        if (outcome.effect) effects.push(`${op.method.toUpperCase()} ${new URL(op.url).host}`)

        if (!outcome.ok) return yield* new Refused({ message: outcome.error })

        return outcome.reply
      }

      if (op.op === "call") {
        if (run.depth >= MAX_CALL_DEPTH)
          return yield* new Refused({
            message: `ctx.call("${op.fn}"): runs calling runs go at most ${MAX_CALL_DEPTH} deep`,
          })

        const unseen: Unseen = {
          by: run.unseen.by === "" ? run.fn : `${run.unseen.by} → ${run.fn}`,
          docs: new Set([...run.unseen.docs, ...pending.keys()]),
          collections: new Set([
            ...run.unseen.collections,
            ...[...pending.values()].map((p) => p.collection),
          ]),
        }

        let landed = false

        const called = execute({
          env,
          fn: op.fn,
          input: op.input ?? null,
          caller: run.caller,
          via: run.via,
          origin: run.authority,
          trace: run.trace,
          depth: run.depth + 1,
          tree: run.tree,
          chain: run.chain,
          unseen,
          turn: run.turn,
          readonly: run.readonly,
          committed: () => {
            landed = true
            run.committed()
          },
        }).pipe(
          Effect.catchTag("Missing", (e) =>
            Effect.fail(new Refused({ message: `ctx.call: ${e.message}` })),
          ),
          Effect.tapDefect(() =>
            Effect.sync(() => {
              if (landed)
                effects.push(`ctx.call("${op.fn}"), which committed before OpenBelt failed on it`)
            }),
          ),
        )

        const inner = yield* run.seat === undefined ? called : reruns.away(run.seat, called)

        const sent = inner.effects ?? []
        const wrote = inner.moves.reduce((n, moved) => n + moved.docs.length, 0)

        const did = [
          ...(inner.moves.length === 0
            ? []
            : [wrote > 0 ? `committed ${wrote} documents` : "committed (a later run)"]),
          ...(sent.length === 0 ? [] : [`sent ${sent.join(", ")}`]),
        ]

        if (did.length > 0) effects.push(`ctx.call("${op.fn}"), which ${did.join(" and ")}`)

        for (const moved of inner.moves) rebase(moved)

        if (!(inner.ok && inner.committed)) absorb(inner.checked)

        const under = inner.moves
          .flatMap((moved) => moved.docs)
          .find((doc) => pending.has(docKey(doc.collection, doc.id)))

        if (under !== undefined) {
          const message = `ctx.call("${op.fn}") committed ${under.collection}/${under.id} while this run had a write to it that wasn't committed yet, which would have undone the call's: await each ctx.call before writing what it writes`

          setOverwrote(message)

          return yield* new Refused({ message })
        }

        if (!inner.ok)
          return yield* new Refused({
            message: `ctx.call("${op.fn}") failed (${inner.kind}), so none of its writes were committed: ${inner.error}`,
          })

        return inner.result
      }

      return null
    })
  }
}
