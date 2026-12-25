import { studioPreviewOf } from "../lib/studio.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { cappedBody } from "../objects/app/index.ts"
import { appIconSvg } from "@openbelt/model/app-icons"
import { colorOfName } from "../lib/colors.ts"
import { type Standing } from "../auth/door.ts"
import { studioFrame } from "../web/frame/index.ts"
import { type Card, launchDialog, storePage } from "../web/home/index.ts"
import { appOrigin, appUrl, launchUrl } from "@openbelt/model/hosts"
import { COI_HEADERS, crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import {
  type AppRecord,
  AppView,
  isSlug,
  type PanelMutableField,
  privateApp,
  PublicBlock,
  type StoredView,
  type Viewer,
  type Workspace,
} from "@openbelt/model"
import { publicUrl } from "../lib/public.ts"
import { fixPrompt } from "../lib/publish-secrets.ts"
import { refusedPage } from "../web/pages/index.ts"
import { cardOf, type GatewayContext } from "./context.ts"
import { openGatewayPanelActions } from "./panel-actions.ts"
import { openGatewayPanelSecrets } from "./panel-secrets.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/**
 * A change from an app's panel: who can view it ({ view }), what visitors can use ({ public }), or from History an earlier
 * version run in the viewer's own preview environment ({ preview: <version> }) or made live ({ live: <version> }).
 */
const PanelMutableFields = {
  view: Schema.optionalKey(AppView),
  public: Schema.optionalKey(PublicBlock),
  preview: Schema.optionalKey(Schema.String),
  live: Schema.optionalKey(Schema.String),
  /** The viewer's own per-app auto-update preference (saved per account). */
  autoUpdate: Schema.optionalKey(Schema.Boolean),
} satisfies Record<PanelMutableField, Schema.Struct.Fields[string]>

/** A "public" block that names every collection and function of a big app fits. */
const PANEL_CHANGE_BYTES = 64 * 1024

const PanelChange = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    /** With view "public": make it public though a key was found written in its files (lib/publish-secrets.ts secretsIn). */
    anyway: Schema.optionalKey(Schema.Boolean),
    /** With live: the version the panel showed as live, so a change made since (by an agent, another tab) isn't undone. */
    from: Schema.optionalKey(Schema.String),
    ...PanelMutableFields,
  }),
)

