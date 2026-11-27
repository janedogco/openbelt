import * as Runtime from "../runtime/index.ts"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  AiFunctionBodySchema,
  type ResolvedAttachment,
  aiStatusOf,
  resolveInlineAttachment,
  runAiBuffered,
} from "../ai.ts"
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
} from "../capabilities.ts"
import { member } from "../contracts.ts"
import {
  checkSeq,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  mergeInto,
  missing,
  type Moved,
  type RunReads,
  type RunWrite,
  sized,
  stampOf,
} from "../data.ts"
import { FILE_READ_BYTES, FILE_URL_MS, fileUrlQuery, sizeOf } from "../files.ts"
import { type Answer, type Caller, FUNCTION_LIMITS, type Op } from "../functions.ts"
import { appOrigin, frameUrl } from "../hosts.ts"
import {
  type AppConfig,
  aiEnabledOf,
  aiWebSearchOf,
  collectionProblem,
  type CollectionSummary,
  docIdProblem,
  type Doc,
  type Json,
  Missing,
  Refused,
  type RunAuthority,
  secretsOf as declaredSecrets,
  type Writer,
} from "../model.ts"
import { Unchecked } from "../redaction.ts"
import type { Tree } from "../trees.ts"
import type { AppBase } from "./context.ts"
import {
  aiCallableTools,
  type Dataset,
  docKey,
  forgotten,
  inMs,
  type Later,
  type LiveReads,
  MAX_CALL_DEPTH,
  NO_READS,
  notListed,
  noticeProblem,
  type Outcome,
  QUERY_MAY_NOT,
  queryRefusal,
  readonlyRefusal,
  type RerunGate,
  type RunSpec,
  type Seat,
  type ToolCalled,
  type Unseen,
  workspaceStub,
} from "./shared.ts"

export type AttemptDeps = {
  readonly dataOf: (env: string | undefined) => Effect.Effect<Dataset, never, Runtime.HoldingTurn>
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
  readonly fitSchema: (
    env: string | undefined,
    collection: string,
    data: Json,
  ) => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly bookLater: (
    env: string | undefined,
    version: string,
    op: Extract<Op, { op: "later" }>,
    laters: Array<Later>,
  ) => Effect.Effect<
    { readonly booked: boolean; readonly key: string; readonly at: string },
    Refused,
    Runtime.HoldingTurn
  >
  readonly execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>
  readonly reruns: RerunGate
}

