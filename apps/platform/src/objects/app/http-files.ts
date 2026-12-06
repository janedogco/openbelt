import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { aboutOf, cardTags, nameOfSlug } from "../../check/cards.ts"
import { appUrl } from "@openbelt/model/hosts"
import { type Audience, NOT_SAVED_HEADER, publicUrl } from "../../lib/public.ts"
import {
  INSERTED_HEADER,
  PAGE_TAGS_VERSION,
  withPageStyle,
  withReporter,
} from "../../check/reporter.ts"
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

export const openHttpFileHandlers = (base: AppBase, deps: HttpFileDeps) => {
  const { config, name, log, pageOpened } = base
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
  ) {
    const { versions } = deps.access()
    const request = yield* HttpServerRequest

    const served = publicHides(filename)
      ? undefined
      : servedAt(path, (f) => !publicHides(f) && manifest.files.has(f), navigates(request))

    if (served !== undefined && "moved" in served) return movedTo(served.moved, request.url)

    const entry = served === undefined ? undefined : manifest.files.get(served.file)
    const bytes = entry === undefined ? undefined : yield* versions.body(entry.hash)

    if (served === undefined || entry === undefined || bytes === undefined)
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    const type = contentType(served.file)
    const page = opensPage(type, request)
    const baseHref = served.base

    if (opener !== undefined && page) yield* pageOpened(opener)

    const headers = {
      "cache-control": "no-cache",
      "x-openbelt-version": manifest.version,
      vary: "Sec-Fetch-Dest",
    }

    return page
      ? HttpServerResponse.uint8Array(
          new TextEncoder().encode(withPageStyle(new TextDecoder().decode(bytes), baseHref)),
          {
            contentType: type,
            headers: {
              ...headers,
              etag: `"${entry.hash}-page${(baseHref ?? "").length / 3}-${PAGE_TAGS_VERSION}"`,
            },
          },
        )
      : HttpServerResponse.uint8Array(bytes, {
          contentType: type,
          headers: { ...headers, etag: `"${entry.hash}"` },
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

    if (audience === "public") return yield* publicFile(manifest, path, filename, opener)
    const openbelt = yield* versions.config(manifest.version)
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

    const type = contentType(served?.file ?? filename)

    const shown = {
      theme: themeOf(request),
      autoUpdate: autoUpdateOf(request),
      base: served?.base ?? null,
    }

    if (opener !== undefined && opensPage(type, request)) yield* pageOpened(opener)

    const page = opensPage(type, request)
      ? withReporter(new TextDecoder().decode(bytes), manifest.version, shown)
      : undefined

    const headers = {
      "cache-control": "no-cache",
      "x-openbelt-version": manifest.version,
      vary: "Sec-Fetch-Dest",
      etag: `"${entry.hash}"`,
    }

    if (page === undefined)
      return HttpServerResponse.uint8Array(bytes, { contentType: type, headers })

    const { line, column, length } = page.inserted

    return HttpServerResponse.uint8Array(new TextEncoder().encode(page.html), {
      contentType: type,
      headers: {
        ...headers,
        [INSERTED_HEADER]: `${line}:${column}:${length}`,
        // What OpenBelt adds stays last: a page's ETag from before a change to it (sdk-preload) is then the same with another end.
        etag: `"${entry.hash}-${manifest.version}-${shown.theme}-${shown.autoUpdate ? 1 : 0}-${(shown.base ?? "").length / 3}-${PAGE_TAGS_VERSION}"`,
      },
    })
  })

  // The home page asks for the pictures of the cards it shows, and only those: one with none (or not tried for a while) is booked
  // again here, and one of an older format (light only, or 800×500) is taken again as pictures are taken now.
  const shot = Effect.fnUntraced(function* (query: URLSearchParams) {
    const shots = deps.shots()
    const taken = yield* shots.get()

    if (taken === undefined) yield* shots.missing()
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
  ) {
    const { versions } = deps.access()
    const shots = deps.shots()
    const taken = yield* shots.get()
    const text = yield* deps.cardText()

    // No card yet, or one of an older version (a live switch that booked no picture): take one.
    if (taken?.cards === undefined || taken.version !== versions.liveName()) yield* shots.missing()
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
