import { DeviceTarget } from "../lib/device-apps.ts"
import { cappedBody } from "../objects/app/index.ts"
import { AppCategory } from "@openbelt/model/categories"
import { appUrl } from "@openbelt/model/hosts"
import { crossOrigin, json } from "../lib/http.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { type Viewer, type Workspace } from "@openbelt/model"
import { type GatewayContext } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** The preview environment History previews an app's versions in: one per person and app, so no other app's preview is in it. */
const historyEnv = (email: string, app: string) =>
  Effect.promise(async () => {
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${email}\n${app}`)),
    )

    return `history-${Array.from(digest.slice(0, 5), (b) => b.toString(16).padStart(2, "0")).join("")}`
  })

const DeleteAsk = Schema.fromJsonString(Schema.Struct({ form: Schema.String }))

const TrashRestoreAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    id: Schema.String,
    as: Schema.optionalKey(Schema.String),
  }),
)

const TrashPurgeAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    id: Schema.String,
  }),
)

const PinAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    pinned: Schema.Boolean,
    target: Schema.optionalKey(DeviceTarget),
  }),
)

const ClassifyAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    category: Schema.optionalKey(Schema.Union([AppCategory, Schema.Literal("auto"), Schema.Null])),
    tags: Schema.optionalKey(
      Schema.Union([Schema.Array(Schema.String), Schema.Literal("auto"), Schema.Null]),
    ),
  }),
)

export const openGatewayPanelActions = (ctx: GatewayContext) => {
  const { apps, workspaces, session, runOperation } = ctx

  /**
   * From the panel's History, by the app's owner or a workspace admin: an earlier version run as it is in the viewer's own
   * preview environment over a copy of live data (`shown`), or made live (`chosen`), as promote_app({ app, version }) does.
   */
  const versionChanged = Effect.fn("gateway.versionChanged")(function* (
    workspace: Workspace,
    url: URL,
    name: string,
    viewer: Viewer,
    asked: {
      readonly shown: string | undefined
      readonly chosen: string | undefined
      readonly from: string | undefined
    },
    trace: string,
  ) {
    const holder = workspaces.getByName(workspace.id)

    return yield* Effect.gen(function* () {
      const found = yield* holder.panelOf(name, viewer)

      if (found === null || found.access !== "manage")
        return json(
          {
            error: `Only the owner of "${name}" or a workspace admin can preview its versions or make one live.`,
            code: "denied",
            trace,
          },
          403,
        )

      const app = apps.getByName(found.record.id)

      if (asked.chosen !== undefined) {
        const live = (yield* app.panel(false)).live

        if (asked.from !== undefined && live !== null && live.version !== asked.from)
          return json(
            {
              error: `${live.by} made another version of "${name}" live since this panel loaded, so nothing changed. Reload to see it.`,
              code: "conflict",
              trace,
            },
            409,
          )

        const beforePromote = yield* platformPlugins.hooks.trigger("deploy.before", {
          workspace: workspace.name,
          workspaceId: workspace.id,
          app: name,
          env: "live",
          by: viewer.email,
        })

        if (beforePromote.denyReason !== undefined)
          return json({ error: beforePromote.denyReason, code: "denied", trace }, 403)

        const { version, previous } = yield* app.promote(asked.chosen, viewer.email, trace, true)
        const { description } = yield* app.config()

        if (description !== undefined) yield* holder.describe(name, description)

        // A new live version, as promote_app's: its picture and link preview cards are taken again.
        yield* app.shootSoon(appUrl(url.origin, name))

        yield* platformPlugins.hooks.fire("deploy.after", {
          workspace: workspace.name,
          workspaceId: workspace.id,
          app: name,
          version,
          env: "live",
          by: viewer.email,
        })

        return json({ version, previous, trace })
      }

      const env = yield* historyEnv(viewer.email, name)

      const { version, seeded } = yield* app.preview(
        name,
        env,
        asked.shown ?? "",
        viewer.email,
        trace,
      )

      yield* holder.join(env, found.record.id, viewer.email, "Versions previewed from History")

      return json({ version, previewUrl: `/_preview/${env}/`, seeded, trace })
    }).pipe(
      Effect.catchTags({
        Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
      }),
    )
  })

  /** POST /<app>/_delete from the Apps page: its owner or a workspace admin deletes the app, with all it holds. */
  const appDeleted = Effect.fn("gateway.appDeleted")(function* (
    workspace: Workspace,
    url: URL,
    name: string,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Delete an app from the Apps page on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(DeleteAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        { error: 'Send {"form": "<the page\'s form token>"}.', code: "invalid", trace },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    return yield* workspaces
      .getByName(workspace.id)
      .deleteApp(name, viewer, trace)
      .pipe(
        Effect.map((deleted) =>
          json({ deleted: deleted.name, id: deleted.id, purgeAt: deleted.purgeAt, trace }),
        ),
        Effect.catchTags({
          Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  /** POST /_trash/restore from the Apps page or Undo toast: restore a soft-deleted app from Trash. */
  const appRestored = Effect.fn("gateway.appRestored")(function* (
    workspace: Workspace,
    url: URL,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Restore an app from OpenBelt on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(TrashRestoreAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        { error: 'Send {"form": "<token>", "id": "<app id or name>"}.', code: "invalid", trace },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const answer = yield* runOperation(
      workspace,
      viewer,
      "app_restore",
      asked.value.as === undefined
        ? { app: asked.value.id }
        : { app: asked.value.id, as: asked.value.as },
      trace,
      url.origin,
    )

    return json(answer.body, answer.status)
  })

  /** POST /_trash/purge from the Trash tab: permanently destroy a soft-deleted app right now. */
  const appPurged = Effect.fn("gateway.appPurged")(function* (
    workspace: Workspace,
    url: URL,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Permanently delete an app from OpenBelt on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(TrashPurgeAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        { error: 'Send {"form": "<token>", "id": "<app id or name>"}.', code: "invalid", trace },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const answer = yield* runOperation(
      workspace,
      viewer,
      "app_purge",
      { app: asked.value.id, confirm: asked.value.id },
      trace,
      url.origin,
    )

    return json(answer.body, answer.status)
  })

  /** POST /a/<app>/_pin from the launcher to star or unstar an app. */
  const appPinned = Effect.fn("gateway.appPinned")(function* (
    workspace: Workspace,
    url: URL,
    name: string,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Star an app from OpenBelt on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(PinAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        {
          error: 'Send {"form": "<the page\'s form token>", "pinned": true|false}.',
          code: "invalid",
          trace,
        },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    if (asked.value.target) {
      return yield* runOperation(
        workspace,
        viewer,
        "app_device",
        { app: name, target: asked.value.target, added: asked.value.pinned },
        trace,
        url.origin,
      ).pipe(
        Effect.map((answer) => json(answer.body, answer.status)),
        Effect.catchTags({
          Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
        }),
      )
    }

    return yield* workspaces
      .getByName(workspace.id)
      .pinApp(name, viewer, asked.value.pinned)
      .pipe(
        Effect.map((result) => json({ ...result, trace })),
        Effect.catchTags({
          Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  /** POST /a/<app>/_classify from the App page: manually pin or reset category and silent search tags. */
  const appClassified = Effect.fn("gateway.appClassified")(function* (
    workspace: Workspace,
    url: URL,
    name: string,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Edit app categories from OpenBelt on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 4096)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(ClassifyAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        {
          error: 'Send {"form": "<token>", "category": "<id|auto>", "tags": ["..."]}.',
          code: "invalid",
          trace,
        },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    return yield* workspaces
      .getByName(workspace.id)
      .classifyApp(name, viewer, {
        category: asked.value.category,
        tags: asked.value.tags,
      })
      .pipe(
        Effect.map((result) => json({ ...result, trace })),
        Effect.catchTags({
          Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  return {
    versionChanged,
    appDeleted,
    appRestored,
    appPurged,
    appPinned,
    appClassified,
  }
}
