import type { Page, Request, Response } from "playwright-core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { appOfHost, inWorkspace, workspaceOfApp } from "@openbelt/model/hosts"
import { type ErrorCode, OUTSIDE_CHECK_HEADER, outsideCheck } from "@openbelt/model"
import {
  appLocations,
  INSERTED_HEADER,
  type Inserted,
  insertedOf,
} from "../../../../lib/reporter.ts"
import { BLOCKED_STATUS, type DataRequest } from "./steps.ts"

const MAX_LINES = 30

const STACK_FRAMES = 5

export const push = (lines: Array<string>, line: string) => {
  if (lines.length < MAX_LINES) lines.push(line)
}

const ours = (url: string) => /\/_log$|^[^?]*\/favicon\.ico$/.test(url)

const READS = new Set(["GET", "HEAD", "OPTIONS"])

const isWrite = (request: Request, root: URL) => {
  if (READS.has(request.method())) return false

  const url = new URL(request.url())

  return !(
    inWorkspace(url, workspaceOfApp(root)) && /^(?:\/_preview\/[^/]+)?\/_log$/.test(url.pathname)
  )
}

const DATA = /^(?:\/a\/[^/]+)?(?:\/_preview\/[^/]+)?\/_db(?:\/|$)/

const FN_CALL = /^(?:\/a\/[^/]+)?(?:\/_preview\/[^/]+)?\/_fn\//

const pathFrom = (url: URL, root: URL) => {
  const app = url.host === root.host ? undefined : appOfHost(url.host, workspaceOfApp(root).host)

  return app === undefined ? url.pathname : `/a/${app}${url.pathname}`
}

export const urlShown = (url: string, root: URL) =>
  url.startsWith(root.origin) ? url.slice(root.origin.length) : url

const TOOLS_CALL = /^(?:\/_preview\/[^/]+)?\/_tools\/call$/

const AI_STEP = /^(?:\/_preview\/[^/]+)?\/_ai\/step$/

const decodeToolRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ tool: Schema.String, code: Schema.String })),
)

const ruleOf = (body: string) =>
  Option.getOrUndefined(decodeDenial(body).pipe(Option.map((e) => e.rule)))

const decodeDenial = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ rule: Schema.String })),
)

const dataRequest = (request: Request, root: URL): DataRequest => {
  const pathname = pathFrom(new URL(request.url()), root)
  const app = root.pathname.replace(/\/$/, "")
  const path = pathname.startsWith(`${app}/`) ? pathname.slice(app.length) : pathname

  return {
    method: request.method(),
    path,
    names: [path, pathname.replace(/^(\/a\/[^/]+)\/_preview\/[^/]+/, "$1"), pathname],
    status: null,
    rule: undefined,
    expected: false,
  }
}

export const expectThrown = (
  requests: ReadonlyArray<DataRequest>,
  threw: { readonly status?: number; readonly rule?: string } | undefined,
) => {
  if (threw?.rule === undefined) return

  for (const request of requests) {
    if (request.status === threw.status && request.rule === threw.rule) request.expected = true
  }
}

const BLOCKED_BODY = JSON.stringify({
  error: "check_app is read-only (readonly: true): this write was blocked and nothing was saved",
  code: "check_readonly" satisfies ErrorCode,
})

export type Seen = {
  readonly errors: Array<string>
  readonly console: Array<string>
  readonly dialogs: Array<string>
  readonly failed: Array<string>
  readonly blocked: Array<string>
  readonly refusedTools: Array<string>
}

export const prefix = (who: string) => (who === "" ? "" : `[${who}] `)

