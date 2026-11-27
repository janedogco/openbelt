import { cappedBody } from "../app.ts"
import { appIconSvg } from "../app-icons.ts"
import { colorOfName } from "../colors.ts"
import { type Standing } from "../door.ts"
import { appFrame } from "../frame.ts"
import { type Card, storePage, type Top } from "../home.ts"
import { appOrigin, appUrl, frameUrl } from "../hosts.ts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../http.ts"
import {
  type AppRecord,
  AppView,
  isSlug,
  NetworkHost,
  privateApp,
  PublicBlock,
  secretNameProblem,
  type StoredView,
  type Viewer,
  type Workspace,
} from "../model.ts"
import { publicUrl } from "../public.ts"
import { fixPrompt } from "../remix.ts"
import { outcomePage, refusedPage, secretPage } from "../settings.ts"
import { STARTERS } from "../starters.ts"
import { cardOf, type GatewayContext, sidebarDataOf } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/**
 * A change from an app's panel: who can view it ({ view }), what visitors can use ({ public }), or from History an earlier
 * version run in the viewer's own preview environment ({ preview: <version> }) or made live ({ live: <version> }).
 */
const PanelChange = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    view: Schema.optionalKey(AppView),
    public: Schema.optionalKey(PublicBlock),
    /** With view "public": make it public though a key was found written in its files (remix.ts secretsIn). */
    anyway: Schema.optionalKey(Schema.Boolean),
    preview: Schema.optionalKey(Schema.String),
    live: Schema.optionalKey(Schema.String),
    /** With live: the version the panel showed as live, so a change made since (by an agent, another tab) isn't undone. */
    from: Schema.optionalKey(Schema.String),
    /** The viewer's own per-app auto-update preference (saved per account). */
    autoUpdate: Schema.optionalKey(Schema.Boolean),
    /** From its Devices page: the viewer's computer `id` should have this app, or not (Settings › Devices, for one app). */
    device: Schema.optionalKey(Schema.Struct({ id: Schema.String, want: Schema.Boolean })),
  }),
)

