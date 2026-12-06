import { cappedBody } from "../objects/app/index.ts"
import { isAppCategory } from "@openbelt/model/categories"
import { colorOfName } from "../lib/colors.ts"
import type { Listed, PageAsk } from "../objects/workspace/directory.ts"
import { galleryParts, homePage, workspacePages } from "../web/home/index.ts"
import { frameUrl, hostProblem } from "@openbelt/model/hosts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import {
  AppName,
  appNameProblem,
  appPath,
  isSlug,
  type Viewer,
  type Workspace,
} from "@openbelt/model"
import { publicNameOf, publicUrl } from "../lib/public.ts"
import { refusedPage, remixPage } from "../web/pages/index.ts"
import { STARTERS } from "../objects/workspace/starters.ts"
import { hasStudioAi } from "./helpers.ts"
import {
  cardOf,
  decodeWorkspaceName,
  type GatewayContext,
  sidebarDataOf,
  sidebarItemOf,
  starterPictureVersion,
} from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const RemixAsk = Schema.fromJsonString(
  Schema.Struct({ form: Schema.String, from: Schema.String, app: AppName }),
)

const StarterAsk = Schema.fromJsonString(
  Schema.Struct({ form: Schema.String, app: Schema.optionalKey(AppName) }),
)

const MAX_FEEDBACK_IMAGE_BYTES = 512 * 1024

const FeedbackAsk = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.String,
    category: Schema.Literals(["bug", "idea", "confusing", "other"]),
    details: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
    page: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
    image: Schema.optionalKey(
      Schema.Struct({
        type: Schema.Literals(["image/jpeg", "image/png", "image/webp"]),
        base64: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(700_000)),
      }),
    ),
  }),
)

/**
 * The workspace's home: private to whoever sees it, and pointing an agent that fetched it at the workspace's /auth.md.
 * Not no-store, so Back from an app restores the gallery from the back/forward cache as it was left (scroll, Show more,
 * search); its script checks the viewer again when it is restored.
 */
const HOME_PAGE = {
  ...WORKSPACE_PAGE,
  "cache-control": "private, no-cache",
  vary: "accept",
  link: '</auth.md>; rel="alternate"; type="text/markdown"',
}

/** How many apps a page of the home page shows (divides by 2 to 6 columns), and its recently updated shelf. */
const HOME_PAGE_CARDS = 60

const HOME_SHELF = 6

/** How many apps ⌘K lists: the ones found, or the ones you use most. */
const PALETTE_APPS = 8

const paletteEntry = (app: Listed) => {
  const c = cardOf(app, false)

  return {
    name: c.name,
    title: c.title,
    description: c.description,
    owner: c.owner,
    color: c.color,
    icon: c.icon,
    shot: c.shot === null ? null : `${appPath(c.name)}_shot?v=${encodeURIComponent(c.shot)}`,
    people: c.people,
    updated: c.updated,
  }
}

