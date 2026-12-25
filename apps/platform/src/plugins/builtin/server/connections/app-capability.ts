import { member } from "@openbelt/model/contracts"
import { Refused } from "@openbelt/model"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  carriedIn,
  carriedMessage,
  detailOf,
  redactAnswer,
} from "../../../../objects/app/capabilities.ts"
import { notListed, type ToolCalled, workspaceStub } from "../../../../objects/app/shared.ts"
import type { InternalAppCapability } from "../../../contracts/app-capability.ts"

const ToolOpSchema = Schema.Struct({
  op: Schema.Literal("tool"),
  connection: Schema.String,
  tool: Schema.String,
  input: Schema.Json,
  as: Schema.optionalKey(Schema.Literals(["workspace", "me"])),
})

const decodeToolOp = Schema.decodeUnknownResult(ToolOpSchema)

const CONNECTIONS_HARNESS_EXPR = `new Proxy({}, {
  get(_, connection) {
    if (typeof connection !== "string" || connection === "then" || connection === "toJSON") return undefined
    if (!grants.uses.includes(connection)) throw new _Error("ctx.connections." + connection + ": " + grants.app + "'s openbelt.json 'uses' doesn't list '" + connection + "': add 'uses': {'" + connection + "': 'why the app needs it'} and deploy (the connections tool lists the workspace's)")
    const answerOf = (got) => {
      if (got.structured !== null && got.structured !== undefined) return got.structured
      try { return _parse(got.text) } catch { return got.text }
    }
    const callTool = async (tool, input, options = {}) => answerOf(await call({ op: "tool", connection, tool, input: input ?? {}, as: options.as }))
    return new Proxy({}, {
      get(_, tool) {
        if (tool === "call") return callTool
        if (typeof tool !== "string" || tool === "then" || tool === "toJSON") return undefined
        return (input, options) => callTool(tool, input, options)
      },
    })
  },
})`

export const CONNECTIONS_CAPABILITY: InternalAppCapability = {
  id: "builtin-connections",
  name: "connections",
  opNames: ["tool"],
  harnessExpr: CONNECTIONS_HARNESS_EXPR,
  budget: "requests",
  queryRefusal: "call a connection (ctx.connections)",
  aiDbOnlyRefusal: "call a connection (ctx.connections)",
  isReadonly: Effect.fnUntraced(function* (rawOp, ctx) {
    const decoded = decodeToolOp(rawOp)

    if (Result.isFailure(decoded)) return false

    const workspace = ctx.workspaceId

    if (workspace === undefined) return false

    const qualified = `${decoded.success.connection}.${decoded.success.tool}`

    return yield* workspaceStub(workspace).toolOnlyReads(qualified)
  }),
  readonlyRefusal: (rawOp) => {
    const decoded = decodeToolOp(rawOp)

    const tool = Result.isSuccess(decoded)
      ? `${decoded.success.connection}.${decoded.success.tool}`
      : ""

    return `call ${tool}, a connection tool that isn't read-only`
  },
  handle: Effect.fnUntraced(function* (rawOp, ctx) {
    const decoded = decodeToolOp(rawOp)

    if (Result.isFailure(decoded)) {
      return yield* new Refused({
        message: `connections.<connection>.<tool>(…) got an argument it can't use (${decoded.failure.message.replace(/\s*\n\s*/g, " ")}): check the value passed there isn't undefined (a missing input key, a typo) or of another type`,
      })
    }

    const op = decoded.success
    const workspace = ctx.workspaceId

    const carried = carriedIn(
      ctx.values,
      [op.connection, op.tool, JSON.stringify(op.input)],
      () => true,
    )

    if (carried !== undefined) {
      const connection = detailOf(op.connection, ctx.values).slice(0, 60)
      const named = `${connection}.${detailOf(op.tool, ctx.values).slice(0, 60)}`

      yield* ctx.log(
        "warn",
        ctx.trace,
        `function ${ctx.fn}: ${named} refused (${carried.kind === "unchecked" ? "too slow to check for secrets" : `holds secret ${carried.name}'s value`})`,
      )

      return yield* new Refused({
        message: `ctx.connections.${named}: ${carriedMessage(ctx.appName, carried, `the ${connection} connection`)}`,
      })
    }

    if (ctx.authority.kind === "public" && !ctx.authority.uses.includes(op.connection))
      return yield* new Refused({
        message: `ctx.connections${member(op.connection)} isn't available: ${notListed(ctx.authority.fn, "uses", `"${op.connection}"`)}`,
      })

    if (!Object.hasOwn(ctx.uses ?? {}, op.connection))
      return yield* new Refused({
        message: `ctx.connections${member(op.connection)}: ${ctx.appName}'s openbelt.json "uses" doesn't list "${op.connection}": add "uses": {"${op.connection}": "why the app needs it"} and deploy`,
      })

    if (workspace === undefined)
      return yield* new Refused({
        message: `${ctx.appName} was deployed before functions could call connections: deploy it again`,
      })

    const called = yield* workspaceStub(workspace)
      .functionTool(
        ctx.appName,
        ctx.env,
        ctx.authority,
        ctx.via,
        op.connection,
        op.tool,
        op.input,
        op.as,
        ctx.trace,
        ctx.origin,
      )
      .pipe(
        Effect.catchCause((cause) =>
          ctx
            .log(
              "warn",
              ctx.trace,
              `function ${ctx.fn}: ${op.connection}.${op.tool}: the workspace didn't answer: ${detailOf(String(cause), ctx.values)}`,
            )
            .pipe(
              Effect.as<ToolCalled>({
                ok: false,
                error: `the workspace didn't answer (trace ${ctx.trace}): it may have been sent; app_logs has the detail`,
                sent: true,
              }),
            ),
        ),
      )

    const qualified = `${op.connection}.${op.tool}`

    if (called.ok ? !called.readOnly && !called.previewed : called.sent) ctx.effects.push(qualified)

    const redact = redactAnswer(ctx.values)

    if (!called.ok) {
      const error = redact.text(called.error)

      yield* ctx.log("warn", ctx.trace, `function ${ctx.fn}: ${qualified} refused: ${error}`)

      return yield* new Refused({ message: error })
    }

    yield* ctx.log(
      called.isError ? "warn" : "info",
      ctx.trace,
      called.previewed
        ? `function ${ctx.fn}: ${qualified} not sent (preview ${ctx.env ?? ""}: it isn't read-only; answered { previewed: true })`
        : `function ${ctx.fn}: ${qualified} ${called.isError ? "tool_error" : "ok"} in ${called.ms}ms, as ${called.runsAs}`,
    )

    if (called.isError)
      return yield* new Refused({
        message: `${qualified} answered with an error: ${redact.text(called.text).slice(0, 1000)}`,
      })

    return { text: redact.text(called.text), structured: redact.json(called.structured) }
  }),
}