const VisibilityResult = Schema.Struct({
  appId: Schema.String,
  version: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const ErrorBody = Schema.Struct({ error: Schema.String })

export const openGatewayPanel = (ctx: GatewayContext) => {
  const {
    apps,
    workspaces,
    runOperation,
    studioEnabled,
    publicHost,
    session,
    viewerOf,
    admit,
    topOf,
  } = ctx

  const { versionChanged, appDeleted, appRestored, appPurged, appPinned, appClassified } =
    openGatewayPanelActions(ctx)

  const { secretRoute } = openGatewayPanelSecrets(ctx)

  const storeShown = Effect.fn("gateway.storeShown")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    name: string,
    trace: string,
    inner?: string,
  ) {
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, false, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer
    const holder = workspaces.getByName(workspace.id)
    const panel = isSlug(name) ? yield* holder.panelOf(name, viewer) : null

    if (panel === null) return HttpServerResponse.text("Not found.\n", { status: 404 })

    // Signed out, a workspace app is listed on Today and Apps, so its page shows too; a private one never.
    if (panel.hidden)
      return htmlOf(refusedPage(`${name} is private`, privateApp(name, workspace.name), trace), {
        status: 403,
        headers: WORKSPACE_PAGE,
      })

    const request = yield* HttpServerRequest
    const dialogOnly = inner === undefined && request.headers["x-openbelt-launch"] === "1"
    const appObj = apps.getByName(panel.record.id)

    const fallbackCard = (entry: Parameters<typeof cardOf>[0] | null): Card =>
      entry === null
        ? {
            name: panel.record.name,
            title: null,
            description: panel.record.description,
            owner: panel.record.owner,
            created: panel.record.created,
            updated: null,
            shot: null,
            color: colorOfName(panel.record.name),
            icon: null,
            category: null,
            categorySource: null,
            tags: [],
            tagsSource: null,
            coming: false,
            entered: false,
            manage: panel.access === "manage",
            people: 0,
          }
        : cardOf(entry, panel.access === "manage")

    const [about, shown, facts, top, classifierEnabled] = yield* Effect.all(
      [
        holder.panelAbout(panel.record.id, panel.record.owner, viewer?.email ?? null, true),
        appObj.panel(false),
        appObj.storeFacts(panel.access === "manage"),
        dialogOnly ? Effect.succeed(null) : topOf(workspace, url, who),
        holder.classifierEnabled(),
      ],
      { concurrency: 5 },
    )

    const form =
      viewer === null
        ? null
        : (top?.sidebar?.form ?? (yield* session.formToken(viewer.email, url.host)))

    const app = fallbackCard(about.entry)

    if (shown.live === null) {
      if (panel.access === "manage" && studioEnabled(workspace.name))
        return HttpServerResponse.redirect(`/d/${name}`, { status: 302 })

      return HttpServerResponse.text("Not live yet.", { status: 404 })
    }

    const isolated = shown.crossOriginIsolated

    const store = {
      launch: {
        expanded: inner !== undefined,
        src: inner ?? appOrigin(workspaceOrigin, name) + "/",
        related: about.related.map((item) => cardOf(item, false)),
        pinned: panel.pinned,
        devices: panel.devices,
        edit: studioEnabled(workspace.name) ? `/d/${name}` : `/?change=${name}`,
        crossOriginIsolated: isolated,
      },
      workspace: workspace.name,
      workspaceOrigin,
      admin: about.admin,
      form,
      classifierEnabled,
      app,
      ownerName: about.ownerName,
      live: shown.live,
      view: shown.published ? ("public" as const) : panel.view,
      facts,
    }

    if (!top) {
      if (isolated) return HttpServerResponse.empty({ status: 204, headers: WORKSPACE_PAGE })

      return htmlOf(launchDialog(store), { headers: WORKSPACE_PAGE })
    }

    return htmlOf(storePage({ ...store, top }), {
      headers: isolated ? { ...WORKSPACE_PAGE, ...COI_HEADERS } : WORKSPACE_PAGE,
    })
  })

  /** What an app's panel shows its viewer: About and Share to a member, every page to its owner or an admin. */
  const panelShown = Effect.fn("gateway.panelShown")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    panel: {
      readonly record: AppRecord
      readonly view: StoredView
      readonly access: Standing
    },
    viewer: Viewer | null,
    trace: string,
  ) {
    if (panel.access === "none")
      return json(
        { error: privateApp(panel.record.name, workspace.name), code: "private", trace },
        403,
      )

    const { record, access, view } = panel
    const holder = workspaces.getByName(workspace.id)
    const appObj = apps.getByName(record.id)

    const [about, shown, envRows, from, autoUpdate, made] = yield* Effect.all(
      [
        holder.panelAbout(record.id, record.owner),
        appObj.panel(access === "manage"),
        holder.environments(record.id),
        platformPlugins.remix().remixedFrom(workspace.id, record.id),
        viewer === null ? Effect.succeed(null) : holder.autoUpdate(viewer.email, record.id),
        appObj.remixes(),
      ],
      { concurrency: 7 },
    )

    const notes = new Map(envRows.map((e) => [e.env, e]))

    // A remix is named only to someone who can open it: one in this workspace, or one that is public now.
    // A remix of this workspace whose app is gone (deleted, or its name is another app's now) is no remix any more: it is
    // told to the app, which stops counting it. One in another workspace can't be told from a private one, and stays counted.
    const here = yield* Effect.forEach(
      made.newest.filter((r) => r.workspace === workspace.id),
      (r) => Effect.map(holder.app(r.app), (now) => (now?.id === r.id ? [] : [r.id])),
    )

    const gone = new Set(here.flat())

    if (gone.size > 0) yield* apps.getByName(record.id).remixesGone([...gone])

    const listed = yield* Effect.forEach(made.newest, (r) =>
      r.workspace === workspace.id
        ? Effect.map(holder.panelOf(r.app, viewer), (there) =>
            there === null || there.record.id !== r.id || there.access === "none"
              ? []
              : [
                  {
                    app: r.app,
                    by: r.by,
                    at: r.at,
                    url: launchUrl(workspaceOrigin, r.app),
                  },
                ],
          )
        : publicHost === ""
          ? Effect.succeed([])
          : Effect.gen(function* () {
              const pub = yield* workspaces.getByName(r.workspace).publicApp(r.app)

              if (pub === null || pub.id !== r.id) return []

              return (yield* apps.getByName(r.id).published())
                ? [
                    {
                      app: r.app,
                      by: r.by,
                      at: r.at,
                      url: publicUrl(workspaceOrigin, r.app, r.workspaceName, publicHost),
                    },
                  ]
                : []
            }),
    )

    return HttpServerResponse.jsonUnsafe(
      {
        app: record.name,
        title: about.entry?.title ?? null,
        remixedFrom: from === null ? null : { app: from.app, by: from.by, url: from.url },
        // `looked`: how many of its newest remixes were asked about, so the rest read as older, not as private.
        remixes: {
          count: made.count - gone.size,
          looked: made.newest.length - gone.size,
          shown: listed.flat(),
        },
        url: launchUrl(workspaceOrigin, record.name),
        publicUrl:
          shown.published && publicHost !== ""
            ? publicUrl(workspaceOrigin, record.name, workspace.name, publicHost)
            : null,
        workspace: workspace.name,
        description: record.description,
        owner: { email: record.owner, name: about.ownerName },
        created: record.created,
        color:
          about.color !== null && /^#[0-9a-f]{6}$/.test(about.color)
            ? about.color
            : colorOfName(record.name),
        icon: appIconSvg(about.entry?.icon ?? null),
        access,
        view: shown.published ? "public" : view,
        autoUpdate,
        publicHost: publicHost !== "",
        live: shown.live,
        details:
          shown.details === null
            ? null
            : {
                ...shown.details,
                environments: shown.details.environments.map(({ env, version }) => ({
                  env,
                  version,
                  note: notes.get(env)?.note ?? "",
                  by: notes.get(env)?.by ?? "",
                  lastWrite: notes.get(env)?.lastWrite ?? "",
                })),
              },
        trace,
      },
      { headers: { "cache-control": "no-store" } },
    )
  })

  /**
   * The owner of an app, or an admin, changing who can view it ("view") or what visitors can use ("public"): from its frame alone,
   * with the frame's form token. Public, and what visitors can use, is openbelt.json's "public", so each change to it deploys a
   * new live version.
   */
  const panelChanged = Effect.fn("gateway.panelChanged")(function* (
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
          error: `Change who can view an app from the app's page on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, PANEL_CHANGE_BYTES)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(PanelChange)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        {
          error:
            'Send {"view": "private" | "workspace" | "public"} or {"public": <openbelt.json "public">}, with "form": "<the page\'s form token>".',
          code: "invalid",
          trace,
        },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the app's page and try again.", code: "denied", trace }, 403)

    const {
      view,
      public: block,
      preview: shown,
      live: chosen,
      from,
      anyway,
      autoUpdate,
    } = asked.value

    if (autoUpdate !== undefined)
      return yield* workspaces
        .getByName(workspace.id)
        .setAutoUpdate(name, viewer, autoUpdate)
        .pipe(
          Effect.map((enabled) => json({ autoUpdate: enabled, trace })),
          Effect.catchTags({
            Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
          }),
        )

    if (shown !== undefined || chosen !== undefined)
      return yield* versionChanged(workspace, url, name, viewer, { shown, chosen, from }, trace)

    const change = view === "public" ? (block ?? "open") : view === undefined ? block : null

    if (view === undefined && block === undefined)
      return json({ error: 'Send "view" or "public".', code: "invalid", trace }, 400)

    if (change !== null && change !== undefined && publicHost === "")
      return json(
        {
          error:
            "This OpenBelt has no public host (OPENBELT_PUBLIC_HOST), so no app can be public here.",
          code: "invalid",
          trace,
        },
        400,
      )

    const holder = workspaces.getByName(workspace.id)

    return yield* Effect.gen(function* () {
      if (change !== null && change !== undefined && !(yield* holder.publicAppsAllowed()))
        return json(
          {
            error: "Public apps need the Pro plan. Upgrade at /admin/billing.",
            code: "denied",
            trace,
          },
          403,
        )

      if (change === null) {
        const answer = yield* runOperation(
          workspace,
          viewer,
          "app_visibility",
          { app: name, view: view === "private" ? "private" : "workspace" },
          trace,
          url.origin,
        )

        if (answer.status >= 400) {
          const err = Option.match(Schema.decodeUnknownOption(ErrorBody)(answer.body), {
            onNone: () => "Unable to update app visibility.",
            onSome: (errBody) => errBody.error,
          })

          return json({ error: err, code: "denied", trace }, answer.status)
        }

        const saved = Schema.decodeUnknownOption(VisibilityResult)(answer.body)

        if (Option.isNone(saved))
          return json({ error: `there's no app "${name}"`, code: "missing", trace }, 404)

        return json({ version: saved.value.version ?? null, trace })
      }

      const there = yield* holder.panelOf(name, viewer)

      if (there === null || there.access === "none")
        return json({ error: `there's no app "${name}"`, code: "missing", trace }, 404)

      if (there.access !== "manage")
        return json(
          {
            error: `only the owner of "${name}" (${there.record.owner}) or a workspace admin may change who can view it`,
            code: "denied",
            trace,
          },
          403,
        )

      // Public means anyone can remix it, code included: a key written in its files is shown first, and only "anyway" goes on.
      // Whatever makes it public is looked at so (the Public choice, or a "public" block sent for an app that isn't yet).
      if (change !== undefined && anyway !== true) {
        const secrets = (yield* apps.getByName(there.record.id).published())
          ? []
          : yield* apps.getByName(there.record.id).secretsFound()

        if (secrets.length > 0)
          return json(
            {
              error: "A key is written in this app's code. Move it to a secret first.",
              code: "denied",
              secrets,
              prompt: fixPrompt(name, secrets),
              trace,
            },
            409,
          )
      }

      const deployed =
        change === undefined
          ? null
          : yield* apps.getByName(there.record.id).publish(change, viewer.email, trace)

      // Once it's published, never before: a refused publish leaves a private app, and what private allows it, as they were.
      if (there.view === "private") {
        const answer = yield* runOperation(
          workspace,
          viewer,
          "app_visibility",
          { app: name, view: "workspace", keep_public: true },
          trace,
          url.origin,
        )

        if (answer.status >= 400) {
          const err = Option.match(Schema.decodeUnknownOption(ErrorBody)(answer.body), {
            onNone: () => "Unable to update app visibility.",
            onSome: (errBody) => errBody.error,
          })

          return json({ error: err, code: "denied", trace }, answer.status)
        }
      }

      // A new live version, as deploy_app's: its picture and link preview cards are taken again.
      if (deployed !== null)
        yield* apps.getByName(there.record.id).shootSoon(appUrl(url.origin, name))

      return json({ version: deployed?.version ?? null, trace })
    }).pipe(
      Effect.catchTags({
        Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
      }),
    )
  })

  const framedRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    domainless: boolean,
    url: URL,
    path: string,
    framed: RegExpExecArray,
    draft: boolean,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const name = framed[1] ?? ""

    if (framed[2] === "/_delete" || framed[2] === "/_pin" || framed[2] === "/_classify") {
      if (request.method !== "POST")
        return HttpServerResponse.text(`${request.method} ${path}: POST it\n`, {
          status: 405,
        })

      const who = yield* viewerOf(false, url.host)
      const refusal = yield* admit(workspace, who, true, trace)

      if (refusal !== undefined) return refusal

      const actor = who.checked ? null : who.viewer

      if (framed[2] === "/_delete") return yield* appDeleted(workspace, url, name, actor, trace)

      if (framed[2] === "/_classify")
        return yield* appClassified(workspace, url, name, actor, trace)

      return yield* appPinned(workspace, url, name, actor, trace)
    }

    const panelAsked = framed[2] === "/_panel"

    // `_ob_*` pairs (`_ob_remixed`, `_ob_discarded`) are the frame's own, so the app's page doesn't get them.
    // Every other pair reaches the page exactly as it came.
    const kept = url.search
      .slice(1)
      .split("&")
      .filter((pair) => !pair.startsWith("_ob_"))
      .join("&")

    const search = kept === "" ? "" : `?${kept}`

    const innerOrigin = appOrigin(workspaceOrigin, name)
    const inner = `${innerOrigin}${framed[2] ?? "/"}${search}`

    if (!domainless && !draft && !panelAsked && request.method === "GET")
      return yield* storeShown(workspace, workspaceOrigin, url, name, trace, inner)

    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, panelAsked, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer
    const holder = workspaces.getByName(workspace.id)
    const panel = yield* holder.panelOf(name, viewer)

    const missing = () =>
      panelAsked
        ? json({ error: `there's no app "${name}"`, code: "missing", trace }, 404)
        : HttpServerResponse.text("Not found.\n", { status: 404 })

    if (domainless) return missing()

    if (panelAsked) {
      if (panel === null) return missing()

      if (request.method === "GET")
        return yield* panelShown(workspace, workspaceOrigin, panel, viewer, trace)

      if (request.method === "POST") return yield* panelChanged(workspace, url, name, viewer, trace)

      return undefined
    }

    if (panel?.hidden)
      return htmlOf(refusedPage(`${name} is private`, privateApp(name, workspace.name), trace), {
        status: 403,
        headers: WORKSPACE_PAGE,
      })

    if (!draft || request.method !== "GET") return panel === null ? missing() : undefined

    const admission =
      studioEnabled(workspace.name) && viewer !== null ? yield* holder.admit(viewer) : null

    if (admission?.kind !== "member" || (panel !== null && panel.access !== "manage"))
      return panel === null
        ? missing()
        : HttpServerResponse.redirect(
            `/a/${encodeURIComponent(name)}${framed[2] ?? ""}${url.search}`,
            { status: 302 },
          )

    const { person } = admission

    const preview =
      panel === null
        ? yield* platformPlugins.studio().resolveDraftPreview(workspace.id, person.id, name)
        : studioPreviewOf(person.id, name)

    if (preview === null) return missing()

    const [top, liveInfo] = yield* Effect.all(
      [
        topOf(workspace, url, who),
        panel === null
          ? Effect.succeed(null)
          : apps
              .getByName(panel.record.id)
              .panel(false, preview)
              .pipe(Effect.orElseSucceed(() => null)),
      ],
      { concurrency: 2 },
    )

    const isolated = liveInfo?.crossOriginIsolated === true
    const form = top.sidebar?.form ?? (yield* session.formToken(person.email, url.host))

    return htmlOf(
      studioFrame(name, inner, {
        top,
        admin: person.role === "admin",
        title: panel?.title ?? null,
        form,
        workspace: workspace.name,
        crossOriginIsolated: isolated,
        preview,
        draftOnly: panel === null || liveInfo?.live === null,
      }),
      {
        headers: isolated ? { ...WORKSPACE_PAGE, ...COI_HEADERS } : WORKSPACE_PAGE,
      },
    )
  })

  const trashAction = Effect.fnUntraced(function* (
    workspace: Workspace,
    url: URL,
    action: "restore" | "purge",
    trace: string,
  ) {
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return refusal

    const actor = who.checked ? null : who.viewer

    return action === "restore"
      ? yield* appRestored(workspace, url, actor, trace)
      : yield* appPurged(workspace, url, actor, trace)
  })

  return {
    storeShown,
    secretRoute,
    framedRoute,
    trashAction,
  }
}