export const watch = async (
  page: Page,
  root: string,
  blockWrites: boolean,
  who: string,
  seen: Seen,
  requests: Array<DataRequest>,
  scope: ReadonlyArray<string>,
) => {
  const home = new URL(root)
  // The apps this tab was refused for being outside the check: each is an error once, as a page that swallows the 403 looks clean.
  const outside = new Set<string>()
  const answered = new WeakSet<Request>()
  const data = new WeakMap<Request, DataRequest>()
  const pages = new Map<string, Inserted>()
  const local = (text: string) => appLocations(text, root, pages)
  const add = (lines: Array<string>, line: string) => push(lines, prefix(who) + line)

  const stackOf = (stack: string) =>
    local(
      stack
        .split("\n")
        .slice(0, STACK_FRAMES + 1)
        .join("\n"),
    )

  page.on("pageerror", (error) => {
    // A module's SyntaxError comes with an empty stack: its name and message say what it was.
    const said = error instanceof Error ? `${error.name}: ${error.message}` : String(error)

    add(
      seen.errors,
      error instanceof Error && error.stack?.includes(error.message) === true
        ? stackOf(error.stack)
        : said,
    )
  })
  const protocol = await page.context().newCDPSession(page)

  protocol.on("Runtime.consoleAPICalled", (message) => {
    const type = message.type === "warning" ? "warn" : message.type

    if (type !== "error" && type !== "warn") return

    const parts = message.args.map((arg) => {
      if (arg.subtype === "error") return stackOf(arg.description ?? "Error")

      return arg.type === "string" || arg.type === "number" || arg.type === "boolean"
        ? String(arg.value)
        : (arg.description ?? arg.type)
    })

    const where = message.stackTrace?.callFrames.find((frame) => {
      const inserted = pages.get(frame.url)

      return (
        inserted === undefined ||
        frame.lineNumber + 1 !== inserted.line ||
        frame.columnNumber + 1 < inserted.column ||
        frame.columnNumber + 1 >= inserted.column + inserted.length
      )
    })

    const at =
      where === undefined || message.args.some((arg) => arg.subtype === "error")
        ? ""
        : ` (${local(`${where.url}:${where.lineNumber + 1}:${where.columnNumber + 1}`)})`

    add(seen.console, `${type}: ${parts.join(" ")}${at}`)
  })
  await protocol.send("Runtime.enable")
  // A dialog would block the page (and every step after it): accept it, as OK, and say so.
  page.on("dialog", (dialog) => {
    add(seen.dialogs, `${dialog.type()} ${JSON.stringify(dialog.message())} (accepted)`)
    dialog.accept().catch(() => undefined)
  })

  if (blockWrites) {
    await page.context().route("**/*", async (route) => {
      const request = route.request()

      if (!isWrite(request, home)) {
        route.continue().catch(() => undefined)

        return
      }

      const url = new URL(request.url())

      if (
        inWorkspace(url, workspaceOfApp(home)) &&
        (FN_CALL.test(url.pathname) || TOOLS_CALL.test(url.pathname) || AI_STEP.test(url.pathname))
      ) {
        route
          .continue({ headers: { ...request.headers(), "x-openbelt-readonly": "1" } })
          .catch(() => undefined)

        return
      }

      answered.add(request)
      add(seen.blocked, `${request.method()} ${urlShown(request.url(), home)}`)

      if (DATA.test(new URL(request.url()).pathname)) {
        const recorded = dataRequest(request, new URL(root))

        recorded.status = BLOCKED_STATUS
        requests.push(recorded)
      }

      route
        .fulfill({ status: BLOCKED_STATUS, contentType: "application/json", body: BLOCKED_BODY })
        .catch(() => undefined)
    })
  }

  page.on("request", (request) => {
    const url = new URL(request.url())

    if (
      !inWorkspace(url, workspaceOfApp(home)) ||
      !DATA.test(url.pathname) ||
      answered.has(request)
    )
      return

    const recorded = dataRequest(request, new URL(root))

    data.set(request, recorded)
    requests.push(recorded)
  })
  page.on("requestfailed", (request) => {
    if (ours(request.url())) return

    const recorded = data.get(request)

    if (recorded !== undefined) recorded.status = 0

    add(
      seen.failed,
      `${request.method()} ${urlShown(request.url(), home)}: ${request.failure()?.errorText ?? "failed"}`,
    )
  })
  page.on("response", (response: Response) => {
    const inserted = insertedOf(response.headers()[INSERTED_HEADER])
    const refused = response.headers()[OUTSIDE_CHECK_HEADER]

    if (response.status() === 403 && refused !== undefined && !outside.has(refused)) {
      outside.add(refused)
      add(
        seen.errors,
        `${response.request().method()} ${urlShown(response.url(), home)} was refused: ${outsideCheck(scope, refused)}`,
      )
    }

    if (inserted !== undefined) pages.set(response.url().split("#")[0] ?? "", inserted)

    const recorded = data.get(response.request())

    if (recorded !== undefined) {
      const status = response.status()

      if (status !== 403) {
        recorded.status = status

        return
      }

      response
        .text()
        .then(ruleOf, () => undefined)
        .then((rule) => {
          recorded.rule = rule
          recorded.status = status

          return rule
        })
        .catch(() => undefined)

      return
    }

    if (response.status() === 403 && TOOLS_CALL.test(new URL(response.url()).pathname)) {
      response
        .text()
        .then((body) => {
          const refusal = decodeToolRefusal(body)

          if (Option.isSome(refusal))
            add(seen.refusedTools, `${refusal.value.tool}: ${refusal.value.code}`)
          else add(seen.failed, `403 POST ${urlShown(response.url(), home)}`)

          return undefined
        })
        .catch(() => undefined)

      return
    }

    if (
      blockWrites &&
      response.status() === 423 &&
      (FN_CALL.test(new URL(response.url()).pathname) ||
        TOOLS_CALL.test(new URL(response.url()).pathname))
    ) {
      add(seen.blocked, `POST ${urlShown(response.url(), home)}`)

      return
    }

    if (response.status() >= 400 && !ours(response.url()) && !answered.has(response.request())) {
      add(
        seen.failed,
        `${response.status()} ${response.request().method()} ${urlShown(response.url(), home)}`,
      )
    }
  })

  return protocol
}
