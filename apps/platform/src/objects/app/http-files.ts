import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { aboutOf, cardTags, nameOfSlug } from "../../lib/app-cards.ts"
import { crossOriginIsolatedOf } from "@openbelt/model"
import { appUrl } from "@openbelt/model/hosts"
import { COI_HEADERS } from "../../lib/http.ts"
import {
  EXTERNAL_BLOB_HASH_HEADER,
  EXTERNAL_BLOB_KEY_HEADER,
  EXTERNAL_BLOB_SIZE_HEADER,
  externalBlobKey,
} from "../../lib/files.ts"
import { type Audience, NOT_SAVED_HEADER, publicUrl } from "../../lib/public.ts"
import {
  INSERTED_HEADER,
  PAGE_TAGS_VERSION,
  withPageStyle,
  withReporter,
} from "../../lib/reporter.ts"
import type { Opener } from "./usage.ts"
import { fromLaterOpenBelt } from "./versions.ts"
import type { AppBase, AppDataAccess, AppShots } from "./context.ts"
import {
  autoUpdateOf,
  type CardText,
  contentType,
  lists,
  movedTo,
  navigates,
  opensPage,
  publicHides,
  servedAt,
  themeOf,
} from "./shared.ts"

type HttpFileDeps = {
  readonly access: () => AppDataAccess
  readonly shots: () => AppShots
  readonly cardText: () => Effect.Effect<CardText | undefined, never, Runtime.HoldingTurn>
}

const withIsolation = (
  headers: Record<string, string>,
  isolated: boolean,
  iframe: boolean,
): Record<string, string> =>
  isolated
    ? iframe
      ? { ...headers, ...COI_HEADERS, "cross-origin-resource-policy": "cross-origin" }
      : { ...headers, ...COI_HEADERS }
    : headers

