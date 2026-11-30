import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  carriedIn,
  carriedMessage,
  detailOf,
  forget,
  hmacHex,
  howToSet,
  outbound,
  redactAnswer,
  scrub,
} from "./capabilities.ts"
import { member } from "@openbelt/model/contracts"
import type { Moved, RunReads } from "./data.ts"
import type { Op } from "./functions.ts"
import { frameUrl } from "@openbelt/model/hosts"
import { type Missing, Refused, secretsOf as declaredSecrets } from "@openbelt/model"
import { hashOf } from "./runs.ts"
import type { AppBase } from "./context.ts"
import {
  docKey,
  emailProblem,
  MAX_CALL_DEPTH,
  notListed,
  noticeProblem,
  type Outcome,
  prepareEmail,
  type RerunGate,
  type RunSpec,
  type ToolCalled,
  type Unseen,
  workspaceStub,
} from "./shared.ts"
import type { AttemptRun, PendingWrite } from "./attempt-context.ts"

const decodeEmailReplay = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      sent: Schema.Boolean,
      logged: Schema.optionalKey(Schema.Boolean),
      messageId: Schema.NullOr(Schema.String),
      delivered: Schema.Array(Schema.String),
      queued: Schema.Array(Schema.String),
      bounced: Schema.Array(Schema.String),
      error: Schema.optionalKey(Schema.String),
    }),
  ),
)

