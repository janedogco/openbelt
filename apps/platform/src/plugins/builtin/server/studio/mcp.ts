import { discardStudioPreview, hasStudioDraft, linksForSave } from "./links.ts"
import { reaches } from "../../../../auth/door.ts"
import { STUDIO_SCOPE } from "../../../../auth/oauth.ts"
import { colorOfName } from "../../../../lib/colors.ts"
import {
  agentActorId,
  slugCandidatesFor,
  STUDIO_CONFIG,
  studioAgentNamespace,
  studioPreviewOf,
  StudioViewSchema,
} from "../../../../lib/studio.ts"
import { appOrigin, appUrl, launchUrl, hostProblem } from "@openbelt/model/hosts"
import { AppName, appNameProblem, Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import AppDO from "../../../../objects/app/index.ts"
import { cli, newTrace, remote, Traced } from "../../../../objects/mcp/remote.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import {
  STUDIO_MCP_TOOL_NAMES,
  type McpPackHost,
  type McpToolPack,
} from "../../../contracts/index.ts"
import { platformPlugins } from "../../../kernel/index.ts"
import { studioWorkspaces } from "./workspace-module.ts"
import { McpServer, Tool, Toolkit } from "effect/ai"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

const StudioSessionItemSchema = Schema.Struct({
  app: Schema.String,
  title: Schema.String,
  color: Schema.String,
  preview: Schema.String,
  state: Schema.Literals(["working", "draft", "archived"]),
  step: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.Number),
  stopped: Schema.Boolean,
  unsaved: Schema.Boolean,
  updatedAt: Schema.Number,
  archivedAt: Schema.NullOr(Schema.Number),
  url: Schema.String,
})