export const openGatewayHome = (ctx: GatewayContext) => {
  const {
    apex,
    workspaces,
    aiConfig,
    billingConfig,
    studioEnabled,
    signingInAt,
    publicHost,
    session,
    names,
    workspaceExists,
    viewerOf,
    pageWhoOf,
    admit,
    workspacesForMenu,
    workspacePicker,
  } = ctx

  const starterAdded = Effect.fn("gateway.starterAdded")(function* (
    workspace: Workspace,
    url: URL,
    workspaceOrigin: string,
    starter: string,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Add a starter from the Apps page on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(StarterAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        { error: 'Send {"form": "<the page\'s form token>"}.', code: "invalid", trace },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const there = workspaces.getByName(workspace.id)
    const admission = yield* there.admit(viewer)

    if (admission?.kind !== "member")
      return json(
        { error: "Only the workspace's people add apps to it.", code: "denied", trace },
        403,
      )

    const name = asked.value.app ?? starter

    return yield* there
      .addStarter(
        starter,
        name,
        { email: viewer.email, person: admission.person.id },
        workspaceOrigin,
        trace,
      )
      .pipe(
        Effect.map(() => json({ app: name, url: frameUrl(workspaceOrigin, name), trace })),
        Effect.catchTags({
          Refused: (e) =>
            Effect.succeed(json({ error: e.said ?? e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  /**
   * What `from` names as a remix's source, from workspace `workspace`: one of its own apps ("potluck"), or a public app by its
   * label on the public host ("potluck--acme"). Undefined for anything else.
   */
  const remixSourceOf = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    from: string,
  ) {
    const own = (app: string) => ({
      workspace: workspace.id,
      app,
      url: frameUrl(workspaceOrigin, app),
    })

    const named = publicNameOf(from)

    if (named === undefined) return isSlug(from) ? own(from) : undefined

    const asked = Option.getOrUndefined(decodeWorkspaceName(named.workspace))

    if (asked === undefined || !isSlug(named.app) || publicHost === "") return undefined

    const there = yield* names.named(asked)

    if (there.id === workspace.id) return own(named.app)

    if (!(yield* workspaceExists(there))) return undefined

    return {
      workspace: there.id,
      app: named.app,
      url: publicUrl(workspaceOrigin, named.app, there.name, publicHost),
    }
  })

  /** GET /remix?from=<app or app--workspace>: what a remix would copy, and the button that makes it (settings.ts remixPage). */
  const remixAsked = Effect.fn("gateway.remixAsked")(function* (
    workspace: Workspace,
    url: URL,
    workspaceOrigin: string,
    viewer: Viewer,
    trace: string,
  ) {
    const from = url.searchParams.get("from") ?? ""
    const source = yield* remixSourceOf(workspace, workspaceOrigin, from)

    const none = htmlOf(
      refusedPage(
        "Nothing to remix",
        "There's no app there that you can see. Open the app, then choose Remix from its name.",
        trace,
        { href: "/", text: `Go to ${workspace.name}` },
      ),
      { status: 404, headers: WORKSPACE_PAGE },
    )

    if (source === undefined) return none

    return yield* workspaces
      .getByName(workspace.id)
      .remixLook(source, viewer.email, workspace.name)
      .pipe(
        Effect.flatMap((look) =>
          Effect.map(session.formToken(viewer.email, url.host), (form) =>
            htmlOf(
              remixPage({
                app: source.app,
                from,
                back: source.url,
                host: new URL(workspaceOrigin).host,
                form,
                ...look,
              }),
              { headers: WORKSPACE_PAGE },
            ),
          ),
        ),
        // A refusal says why in its own words: one that can't be seen reads as one that isn't there (remixFound), and any other
        // (it has no live version yet) is about an app they can see.
        Effect.catchTags({
          Refused: (e) =>
            Effect.succeed(
              htmlOf(
                refusedPage(
                  `Can't remix ${source.app}`,
                  e.said ?? `${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}.`,
                  trace,
                  { href: "/", text: `Go to ${workspace.name}` },
                ),
                { status: 409, headers: WORKSPACE_PAGE },
              ),
            ),
        }),
      )
  })

  /**
   * /secrets/<app>/<NAME>: where the app's owner or a workspace admin gives a secret its value (settings.ts secretPage), the link
   * set_secret hands an agent so the value never crosses it. GET shows the page, or with ?saved the last one; POST sets, replaces
   * or removes it, from the page's own form only.
   */

  const remixMade = Effect.fn("gateway.remixMade")(function* (
    workspace: Workspace,
    url: URL,
    workspaceOrigin: string,
    viewer: Viewer | null,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Remix an app from its page on ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024)

    if (body.kind !== "read")
      return json({ error: "The request is too large.", code: "invalid", trace }, 400)

    const asked = Schema.decodeUnknownOption(RemixAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json(
        {
          error:
            "Give the remix a name of lowercase letters, digits and dashes, like potluck-remix.",
          code: "invalid",
          trace,
        },
        400,
      )

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const there = workspaces.getByName(workspace.id)
    const admission = yield* there.admit(viewer)

    if (admission?.kind !== "member")
      return json(
        {
          error: "Only the workspace's people add apps to it.",
          code: "denied",
          trace,
        },
        403,
      )

    const name = asked.value.app
    const problem = appNameProblem(name) ?? hostProblem(name, workspace.name)
    const source = yield* remixSourceOf(workspace, workspaceOrigin, asked.value.from)

    if (problem !== undefined || source === undefined)
      return json(
        {
          error: problem ?? "There's no app there that you can see.",
          code: "invalid",
          trace,
        },
        400,
      )

    return yield* there
      .remix(
        source,
        name,
        { email: viewer.email, person: admission.person.id },
        // A person, on the page: they may make live what reaches outside, as on a deploy of their own.
        { origin: workspaceOrigin, workspaceName: workspace.name, reach: true, apps: "every" },
        trace,
      )
      .pipe(
        Effect.map((made) =>
          json({
            app: name,
            url: `${frameUrl(workspaceOrigin, name)}${made.needs.length === 0 ? "?_ob_remixed=" : `?_ob_remixed=${encodeURIComponent(made.needs.join(","))}`}`,
            ...made,
            trace,
          }),
        ),
        Effect.catchTags({
          Refused: (e) =>
            Effect.succeed(json({ error: e.said ?? e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  const home = Effect.fn("gateway.home")(function* (
    workspace: Workspace,
    origin: string,
    workspaceOrigin: string,
    url: URL,
    trace: string,
    preAdmitted = false,
  ) {
    const who = yield* pageWhoOf(workspace, url)

    if (!preAdmitted || who.band !== undefined) {
      const refusal = yield* admit(workspace, who, false, trace)

      if (refusal !== undefined) return refusal
    }

    // One page of the workspace's directory: a workspace can have thousands of apps, and none is woken for the page (directory.ts).
    const asked = url.searchParams
    const sorted = asked.get("sort")
    const from = Math.max(0, Math.floor(Number(asked.get("from") ?? "0")) || 0)

    // Apps (/; the viewer's own with ?mine=1), the starters (?tab=starters), or archived drafts (?tab=archived, when Studio is enabled).
    const allowStudio = studioEnabled(workspace.name)
    const tabbed = asked.get("tab")
    const q = (asked.get("q") ?? "").slice(0, 200)

    const tab =
      tabbed === "starters"
        ? "starters"
        : allowStudio && tabbed === "archived" && who.viewer !== null
          ? "archived"
          : "apps"

    const mine = tab === "apps" && asked.get("mine") === "1" && who.viewer !== null
    const rawCategory = tab === "apps" ? asked.get("category") : null
    const category = rawCategory !== null && isAppCategory(rawCategory) ? rawCategory : undefined

    const every: Omit<PageAsk, "seen"> =
      category === undefined
        ? {
            q,
            sort:
              sorted === "created" || sorted === "name" || sorted === "updated" ? sorted : "people",
            offset: from,
            limit: HOME_PAGE_CARDS,
          }
        : {
            q,
            sort:
              sorted === "created" || sorted === "name" || sorted === "updated" ? sorted : "people",
            offset: from,
            limit: HOME_PAGE_CARDS,
            category,
          }

    const ask: Omit<PageAsk, "seen"> =
      mine && who.viewer !== null ? { ...every, owner: who.viewer.email } : every

    // ⌘K's answer (palette.ts): the apps for what's typed, the ones the viewer uses most, and the workspace's pages they may open.
    if (asked.get("palette") === "1") {
      const got = yield* workspaces
        .getByName(workspace.id)
        .palette(q, PALETTE_APPS, who.viewer?.email ?? null)

      return HttpServerResponse.jsonUnsafe(
        {
          q,
          apps: got.apps.map(paletteEntry),
          used: got.used.map(paletteEntry),
          pages:
            who.viewer === null
              ? []
              : workspacePages(billingConfig.enabled)
                  .filter((p) => got.admin || !p.admin)
                  .map((p) => ({
                    name: p.name,
                    href: p.href,
                    glyph: p.glyph,
                  })),
          switcher: workspacePicker(workspace, url),
        },
        { headers: { "cache-control": "no-store" } },
      )
    }

    const viewerEmail = who.viewer?.email ?? null
    const holder = workspaces.getByName(workspace.id)

    if (asked.get("grid") === "1") {
      const found = yield* holder.gallery(ask, HOME_SHELF, viewerEmail)
      const next = from + found.apps.length < found.total ? from + found.apps.length : null

      const card = (app: Listed) =>
        cardOf(app, viewerEmail !== null && (found.admin || app.owner === viewerEmail))

      const parts = galleryParts(found.apps.map(card), workspaceOrigin)

      return HttpServerResponse.jsonUnsafe(
        { html: parts.grid, total: found.total, next },
        { headers: { "cache-control": "no-store" } },
      )
    }

    const [found, form, wsList, archivedRows, aiInfo, runnerConnected] = yield* Effect.all(
      [
        holder.gallery(ask, HOME_SHELF, viewerEmail),
        who.viewer === null ? Effect.succeed(null) : session.formToken(who.viewer.email, url.host),
        workspacesForMenu(workspace, url, who.viewer),
        tab === "archived" && who.viewer !== null
          ? holder.studioArchivedFor(who.viewer.email)
          : Effect.succeed([]),
        allowStudio && who.viewer !== null
          ? holder.aiConnectInfo(who.viewer)
          : Effect.succeed({ ok: false as const }),
        allowStudio && who.viewer !== null
          ? holder.studioRunnerConnectedForEmail(who.viewer.email)
          : Effect.succeed(false),
      ],
      { concurrency: 6 },
    )

    const next = from + found.apps.length < found.total ? from + found.apps.length : null

    // Its owner or a workspace admin may delete an app; the workspace checks again when asked.
    const card = (app: Listed) =>
      cardOf(app, viewerEmail !== null && (found.admin || app.owner === viewerEmail))

    // A starter's name another app already has: that app, and the free name to add the starter as instead.
    const takenOf = (starter: string) => {
      const taken = found.taken[starter]

      return taken === undefined ? null : { card: card(taken.app), free: taken.free }
    }

    const aiConnected =
      allowStudio && who.viewer !== null && (hasStudioAi(aiInfo, aiConfig) || runnerConnected)

    return htmlOf(
      homePage({
        workspace: workspace.name,
        workspaceOrigin,
        switcher: workspacePicker(workspace, url),
        workspaces: wsList,
        icon: found.icon,
        mcp: signingInAt(workspace, url, workspaceOrigin),
        viewer: who.viewer === null ? null : { ...who.viewer, avatar: found.avatar },
        form,
        signOut: who.session !== null,
        band: who.band ?? "",
        asks: found.asks,
        tab,
        mine,
        admin: found.admin,
        sidebar: sidebarDataOf(
          found.sidebar,
          who.viewer === null ? 0 : STARTERS.length,
          form,
          0,
          found.requests,
        ),
        changing:
          who.viewer !== null && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(asked.get("change") ?? "")
            ? (asked.get("change") ?? null)
            : null,
        starter: asked.get("starter"),
        studioEnabled: allowStudio,
        aiConnected,
        archived: archivedRows.map((item) => ({
          app: item.app,
          title: item.title,
          color: item.color ?? colorOfName(item.app),
          archivedAt: new Date(item.archivedAt).toISOString(),
        })),
        // Only someone signed in can add one, so only they see them.
        starters:
          who.viewer === null
            ? []
            : STARTERS.map((s) => ({
                name: s.name,
                title: s.title,
                description: s.description,
                icon: s.icon,
                color: s.color,
                picture: s.picture.kind === "current" ? starterPictureVersion(s) : null,
                app: found.starters[s.name]?.app ?? null,
                // As for any app: its owner or a workspace admin may remove it (the workspace checks again when asked).
                manage: found.admin || found.starters[s.name]?.owner === who.viewer?.email,
                inside: s.inside,
                taken: takenOf(s.name),
              })),
        gallery: {
          cards: found.apps.map(card),
          total: found.total,
          next,
          jump: found.jump.map((j) => ({ card: card(j.app), opened: j.opened })),
          q: ask.q,
          sort: ask.sort,
          category: category ?? null,
          categories: found.categories,
          newest: found.newest.map(card),
        },
      }),
      { headers: HOME_PAGE },
    )
  })

  const starterPost = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    starter: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (request.method !== "POST")
      return HttpServerResponse.text(`${request.method} ${path}: POST it\n`, {
        status: 405,
      })

    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return refusal

    return yield* starterAdded(
      workspace,
      url,
      workspaceOrigin,
      starter,
      who.checked ? null : who.viewer,
      trace,
    )
  })

  const remixRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const posted = request.method === "POST"
    const refusal = yield* admit(workspace, who, posted, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer

    if (posted) return yield* remixMade(workspace, url, workspaceOrigin, viewer, trace)

    if (viewer === null)
      return HttpServerResponse.redirect(
        `/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
        { status: 303 },
      )

    return yield* remixAsked(workspace, url, workspaceOrigin, viewer, trace)
  })

  const sidebarJson = Effect.fn("gateway.sidebar")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const who = yield* pageWhoOf(workspace, url)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return refusal

    const [sb, counts] = yield* Effect.all(
      [
        workspaces.getByName(workspace.id).sidebar(who.viewer?.email ?? null),
        workspaces.getByName(workspace.id).navCounts(who.viewer, url.origin),
      ],
      { concurrency: 2 },
    )

    return HttpServerResponse.jsonUnsafe(
      {
        workspace: workspace.name,
        switcher: workspacePicker(workspace, url),
        icon: sb.icon,
        admin: sb.admin,
        counts: {
          all: sb.counts.all,
          yours: sb.counts.yours,
          starters: who.viewer === null ? 0 : STARTERS.length,
        },
        needs: counts.needs,
        requests: counts.requests,
        pinned: sb.pinned.map((app) => sidebarItemOf(app)),
        newest: sb.newest.map((r) => sidebarItemOf(r.app, r.time)),
      },
      { headers: { "cache-control": "no-store" } },
    )
  })

  const feedbackPost = Effect.fn("gateway.feedbackPost")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer
    const crossed = crossOrigin(request.headers, url.origin)

    if (viewer === null || crossed !== undefined || request.headers["origin"] === undefined)
      return json(
        {
          error: `Send feedback from ${url.host}, signed in.`,
          code: "denied",
          trace,
        },
        403,
      )

    const body = yield* cappedBody(request, 1024 * 1024)

    if (body.kind !== "read")
      return json({ error: "That note or image is too large.", code: "file_too_large", trace }, 413)

    const asked = Schema.decodeUnknownOption(FeedbackAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(asked))
      return json({ error: "Write a short note before sending.", code: "invalid", trace }, 400)

    if (asked.value.form !== (yield* session.formToken(viewer.email, url.host)))
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    const details = asked.value.details.trim()

    if (details === "")
      return json({ error: "Write a short note before sending.", code: "invalid", trace }, 400)

    const image = asked.value.image

    if (image !== undefined) {
      const bytes = Buffer.from(image.base64, "base64")

      if (bytes.length === 0 || bytes.length > MAX_FEEDBACK_IMAGE_BYTES)
        return json({ error: "That image is too large.", code: "file_too_large", trace }, 413)
    }

    const page = asked.value.page?.trim() ?? ""
    const firstLine = details.split("\n")[0]?.trim() ?? details
    const summary = firstLine.slice(0, 200)

    const stored = yield* apex.feedbackSubmit({
      workspace: workspace.id,
      person: viewer.email,
      category: asked.value.category,
      summary,
      goal: "",
      details,
      tool: page === "" ? "ui" : `ui:${page}`,
      calls: "[]",
      image,
    })

    if (stored.kind === "limited")
      return json(
        {
          error: "This workspace reached today's feedback limit. Try again tomorrow.",
          code: "busy",
          trace,
        },
        429,
      )

    yield* Effect.logInfo("feedback received").pipe(
      Effect.annotateLogs({
        trace,
        workspace: workspace.id,
        category: asked.value.category,
        page,
        hasImage: image !== undefined,
      }),
    )

    return json({ id: String(stored.id), trace })
  })

  return {
    home,
    starterPost,
    remixRoute,
    sidebarJson,
    feedbackPost,
  }
}