export const openHttpFileHandlers = (base: AppBase, deps: HttpFileDeps) => {
  const { state, config, name, workspaceId, repairOrigin, log, pageOpened } = base
  const { publicHost } = config

  /**
   * A file of the live version for anyone on the public host: how the app works inside (openbelt.json, skills/, functions/) isn't
   * theirs, the page gets no error reporter (the public host takes no /_log), and a miss isn't written to the app's log.
   */
  const publicFile = Effect.fnUntraced(function* (
    manifest: NonNullable<Effect.Success<ReturnType<AppDataAccess["versions"]["get"]>>>,
    path: string,
    filename: string,
    opener: Opener | undefined,
    isolated: boolean,
  ) {
    const { versions } = deps.access()
    const request = yield* HttpServerRequest

    const served = publicHides(filename)
      ? undefined
      : servedAt(path, (f) => !publicHides(f) && manifest.files.has(f), navigates(request))

    if (served !== undefined && "moved" in served) return movedTo(served.moved, request.url)

    const entry = served === undefined ? undefined : manifest.files.get(served.file)

    if (served === undefined || entry === undefined)
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    const type = contentType(served.file)
    const page = opensPage(type, request)
    const baseHref = served.base
    const iframe = request.headers["sec-fetch-dest"] === "iframe"

    const headers = withIsolation(
      {
        "cache-control": "no-cache",
        "x-openbelt-version": manifest.version,
        vary: "Sec-Fetch-Dest",
      },
      isolated,
      iframe,
    )

    const ws = workspaceId()

    if (!page && ws !== undefined && (yield* versions.isExternal(entry.hash))) {
      return HttpServerResponse.empty({
        status: 200,
        headers: {
          ...headers,
          "content-type": type,
          etag: `"${entry.hash}${isolated ? (iframe ? "-coi-if" : "-coi") : ""}"`,
          [EXTERNAL_BLOB_KEY_HEADER]: externalBlobKey(ws, state.id.toString(), entry.hash),
          [EXTERNAL_BLOB_HASH_HEADER]: entry.hash,
          [EXTERNAL_BLOB_SIZE_HEADER]: String(entry.size),
        },
      })
    }

    const bytes = yield* versions.body(entry.hash)

    if (bytes === undefined) return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (opener !== undefined && page) yield* pageOpened(opener)

    return page
      ? HttpServerResponse.uint8Array(
          new TextEncoder().encode(withPageStyle(new TextDecoder().decode(bytes), baseHref)),
          {
            contentType: type,
            headers: {
              ...headers,
              etag: `"${entry.hash}-page${(baseHref ?? "").length / 3}-${PAGE_TAGS_VERSION}${isolated ? (iframe ? "-coi-if" : "-coi") : ""}"`,
            },
          },
        )
      : HttpServerResponse.uint8Array(bytes, {
          contentType: type,
          headers: {
            ...headers,
            etag: `"${entry.hash}${isolated ? (iframe ? "-coi-if" : "-coi") : ""}"`,
          },
        })
  })

  const file = Effect.fnUntraced(function* (
    path: string,
    trace: string,
    version: string | undefined,
    audience: Audience,
    opener: Opener | undefined,
  ) {
    const { versions } = deps.access()
    const manifest = version === undefined ? undefined : yield* versions.get(version)

    if (manifest === undefined) {
      const request = yield* HttpServerRequest

      if (navigates(request)) {
        return HttpServerResponse.text("Not saved yet", {
          status: 404,
          headers: { [NOT_SAVED_HEADER]: "1" },
        })
      }

      return HttpServerResponse.text("This app has no deployed version yet.\n", {
        status: 404,
      })
    }

    const filename = path === "" || path.endsWith("/") ? `${path}index.html` : path
    const openbelt = yield* versions.config(manifest.version)

    const isolated = openbelt.kind === "read" && crossOriginIsolatedOf(openbelt.config)

    if (audience === "public") return yield* publicFile(manifest, path, filename, opener, isolated)
    const request = yield* HttpServerRequest

    const hiddenFunctionFile = (filePath: string) => {
      const fn = /^functions\/([^/]+)\.js$/.exec(filePath)?.[1]

      if (fn !== undefined && openbelt.kind === "read" && lists(openbelt.config, fn))
        return { kind: "listed" as const, fn, filePath }

      if (filePath.startsWith("functions/") && fromLaterOpenBelt(openbelt))
        return { kind: "later" as const, filePath }

      return undefined
    }

    const served = servedAt(path, (f) => manifest.files.has(f), navigates(request))

    if (served !== undefined && "moved" in served) return movedTo(served.moved, request.url)

    const blocked = hiddenFunctionFile(served?.file ?? filename)

    if (blocked?.kind === "listed") {
      return HttpServerResponse.text(
        `Not found: ${blocked.filePath} is the function "${blocked.fn}", which runs on OpenBelt: pages call it with db.fn("${blocked.fn}", input) from /sdk.js\n`,
        { status: 404 },
      )
    }

    if (blocked?.kind === "later") {
      yield* log(
        "warn",
        trace,
        `404 ${blocked.filePath}: functions/ under a later OpenBelt's openbelt.json`,
      )

      return HttpServerResponse.text(
        `Not found: ${blocked.filePath}: this app's openbelt.json is a later OpenBelt's, and its functions/ files may be server code, which is never served. Deploy the app again to serve functions/ as files.\n`,
        { status: 404 },
      )
    }

    const entry = served === undefined ? undefined : manifest.files.get(served.file)

    if (entry === undefined) {
      yield* log("warn", trace, `404 ${filename} (version ${manifest.version})`)

      return HttpServerResponse.text(`Not found: ${filename}\n`, { status: 404 })
    }

    const type = contentType(served?.file ?? filename)
    const isPage = opensPage(type, request)
    const iframe = request.headers["sec-fetch-dest"] === "iframe"

    const headers = withIsolation(
      {
        "cache-control": "no-cache",
        "x-openbelt-version": manifest.version,
        vary: "Sec-Fetch-Dest",
        etag: `"${entry.hash}${isolated ? (iframe ? "-coi-if" : "-coi") : ""}"`,
      },
      isolated,
      iframe,
    )

    const ws = workspaceId()

    if (!isPage && ws !== undefined && (yield* versions.isExternal(entry.hash))) {
      return HttpServerResponse.empty({
        status: 200,
        headers: {
          ...headers,
          "content-type": type,
          [EXTERNAL_BLOB_KEY_HEADER]: externalBlobKey(ws, state.id.toString(), entry.hash),
          [EXTERNAL_BLOB_HASH_HEADER]: entry.hash,
          [EXTERNAL_BLOB_SIZE_HEADER]: String(entry.size),
        },
      })
    }

    const bytes = yield* versions.body(entry.hash)

    if (bytes === undefined) {
      yield* log(
        "error",
        trace,
        `version ${manifest.version} lists ${filename} but its bytes are missing`,
      )

      return HttpServerResponse.text("Internal error: a file of this version is missing\n", {
        status: 500,
      })
    }

    const shown = {
      theme: themeOf(request),
      autoUpdate: autoUpdateOf(request),
      base: served?.base ?? null,
    }

    if (opener !== undefined && isPage) yield* pageOpened(opener)

    const page = isPage
      ? withReporter(new TextDecoder().decode(bytes), manifest.version, shown)
      : undefined

    if (page === undefined)
      return HttpServerResponse.uint8Array(bytes, { contentType: type, headers })

    const { line, column, length } = page.inserted

    return HttpServerResponse.uint8Array(new TextEncoder().encode(page.html), {
      contentType: type,
      headers: {
        ...headers,
        [INSERTED_HEADER]: `${line}:${column}:${length}`,
        // What OpenBelt adds stays last: a page's ETag from before a change to it (sdk-preload) is then the same with another end.
        etag: `"${entry.hash}-${manifest.version}-${shown.theme}-${shown.autoUpdate ? 1 : 0}-${(shown.base ?? "").length / 3}-${PAGE_TAGS_VERSION}${isolated ? (iframe ? "-coi-if" : "-coi") : ""}"`,
      },
    })
  })

  // The home page asks for the pictures of the cards it shows, and only those: one with none (or not tried for a while) is booked
  // again here, and one of an older format (light only, or 800×500) is taken again as pictures are taken now.
  const shot = Effect.fnUntraced(function* (query: URLSearchParams, callerOrigin?: string) {
    const shots = deps.shots()
    const taken = yield* shots.get()
    const root = repairOrigin(callerOrigin)

    if (taken === undefined) yield* shots.missing(root)
    else yield* shots.outdated()

    if (taken === undefined) {
      return HttpServerResponse.text(`${name()} has no picture yet.\n`, {
        status: 404,
        headers: { "cache-control": "no-store" },
      })
    }

    const dark = query.get("theme") === "dark" ? taken.dark : undefined

    return HttpServerResponse.uint8Array(dark ?? taken.image, {
      contentType: "image/webp",
      headers: {
        "x-openbelt-backgrounds": shots.backgrounds() ?? undefined,
        "x-openbelt-theme": dark === undefined ? "light" : "dark",
        "cache-control":
          query.get("v") === taken.at ? "private, max-age=31536000, immutable" : "no-cache",
        "x-openbelt-version": taken.version,
        "x-openbelt-taken": taken.at,
      },
    })
  })

  // A link previewer (Slack, iMessage, X), which never signs in. On the workspace host: the app's own card and line if openbelt.json
  // says "card": "public", else the workspace's private one. On the public host the app is anyone's already, so always its own, and
  // never the private one. The gateway sends it here (_og for a page, _og.png for the image).
  const linkPreview = Effect.fnUntraced(function* (
    image: boolean,
    query: URLSearchParams,
    audience: Audience,
    callerOrigin?: string,
  ) {
    const { versions } = deps.access()
    const shots = deps.shots()
    const taken = yield* shots.get()
    const root = repairOrigin(callerOrigin)
    const text = yield* deps.cardText()

    // No card yet, or one of an older version (a live switch that booked no picture): take one.
    if (taken?.cards === undefined || taken.version !== versions.liveName())
      yield* shots.missing(root)
    else yield* shots.outdated()

    const own = audience === "public" || text?.config.card === "public"
    // Only a card drawn from the live version: one from an older (maybe private) version shows what that one had.
    const shown = own && taken?.version === versions.liveName()

    if (image) {
      const cards = taken?.cards

      if (cards === undefined || taken === undefined || (audience === "public" && !shown))
        return HttpServerResponse.text(`${name()} has no link preview card yet.\n`, {
          status: 404,
          headers: { "cache-control": "no-store" },
        })

      return HttpServerResponse.uint8Array(shown ? cards.card : cards.private, {
        contentType: "image/jpeg",
        headers: {
          "cache-control":
            query.get("v") === `${taken.at}${shown ? "" : "-p"}`
              ? "public, max-age=31536000, immutable"
              : "public, max-age=300",
        },
      })
    }

    const workspace = text?.workspace ?? ""

    const url =
      text === undefined
        ? ""
        : audience === "public"
          ? publicUrl(text.origin, name(), workspace, publicHost)
          : appUrl(text.origin, name())

    const title = text?.config.title ?? taken?.cards?.title ?? nameOfSlug(name())
    // The app's own words: on the public host always, on the workspace host only beside its own card.
    const words = audience === "public" || shown

    return HttpServerResponse.text(
      cardTags({
        url,
        title: words ? title : `An app in ${workspace}`,
        description: words
          ? aboutOf(title, text?.description ?? "")
          : `Sign in with your ${workspace} account to open it.`,
        image:
          taken?.cards === undefined || url === "" || (audience === "public" && !shown)
            ? null
            : `${url}_og.png?v=${encodeURIComponent(`${taken.at}${shown ? "" : "-p"}`)}`,
      }),
      {
        contentType: "text/html; charset=utf-8",
        headers: { "cache-control": "public, max-age=300" },
      },
    )
  })

  return { file, shot, linkPreview }
}