export const createAttemptOutside = (
  base: AppBase,
  deps: {
    readonly execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>
    readonly reruns: RerunGate
  },
) => {
  const { config, name, workspaceOf, log, nonces, runs } = base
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

    return Effect.fnUntraced(function* (
      op: Extract<Op, { op: "fetch" | "hmac" | "tool" | "call" | "notify" | "email" }>,
    ) {
      const { origin } = workspaceOf()

      if (op.op === "email") {
        const problem = emailProblem(op)

        if (problem !== undefined) return yield* new Refused({ message: `email.send: ${problem}` })

        const carried = carriedIn(
          run.values,
          [op.subject, op.text ?? "", op.html ?? "", op.replyTo ?? ""],
          () => true,
        )

        if (carried !== undefined) {
          yield* log(
            "warn",
            run.trace,
            `function ${run.fn}: email.send refused (${carried.kind === "unchecked" ? "too slow to check for secrets" : `holds secret ${carried.name}'s value`})`,
          )

          return yield* new Refused({
            message: `ctx.email.send: ${carriedMessage(name(), carried, "an outbound email")}`,
          })
        }

        const prepared = prepareEmail(op)
        const { workspace } = workspaceOf()

        if (workspace === undefined)
          return yield* new Refused({ message: "email.send: this app isn't in a workspace" })

        const toList = prepared.to.join(", ")

        if (env !== undefined && !run.sendsForReal) {
          yield* log(
            "info",
            run.trace,
            `function ${run.fn}: email.send ${toList} not sent: preview ${env} doesn't send for real (preview_side_effects)`,
          )

          return {
            sent: false,
            preview: env,
            previewed: true,
            messageId: null,
            delivered: [],
            queued: [],
            bounced: [],
          }
        }

        const idempotencyScope =
          prepared.idempotencyKey === undefined
            ? undefined
            : `email@${env === undefined ? "live" : `env:${env}`}#send`

        const idempotencyHash =
          prepared.idempotencyKey === undefined
            ? undefined
            : yield* hashOf(
                JSON.stringify({
                  to: prepared.to,
                  subject: prepared.subject,
                  text: prepared.text,
                  html: prepared.html ?? null,
                  replyTo: prepared.replyTo ?? null,
                  headers: prepared.headers,
                }),
              )

        if (
          prepared.idempotencyKey !== undefined &&
          idempotencyScope !== undefined &&
          idempotencyHash !== undefined
        ) {
          const prior = yield* runs.keyed(idempotencyScope, prepared.idempotencyKey)

          if (prior !== undefined) {
            if (prior.input_hash !== idempotencyHash)
              return yield* new Refused({
                message: `email.send: idempotencyKey "${prepared.idempotencyKey}" was already used for a different email: use a new key for a new email`,
              })

            const cached = decodeEmailReplay(prior.result)

            if (Option.isSome(cached)) {
              yield* log(
                "info",
                run.trace,
                `function ${run.fn}: email.send ${toList} replayed (idempotencyKey ${prepared.idempotencyKey})`,
              )

              return { ...cached.value, replayed: true }
            }
          }
        }

        // Record the external effect BEFORE sending so an OCC commit conflict or RPC timeout never retries and double-sends.
        effects.push(`email.send ${toList}`)

        const workspaceLabel = URL.parse(origin)?.hostname.split(".")[0] ?? ""

        const sent = yield* workspaceStub(workspace)
          .sendEmail(name(), workspaceLabel, {
            to: prepared.to,
            subject: prepared.subject,
            text: prepared.text,
            html: prepared.html,
            replyTo: prepared.replyTo,
            headers: prepared.headers,
          })
          .pipe(
            Effect.catchTag("Refused", (e) =>
              Effect.fail(new Refused({ message: `email.send: ${e.message}` })),
            ),
          )

        const baseResult = {
          sent: sent.sent,
          messageId: sent.messageId,
          delivered: [...sent.delivered],
          queued: [...sent.queued],
          bounced: [...sent.bounced],
        }

        const withLogged = sent.logged ? { ...baseResult, logged: true } : baseResult
        const result = sent.error === undefined ? withLogged : { ...withLogged, error: sent.error }

        if (
          prepared.idempotencyKey !== undefined &&
          idempotencyScope !== undefined &&
          idempotencyHash !== undefined &&
          sent.sent
        ) {
          yield* runs.remember(
            idempotencyScope,
            prepared.idempotencyKey,
            run.trace,
            idempotencyHash,
            JSON.stringify(result),
          )
        }

        yield* log(
          sent.sent ? "info" : "warn",
          run.trace,
          `function ${run.fn}: email.send ${toList}: ${
            sent.sent
              ? sent.logged
                ? "logged (no mail token)"
                : `sent (${sent.delivered.length} delivered, ${sent.queued.length} queued)`
              : `failed (${sent.error ?? "unknown error"})`
          }`,
        )

        return result
      }

      if (op.op === "notify") {
        const problem = noticeProblem(op)

        if (problem !== undefined) return yield* new Refused({ message: `notify: ${problem}` })

        const { workspace } = workspaceOf()

        if (workspace === undefined)
          return yield* new Refused({ message: "notify: this app isn't in a workspace" })

        const to = op.to.join(", ")

        if (env !== undefined && !run.sendsForReal) {
          yield* log(
            "info",
            run.trace,
            `function ${run.fn}: notify ${to} not sent: preview ${env} doesn't send for real (preview_side_effects)`,
          )

          return { devices: 0, reached: [], notOptedIn: [], preview: env }
        }

        const sent = yield* workspaceStub(workspace).notify(
          name(),
          op.to,
          {
            title: op.title,
            body: op.body,
            navigate: `${frameUrl(origin, name())}${op.path}`,
          },
          origin.startsWith("https://") ? origin : "https://openbelt.com",
        )

        effects.push(`notify ${to}`)

        yield* log(
          sent.failed === 0 ? "info" : "warn",
          run.trace,
          `function ${run.fn}: notify ${to}: ${sent.devices} ${sent.devices === 1 ? "device" : "devices"}${sent.failed === 0 ? "" : `, ${sent.failed} failed (${sent.why.join("; ")})`}${sent.notOptedIn.length === 0 ? "" : `; not allowed yet by ${sent.notOptedIn.join(", ")} (${name()}'s page asks them)`}`,
        )

        return { devices: sent.devices, reached: sent.reached, notOptedIn: sent.notOptedIn }
      }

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

      const { workspace } = workspaceOf()

      const carried = carriedIn(
        run.values,
        [op.connection, op.tool, JSON.stringify(op.input)],
        () => true,
      )

      if (carried !== undefined) {
        const connection = detailOf(op.connection, run.values).slice(0, 60)
        const named = `${connection}.${detailOf(op.tool, run.values).slice(0, 60)}`

        yield* log(
          "warn",
          run.trace,
          `function ${run.fn}: ${named} refused (${carried.kind === "unchecked" ? "too slow to check for secrets" : `holds secret ${carried.name}'s value`})`,
        )

        return yield* new Refused({
          message: `ctx.connections.${named}: ${carriedMessage(name(), carried, `the ${connection} connection`)}`,
        })
      }

      if (run.authority.kind === "public" && !run.authority.uses.includes(op.connection))
        return yield* new Refused({
          message: `ctx.connections${member(op.connection)} isn't available: ${notListed(run.authority.fn, "uses", `"${op.connection}"`)}`,
        })

      if (!Object.hasOwn(run.config.uses ?? {}, op.connection))
        return yield* new Refused({
          message: `ctx.connections${member(op.connection)}: ${name()}'s openbelt.json "uses" doesn't list "${op.connection}": add "uses": {"${op.connection}": "why the app needs it"} and deploy`,
        })

      if (workspace === undefined)
        return yield* new Refused({
          message: `${name()} was deployed before functions could call connections: deploy it again`,
        })

      const called = yield* workspaceStub(workspace)
        .functionTool(
          name(),
          env,
          run.authority,
          run.via,
          op.connection,
          op.tool,
          op.input,
          op.as,
          run.trace,
          origin,
        )
        .pipe(
          Effect.catchCause((cause) =>
            log(
              "warn",
              run.trace,
              `function ${run.fn}: ${op.connection}.${op.tool}: the workspace didn't answer: ${detailOf(String(cause), run.values)}`,
            ).pipe(
              Effect.as<ToolCalled>({
                ok: false,
                error: `the workspace didn't answer (trace ${run.trace}): it may have been sent; app_logs has the detail`,
                sent: true,
              }),
            ),
          ),
        )

      const qualified = `${op.connection}.${op.tool}`

      if (called.ok ? !called.readOnly && !called.previewed : called.sent) effects.push(qualified)

      const redact = redactAnswer(run.values)

      if (!called.ok) {
        const error = redact.text(called.error)

        yield* log("warn", run.trace, `function ${run.fn}: ${qualified} refused: ${error}`)

        return yield* new Refused({ message: error })
      }

      yield* log(
        called.isError ? "warn" : "info",
        run.trace,
        called.previewed
          ? `function ${run.fn}: ${qualified} not sent (preview ${env ?? ""}: it isn't read-only; answered { previewed: true })`
          : `function ${run.fn}: ${qualified} ${called.isError ? "tool_error" : "ok"} in ${called.ms}ms, as ${called.runsAs}`,
      )

      if (called.isError)
        return yield* new Refused({
          message: `${qualified} answered with an error: ${redact.text(called.text).slice(0, 1000)}`,
        })

      return { text: redact.text(called.text), structured: redact.json(called.structured) }
    })
  }
}
