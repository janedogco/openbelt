import { AppName, NetworkHost, Refused, SecretName } from "@openbelt/model"
import { McpSchema, McpServer, Tool } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { type McpContext } from "./context.ts"
import {
  cli,
  elicitActionOf,
  elicitUrl,
  newTrace,
  remote,
  supportsUrlElicitation,
  supportsUrlElicitation2025,
  toolError,
  Traced,
  urlElicitationErrorResult,
} from "./remote.ts"

export const SetSecret = Tool.make("set_secret", {
  description:
    'Get the link where a person gives an app a secret its functions send (an API key). You never hold the value: give the person url, say it keeps the key out of this chat, and wait until they say it is saved. Never ask for the value or send one (a value is refused). First list the secret in openbelt.json "secrets" ({ "MAPS_API_KEY": "what it\'s for" }) and its API\'s host in "network", and deploy; code writes ctx.secrets.MAPS_API_KEY, a placeholder filled in on the way out. The value is sealed, never shown again, and goes only to the hosts it was set for (hosts). set says whether it has a value now. value: null removes it. Only the app\'s owner or a workspace admin.',
  parameters: Schema.Struct({
    app: AppName,
    name: SecretName,
    value: Schema.optionalKey(Schema.NullOr(Schema.String)).annotate({
      description:
        "Only null, to remove the secret. Never the secret itself: the person types it at url",
    }),
    hosts: Schema.optionalKey(Schema.Array(NetworkHost)).annotate({
      description:
        'The only hosts it may be sent to, e.g. ["api.example.com"], carried in url. Default: where the live openbelt.json sends it now (its "hosts", else "network"); an openbelt.json deployed later that sends it anywhere else stops it until it\'s set again',
    }),
  }),
  success: Traced({
    app: Schema.String,
    name: Schema.String,
    set: Schema.Boolean.annotate({ description: "Whether it has a value now" }),
    at: Schema.NullOr(Schema.String),
    about: Schema.NullOr(Schema.String).annotate({
      description:
        "Its line in the live openbelt.json \"secrets\" (null: not listed there yet, so functions can't read it and the page can't set it)",
    }),
    hosts: Schema.NullOr(Schema.Array(Schema.String)).annotate({
      description: "The only hosts a value set at url goes to (null: removed, or not listed yet)",
    }),
    url: Schema.String.annotate({
      description: "The page where the person types the value: give it to them as it is",
    }),
    next: Schema.String,
  }),
  failure: Refused,
})

const setSecretInput = Schema.decodeUnknownSync(McpSchema.ToolJson)(
  Schema.toJsonSchemaDocument(SetSecret.parametersSchema).schema,
)

const setSecretOutput = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(SetSecret.successSchema).schema,
)

const decodeSetSecret = Schema.decodeUnknownEffect(SetSecret.parametersSchema)

const encodeSetSecret = Schema.encodeSync(SetSecret.successSchema)

const setSecretReply = (value: typeof SetSecret.successSchema.Type) => {
  const encoded = encodeSetSecret(value)

  return new McpSchema.CallToolResult({
    structuredContent: encoded,
    content: [{ type: "text", text: JSON.stringify(encoded) }],
  })
}

export const openSecretToolHandlers = (ctx: McpContext) => {
  const { caller, through, appOf } = ctx

  const setSecretTool = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer

      yield* registry.addTool({
        tool: new McpSchema.Tool({
          name: SetSecret.name,
          _meta: cli([
            "app secret <app> <name>",
            "The link where a person sets a secret an app's functions send",
            { secretEndpoint: "/_me/apps/{app}/secrets/{name}" },
          ]),
          description: Tool.getDescription(SetSecret),
          inputSchema: setSecretInput,
          outputSchema: setSecretOutput,
        }),
        annotations: Context.empty(),
        handle: Effect.fn("tool.set_secret")(function* (payload) {
          const trace = newTrace()
          const request = yield* McpSchema.McpRequestContext

          return yield* decodeSetSecret(payload ?? {}).pipe(
            Effect.mapError(
              (e) =>
                new Refused({
                  message: `set_secret's arguments don't fit its parameters: ${e.message.replaceAll(/\s*\n\s*/g, " ")}`,
                }),
            ),
            Effect.flatMap((params) =>
              Effect.gen(function* () {
                const { target, me } = yield* appOf(params.app)

                yield* through(params.app, me, "reach", undefined, "set or remove its secrets")

                const link = `${caller().origin}/secrets/${params.app}/${params.name}${params.hosts === undefined ? "" : `?hosts=${params.hosts.join(",")}`}`

                if (Predicate.isString(params.value))
                  return yield* new Refused({
                    message: `set_secret takes no value, so the one you sent was not stored: an agent never holds a secret. Give the person this link, where they type it themselves, and tell them it keeps the key out of this chat: ${link}. If the value came from them in this chat, tell them to make a new key, because this one is in the transcript.`,
                  })

                if (params.value === null) {
                  const gone = yield* remote(
                    target.setSecret(params.name, null, caller().user, trace, params.hosts),
                  )

                  return setSecretReply({
                    app: params.app,
                    name: params.name,
                    set: false,
                    at: null,
                    about: gone.about,
                    hosts: null,
                    url: link,
                    next: `${params.name} is removed: ctx.secrets.${params.name} now throws. To set it again, give the person url.`,
                    trace,
                  })
                }

                const facts = yield* target.secretFacts(params.name, params.hosts)
                const action = elicitActionOf(request, "secret")

                if (action === undefined && facts.hosts !== null && facts.set === null) {
                  const prompt = `Set ${params.name} for ${params.app} in OpenBelt (keeps the secret out of chat):`

                  if (supportsUrlElicitation(request)) {
                    return elicitUrl(
                      "secret",
                      prompt,
                      link,
                      JSON.stringify({ app: params.app, name: params.name }),
                    )
                  }

                  if (supportsUrlElicitation2025(request)) {
                    return urlElicitationErrorResult(prompt, link)
                  }
                }

                const next =
                  facts.hosts === null
                    ? `${params.app}'s live openbelt.json doesn't list ${params.name} under "secrets" yet, so the page can't set it: add "secrets": { "${params.name}": "what it's for" } and its API's host in "network", deploy, then give the person url.`
                    : action === "accept"
                      ? facts.set !== null
                        ? `${params.name} is saved and ready for ${params.app}'s functions.`
                        : `${params.name} is not saved yet. Give the person url so they can save it in OpenBelt, then try again.`
                      : action === "decline"
                        ? `The person declined to set ${params.name}. Ask if they want to set it later at url.`
                        : `Give the person url. Tell them it keeps the key out of this chat, so you never see it, and to say when it is saved. Never ask for the key.${facts.set === null ? "" : " It has a value now: the page replaces or removes it."}`

                return setSecretReply({
                  app: params.app,
                  name: params.name,
                  set: facts.set !== null,
                  at: facts.set?.at ?? null,
                  about: facts.about,
                  hosts: facts.hosts,
                  url: link,
                  next,
                  trace,
                })
              }),
            ),
            Effect.catchTag("Refused", (e) =>
              Effect.succeed(toolError(`${e.message} (trace ${trace})`)),
            ),
            Effect.catchDefect((defect) =>
              Effect.logError(`set_secret failed (trace ${trace})`, defect).pipe(
                Effect.as(
                  toolError(
                    `set_secret failed inside the platform. Try again; if it keeps failing, report trace ${trace}`,
                  ),
                ),
              ),
            ),
          )
        }),
      })
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer))

  return { setSecretTool }
}
