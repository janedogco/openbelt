import { isDeviceTarget } from "../lib/device-apps.ts"
import { CollectionChange } from "../objects/workspace/app-collections.ts"
import { cappedBody } from "../objects/app/index.ts"
import { appIconSvg } from "@openbelt/model/app-icons"
import { isAppCategory } from "@openbelt/model/categories"
import { colorOfName } from "../lib/colors.ts"
import type { Listed, PageAsk } from "../objects/workspace/directory.ts"
import { galleryParts, homePage, workspacePages } from "../web/home/index.ts"
import { launchPath, launchUrl } from "@openbelt/model/hosts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import { AppName, appPath, type Viewer, type Workspace } from "@openbelt/model"
import { starterInside, startersList } from "../objects/workspace/starters.ts"
import { hasStudioAi } from "./helpers.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import type { PluginBanner } from "../web/home/types.ts"
import {
  cardOf,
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

const CollectionAsk = Schema.fromJsonString(
  Schema.Struct({ form: Schema.String, change: CollectionChange }),
)

const StarterAsk = Schema.fromJsonString(
  Schema.Struct({ form: Schema.String, app: Schema.optionalKey(AppName) }),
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

const COLLECTION_SHELF = 4

/** How many apps ⌘K lists: the ones found, or the ones you use most. */
const PALETTE_APPS = 8

const paletteEntry = (app: Listed) => {
  const c = cardOf(app, false)

  return {
    name: c.name,
    href: launchPath(c.name),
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
    workspaces,
    aiConfig,
    extraPages,
    studioEnabled,
    signingInAt,
    session,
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
        Effect.map(() => json({ app: name, url: launchUrl(workspaceOrigin, name), trace })),
        Effect.catchTags({
          Refused: (e) =>
            Effect.succeed(json({ error: e.said ?? e.message, code: "denied", trace }, 403)),
        }),
      )
  })

  const collections = Effect.fn("gateway.collections")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const who = yield* pageWhoOf(workspace, url)
    const holder = workspaces.getByName(workspace.id)

    if (
      !who.viewer ||
      who.checked ||
      who.band ||
      (yield* holder.admit(who.viewer)).kind !== "member"
    )
      return json({ error: "Sign in to manage your collections.", trace }, 403)

    const person = who.viewer.email

    if (request.method === "GET")
      return HttpServerResponse.jsonUnsafe((yield* holder.appCollections(person)).list, {
        headers: { "cache-control": "no-store" },
      })

    if (request.method !== "POST") return json({ error: "Use GET or POST.", trace }, 405)

    if (!request.headers["origin"] || crossOrigin(request.headers, url.origin) !== undefined)
      return json({ error: "Use the Apps page to manage collections.", trace }, 403)
    const body = yield* cappedBody(request, 128 * 1024)

    if (body.kind !== "read") return json({ error: "The request is too large.", trace }, 413)
    const ask = Schema.decodeUnknownOption(CollectionAsk)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(ask)) return json({ error: "Invalid collection change.", trace }, 400)

    if (ask.value.form !== (yield* session.formToken(person, url.host)))
      return json({ error: "Reload the page and try again.", trace }, 403)

    return yield* holder.changeCollection(person, ask.value.change).pipe(
      Effect.map((id) => json({ id }, 200)),
      Effect.catchTags({ Refused: (e) => Effect.succeed(json({ error: e.message, trace }, 400)) }),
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
        : tabbed === "trash" && who.viewer !== null
          ? "trash"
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

    const filter =
      who.viewer !== null && !mine && category === undefined ? asked.get("filter") : null

    const personal =
      tab === "apps" && who.viewer !== null && !who.band && category === undefined && !mine

    const collection = personal ? asked.get("collection") || null : null
    const fromDirectory = personal && asked.get("collections") === "1"
    const directory = fromDirectory && !collection

    const ask: Omit<PageAsk, "seen"> = collection
      ? { ...every, collection }
      : mine && who.viewer !== null
        ? { ...every, owner: who.viewer.email }
        : isDeviceTarget(filter) || filter === "new" || filter === "recent" || filter === "pinned"
          ? { ...every, filter }
          : every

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
              : workspacePages(extraPages())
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
      const outsideCollection = personal ? asked.get("outsideCollection") : null

      const found = yield* holder.gallery(
        outsideCollection ? { ...every, outsideCollection, limit: 30 } : ask,
        HOME_SHELF,
        viewerEmail,
      )

      const next = from + found.apps.length < found.total ? from + found.apps.length : null

      const card = (app: Listed) => ({
        ...cardOf(app, viewerEmail !== null && (found.admin || app.owner === viewerEmail)),
        unopened: found.unopened.includes(app.id),
      })

      const parts = galleryParts(found.apps.map(card), workspaceOrigin)

      return HttpServerResponse.jsonUnsafe(
        { html: parts.grid, total: found.total, next },
        { headers: { "cache-control": "no-store" } },
      )
    }

    const [found, form, wsList, archivedRows, trashedRows, aiInfo, userCollections] =
      yield* Effect.all(
        [
          holder.gallery(ask, HOME_SHELF, viewerEmail),
          who.viewer === null
            ? Effect.succeed(null)
            : session.formToken(who.viewer.email, url.host),
          workspacesForMenu(workspace, url, who.viewer),
          tab === "archived" && who.viewer !== null
            ? platformPlugins.studio().archivedFor(workspace.id, who.viewer.email)
            : Effect.succeed([]),
          who.viewer !== null ? holder.deletedApps(who.viewer) : Effect.succeed([]),
          allowStudio && who.viewer !== null
            ? platformPlugins.ai().connectInfo(workspace.id, who.viewer)
            : Effect.succeed({ ok: false as const }),
          personal && viewerEmail !== null
            ? holder.appCollections(
                viewerEmail,
                directory ? "all" : collection ? { id: collection } : { shelf: COLLECTION_SHELF },
              )
            : Effect.succeed(null),
        ],
        { concurrency: 7 },
      )

    const next = from + found.apps.length < found.total ? from + found.apps.length : null

    // Its owner or a workspace admin may delete an app; the workspace checks again when asked.
    const card = (app: Listed) => ({
      ...cardOf(app, viewerEmail !== null && (found.admin || app.owner === viewerEmail)),
      unopened: found.unopened.includes(app.id),
    })

    // A starter's name another app already has: that app, and the free name to add the starter as instead.
    const takenOf = (starter: string) => {
      const taken = found.taken[starter]

      return taken === undefined ? null : { card: card(taken.app), free: taken.free }
    }

    const aiConnected = allowStudio && who.viewer !== null && hasStudioAi(aiInfo, aiConfig)

    const pluginBanners: Array<PluginBanner> = []

    for (const slot of platformPlugins.uiSlots("workspace-banner")) {
      try {
        const rendered = slot.render({
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          viewerEmail: who.viewer?.email,
        })

        if (rendered !== null) {
          pluginBanners.push({
            id: `${slot.pluginId}:${slot.id}`,
            title: rendered.title,
            body: rendered.body,
            tone: rendered.tone ?? "info",
            href: rendered.href,
            linkLabel: rendered.linkLabel,
          })
        }
      } catch (cause) {
        yield* Effect.logWarning(
          `plugin ui slot ${slot.pluginId}:${slot.id} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
      }
    }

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
        pluginBanners,
        tab,
        mine,
        admin: found.admin,
        sidebar: sidebarDataOf(
          found.sidebar,
          who.viewer === null ? 0 : startersList().length,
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
        trash: trashedRows.map((item) => ({
          id: item.id,
          name: item.name,
          title: item.title,
          color: item.color ?? colorOfName(item.name),
          icon: item.icon === null ? null : appIconSvg(item.icon),
          deletedAt: item.deletedAt,
          purgeAt: item.purgeAt,
        })),
        // Only someone signed in can add one, so only they see them.
        starters:
          who.viewer === null
            ? []
            : startersList().map((s) => ({
                name: s.name,
                title: s.title,
                description: s.description,
                icon: s.icon,
                color: s.color,
                picture: s.picture.kind === "current" ? starterPictureVersion(s) : null,
                app: found.starters[s.name]?.app ?? null,
                // As for any app: its owner or a workspace admin may remove it (the workspace checks again when asked).
                manage: found.admin || found.starters[s.name]?.owner === who.viewer?.email,
                inside: starterInside(s.name) ?? s.inside,
                taken: takenOf(s.name),
              })),
        gallery: {
          cards: found.apps.map(card),
          total: found.total,
          next,
          filter: ask.filter ?? null,
          availableDevices: found.availableDevices,
          q: ask.q,
          sort: ask.sort,
          category: category ?? null,
          categories: found.categories,
          collections: userCollections,
          collection,
          directory,
          fromDirectory,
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

    const newest = sb.newest.map((r) => sidebarItemOf(r.app, r.time))

    return HttpServerResponse.jsonUnsafe(
      {
        workspace: workspace.name,
        switcher: workspacePicker(workspace, url),
        icon: sb.icon,
        admin: sb.admin,
        counts: {
          all: sb.counts.all,
          yours: sb.counts.yours,
          starters: who.viewer === null ? 0 : startersList().length,
        },
        needs: counts.needs,
        requests: counts.requests,
        pinned: sb.pinned.map((app) => sidebarItemOf(app)),
        newest,
        recent: newest, // iOS 1.0 requires this key to decode the widget catalog.
      },
      { headers: { "cache-control": "no-store" } },
    )
  })

  return {
    home,
    starterPost,
    collections,
    sidebarJson,
  }
}
