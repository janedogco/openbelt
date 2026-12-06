import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"
import {
  type Held,
  LIMITED_CANT_MANAGE,
  type Person,
  Refused,
  type WorkspaceName,
} from "@openbelt/model"
import type { Member } from "../../people/index.ts"
import { asMap, choose, type Choice, flipGroup, flipTool, toolInfoOf } from "./agent-grants.ts"
import type { WorkspaceBase } from "./context.ts"

export type SignInGrantChange =
  | {
      readonly kind: "connection"
      readonly id: string
      readonly connection: string
      readonly choice: Choice
    }
  | {
      readonly kind: "tool"
      readonly id: string
      readonly connection: string
      readonly tool: string
      readonly on: boolean
    }
  | {
      readonly kind: "tools"
      readonly id: string
      readonly connection: string
      readonly group: "read" | "edit"
      readonly on: boolean
    }

const SignInConnectionBody = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    connection: Schema.String,
    choice: Schema.Literals(["off", "read", "all", "custom"]),
  }),
)

const SignInToolBody = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    connection: Schema.String,
    tool: Schema.String,
    on: Schema.Boolean,
  }),
)

const SignInToolsBody = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    connection: Schema.String,
    group: Schema.Literals(["read", "edit"]),
    on: Schema.Boolean,
  }),
)

export const updateSignInConnectionGrant = Effect.fnUntraced(function* (
  base: WorkspaceBase,
  person: Person,
  origin: string,
  change: SignInGrantChange,
) {
  const { oauth, people, connections, directory } = base

  const signIn = (yield* oauth.signedIn(person.id)).find((g) => g.id === change.id)

  const token =
    signIn === undefined
      ? (yield* people.tokensOf(person.id)).find((t) => t.id === change.id)
      : undefined

  const held = signIn ?? token

  if (held === undefined)
    return yield* new Refused({
      message: `there's no agent sign-in or token "${change.id}" of yours: agent_signins and token_list list them`,
    })

  const views = yield* connections.view(person, directory, origin, undefined)
  const view = views.find((v) => v.connection === change.connection)

  if (view === undefined)
    return yield* new Refused({
      message: `there's no connection "${change.connection}" you can use: connections lists the ones you can use`,
    })

  const tools = toolInfoOf(view)

  const map = asMap(
    held.connections,
    held.level,
    views.map((v) => v.connection),
  )

  const next = Match.value(change).pipe(
    Match.when({ kind: "connection" }, (c) => choose(map, c.connection, c.choice, tools)),
    Match.when({ kind: "tool" }, (c) => flipTool(map, c.connection, c.tool, c.on, tools)),
    Match.when({ kind: "tools" }, (c) => flipGroup(map, c.connection, c.group, c.on, tools)),
    Match.exhaustive,
  )

  if (signIn !== undefined) {
    yield* oauth.setConnections(person.id, signIn.id, next)
  } else {
    yield* people.setTokenConnections(person.id, held.id, next)
  }

  return {
    id: held.id,
    connection: change.connection,
    grant: next[change.connection] ?? ("off" as const),
    connections: next,
  }
})

export const signInConnectionRoute = Effect.fnUntraced(function* (
  base: WorkspaceBase,
  kind: "connection" | "tool" | "tools",
  workspace: WorkspaceName,
  origin: string,
  caller: Member,
  within: Held["apps"],
  text: string,
  trace: string,
) {
  if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

  const person = yield* base.people.find(caller.id)

  if (kind === "connection") {
    const asked = yield* Schema.decodeUnknownEffect(SignInConnectionBody)(text).pipe(
      Effect.mapError(
        () =>
          new Refused({
            message:
              'send {"id":"<sign-in id>","connection":"<connection>","choice":"off" | "read" | "all" | "custom"}',
          }),
      ),
    )

    const updated = yield* updateSignInConnectionGrant(base, person, origin, {
      kind: "connection",
      ...asked,
    })

    yield* Effect.logInfo(
      `${caller.email} set sign-in ${updated.id}'s ${updated.connection} to ${JSON.stringify(updated.grant)}`,
    ).pipe(Effect.annotateLogs({ trace, workspace }))

    return {
      status: 200,
      body: { id: updated.id, connection: updated.connection, grant: updated.grant, trace },
    }
  }

  if (kind === "tool") {
    const asked = yield* Schema.decodeUnknownEffect(SignInToolBody)(text).pipe(
      Effect.mapError(
        () =>
          new Refused({
            message:
              'send {"id":"<sign-in id>","connection":"<connection>","tool":"<tool>","on":true | false}',
          }),
      ),
    )

    const updated = yield* updateSignInConnectionGrant(base, person, origin, {
      kind: "tool",
      ...asked,
    })

    yield* Effect.logInfo(
      `${caller.email} set sign-in ${updated.id}'s ${updated.connection} tool ${asked.tool} (${asked.on ? "on" : "off"})`,
    ).pipe(Effect.annotateLogs({ trace, workspace }))

    return {
      status: 200,
      body: {
        id: updated.id,
        connection: updated.connection,
        tool: asked.tool,
        on: asked.on,
        grant: updated.grant,
        trace,
      },
    }
  }

  const asked = yield* Schema.decodeUnknownEffect(SignInToolsBody)(text).pipe(
    Effect.mapError(
      () =>
        new Refused({
          message:
            'send {"id":"<sign-in id>","connection":"<connection>","group":"read" | "edit","on":true | false}',
        }),
    ),
  )

  const updated = yield* updateSignInConnectionGrant(base, person, origin, {
    kind: "tools",
    ...asked,
  })

  yield* Effect.logInfo(
    `${caller.email} set sign-in ${updated.id}'s ${updated.connection} ${asked.group} tools (${asked.on ? "on" : "off"})`,
  ).pipe(Effect.annotateLogs({ trace, workspace }))

  return {
    status: 200,
    body: {
      id: updated.id,
      connection: updated.connection,
      group: asked.group,
      on: asked.on,
      grant: updated.grant,
      trace,
    },
  }
})