export const createAttemptRunner = (base: AppBase, deps: AttemptDeps) => {
  const { state, sql, config, name, workspaceOf, masked, log, nonces } = base
  const { secretsKey, reach, aiConfig } = config
  const { dataOf, summaries, fitSchema, bookLater, execute, reruns } = deps

  return (
    env: string | undefined,
    version: string,
    writer: Writer,
    run: {
      readonly fn: string
      readonly kind: "function" | "query"
      readonly caller: Caller | null
      readonly via: string
      readonly authority: RunAuthority
      readonly trace: string
      readonly config: AppConfig
      readonly values: ReadonlyMap<string, string>
      readonly problems: ReadonlyMap<string, string>
      readonly unsigned: ReadonlyMap<string, string>
      readonly nonce: string
      readonly depth: number
      readonly tree: Tree
      readonly chain: ReadonlyArray<string>
      readonly sendsForReal: boolean
      readonly readonly: boolean
      readonly unseen: Unseen
      readonly turn: boolean
      readonly seat: Seat | undefined
      readonly committed: () => void
    },
  ) => {
    const readDocs = new Map<string, { collection: string; id: string; seq: number }>()
    const readCollections = new Map<string, number>()

    const pending = new Map<
      string,
      { collection: string; id: string; doc: Doc | null; born: boolean }
    >()

    const laters: Array<Later> = []
    let reads = 0
    let everythingAt: number | null = null
    const effects: Array<string> = []
    const moves: Array<Moved> = []
    const inflight = new Set<Deferred.Deferred<void>>()
    let overwrote: string | undefined
    let blocked = false

    const rebase = (moved: Moved) => {
      for (const doc of moved.docs) {
        const mine = readDocs.get(docKey(doc.collection, doc.id))

        if (mine !== undefined && mine.seq === doc.before)
          readDocs.set(docKey(doc.collection, doc.id), { ...mine, seq: doc.after })
      }

      for (const listed of moved.collections) {
        if (readCollections.get(listed.collection) === listed.before)
          readCollections.set(listed.collection, listed.after)
      }

      if (everythingAt === moved.seq.before) everythingAt = moved.seq.after

      moves.push(moved)
    }

    const absorb = (read: RunReads) => {
      for (const doc of read.docs) {
        if (!readDocs.has(docKey(doc.collection, doc.id)))
          readDocs.set(docKey(doc.collection, doc.id), doc)
      }

      for (const listed of read.collections) {
        if (!readCollections.has(listed.collection))
          readCollections.set(listed.collection, listed.version)
      }

      if (read.everything !== null && everythingAt === null) everythingAt = read.everything
    }

    const outside = Effect.fnUntraced(function* (
      op: Extract<Op, { op: "fetch" | "hmac" | "tool" | "call" | "notify" }>,
    ) {
      const { origin } = workspaceOf()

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
          overwrote = `ctx.call("${op.fn}") committed ${under.collection}/${under.id} while this run had a write to it that wasn't committed yet, which would have undone the call's: await each ctx.call before writing what it writes`

          return yield* new Refused({ message: overwrote })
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

    const view = Effect.fnUntraced(function* (
      data: Dataset,
      collection: string,
      id: string,
      track: boolean,
    ) {
      const mine = pending.get(docKey(collection, id))

      if (mine !== undefined) return { doc: mine.doc, born: mine.born }

      const doc = yield* data.get(collection, id)

      if (track && !readDocs.has(docKey(collection, id)))
        readDocs.set(docKey(collection, id), {
          collection,
          id,
          seq: doc?.seq ?? 0,
        })

      return { doc, born: doc === null }
    })

    const written = (collection: string, id: string, data: Json, before: Doc | null): Doc => {
      const now = new Date().toISOString()

      return {
        id,
        collection,
        data,
        ...stampOf({ by: writer }, before),
        created: before?.created ?? now,
        updated: now,
        seq: before?.seq ?? 0,
      }
    }

    const keep = (collection: string, id: string, doc: Doc | null, born: boolean) => {
      pending.delete(docKey(collection, id))
      pending.set(docKey(collection, id), { collection, id, doc, born })
    }

    const unseenBy = (op: Op) => {
      const { by, docs, collections } = run.unseen

      const what =
        op.op === "collections"
          ? docs.size > 0
            ? "db.collections()"
            : undefined
          : op.op === "list"
            ? collections.has(op.collection)
              ? `listing ${op.collection}`
              : undefined
            : op.op === "get" || op.op === "set" || op.op === "update" || op.op === "delete"
              ? docs.has(docKey(op.collection, op.id))
                ? `${op.op} ${op.collection}/${op.id}`
                : undefined
              : undefined

      return what === undefined
        ? undefined
        : `${what}: ${by}, which ctx.call'd this run, wrote there and hasn't committed it, and a ctx.call doesn't see its caller's uncommitted writes. In ${by}, make that write after the ctx.call returns, or pass what this function needs as its input`
    }

    const overspent = (op: Op) => {
      const { tree } = run
      const limits = FUNCTION_LIMITS.tree
      const within = `${tree.root} and every run it ctx.call'd or its writes triggered, together`
      const most = `the most one call tree may${tree.reruns === 0 ? "" : ` (counting ${tree.reruns} ${tree.reruns === 1 ? "attempt" : "attempts"} run again because what they read changed)`}`

      if (op.op === "call") {
        if (tree.runs >= limits.runs)
          return `ctx.call("${op.fn}"): ${within}, made ${limits.runs} runs, ${most}. Call once with a list instead of once per item, or spread the work over runs of their own with ctx.later`

        tree.runs += 1
      } else if (op.op === "fetch" || op.op === "tool" || op.op === "notify" || op.op === "ai") {
        if (tree.requests >= limits.requests)
          return `${within}, made ${limits.requests} fetches and connection calls, ${most}: make fewer, or spread them over runs of their own with ctx.later`

        tree.requests += 1
      } else if (op.op !== "hmac" && op.op !== "aiStatus") {
        if (tree.calls >= limits.calls)
          return `${within}, made ${limits.calls} db calls, ${most}: make fewer (list takes a limit up to 1000), or spread them over runs of their own with ctx.later`

        tree.calls += 1
      }

      return undefined
    }

    // A run anyone started on the public host reads members' documents as the public host shows them: emails as opaque ids.
    const seen = <D extends Doc>(doc: D): D => (run.authority.kind === "public" ? masked(doc) : doc)

    /** ctx.files.read(id): the file's record and bytes; ctx.files.url(id): a url anyone who has it reads the file at, until it expires. */
    const fileOp = Effect.fnUntraced(function* (op: Extract<Op, { op: "fileRead" | "fileUrl" }>) {
      const what = op.op === "fileRead" ? "ctx.files.read" : "ctx.files.url"
      const { workspace, origin } = workspaceOf()

      const [file] = yield* (yield* sql.exec<{
        id: string
        name: string | null
        type: string
        size: number
      }>(
        "SELECT id, name, type, size FROM files WHERE id = ? AND env = ?",
        op.id,
        env ?? "",
      )).toArray()

      if (workspace === undefined || file === undefined)
        return yield* new Missing({
          message: `${what}("${op.id.slice(0, 80)}"): there's no file with that id in ${name()} (files.put on its pages gives { id, url }; only this app's own files are read)`,
        })

      const key = `${workspace}/${state.id.toString()}/${file.id}`

      if (op.op === "fileUrl") {
        if (!URL.canParse(origin))
          return yield* new Refused({
            message: `${what}: ${name()} doesn't know its address yet: deploy it again (deploy_app), then call this again`,
          })

        const ms = op.expiresIn === undefined ? FILE_URL_MS.default : inMs(op.expiresIn)

        if (ms === undefined || ms <= 0 || ms > FILE_URL_MS.most)
          return yield* new Refused({
            message: `${what}'s expiresIn is ms, or a string like "10m", "2h", "7d", up to 7 days; "${String(op.expiresIn).slice(0, 40)}" isn't one`,
          })

        const expires = Math.floor((Date.now() + ms) / 1000)

        yield* log(
          "info",
          run.trace,
          `function ${run.fn}: files.url ${file.id} until ${new Date(expires * 1000).toISOString()}`,
        )

        return {
          url: `${appOrigin(origin, name())}/_files/${file.id}?${fileUrlQuery(secretsKey, key, expires)}`,
          expires: new Date(expires * 1000).toISOString(),
        }
      }

      if (file.size > FILE_READ_BYTES)
        return yield* new Refused({
          message: `${what}: ${file.id} is ${sizeOf(file.size)}, and a function reads at most ${sizeOf(FILE_READ_BYTES)}: hand the service a link instead (ctx.files.url(id))`,
        })

      // The store is outside the object (its blobs aren't in the object's file): read as an away block, so the journal keeps
      // what it answered and a replay is answered the same bytes (at most FILE_READ_BYTES).
      const bytes = yield* Runtime.away(
        Effect.tryPromise(() => new Response(Runtime.fileStore.read(key)).bytes()),
      ).pipe(
        Effect.tapError(() => Effect.sync(() => Runtime.recordFileStoreError("read"))),
        Effect.mapError(
          (error) =>
            new Refused({
              message: `${what}: the file store failed reading ${file.id}: ${error.message}`,
            }),
        ),
      )

      Runtime.recordFileDownload(bytes.byteLength)

      yield* log(
        "info",
        run.trace,
        `function ${run.fn}: files.read ${file.id}${file.name === null ? "" : ` "${file.name}"`} (${file.type}, ${sizeOf(bytes.byteLength)})`,
      )

      return {
        id: file.id,
        name: file.name,
        type: file.type,
        size: bytes.byteLength,
        bytes: bytes.toBase64(),
      }
    })

    const aiOp = Effect.fnUntraced(function* (op: Extract<Op, { op: "ai" | "aiStatus" }>) {
      const { workspace, origin } = workspaceOf()
      const enabled = aiEnabledOf(run.config)
      const webSearchAllowed = aiWebSearchOf(run.config)

      if (op.op === "aiStatus") {
        if (!enabled) {
          return aiStatusOf(aiConfig, null, false, undefined, {
            code: "not_allowed",
            message: `"${name()}" does not have AI enabled`,
            fix: 'Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy',
          })
        }

        if (workspace === undefined) {
          return aiStatusOf(aiConfig, null, false, undefined, {
            code: "not_allowed",
            message: `${name()} has no workspace configured yet; deploy it again`,
            fix: "Deploy this app again",
          })
        }

        if ((run.authority.kind !== "person" || !run.authority.present) && aiConfig.stub !== "on") {
          return aiStatusOf(aiConfig, null, false, undefined, {
            code: "not_allowed",
            message: `AI calls via "${run.via}" cannot use a viewer's AI credentials`,
            fix: "Call this function from the app's own page or an agent",
          })
        }

        const viewerEmail = run.caller?.testFor ?? run.caller?.email ?? null

        const resolved = yield* workspaceStub(workspace).aiResolveFunction(
          name(),
          viewerEmail,
          origin,
        )

        return aiStatusOf(aiConfig, resolved.auth, webSearchAllowed, resolved.connectUrl)
      }

      if (!enabled) {
        return yield* new Refused({
          message: `ctx.ai.run: "${name()}" does not have AI enabled. Add "ai": true (or "ai": { "webSearch": true }) to openbelt.json and deploy`,
        })
      }

      if (run.readonly && aiConfig.stub !== "on") {
        blocked = true

        return yield* new Refused({
          message: `check_app is read-only (readonly: true), so "${run.fn}" may not call ctx.ai.run. Test it in a preview environment, or with OPENBELT_AI_STUB=on`,
        })
      }

      if (run.authority.kind === "public" && aiConfig.stub !== "on") {
        return yield* new Refused({
          message: `ctx.ai.run: public visitors cannot invoke AI on "${name()}"`,
        })
      }

      if (env !== undefined && !run.sendsForReal && aiConfig.stub !== "on") {
        return yield* new Refused({
          message: `ctx.ai.run: preview environment "${env}" does not send real AI calls without preview_side_effects (or OPENBELT_AI_STUB=on)`,
        })
      }

      if (workspace === undefined) {
        return yield* new Refused({
          message: `${name()} was deployed before AI was available: deploy it again`,
        })
      }

      const aiDecoded = Schema.decodeUnknownOption(AiFunctionBodySchema)(op.request)

      if (Option.isNone(aiDecoded)) {
        return yield* new Refused({
          message:
            "ctx.ai.run expects { prompt?, messages?, files?, system?, schema?, functions?, toolChoice?, maxSteps?, webSearch?, tier?, model? }",
        })
      }

      const req = aiDecoded.value

      if (req.webSearch === true && !webSearchAllowed) {
        return yield* new Refused({
          message: `ctx.ai.run: webSearch is disabled for "${name()}". Set "ai": { "webSearch": true } in openbelt.json and deploy`,
        })
      }

      const callable = aiCallableTools(run.config, name())
      const byName = new Map(callable.map((t) => [t.name, t]))

      const selectedTools = (req.functions ?? []).map((fnName) => {
        const found = byName.get(fnName)

        return { fnName, found }
      })

      const badFn = selectedTools.find((t) => t.found === undefined)

      if (badFn !== undefined) {
        return yield* new Refused({
          message: `ctx.ai.run: function "${badFn.fnName}" is not a callable function of "${name()}" (available: ${callable.map((t) => t.name).join(", ") || "none"})`,
        })
      }

      const tools = selectedTools.flatMap((t) => (t.found === undefined ? [] : [t.found]))

      if ((run.authority.kind !== "person" || !run.authority.present) && aiConfig.stub !== "on") {
        return yield* new Refused({
          message: `ctx.ai.run: "${name()}" cannot use a viewer's AI credentials when called via "${run.via}"`,
        })
      }

      const viewerEmail = run.caller?.testFor ?? run.caller?.email ?? null

      const resolved = yield* workspaceStub(workspace).aiResolveFunction(
        name(),
        viewerEmail,
        origin,
      )

      if (resolved.auth === null) {
        return yield* new Refused({
          code: "needs_token",
          message:
            "Connect your ChatGPT account (or configure OPENBELT_AI_API_KEY) to use AI in this app",
          connect: { url: resolved.connectUrl, why: "not_connected", tool: "chatgpt" },
        })
      }

      const firstUserMessage =
        req.files === undefined
          ? { role: "user" as const, content: req.prompt ?? "" }
          : { role: "user" as const, content: req.prompt ?? "", files: req.files }

      const messages = req.messages !== undefined ? req.messages : [firstUserMessage]

      const attachmentsByMessage = new Map<number, ReadonlyArray<ResolvedAttachment>>()

      const fileCache = new Map<
        string,
        { readonly attachment: ResolvedAttachment; readonly size: number }
      >()

      let totalAttachments = 0
      let totalAttachmentBytes = 0
      const MAX_ATTACHMENTS = 20
      const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

      for (let i = 0; i < messages.length; i += 1) {
        const msg = messages[i]

        if (
          msg === undefined ||
          msg.role !== "user" ||
          msg.files === undefined ||
          msg.files.length === 0
        )
          continue
        const list: Array<ResolvedAttachment> = []

        for (const f of msg.files) {
          totalAttachments += 1

          if (totalAttachments > MAX_ATTACHMENTS) {
            return yield* new Refused({
              message: `ctx.ai.run: at most ${MAX_ATTACHMENTS} file attachments are allowed per request`,
            })
          }

          const kind = resolveInlineAttachment(f)

          if (kind.kind === "too_large") {
            return yield* new Refused({
              message: "ctx.ai.run: inline file exceeds the 10 MB limit",
            })
          }

          if (kind.kind === "inline") {
            totalAttachmentBytes += Math.floor((kind.attachment.dataBase64.length * 3) / 4)

            if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
              return yield* new Refused({
                message: `ctx.ai.run: total file attachments exceed the ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
              })
            }

            list.push(kind.attachment)
            continue
          }

          const cached = fileCache.get(kind.id)

          if (cached !== undefined) {
            totalAttachmentBytes += cached.size

            if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
              return yield* new Refused({
                message: `ctx.ai.run: total file attachments exceed the ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
              })
            }

            list.push(cached.attachment)
            continue
          }

          const [storedFile] = yield* (yield* sql.exec<{
            id: string
            name: string | null
            type: string
            size: number
          }>(
            "SELECT id, name, type, size FROM files WHERE id = ? AND env = ?",
            kind.id,
            env ?? "",
          )).toArray()

          if (storedFile === undefined) {
            return yield* new Missing({
              message: `ctx.ai.run: there's no file with id "${kind.id.slice(0, 80)}" in ${name()}`,
            })
          }

          if (storedFile.size > FILE_READ_BYTES) {
            return yield* new Refused({
              message: `ctx.ai.run: file ${storedFile.id} is ${sizeOf(storedFile.size)}, over the ${sizeOf(FILE_READ_BYTES)} limit`,
            })
          }

          totalAttachmentBytes += storedFile.size

          if (totalAttachmentBytes > MAX_ATTACHMENT_BYTES) {
            return yield* new Refused({
              message: `ctx.ai.run: total file attachments exceed the ${sizeOf(MAX_ATTACHMENT_BYTES)} limit`,
            })
          }

          const key = `${workspace}/${state.id.toString()}/${storedFile.id}`

          const bytes = yield* Runtime.away(
            Effect.tryPromise(() => new Response(Runtime.fileStore.read(key)).bytes()),
          ).pipe(
            Effect.mapError(
              (error) =>
                new Refused({
                  message: `ctx.ai.run: failed reading file ${storedFile.id}: ${error.message}`,
                }),
            ),
          )

          const attachment: ResolvedAttachment = {
            mime: storedFile.type,
            dataBase64: bytes.toBase64(),
            name: storedFile.name ?? storedFile.id,
          }

          fileCache.set(kind.id, { attachment, size: storedFile.size })
          list.push(attachment)
        }

        attachmentsByMessage.set(i, list)
      }

      effects.push("ctx.ai.run")

      const allowedToolNames = new Set(tools.map((t) => t.name))

      const runAiTool = Effect.fnUntraced(function* (toolName: string, toolInput: Json) {
        if (!allowedToolNames.has(toolName)) {
          return {
            ok: false,
            value: {
              error: `function "${toolName}" is not in the allowed functions for this ctx.ai.run call`,
            },
          }
        }

        if (run.depth >= MAX_CALL_DEPTH) {
          return {
            ok: false,
            value: {
              error: `ctx.ai.run: runs calling runs go at most ${MAX_CALL_DEPTH} deep`,
            },
          }
        }

        if (run.tree.runs >= FUNCTION_LIMITS.tree.runs) {
          return {
            ok: false,
            value: {
              error: `ctx.ai.run: this run tree reached the limit of ${FUNCTION_LIMITS.tree.runs} nested runs`,
            },
          }
        }

        run.tree.runs += 1

        const nested = yield* execute({
          env,
          fn: toolName,
          input: toolInput,
          caller: run.caller,
          via: `ai:${run.fn}`,
          trace: run.trace,
          origin: run.authority,
          depth: run.depth + 1,
          tree: run.tree,
          chain: run.chain,
          turn: run.turn,
          readonly: run.readonly,
        }).pipe(
          Effect.catchTag("Missing", (e) =>
            Effect.succeed<Outcome>({
              ok: false,
              kind: "missing",
              error: e.message,
              logs: [],
              calls: 0,
              ms: 0,
              version,
              run: "",
              attempts: 0,
              reads: 0,
              replayed: false,
              checked: NO_READS,
              moves: [],
            }),
          ),
        )

        return nested.ok
          ? { ok: true, value: nested.result }
          : { ok: false, value: { error: nested.error } }
      })

      const aiResult = yield* runAiBuffered({
        cfg: aiConfig,
        auth: resolved.auth,
        body: req,
        tools,
        attachmentsByMessage,
        away: (eff) => Runtime.away(eff),
        runTool: runAiTool,
      })

      if (!aiResult.ok) {
        if (aiResult.code === "needs_token") {
          return yield* new Refused({
            code: "needs_token",
            connect: { url: resolved.connectUrl, why: "reconnect", tool: "chatgpt" },
            message: `ctx.ai.run (${aiResult.code}): ${aiResult.message}`,
          })
        }

        return yield* new Refused({
          message: `ctx.ai.run (${aiResult.code}): ${aiResult.message}`,
        })
      }

      if (aiResult.data !== undefined) {
        return {
          text: aiResult.text,
          data: aiResult.data,
          sources: aiResult.sources,
          calls: aiResult.calls,
          messages: aiResult.messages,
          usage: aiResult.usage,
        }
      }

      return {
        text: aiResult.text,
        sources: aiResult.sources,
        calls: aiResult.calls,
        messages: aiResult.messages,
        usage: aiResult.usage,
      }
    })

    const answer: Answer = Effect.fnUntraced(function* (asked: Op) {
      const op = forgotten(asked, nonces)
      const spent = overspent(op)

      if (spent !== undefined) return yield* new Refused({ message: spent })

      const data = yield* dataOf(env)

      if (op.op === "collections") {
        const hidden = unseenBy(op)

        if (hidden !== undefined) return yield* new Refused({ message: hidden })

        if (everythingAt === null) everythingAt = data.seq()

        return yield* summaries(data, version)
      }

      const refused = QUERY_MAY_NOT[op.op]

      if (run.kind === "query" && refused !== undefined)
        return yield* new Refused({ message: queryRefusal(run.fn, refused) })

      if (run.readonly) {
        const writes = readonlyRefusal(op)
        const tool = op.op === "tool" ? `${op.connection}.${op.tool}` : undefined
        const { workspace } = workspaceOf()

        const changesOutside =
          tool !== undefined &&
          (workspace === undefined || !(yield* workspaceStub(workspace).toolOnlyReads(tool)))

        if (writes !== undefined || changesOutside) {
          blocked = true

          return yield* new Refused({
            message: `check_app is read-only (readonly: true), so "${run.fn}" may only read: it can't ${writes ?? `call ${tool ?? ""}, a connection tool that isn't read-only`}. Test what it changes in a preview environment, or without readonly`,
          })
        }
      }

      const hidden = unseenBy(op)

      if (hidden !== undefined) return yield* new Refused({ message: hidden })

      if (
        op.op === "fetch" ||
        op.op === "hmac" ||
        op.op === "tool" ||
        op.op === "call" ||
        op.op === "notify"
      )
        return yield* outside(op).pipe(
          Effect.catchDefect((defect) =>
            Effect.gen(function* () {
              if (op.op === "fetch" && !["GET", "HEAD"].includes(op.method.toUpperCase()))
                effects.push(`${op.method.toUpperCase()} (it failed inside OpenBelt)`)

              yield* log(
                "error",
                run.trace,
                forget(
                  `function ${run.fn}: ${op.op} failed inside OpenBelt: ${detailOf(String(defect), run.values)}`,
                  nonces,
                ),
              )

              return yield* new Refused({
                message:
                  defect instanceof Unchecked
                    ? `${op.op}: it was sent, but ${defect.message}, so OpenBelt withheld the answer (trace ${run.trace})`
                    : `${op.op}: OpenBelt failed on it (trace ${run.trace}); app_logs has the detail`,
              })
            }),
          ),
        )

      if (op.op === "later") return yield* bookLater(env, version, op, laters)

      if (op.op === "fileRead" || op.op === "fileUrl") return yield* fileOp(op)

      if (op.op === "ai" || op.op === "aiStatus") return yield* aiOp(op)

      const problem =
        collectionProblem(op.collection) ?? ("id" in op ? docIdProblem(op.id) : undefined)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const { collection } = op

      switch (op.op) {
        case "list": {
          reads += 1

          const limit = Math.min(Math.max(Math.trunc(op.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT)

          if (!readCollections.has(collection))
            readCollections.set(collection, yield* data.version(collection))

          const page = yield* data.list(collection, {
            limit,
            cursor: op.cursor ?? undefined,
          })

          const docs = page.docs.flatMap((doc) => {
            const mine = pending.get(docKey(collection, doc.id))

            return mine === undefined ? [doc] : mine.doc === null ? [] : [mine.doc]
          })

          const made =
            op.cursor === undefined || op.cursor === null
              ? [...pending.values()]
                  .filter((p) => p.collection === collection && p.born && p.doc !== null)
                  .flatMap((p) => (p.doc === null ? [] : [p.doc]))
                  .toReversed()
              : []

          return { docs: [...made, ...docs].map(seen), cursor: page.cursor }
        }

        case "get": {
          reads += 1

          const { doc } = yield* view(data, collection, op.id, true)

          return doc === null ? null : seen(doc)
        }

        case "add": {
          const id = crypto.randomUUID()

          yield* sized(op.data)
          yield* fitSchema(env, collection, op.data)

          const doc = written(collection, id, op.data, null)

          keep(collection, id, doc, true)

          return seen(doc)
        }

        case "set":
        case "update": {
          const { doc: before, born } = yield* view(
            data,
            collection,
            op.id,
            op.op === "update" || op.ifSeq !== undefined,
          )

          if (op.op === "update" && before === null && op.ifSeq !== 0)
            return yield* missing(collection, op.id)

          const next =
            op.op === "update" ? yield* mergeInto(collection, op.id, before, op.data) : op.data

          yield* checkSeq(collection, op.id, before, op.ifSeq)
          yield* sized(next)
          yield* fitSchema(env, collection, next)

          const doc = written(collection, op.id, next, before)

          keep(collection, op.id, doc, born)

          return seen(doc)
        }

        default: {
          const { doc: before, born } = yield* view(data, collection, op.id, true)

          if (before === null) return yield* missing(collection, op.id)

          yield* checkSeq(collection, op.id, before, op.ifSeq)
          keep(collection, op.id, null, born)

          return seen(before)
        }
      }
    })

    const tracked: Answer = (op) => {
      const done = Deferred.makeUnsafe<void>()

      inflight.add(done)

      return answer(op).pipe(
        Effect.ensuring(
          Effect.andThen(
            Effect.sync(() => inflight.delete(done)),
            Deferred.succeed(done, undefined),
          ),
        ),
      )
    }

    return {
      answer: tracked,
      laters,
      effects,
      moves,
      overwrote: () => overwrote,
      blocked: () => blocked,
      settle: Effect.fnUntraced(function* () {
        if (inflight.size === 0) return

        const settled = yield* Runtime.idle(
          Effect.forEach([...inflight], Deferred.await).pipe(
            Runtime.holdingTimeout(Duration.millis(FUNCTION_LIMITS.ms)),
          ),
        )

        if (Option.isNone(settled))
          effects.push(`${inflight.size} calls it didn't await, still going when it ended`)
      }),
      live: (): LiveReads => ({
        docs: [...readDocs.values()].map(({ collection, id }) => ({ collection, id })),
        collections: [...readCollections.keys()],
        everything: everythingAt !== null,
      }),
      reads: () => reads,
      checked: (): RunReads => ({
        docs: [...readDocs.values()],
        collections: [...readCollections].map(([collection, v]) => ({
          collection,
          version: v,
        })),
        everything: everythingAt,
      }),
      writes: (): ReadonlyArray<RunWrite> =>
        [...pending.values()].map((p) => ({
          collection: p.collection,
          id: p.id,
          data: p.doc === null ? null : p.doc.data,
          stamp: { by: writer },
        })),
    }
  }
}
