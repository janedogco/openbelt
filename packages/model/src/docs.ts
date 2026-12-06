import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"

export const TRIGGERS = ["schedule", "webhook", "data", "later"] as const

type TriggerVia = (typeof TRIGGERS)[number]

const isTrigger = (via: string): via is TriggerVia => TRIGGERS.some((t) => t === via)

const PRESENT_VIA: ReadonlySet<string> = new Set(["page", "agent"])

export const RunAuthority = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("person"),
    email: Schema.String,
    testFor: Schema.NullOr(Schema.String),
    present: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  }),
  Schema.Struct({ kind: Schema.Literal("signed_out") }),
  Schema.Struct({ kind: Schema.Literal("nobody") }),
  /**
   * Anyone on the public host: a call to `fn` (openbelt.json "public".functions), or a write to a public collection (`fn` null), and
   * every run it leads to (ctx.call, ctx.later, triggers). Only the secrets and connections listed for `fn` (none for a write).
   */
  Schema.Struct({
    kind: Schema.Literal("public"),
    fn: Schema.NullOr(Schema.String),
    secrets: Schema.Array(Schema.String),
    uses: Schema.Array(Schema.String),
  }),
  /**
   * An owner-authorized personal schedule run, minted exclusively by AppDO's live cron scheduler
   * after WorkspaceDO verifies a browser-approved grant pinned to (codeDigest, epoch).
   */
  Schema.Struct({
    kind: Schema.Literal("owner_schedule"),
    ownerPersonId: Schema.String,
    ownerEmail: Schema.String,
    scheduleFn: Schema.String,
    codeDigest: Schema.String,
    epoch: Schema.Number,
  }),
])

export type RunAuthority = typeof RunAuthority.Type

const NOBODYS: ReadonlySet<string> = new Set(["schedule", "webhook"])

export const authorityOf = (run: {
  readonly caller: { readonly email: string; readonly testFor?: string | undefined } | null
  readonly via: string
  readonly manual?: string | undefined
  readonly origin?: RunAuthority | undefined
}): RunAuthority => {
  if (run.caller !== null)
    return {
      kind: "person",
      email: run.caller.email,
      testFor: run.caller.testFor ?? null,
      present: PRESENT_VIA.has(run.via),
    }

  if (run.manual !== undefined)
    return NOBODYS.has(run.via)
      ? { kind: "nobody" }
      : bookedAuthority({ kind: "person", email: run.manual, testFor: null, present: true })

  return run.origin ?? (isTrigger(run.via) ? { kind: "nobody" } : { kind: "signed_out" })
}

/**
 * Authority carried into data triggers and generic non-later background jobs: drops `person.present`
 * and strips `owner_schedule` completely so triggers and cache revalidations never inherit personal tokens.
 */
export const bookedAuthority = (authority: RunAuthority): RunAuthority =>
  Match.value(authority).pipe(
    Match.discriminatorsExhaustive("kind")({
      person: (p): RunAuthority => ({ ...p, present: false }),
      owner_schedule: (): RunAuthority => ({ kind: "nobody" }),
      signed_out: (s): RunAuthority => s,
      nobody: (n): RunAuthority => n,
      public: (p): RunAuthority => p,
    }),
  )

/**
 * Authority carried into a `ctx.later` booking: drops `person.present`, preserves `owner_schedule`
 * lineage (with its pinned `codeDigest` and `epoch`, which are re-verified before execution).
 */
export const laterAuthority = (authority: RunAuthority): RunAuthority =>
  authority.kind === "person" ? { ...authority, present: false } : authority

export type Json = Schema.Json

export const Doc = Schema.Struct({
  id: Schema.String,
  collection: Schema.String,
  data: Schema.Json,
  author: Schema.String.annotate({
    description:
      "Who created it, set by the platform: the signed-in viewer's email for pages (\"anonymous\" when signed out), the token's user over MCP",
  }),
  authorName: Schema.String.annotate({
    description: "The author's display name (the same as author when there's none)",
  }),
  updatedBy: Schema.String.annotate({
    description:
      "Who last wrote it (created, updated or replaced it), set by the platform like author",
  }),
  agent: Schema.optionalKey(Schema.String).annotate({
    description:
      'The agent that made the last write for updatedBy ("engine-architect", "claude-code"), set by the platform; missing when a page or a person wrote it',
  }),
  created: Schema.String,
  updated: Schema.String,
  seq: Schema.Number,
})

export type Doc = typeof Doc.Type

const Change = Schema.Struct({
  op: Schema.Literals(["add", "update", "delete"]),
  doc: Doc,
})

export type Change = typeof Change.Type

export const DocPage = Schema.Struct({
  docs: Schema.Array(Doc),
  cursor: Schema.NullOr(Schema.String),
})

export const ChangePage = Schema.Struct({
  changes: Schema.Array(Change).annotate({
    description:
      "Oldest first, one per document: a document written several times since `since` shows once, as it is now. A delete has data null",
  }),
  cursor: Schema.Number.annotate({
    description: "Pass it as since next time: it's past everything checked, shown or not",
  }),
  reset: Schema.optionalKey(Schema.Literal(true)).annotate({
    description:
      "since is from before the data was reset (or isn't one this collection gave): changes start again from the beginning, so drop what you kept",
  }),
})

export type ChangePage = typeof ChangePage.Type

/** Who writes: a person, and the agent acting for them when an agent wrote it (agentNameProblem). */
export type Writer = {
  readonly author: string
  readonly name: string
  readonly agent?: string | undefined
}

export const ANONYMOUS: Writer = { author: "anonymous", name: "anonymous" }

/**
 * Who writes, and how their write is judged: "apply" by the collection's rules, "bypass" by none (an agent over MCP), "public" by the
 * rules for nobody signed in and by what openbelt.json "public" lists (a page on the public host).
 */
export type Actor = {
  readonly writer: Writer
  readonly rules: "apply" | "bypass" | "public"
  /** The writer's workspace groups, which "apply" rules can check ('editors' in groups). */
  readonly groups: ReadonlyArray<string>
  readonly testFor: string | null
}

export const writeAuthority = (actor: Actor): RunAuthority =>
  actor.rules === "public"
    ? { kind: "public", fn: null, secrets: [], uses: [] }
    : authorityOf({
        caller:
          actor.writer.author === ANONYMOUS.author
            ? null
            : { email: actor.writer.author, testFor: actor.testFor ?? undefined },
        via: "write",
      })

export type BatchWrite = (
  | { readonly op: "add"; readonly data: Json }
  | {
      readonly op: "set"
      readonly id: string
      readonly data: Json
      readonly ifSeq?: number | undefined
    }
  | {
      readonly op: "update"
      readonly id: string
      readonly patch: Json
      readonly ifSeq?: number | undefined
    }
  | {
      readonly op: "delete"
      readonly id: string
      readonly ifSeq?: number | undefined
    }
) & {
  readonly author?: string | undefined
  readonly updatedBy?: string | undefined
}