const StudioSessions = Tool.make("studio_sessions", {
  description:
    "List your active Studio drafts (building or in-progress) or archived Studio drafts (with archived: true). Each entry includes the app slug, title, color, preview environment, agent state, and Studio URL.",
  parameters: Schema.Struct({
    archived: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true: list archived Studio drafts instead of active ones (default false)",
    }),
  }),
  success: Traced({
    archived: Schema.Boolean,
    items: Schema.Array(StudioSessionItemSchema),
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "List Studio Sessions")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const StudioStatus = Tool.make("studio_status", {
  description:
    "Inspect one app's Studio draft state: the Studio agent view (idle or working, items, draftVersion), current liveVersion, hasDraft, archived flag, draftUrl, liveUrl, preview environment name, and whether AI is connected.",
  parameters: Schema.Struct({
    app: AppName,
  }),
  success: Traced({
    app: Schema.String,
    preview: Schema.String,
    view: StudioViewSchema,
    liveVersion: Schema.NullOr(Schema.String),
    hasDraft: Schema.Boolean,
    archived: Schema.Boolean,
    draftUrl: Schema.NullOr(Schema.String),
    liveUrl: Schema.String,
    aiConnected: Schema.Boolean,
    connectUrl: Schema.String,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Get Studio Draft Status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const StudioBuild = Tool.make("studio_build", {
  description:
    "Start building a new app in OpenBelt Studio from a prompt, or continue building an existing app by passing app. Allocates a unique slug when app is omitted, submits the prompt to the app's Studio agent, and returns the app slug, preview name, Studio URL, draftUrl, and current view.",
  parameters: Schema.Struct({
    prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)).annotate({
      description: "What to build or change in Studio",
    }),
    app: Schema.optionalKey(AppName).annotate({
      description:
        "App slug to build or edit; omit to automatically claim a unique slug derived from prompt",
    }),
  }),
  success: Traced({
    app: Schema.String,
    color: Schema.String,
    preview: Schema.String,
    url: Schema.String,
    draftUrl: Schema.String,
    view: StudioViewSchema,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Build App in Studio")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const StudioSay = Tool.make("studio_say", {
  description:
    'Send a follow-up prompt to an app\'s Studio agent. When the agent is already working, busy defaults to "queue" (runs after the current turn) or "steer" (redirects the running turn).',
  parameters: Schema.Struct({
    app: AppName,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)).annotate({
      description: "Message or change request for the Studio agent",
    }),
    busy: Schema.optionalKey(Schema.Literals(["steer", "queue"])).annotate({
      description:
        'How to handle an in-progress turn: "queue" (default, run next) or "steer" (redirect now)',
    }),
  }),
  success: Traced({
    app: Schema.String,
    submission: Schema.String,
    preview: Schema.String,
    draftUrl: Schema.String,
    view: StudioViewSchema,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Send Message to Studio Agent")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const StudioStop = Tool.make("studio_stop", {
  description: "Stop an in-progress Studio agent turn on an app draft and return the latest view.",
  parameters: Schema.Struct({
    app: AppName,
  }),
  success: Traced({
    app: Schema.String,
    view: StudioViewSchema,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Stop Studio Agent")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const StudioSave = Tool.make("studio_save", {
  description:
    "Promote an app's Studio draft preview version to live. Refused if no draft exists yet or if the app's live version changed since the draft was branched.",
  parameters: Schema.Struct({
    app: AppName,
  }),
  success: Traced({
    app: Schema.String,
    version: Schema.String,
    previous: Schema.NullOr(Schema.String),
    liveUrl: Schema.String,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Save Studio Draft Live")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const StudioDiscard = Tool.make("studio_discard", {
  description:
    "Discard an unsaved Studio draft on an app that already has a live version, leaving the live version untouched. For an app with no live version yet, use studio_archive or studio_delete instead.",
  parameters: Schema.Struct({
    app: AppName,
  }),
  success: Traced({
    discarded: Schema.String,
    liveUrl: Schema.String,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Discard Studio Draft")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const StudioArchive = Tool.make("studio_archive", {
  description:
    "Archive an unsaved Studio draft so it moves out of your active drafts list without deleting its session or preview files. Refused if no draft exists or if the app already has a live version.",
  parameters: Schema.Struct({
    app: AppName,
  }),
  success: Traced({
    archived: Schema.String,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Archive Studio Draft")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const StudioRestore = Tool.make("studio_restore", {
  description: "Restore an archived Studio draft back into your active drafts list.",
  parameters: Schema.Struct({
    app: AppName,
  }),
  success: Traced({
    restored: Schema.String,
    url: Schema.String,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Restore Archived Studio Draft")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const StudioDelete = Tool.make("studio_delete", {
  description:
    "Permanently delete an unsaved Studio draft and free its app slug. Refused if the app already has a live version (use app_delete for live apps).",
  parameters: Schema.Struct({
    app: AppName,
  }),
  success: Traced({
    deleted: Schema.String,
  }),
  failure: Refused,
})
  .annotate(Tool.Title, "Delete Unsaved Studio Draft")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const formatSayFailure = (
  code: "needs_token" | "denied",
  message: string,
  connectUrl: string | null,
) =>
  code === "needs_token" && connectUrl !== null ? `${message} Connect AI at ${connectUrl}` : message

const StudioToolkit = Toolkit.make(
  StudioSessions.annotate(
    Tool.Meta,
    cli([
      "studio list",
      "Active or archived Studio drafts for your account (--archived for archived drafts)",
    ]),
  ),
  StudioStatus.annotate(
    Tool.Meta,
    cli([
      "studio info <app>",
      "Inspect a Studio draft: agent state, draft and live versions, URLs, and AI status",
    ]),
  ),
  StudioBuild.annotate(
    Tool.Meta,
    cli([
      "studio build <prompt...>",
      "Start building a new app in Studio, or continue an app draft (--app names it)",
    ]),
  ),
  StudioSay.annotate(
    Tool.Meta,
    cli([
      "studio say <app> <text...>",
      "Send a follow-up prompt to a Studio draft agent (--busy steer|queue)",
    ]),
  ),
  StudioStop.annotate(
    Tool.Meta,
    cli(["studio stop <app>", "Stop a running Studio agent turn on an app draft"]),
  ),
  StudioSave.annotate(
    Tool.Meta,
    cli(["studio save <app>", "Promote a Studio draft preview to the app's live version"]),
  ),
  StudioDiscard.annotate(
    Tool.Meta,
    cli([
      "studio discard <app>",
      "Discard an unsaved Studio draft on an app that already has a live version",
    ]),
  ),
  StudioArchive.annotate(
    Tool.Meta,
    cli(["studio archive <app>", "Archive an unsaved Studio draft out of your active drafts"]),
  ),
  StudioRestore.annotate(
    Tool.Meta,
    cli(["studio restore <app>", "Restore an archived Studio draft back to your active drafts"]),
  ),
  StudioDelete.annotate(
    Tool.Meta,
    cli(["studio delete <app>", "Permanently delete an unsaved Studio draft"]),
  ),
)

const openStudioPack = Effect.fn("plugin.studio.mcp")(function* (host: McpPackHost) {
  const apps = yield* AppDO
  const workspaces = yield* WorkspaceDO
  const studioConfig = yield* STUDIO_CONFIG.pipe(Effect.orDie)
  const { caller, atLevel, outsideApps } = host
  const workspace = () => workspaces.getByName(caller().workspace)
  const studioWorkspace = () => studioWorkspaces.getByName(caller().workspace)
  const agents = studioAgentNamespace()

  const ensureStudioEnabled = Effect.fnUntraced(function* () {
    const me = caller()

    if (!platformPlugins.ai().enabled) {
      yield* new Refused({
        message: 'OpenBelt Studio requires the "ai" plugin, which is disabled on this server.',
      })
    }

    if (!platformPlugins.studio().enabledFor(studioConfig, me.workspaceName)) {
      yield* new Refused({
        message: `OpenBelt Studio is not enabled for workspace "${me.workspaceName}". Enable it with OPENBELT_STUDIO=on or add "${me.workspaceName}" to OPENBELT_STUDIO.`,
      })
    }

    if (me.scopes !== undefined && !me.scopes.includes(STUDIO_SCOPE)) {
      yield* new Refused({
        message: `Using Studio requires a token granted the "${STUDIO_SCOPE}" scope.`,
      })
    }
  })

  const ensureManageOrDraft = Effect.fnUntraced(function* (appName: string) {
    const me = caller()
    const standing = yield* workspace().appStanding(appName, me.person, me.apps)

    if (standing !== null) {
      if (!standing.reached) return yield* outsideApps(appName)

      if (standing.standing !== "manage") {
        return yield* new Refused({
          message: `Only the owner of "${appName}" or a workspace admin can edit it in Studio.`,
        })
      }

      return standing.record
    }

    const problem = appNameProblem(appName) ?? hostProblem(appName, me.workspaceName)

    if (problem !== undefined) return yield* new Refused({ message: problem })

    if (!reaches(me.apps, { id: me.person, email: me.user }, appName, null)) {
      return yield* outsideApps(appName)
    }

    return null
  })

  const handlers = StudioToolkit.toLayer({
    studio_sessions: Effect.fn("tool.studio_sessions")(function* ({
      archived,
    }: typeof StudioSessions.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()

      const me = caller()
      const holder = workspace()
      const studioHolder = studioWorkspace()

      if (archived === true) {
        const rows = (yield* studioHolder.studioArchivedFor(me.user)).filter((row) =>
          reaches(me.apps, { id: me.person, email: me.user }, row.app, null),
        )

        return {
          archived: true,
          items: rows.map((row) => ({
            app: row.app,
            title: row.title !== null && row.title.trim() !== "" ? row.title.trim() : row.app,
            color:
              row.color !== null && /^#[0-9a-f]{6}$/i.test(row.color)
                ? row.color
                : colorOfName(row.app),
            preview: row.preview,
            state: "archived" as const,
            step: null,
            startedAt: null,
            stopped: false,
            unsaved: true,
            updatedAt: row.updatedAt,
            archivedAt: row.archivedAt,
            url: `/d/${encodeURIComponent(row.app)}`,
          })),
          trace,
        }
      }

      const tracked = (yield* studioHolder.studioSessions(me.person)).filter((row) =>
        reaches(me.apps, { id: me.person, email: me.user }, row.app, null),
      )

      if (tracked.length === 0) return { archived: false, items: [], trace }

      const inspected = yield* Runtime.away(
        Effect.forEach(
          tracked,
          (row) =>
            Effect.gen(function* () {
              const stub = agents.getByName(agentActorId(me.workspace, me.person, row.app))

              const [record, agentView] = yield* Effect.all(
                [holder.app(row.app), stub.view().pipe(Effect.orElseSucceed(() => null))],
                { concurrency: 2 },
              )

              if (agentView === null) return null

              let liveVersion: string | null = null
              let previewVersion: string | null = null
              let appColor = colorOfName(row.app)
              let appTitle = row.app

              if (record !== null) {
                const appStub = apps.getByName(record.id)

                const [panelInfo, prevVersion, cfg] = yield* Effect.all(
                  [
                    appStub.panel(false).pipe(Effect.orElseSucceed(() => null)),
                    appStub.envVersion(row.preview).pipe(Effect.orElseSucceed(() => undefined)),
                    appStub.config().pipe(Effect.orElseSucceed(() => null)),
                  ],
                  { concurrency: 3 },
                )

                liveVersion = panelInfo?.live?.version ?? null
                previewVersion = prevVersion ?? null

                if (cfg?.color !== undefined && /^#[0-9a-f]{6}$/i.test(cfg.color))
                  appColor = cfg.color

                if (cfg?.title !== undefined && cfg.title.trim() !== "") appTitle = cfg.title.trim()
              }

              const building = agentView.state === "working"

              const hasLive = liveVersion !== null

              const hasDraft = yield* hasStudioDraft(
                holder,
                record,
                row.preview,
                previewVersion,
                liveVersion,
                agentView.draftVersion,
              )

              if (!building && hasLive && !hasDraft) return null

              if (!building && !hasLive && !hasDraft && agentView.items.length === 0) return null

              return {
                app: row.app,
                title: appTitle,
                color: appColor,
                preview: row.preview,
                state: building ? ("working" as const) : ("draft" as const),
                step: building ? (agentView.step ?? "Building…") : null,
                startedAt: building ? agentView.startedAt : null,
                stopped: !building && agentView.ended !== null,
                unsaved: !hasLive,
                updatedAt: row.updatedAt,
                archivedAt: null,
                url: `/d/${encodeURIComponent(row.app)}`,
              }
            }),
          { concurrency: 6 },
        ),
      )

      const items = inspected
        .filter((x) => x !== null)
        .toSorted((a, b) => {
          if (a.state !== b.state) return a.state === "working" ? -1 : 1

          return b.updatedAt - a.updatedAt
        })

      return { archived: false, items, trace }
    }),

    studio_status: Effect.fn("tool.studio_status")(function* ({
      app,
    }: typeof StudioStatus.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()

      const record = yield* ensureManageOrDraft(app)
      const me = caller()
      const preview = studioPreviewOf(me.person, app)
      const stub = agents.getByName(agentActorId(me.workspace, me.person, app))

      const view = yield* stub.view()

      const aiResolved = yield* platformPlugins
        .ai()
        .resolveAgent(me.workspace, me.user, me.origin, `/d/${encodeURIComponent(app)}`)

      const archived = yield* studioWorkspace().studioIsArchived(me.person, app)

      let liveVersion: string | null = null
      let previewVersion: string | null = null

      if (record !== null) {
        const appStub = apps.getByName(record.id)
        const liveInfo = yield* appStub.panel(false).pipe(Effect.orElseSucceed(() => null))

        const prevVersion = yield* appStub
          .envVersion(preview)
          .pipe(Effect.orElseSucceed(() => undefined))

        liveVersion = liveInfo?.live?.version ?? null
        previewVersion = prevVersion ?? null
      }

      const activePreview = view.preview ?? preview
      const draftVersion = previewVersion ?? view.draftVersion

      const hasDraft = yield* hasStudioDraft(
        workspace(),
        record,
        preview,
        previewVersion,
        liveVersion,
        view.draftVersion,
      )

      return {
        app,
        preview: activePreview,
        view: {
          ...view,
          app,
          preview: activePreview,
          draftVersion,
        },
        liveVersion,
        hasDraft,
        archived,
        draftUrl:
          draftVersion === null
            ? null
            : `${appOrigin(me.origin, app)}/_preview/${encodeURIComponent(activePreview)}/`,
        liveUrl: launchUrl(me.origin, app),
        aiConnected: aiResolved.ok,
        connectUrl: aiResolved.connectUrl,
        trace,
      }
    }),

    studio_build: Effect.fn("tool.studio_build")(function* ({
      prompt,
      app: requestedApp,
    }: typeof StudioBuild.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("draft", "build an app in Studio")

      const me = caller()
      const studioHolder = studioWorkspace()

      let chosenApp = requestedApp ?? ""
      let reservedNewSlug = false

      if (requestedApp !== undefined) {
        yield* ensureManageOrDraft(requestedApp)
      } else {
        if (me.apps !== "every" && me.apps !== "yours") {
          return yield* new Refused({
            message:
              'This API token is scoped to specific apps; pass an allowed "app" name to build.',
          })
        }

        const candidates = slugCandidatesFor(me.person, prompt)
        const claimed = yield* studioHolder.studioClaimSlug(me.person, candidates)

        if (claimed === null) {
          return yield* new Refused({
            message: "Could not allocate a unique app name. Pass an explicit app name.",
          })
        }

        chosenApp = claimed.app
        reservedNewSlug = true
      }

      const stub = agents.getByName(agentActorId(me.workspace, me.person, chosenApp))
      const requestId = `build-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      const said = yield* remote(
        stub.say(
          {
            workspace: { id: me.workspace, name: me.workspaceName },
            app: chosenApp,
            searchApps: me.apps,
            person: { id: me.person, email: me.user },
            origin: me.origin,
          },
          prompt,
          requestId,
          "queue",
        ),
      ).pipe(
        Effect.tapError(() =>
          reservedNewSlug
            ? studioHolder.studioClear(me.person, chosenApp).pipe(Effect.ignore)
            : Effect.void,
        ),
      )

      if (!said.ok) {
        if (reservedNewSlug) yield* studioHolder.studioClear(me.person, chosenApp)

        return yield* new Refused({
          message: formatSayFailure(said.code, said.message, said.connectUrl),
        })
      }

      yield* studioHolder.studioTouch(me.person, chosenApp, said.preview)

      return {
        app: chosenApp,
        color: colorOfName(chosenApp),
        preview: said.preview,
        url: `/d/${encodeURIComponent(chosenApp)}`,
        draftUrl: `${appOrigin(me.origin, chosenApp)}/_preview/${encodeURIComponent(said.preview)}/`,
        view: said.view,
        trace,
      }
    }),

    studio_say: Effect.fn("tool.studio_say")(function* ({
      app,
      text,
      busy,
    }: typeof StudioSay.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("draft", `edit ${app} in Studio`)
      yield* ensureManageOrDraft(app)

      const me = caller()
      const studioHolder = studioWorkspace()
      const stub = agents.getByName(agentActorId(me.workspace, me.person, app))
      const requestId = `say-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      const said = yield* remote(
        stub.say(
          {
            workspace: { id: me.workspace, name: me.workspaceName },
            app,
            searchApps: me.apps,
            person: { id: me.person, email: me.user },
            origin: me.origin,
          },
          text,
          requestId,
          busy ?? "queue",
        ),
      )

      if (!said.ok) {
        return yield* new Refused({
          message: formatSayFailure(said.code, said.message, said.connectUrl),
        })
      }

      yield* studioHolder.studioTouch(me.person, app, said.preview)

      return {
        app,
        submission: said.submission,
        preview: said.preview,
        draftUrl: `${appOrigin(me.origin, app)}/_preview/${encodeURIComponent(said.preview)}/`,
        view: said.view,
        trace,
      }
    }),

    studio_stop: Effect.fn("tool.studio_stop")(function* ({
      app,
    }: typeof StudioStop.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("draft", `stop Studio on ${app}`)
      yield* ensureManageOrDraft(app)

      const me = caller()
      const stub = agents.getByName(agentActorId(me.workspace, me.person, app))
      const view = yield* stub.stop()

      return { app, view, trace }
    }),

    studio_save: Effect.fn("tool.studio_save")(function* ({
      app,
    }: typeof StudioSave.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("live", `save ${app} live from Studio`)

      const record = yield* ensureManageOrDraft(app)

      if (record === null) {
        return yield* new Refused({ message: `"${app}" has no draft deployed yet.` })
      }

      const me = caller()
      const holder = workspace()
      const preview = studioPreviewOf(me.person, app)
      const appStub = apps.getByName(record.id)

      const prevVersion = yield* appStub
        .envVersion(preview)
        .pipe(Effect.orElseSucceed(() => undefined))

      if (prevVersion === undefined) {
        return yield* new Refused({
          message: `No draft version found in preview "${preview}".`,
        })
      }

      const moved = yield* appStub.movedSince(prevVersion)

      if (moved !== undefined) {
        return yield* new Refused({
          message: `"${app}" was updated live (${moved.live} by ${moved.by}) since this draft was based on ${moved.anchor ?? "nothing live"}. Update your draft on top of live before saving.`,
        })
      }

      const beforePublish = yield* platformPlugins.hooks.triggerAway("deploy.before", {
        workspace: me.workspaceName,
        workspaceId: me.workspace,
        app,
        env: "live",
        by: me.user,
      })

      if (beforePublish.denyReason !== undefined) {
        return yield* new Refused({ message: beforePublish.denyReason })
      }

      const links = yield* linksForSave(holder, record.id, preview, me.person, me.apps)

      if (links.error !== undefined) return yield* new Refused({ message: links.error })

      const promoted = yield* remote(
        appStub.promote(prevVersion, me.user, trace, me.level === "all"),
      )

      if (links.apps) yield* holder.publishReach(record.id, links.apps)
      const { description } = yield* appStub.config()

      if (description !== undefined) yield* holder.describe(app, description)

      yield* appStub.shootSoon(appUrl(me.origin, app))
      yield* studioWorkspace().studioClear(me.person, app)
      yield* studioWorkspace().studioClearArchived(app)

      yield* platformPlugins.hooks.fire("deploy.after", {
        workspace: me.workspaceName,
        workspaceId: me.workspace,
        app,
        version: promoted.version,
        env: "live",
        by: me.user,
      })

      return {
        app,
        version: promoted.version,
        previous: promoted.previous,
        liveUrl: launchUrl(me.origin, app),
        trace,
      }
    }),

    studio_discard: Effect.fn("tool.studio_discard")(function* ({
      app,
    }: typeof StudioDiscard.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("draft", `discard Studio draft for ${app}`)

      const record = yield* ensureManageOrDraft(app)
      const me = caller()
      const holder = workspace()
      const preview = studioPreviewOf(me.person, app)
      const stub = agents.getByName(agentActorId(me.workspace, me.person, app))

      let hasLive = false

      if (record !== null) {
        const liveInfo = yield* apps
          .getByName(record.id)
          .panel(false)
          .pipe(Effect.orElseSucceed(() => null))

        hasLive = liveInfo?.live?.version !== undefined && liveInfo.live.version !== null
      }

      if (record === null || !hasLive) {
        return yield* new Refused({
          message: `"${app}" has no saved version yet; archive or delete the draft instead.`,
        })
      }

      yield* stub.archive()
      yield* discardStudioPreview(holder, record.id, preview, trace)
      yield* studioWorkspace().studioClear(me.person, app)

      return {
        discarded: app,
        liveUrl: launchUrl(me.origin, app),
        trace,
      }
    }),

    studio_archive: Effect.fn("tool.studio_archive")(function* ({
      app,
    }: typeof StudioArchive.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("draft", `archive Studio draft for ${app}`)

      const record = yield* ensureManageOrDraft(app)
      const me = caller()
      const studioHolder = studioWorkspace()
      const preview = studioPreviewOf(me.person, app)
      const stub = agents.getByName(agentActorId(me.workspace, me.person, app))

      const hasSession = yield* studioHolder.studioHasSession(me.person, app)
      const draftMeta = yield* stub.meta()

      if (!hasSession && draftMeta === null) {
        return yield* new Refused({
          message: `No Studio draft found for "${app}".`,
        })
      }

      if (record !== null) {
        const liveInfo = yield* apps
          .getByName(record.id)
          .panel(false)
          .pipe(Effect.orElseSucceed(() => null))

        if (liveInfo?.live?.version !== undefined && liveInfo.live.version !== null) {
          return yield* new Refused({
            message: `"${app}" is already saved and can't be archived from the draft strip.`,
          })
        }
      }

      yield* stub.stop()
      yield* studioHolder.studioArchive(me.person, app, preview)

      return { archived: app, trace }
    }),

    studio_restore: Effect.fn("tool.studio_restore")(function* ({
      app,
    }: typeof StudioRestore.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("draft", `restore Studio draft for ${app}`)
      yield* ensureManageOrDraft(app)

      const me = caller()

      yield* studioWorkspace().studioRestore(me.person, app)

      return {
        restored: app,
        url: `/d/${encodeURIComponent(app)}`,
        trace,
      }
    }),

    studio_delete: Effect.fn("tool.studio_delete")(function* ({
      app,
    }: typeof StudioDelete.parametersSchema.Type) {
      const trace = newTrace()

      yield* ensureStudioEnabled()
      yield* atLevel("live", `delete Studio draft for ${app}`)

      const record = yield* ensureManageOrDraft(app)
      const me = caller()
      const holder = workspace()
      const stub = agents.getByName(agentActorId(me.workspace, me.person, app))

      if (record !== null) {
        const liveInfo = yield* apps
          .getByName(record.id)
          .panel(false)
          .pipe(Effect.orElseSucceed(() => null))

        if (liveInfo?.live?.version !== undefined && liveInfo.live.version !== null) {
          return yield* new Refused({
            message: `"${app}" is already saved and can't be deleted from Studio drafts.`,
          })
        }
      }

      yield* stub.archive()
      yield* studioWorkspace().studioClear(me.person, app)

      if (record !== null) {
        const deleted = yield* remote(
          holder.deleteApp(app, { email: me.user, name: me.user }, trace, { permanent: true }),
        ).pipe(
          Effect.as({ ok: true as const }),
          Effect.catchTag("Refused", (e) =>
            Effect.succeed({ ok: false as const, error: e.message }),
          ),
        )

        if (!deleted.ok && (yield* holder.app(app)) !== null) {
          return yield* new Refused({ message: deleted.error })
        }
      }

      return { deleted: app, trace }
    }),
  })

  return {
    layer: Layer.effectDiscard(McpServer.registerToolkit(StudioToolkit)).pipe(
      Layer.provide(handlers),
    ),
  }
})

export const studioMcpPack: McpToolPack = {
  id: "studio",
  toolNames: [...STUDIO_MCP_TOOL_NAMES],
  readonlyToolNames: ["studio_sessions", "studio_status"],
  open: openStudioPack,
}
