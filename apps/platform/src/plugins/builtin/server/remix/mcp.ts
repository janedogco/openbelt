import { launchUrl, hostProblem } from "@openbelt/model/hosts"
import {
  AppName,
  appNameProblem,
  onApps,
  Refused,
  type Workspace,
  WorkspaceName,
} from "@openbelt/model"
import { publicUrl } from "../../../../lib/public.ts"
import { cli, newTrace, remote, Traced } from "../../../../objects/mcp/remote.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import type { McpPackHost, McpToolPack } from "../../../contracts/mcp-pack.ts"
import { REMIX_MCP_TOOL_NAMES } from "../../../contracts/remix.ts"
import { remixWorkspaces } from "./workspace-module.ts"
import { McpServer, Tool, Toolkit } from "effect/ai"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

const RemixApp = Tool.make("remix_app", {
  description:
    "Remix an app: a new app in this workspace, the caller's own, made from another app and live at once. It copies the live version's files (functions and skills too) and the documents the caller may read, with their ids and authors; never a secret's value or a connection, and the remix isn't public until its owner makes it so. app is an app of this workspace the caller can open, or with workspace a public app of another workspace (https://<app>--<workspace>.<public host>). needs lists the secrets its functions name that the remix has no value for: set each with set_secret. Then change it like any app (app_files, deploy_app with edits).",
  parameters: Schema.Struct({
    app: AppName.annotate({ description: "The app to remix" }),
    workspace: Schema.optionalKey(WorkspaceName).annotate({
      description:
        "The workspace of a public app, when it isn't this one: the part after -- in its public address",
    }),
    as: Schema.optionalKey(AppName).annotate({
      description:
        "The remix's name. Default: the app's name with -remix (potluck-remix); give one when this workspace already has an app by that name",
    }),
  }),
  success: Traced({
    app: Schema.String,
    url: Schema.String,
    files: Schema.Number,
    docs: Schema.Number.annotate({
      description: "How many documents were copied",
    }),
    needs: Schema.Array(Schema.String).annotate({
      description: "Secrets its functions name that the remix has no value for yet",
    }),
    next: Schema.String,
  }),
  failure: Refused,
})

const RemixToolkit = Toolkit.make(
  RemixApp.annotate(
    Tool.Meta,
    cli([
      "app remix <app>",
      "Remix an app you can open, as your own (--as names it; a public app elsewhere, by its workspace)",
    ]),
  ),
)

type RemixMcpPackHost = McpPackHost & {
  readonly deployAllowed?: (() => Effect.Effect<void, Refused>) | undefined
  readonly workspaceNamed?: ((name: WorkspaceName) => Effect.Effect<Workspace>) | undefined
}

export const remixMcpPack: McpToolPack = {
  id: "remix",
  toolNames: REMIX_MCP_TOOL_NAMES,
  open: Effect.fn("remix.openMcpPack")(function* (rawHost) {
    const host: RemixMcpPackHost = rawHost
    const workspaces = yield* WorkspaceDO

    const url = (app: string) => launchUrl(host.caller().origin, app)

    const mayUse = (name: string) => {
      const me = host.caller()

      return Effect.map(
        onApps(me.apps, {
          every: () => Effect.succeed<string | undefined>(undefined),
          yours: () => workspaces.getByName(me.workspace).outsideApps("yours", me.person, [name]),
          some: (listed) => Effect.succeed(listed.includes(name) ? undefined : name),
        }),
        (outside) => outside === undefined,
      )
    }

    const handlers = RemixToolkit.toLayer({
      remix_app: Effect.fn("tool.remix_app")(function* ({ app, workspace: from, as }) {
        const trace = newTrace()

        yield* host.atLevel("live", "remix an app (the remix goes live)")
        const me = host.caller()

        const name =
          as ?? (yield* remixWorkspaces.getByName(me.workspace).remixName(app, me.workspaceName))

        const problem = appNameProblem(name) ?? hostProblem(name, me.workspaceName)

        if (problem !== undefined) return yield* new Refused({ message: problem })

        if (host.deployAllowed !== undefined) yield* host.deployAllowed()

        if (!(yield* mayUse(name))) return yield* host.outsideApps(name)

        // This workspace by its id, whatever name asked for it: a name it had before a rename is still this one, and its
        // apps are this agent's only as far as its own apps go.
        const asked =
          from === undefined || from === me.workspaceName
            ? null
            : host.workspaceNamed === undefined
              ? yield* new Refused({
                  message: "workspace directory lookup is unavailable for cross-workspace remix",
                })
              : yield* host.workspaceNamed(from)

        const there = asked === null || asked.id === me.workspace ? null : asked

        if (there !== null && host.publicHost === "")
          return yield* new Refused({
            message:
              "this OpenBelt has no public host, so no app of another workspace is public here: remix an app of this workspace (leave workspace out)",
          })

        // An app of this workspace the caller's sign-in or token doesn't reach is no source either.
        if (there === null && !(yield* mayUse(app))) return yield* host.outsideApps(app)

        const made = yield* remote(
          remixWorkspaces.getByName(me.workspace).remix(
            there === null
              ? { workspace: me.workspace, app, url: url(app) }
              : {
                  workspace: there.id,
                  app,
                  url: publicUrl(me.origin, app, there.name, host.publicHost),
                },
            name,
            { email: me.user, person: me.person },
            {
              origin: me.origin,
              workspaceName: me.workspaceName,
              reach: me.level === "all",
              apps: me.apps,
            },
            trace,
          ),
        )

        return {
          app: name,
          url: url(name),
          files: made.files,
          docs: made.docs,
          needs: made.needs,
          next: `Send the person the url.${made.needs.length === 0 ? "" : ` Its functions name ${made.needs.join(", ")}, and a remix copies no secret: call set_secret({ app: "${name}", name }) for each and give the person the link it returns, where they type the value.`} Change it like any app, checked before it goes live: app_files({ app: "${name}" }), deploy_app with edits and preview: "<change>", check_app there, then promote_app.`,
          trace,
        }
      }),
    })

    return {
      layer: McpServer.toolkit(RemixToolkit).pipe(Layer.provide(handlers)),
    }
  }),
}