/** The preview environment History previews an app's versions in: one per person and app, so no other app's preview is in it. */
const historyEnv = (email: string, app: string) =>
  Effect.promise(async () => {
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${email}\n${app}`)),
    )

    return `history-${Array.from(digest.slice(0, 5), (b) => b.toString(16).padStart(2, "0")).join("")}`
  })

const DeleteAsk = Schema.fromJsonString(Schema.Struct({ form: Schema.String }))

const PinAsk = Schema.fromJsonString(Schema.Struct({ form: Schema.String, pinned: Schema.Boolean }))

/** What the page that sets a secret sends: the value, or null to remove it, and the hosts its link named. */
const SecretAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    value: Schema.NullOr(Schema.String),
    hosts: Schema.optionalKey(Schema.Array(NetworkHost)),
  }),
)

/** The most a secret's form sends: the longest value (4000 characters, each up to 6 bytes as JSON), its hosts and its token. */
const SECRET_BODY = 32_768

const decodeHosts = Schema.decodeUnknownOption(Schema.Array(NetworkHost))

export const openGatewayPanel = (ctx: GatewayContext) => {
  const {
    apps,
    workspaces,
    publicHost,
    session,
    viewerOf,
    admit,
    workspacesForMenu,
    topOf,
    workspacePicker,
  } = ctx

  const storeShown = Effect.fn("gateway.storeShown")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    name: string,
    trace: string,
  ) {
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, false, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer
    const holder = workspaces.getByName(workspace.id)
    const panel = isSlug(name) ? yield* holder.panelOf(name, viewer) : null

    if (panel === null) return HttpServerResponse.text("Not found.\n", { status: 404 })

    // Signed out, a workspace app is listed on Today and Apps, so its page shows too; a private one never.
    if (panel.access === "none" && (viewer !== null || panel.view === "private"))
      return htmlOf(refusedPage(`${name} is private`, privateApp(name, workspace.name), trace), {
        status: 403,
        headers: WORKSPACE_PAGE,
      })

    const about = yield* holder.panelAbout(
      panel.record.id,
      panel.record.owner,
      viewer?.email ?? null,
    )

    const shown = yield* apps.getByName(panel.record.id).panel(false)

    const facts = yield* apps.getByName(panel.record.id).storeFacts(panel.access === "manage")

    const app: Card =
      about.entry === null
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
            coming: false,
            entered: false,
            manage: panel.access === "manage",
            people: 0,
          }
        : cardOf(about.entry, panel.access === "manage")

    return htmlOf(
      storePage({
        workspace: workspace.name,
        workspaceOrigin,
        top: yield* topOf(workspace, url, who),
        admin: about.admin,
        app,
        ownerName: about.ownerName,
        live: shown.live,
        view: shown.published ? "public" : panel.view,
        facts,
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  /** What an app's panel shows its viewer (frame.ts): About and Share to a member, every page to its owner or an admin. */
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
    const about = yield* holder.panelAbout(record.id, record.owner)
    const shown = yield* apps.getByName(record.id).panel(access === "manage")
    const notes = new Map((yield* holder.environments(record.id)).map((e) => [e.env, e]))
    const from = yield* holder.remixedFrom(record.id)

    const autoUpdate = viewer === null ? null : yield* holder.autoUpdate(viewer.email, record.id)

    const devices = viewer === null ? [] : yield* holder.appDevices(viewer.email, record.name)

    const made = yield* apps.getByName(record.id).remixes()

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
                    url: frameUrl(workspaceOrigin, r.app),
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
        url: frameUrl(workspaceOrigin, record.name),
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
        devices,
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

    const body = yield* cappedBody(request, 2048)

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
      device,
    } = asked.value

    if (device !== undefined)
      return yield* workspaces
        .getByName(workspace.id)
        .setAppDevice(name, viewer, device.id, device.want)
        .pipe(
          Effect.map((devices) => json({ devices, trace })),
          Effect.catchTags({
            Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
          }),
        )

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

      // Public means anyone can remix it, code included: a key written in its files is shown first, and only "anyway" goes on.
      // Whatever makes it public is looked at so (the Public choice, or a "public" block sent for an app that isn't yet).
      if (change !== null && change !== undefined && anyway !== true) {
        const there = yield* holder.panelOf(name, viewer)

        const secrets =
          there === null ||
          there.access !== "manage" ||
          (yield* apps.getByName(there.record.id).published())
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

      const found = yield* holder.setView(
        name,
        viewer,
        view === "private" ? "private" : "workspace",
      )

      const deployed =
        change === undefined
          ? null
          : yield* apps.getByName(found.record.id).publish(change, viewer.email, trace)

      // A new live version, as deploy_app's: its picture and link preview cards are taken again.
      if (deployed !== null)
        yield* apps.getByName(found.record.id).shootSoon(appUrl(url.origin, name))

      return json({ version: deployed?.version ?? null, trace })
    }).pipe(
      Effect.catchTags({
        Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
      }),
    )
  })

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

        const { version, previous } = yield* app.promote(asked.chosen, viewer.email, trace, true)
        const { description } = yield* app.config()

        if (description !== undefined) yield* holder.describe(name, description)

        // A new live version, as promote_app's: its picture and link preview cards are taken again.
        yield* app.shootSoon(appUrl(url.origin, name))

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
        Effect.map((deleted) => json({ deleted: deleted.name, trace })),
        Effect.catchTags({
          Refused: (e) => Effect.succeed(json({ error: e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  /** POST /a/<app>/_pin from the sidebar, card menu, or app frame dropdown: pin or unpin an app in the viewer's sidebar. */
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
          error: `Pin an app from OpenBelt on ${url.host}, signed in.`,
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

  /** POST /_starters/<starter> from the Apps page: the viewer adds a starter app (starters.ts) to the workspace, as theirs. */

  const secretShown = Effect.fn("gateway.secretShown")(function* (
    workspace: Workspace,
    url: URL,
    workspaceOrigin: string,
    at: { readonly app: string; readonly name: string },
    viewer: Viewer,
    trace: string,
  ) {
    const holder = workspaces.getByName(workspace.id)
    const panel = yield* holder.panelOf(at.app, viewer)

    const refuse = (title: string, message: string, status: number) =>
      htmlOf(
        refusedPage(title, message, trace, {
          href: "/",
          text: `Go to ${workspace.name}`,
        }),
        { status, headers: WORKSPACE_PAGE },
      )

    if (panel === null || panel.access === "none" || secretNameProblem(at.name) !== undefined)
      return refuse("No such secret", "There's no app there that you can see.", 404)

    if (panel.access !== "manage")
      return refuse(
        "Not yours to set",
        `Only the owner of ${at.app} or a workspace admin sets its secrets.`,
        403,
      )

    const named = url.searchParams.get("hosts")

    const asked =
      named === null ? null : Option.getOrNull(decodeHosts(named.split(",").filter(Boolean)))

    const target = apps.getByName(panel.record.id)
    const facts = yield* target.secretFacts(at.name, asked ?? undefined)
    const back = frameUrl(workspaceOrigin, at.app)

    if (url.searchParams.has("saved")) {
      const next = facts.unset[0]

      return htmlOf(
        outcomePage({
          ok: true,
          title: facts.set === null ? "Removed" : "Saved",
          message:
            facts.set === null
              ? `${at.app} no longer has this secret.`
              : "Your agent did not see the key. Tell it you are done.",
          action:
            next === undefined
              ? { label: `Open ${at.app}`, href: back }
              : { label: `Add ${next}`, href: `/secrets/${at.app}/${next}` },
        }),
        { headers: WORKSPACE_PAGE },
      )
    }

    // Not named by the app and with no value: nothing to set yet. One that still has a value gets the page, to remove it.
    if (facts.hosts === null && facts.set === null)
      return refuse(
        "Not ready for this secret",
        `${at.app} doesn't name ${at.name} yet. Ask your agent to list it in openbelt.json "secrets" and deploy, then open this link again.`,
        409,
      )

    const about = yield* holder.panelAbout(panel.record.id, panel.record.owner)

    const setter =
      facts.set === null ? null : yield* holder.panelAbout(panel.record.id, facts.set.by)

    return htmlOf(
      secretPage({
        app: at.app,
        name: at.name,
        by: about.ownerName,
        color: about.color,
        about: facts.about,
        hosts: facts.hosts,
        asked,
        set:
          facts.set === null
            ? null
            : {
                on: new Date(facts.set.at).toLocaleDateString("en", {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                }),
                by: setter?.ownerName ?? facts.set.by,
              },
        form: yield* session.formToken(viewer.email, url.host),
        back,
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  const secretSaved = Effect.fn("gateway.secretSaved")(function* (
    workspace: Workspace,
    url: URL,
    at: { readonly app: string; readonly name: string },
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        { error: `Set a secret from its page on ${url.host}, signed in.`, code: "denied", trace },
        403,
      )

    const body = yield* cappedBody(request, SECRET_BODY)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(SecretAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked) || secretNameProblem(at.name) !== undefined)
      return json({ error: "Reload the page and try again.", code: "invalid", trace }, 400)

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const panel = yield* workspaces.getByName(workspace.id).panelOf(at.app, viewer)

    if (panel === null || panel.access !== "manage")
      return json(
        {
          error: `Only the owner of ${at.app} or a workspace admin sets its secrets.`,
          code: "denied",
          trace,
        },
        403,
      )

    return yield* apps
      .getByName(panel.record.id)
      .setSecret(at.name, asked.value.value, viewer.email, trace, asked.value.hosts)
      .pipe(
        // Where it goes, never what it is.
        Effect.map((done) =>
          json({ url: `/secrets/${at.app}/${at.name}?saved=1`, hosts: done.hosts, trace }),
        ),
        Effect.catchTags({
          Refused: (e) => Effect.succeed(json({ error: e.message, code: "invalid", trace }, 400)),
        }),
      )
  })

  /** POST /remix from that page: the viewer's remix of the app, made in this workspace as theirs. */

  const secretRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    at: { readonly app: string; readonly name: string },
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const posted = request.method === "POST"
    const refusal = yield* admit(workspace, who, posted, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer

    if (posted) return yield* secretSaved(workspace, url, at, viewer, trace)

    if (viewer === null)
      return HttpServerResponse.redirect(
        `/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
        { status: 303 },
      )

    return yield* secretShown(workspace, url, workspaceOrigin, at, viewer, trace)
  })

  const framedRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    domainless: boolean,
    url: URL,
    path: string,
    framed: RegExpExecArray,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const name = framed[1] ?? ""

    if (framed[2] === "/_delete" || framed[2] === "/_pin") {
      if (request.method !== "POST")
        return HttpServerResponse.text(`${request.method} ${path}: POST it\n`, {
          status: 405,
        })

      const who = yield* viewerOf(false, url.host)
      const refusal = yield* admit(workspace, who, true, trace)

      if (refusal !== undefined) return refusal

      return framed[2] === "/_delete"
        ? yield* appDeleted(workspace, url, name, who.checked ? null : who.viewer, trace)
        : yield* appPinned(workspace, url, name, who.checked ? null : who.viewer, trace)
    }

    const panelAsked = framed[2] === "/_panel"

    // ?remixed is the frame's own (frame.ts REMIXED_SCRIPT, a remix just made), so the app's page doesn't get it. Only
    // that pair is cut, from the query as it was written: any other query reaches the page exactly as it came.
    const kept = url.search
      .slice(1)
      .split("&")
      // By its name as a browser reads it, so %72emixed is cut too. The "?" keeps a pair that starts with one whole:
      // the parser would take a leading "?" off, and a parameter named "?remixed" is the app's own.
      .filter((pair) => !new URLSearchParams(`?${pair}`).has("remixed"))
      .join("&")

    const search = url.searchParams.has("remixed") ? (kept === "" ? "" : `?${kept}`) : url.search

    const inner = `${appOrigin(workspaceOrigin, name)}${framed[2] ?? "/"}${search}`

    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, panelAsked, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer
    const panel = yield* workspaces.getByName(workspace.id).panelOf(name, viewer)

    if (panel === null || domainless)
      return panelAsked
        ? json({ error: `there's no app "${name}"`, code: "missing", trace }, 404)
        : HttpServerResponse.text("Not found.\n", { status: 404 })

    if (panel.access === "none" && !panelAsked)
      return htmlOf(refusedPage(`${name} is private`, privateApp(name, workspace.name), trace), {
        status: 403,
        headers: WORKSPACE_PAGE,
      })

    if (!panelAsked && request.method === "GET") {
      const holder = workspaces.getByName(workspace.id)

      const [sb, counts, form, wsList] = yield* Effect.all(
        [
          holder.sidebar(viewer?.email ?? null),
          holder.navCounts(viewer, url.origin),
          viewer === null ? Effect.succeed(null) : session.formToken(viewer.email, url.host),
          workspacesForMenu(workspace, url, viewer),
        ],
        { concurrency: 4 },
      )

      const top: Top = {
        switcher: workspacePicker(workspace, url),
        workspaces: wsList,
        viewer: viewer === null ? null : { ...viewer, avatar: sb.avatar },
        icon: sb.icon,
        signOut: who.session !== null,
        sidebar: sidebarDataOf(
          sb,
          viewer === null ? 0 : STARTERS.length,
          form,
          counts.needs,
          counts.requests,
        ),
      }

      const tile = {
        color:
          panel.color !== null && /^#[0-9a-f]{6}$/.test(panel.color)
            ? panel.color
            : colorOfName(name),
        icon: appIconSvg(panel.icon),
      }

      return htmlOf(
        appFrame(
          name,
          inner,
          {
            title: panel.title,
            access: panel.access,
            form: panel.access !== "none" ? form : null,
            workspace: workspace.name,
            pinned: panel.pinned,
          },
          { top, admin: sb.admin, tile },
        ),
        { headers: WORKSPACE_PAGE },
      )
    }

    if (panelAsked && request.method === "GET")
      return yield* panelShown(workspace, workspaceOrigin, panel, viewer, trace)

    if (panelAsked && request.method === "POST")
      return yield* panelChanged(workspace, url, name, viewer, trace)

    return undefined
  })

  return {
    storeShown,
    secretRoute,
    framedRoute,
  }
}
