import type { Browser, Page, Response } from "playwright-core"
import { positive } from "@openbelt/runtime/settings"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { CheckReport, CheckStep } from "@openbelt/model"
import { COOKIE } from "../auth/session.ts"
import { type CardAsk, type CardsDrawn, renderCards } from "./cards.ts"
import { PREVIEW_HINT } from "./hints.ts"
import {
  assertAfter,
  BLOCKED_STATUS,
  type DataRequest,
  fillSaved,
  label,
  LOAD_TIMEOUT_MS,
  Problem,
  reason,
  runStep,
  settle,
  within,
} from "./steps.ts"
import { expectThrown, prefix, push, type Seen, urlShown, watch } from "./watch.ts"

const TIME_LIMIT_MS = positive("OPENBELT_CHECK_TIME_LIMIT_SECONDS", 30) * 1000

const PER_PERSON_MS = 10_000

const TOOLS_MS = 30_000

export const checkTimeLimit = (people: number, tools: boolean) =>
  TIME_LIMIT_MS + PER_PERSON_MS * Math.max(people - 1, 0) + (tools ? TOOLS_MS : 0)

const READ_LIMIT_MS = 5000

const COMMIT_TIMEOUT_MS = 6000

const MAX_TEXT = 3000

const MAX_CONTROLS = 40

const MAX_OPTIONS = 12

const ASSERT_MS = 3000

export type CheckTarget = {
  readonly by: string | null
  /**
   * What the check's sessions reach (gateway.ts onAppHost): check_app's apps, the checked app first; or a gallery picture's app,
   * with the apps that aren't private.
   */
  readonly scope:
    | { readonly kind: "apps"; readonly apps: ReadonlyArray<string> }
    | { readonly kind: "picture"; readonly app: string }
  readonly root: string
  readonly path: string
  readonly steps: ReadonlyArray<CheckStep>
  readonly width: number
  readonly screenshot: "none" | "report" | "gallery"
  readonly blockWrites: boolean
  readonly people: ReadonlyArray<Person>
  readonly others: ReadonlyArray<string>
  readonly trace: string
  readonly tools: boolean
  readonly isPublic?: boolean
  /** With a gallery picture: the app's link preview cards are drawn from it too (cards.ts). */
  readonly card: CardAsk | null
}

export type Person = {
  readonly name: string
  readonly email: string
  readonly shown: string
  readonly groups: ReadonlyArray<string>
}

export type Cookies = ReadonlyArray<{ readonly url: string; readonly value: string }>

export type Sealed = Omit<CheckTarget, "people"> & {
  readonly people: ReadonlyArray<Person & { readonly cookies: Cookies }>
  readonly cookies: Cookies
}

export type Checked = {
  readonly report: CheckReport
  readonly screenshot: Uint8Array | undefined
  readonly dark: Uint8Array | undefined
  /** The link preview cards, or why there are none (the picture had none to draw from, or drawing them failed). */
  readonly cards: CardsDrawn
  readonly ms: number
}

/** Both cards: two tabs of a few hundred ms each, with room for a busy machine. */
const CARDS_LIMIT_MS = 15_000

/** The page's theme-color: one with no media query first, as a browser in light mode would take it. */
const THEME_COLOR = `(document.querySelector('meta[name="theme-color"]:not([media])') ?? document.querySelector('meta[name="theme-color"]'))?.content ?? null`

const decodeTheme = Schema.decodeUnknownOption(Schema.NullOr(Schema.String))

// The page at 1280×800, saved at 1.5× (1920×1200): the gallery zooms into the app's middle and shows it large on 2× screens, so a
// smaller picture blurs its text (at 0.625×, 800×500, the featured app's picture showed 800 pixels across about 1,700).
const GALLERY = { width: 1280, height: 800, scale: 1.5, quality: 85, settleMs: 8000 } as const

const DARK_SETTLE = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 300))))`

const SUMMARY = `(() => {
  const clean = (s) => String(s || "").trim().replace(/\\s+/g, " ")
  const visible = (el) => el.getClientRects().length > 0
  const controls = [...document.querySelectorAll("button, a[href], input, select, textarea, [role=button]")]
    .filter((el) => visible(el) && el.type !== "hidden")
    .slice(0, ${MAX_CONTROLS})
    .map((el) => {
      const tag = el.tagName.toLowerCase()
      const id = el.id ? "#" + el.id : ""
      const type = tag === "input" ? "[type=" + (el.type || "text") + "]" : ""
      const name = clean(tag === "input" || tag === "textarea" || tag === "select" ? el.getAttribute("aria-label") || el.placeholder || el.name || (el.labels && el.labels[0] && el.labels[0].innerText) : el.innerText || el.getAttribute("aria-label") || el.title).slice(0, 60)
      const value = tag === "input" && (el.type === "checkbox" || el.type === "radio") ? (el.checked ? " checked" : "") : "value" in el && tag !== "button" && el.value ? " value=" + JSON.stringify(String(el.value).slice(0, 60)) : ""
      const options = tag === "select" ? " options: " + [...el.options].slice(0, ${MAX_OPTIONS}).map((o) => clean(o.label) === o.value ? JSON.stringify(o.value) : JSON.stringify(o.value) + " (" + clean(o.label) + ")").join(", ") + (el.options.length > ${MAX_OPTIONS} ? ", +" + (el.options.length - ${MAX_OPTIONS}) + " more" : "") : ""
      return tag + id + type + ' "' + name + '"' + value + (el.disabled ? " (disabled)" : "") + options
    })
  let text = document.body ? document.body.innerText : ""
  for (const select of document.querySelectorAll("select")) {
    const own = select.innerText
    if (own) text = text.replace(own, "")
  }
  return JSON.stringify({ title: document.title, text: text.trim().slice(0, ${MAX_TEXT}), controls })
})()`

const Summary = Schema.Struct({
  title: Schema.String,
  text: Schema.String,
  controls: Schema.Array(Schema.String),
})

const EMPTY: typeof Summary.Type = { title: "", text: "", controls: [] }

const decodeSummary = Schema.decodeUnknownOption(Schema.fromJsonString(Summary))

type Tab = {
  readonly who: string
  readonly email: string
  readonly page: Page
  readonly requests: Array<DataRequest>
  /** The page's own document's status, from the response event: goto's answer is null when a request interceptor handled it. */
  readonly document: { status: number | undefined }
  since: number
}

type StepLine = {
  readonly who: string
  readonly label: string
  state: "running" | "ok" | "FAILED" | "not run"
  detail: string
}

/** Where one check's time went: ms per phase, summed when a phase repeats (each step's settle), for its log line. */
export const phases = () => {
  const spent: Record<string, number> = {}
  let at = performance.now()

  return {
    spent,
    lap: (phase: string) => {
      const now = performance.now()

      spent[phase] = (spent[phase] ?? 0) + Math.round(now - at)
      at = now
    },
  }
}

type Lap = ReturnType<typeof phases>["lap"]

/** How many failed expects a check in a preview (or readonly) goes past before it stops. */
const SOFT_FAILS = 3

export const inspect = async (browser: Browser, target: Sealed, started: number, lap: Lap) => {
  const seen: Seen = {
    errors: [],
    console: [],
    dialogs: [],
    failed: [],
    blocked: [],
    refusedTools: [],
  }

  const version = browser.version()
  const agent = `Mozilla/5.0 Chrome/${version} OpenBeltCheck/${target.trace}${target.blockWrites ? " OpenBeltCheckRO/1" : ""}`

  const timeLimit = checkTimeLimit(target.people.length, target.tools)

  const lines: Array<StepLine> = []
  const tabs: Array<Tab> = []
  const contexts: Array<Awaited<ReturnType<Browser["newContext"]>>> = []
  const protocols: Array<{ readonly detach: () => Promise<void> }> = []
  const saved = new Map<string, string>()
  const preview = target.root.includes("/_preview/")
  let hinted = false
  let softFails = 0
  let status: number | null = null
  let shown = ""
  const stop = new AbortController()
  let closed = false

  const open = async (who: string, email: string, cookies: Cookies): Promise<Tab> => {
    let timedOut = false
    const pending = browser.newContext({ userAgent: agent, serviceWorkers: "block" })

    const context = await within(10_000, "opening a tab", () => pending).catch((cause: unknown) => {
      timedOut = true
      void pending.then(
        (late) => late.close().catch(() => undefined),
        () => undefined,
      )
      throw cause
    })

    if (timedOut || stop.signal.aborted || closed) {
      await context.close().catch(() => undefined)
      throw new Error("check stopped while opening a tab")
    }

    contexts.push(context)

    await within(5000, "opening a tab", () =>
      context.addInitScript(() => {
        Object.defineProperty(globalThis, "SharedWorker", {
          value: undefined,
          writable: false,
          configurable: false,
        })
      }),
    )

    const page = await within(10_000, "opening a tab", () => context.newPage())

    if (stop.signal.aborted || closed) {
      await context.close().catch(() => undefined)
      throw new Error("check stopped while opening a tab")
    }

    const requests: Array<DataRequest> = []

    const protocol = await watch(
      page,
      target.root,
      target.blockWrites,
      who,
      seen,
      requests,
      target.scope.kind === "apps" ? target.scope.apps : [target.scope.app],
    )

    protocols.push(protocol)

    const document: Tab["document"] = { status: undefined }

    page.on("response", (response: Response) => {
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
        document.status ??= response.status()
      }
    })

    await within(5000, "setting up the tab", async () => {
      if (stop.signal.aborted || closed) return

      await page.setViewportSize({
        width: target.width,
        height: target.screenshot === "gallery" ? GALLERY.height : target.width < 600 ? 844 : 768,
      })

      // A __Host- cookie: Secure, on that host alone (the browser keeps it to http://*.localhost
      // too), sealed for that host. SameSite=None: an app that frames another (workspace_embed_set) has the
      // framed app's session in a preview holding both, also where the browser counts each *.localhost host apart.
      if (cookies.length > 0 && !stop.signal.aborted && !closed) {
        await page.context().addCookies(
          cookies.map(({ url, value }) => {
            const parsed = new URL(url)

            return parsed.protocol === "https:"
              ? {
                  name: COOKIE,
                  value,
                  url: `${parsed.origin}/`,
                  secure: true,
                  httpOnly: true,
                  sameSite: "None" as const,
                }
              : {
                  name: COOKIE,
                  value,
                  domain: parsed.hostname,
                  path: "/",
                  secure: true,
                  httpOnly: true,
                  sameSite: "None" as const,
                }
          }),
        )

        if (stop.signal.aborted || closed) {
          await context.close().catch(() => undefined)
          throw new Error("check stopped while setting cookies")
        }
      }

      if (target.screenshot === "gallery") {
        await page.emulateMedia({ colorScheme: "light" })
      }
    })

    return { who, email, page, requests, document, since: 0 }
  }

  const load = async (tab: Tab) => {
    const loadStarted = Date.now()

    try {
      const response = await within(COMMIT_TIMEOUT_MS + 1000, "loading the page", () =>
        tab.page.goto(target.root + target.path.replace(/^\//, ""), {
          waitUntil: "commit",
          timeout: COMMIT_TIMEOUT_MS,
        }),
      )

      if (!stop.signal.aborted) status ??= response?.status() ?? tab.document.status ?? null

      const remaining = Math.max(LOAD_TIMEOUT_MS - (Date.now() - loadStarted), 1000)

      await within(remaining + 1000, "loading the page", () =>
        tab.page.waitForLoadState("load", { timeout: remaining }),
      )

      return true
    } catch (cause) {
      if (!stop.signal.aborted) {
        seen.errors.push(`${prefix(tab.who)}the page didn't load: ${reason(cause)}`)
      }

      return false
    }
  }

  const run = async () => {
    const people =
      target.people.length === 0
        ? [{ name: "", email: "", cookies: target.cookies }]
        : target.people

    for (const person of people) {
      const tab = await open(person.name, person.email, person.cookies)

      if (stop.signal.aborted) return

      tabs.push(tab)
    }

    lap("tabs")
    shown = tabs[0]?.who ?? ""

    const loaded = await Promise.all(tabs.map(load))

    lap("load")

    if (stop.signal.aborted || loaded.includes(false)) return

    // Before an eval, and before the page is read at the end, the longer wait (steps.ts, QUIET_MS).
    const before = (index: number) =>
      index >= target.steps.length || target.steps[index]?.action === "eval" ? "read" : "step"

    await Promise.all(tabs.map((tab) => settle(tab.page, before(0))))
    lap("settle")

    if (target.screenshot === "gallery") {
      await Promise.all(
        tabs.map((tab) =>
          within(GALLERY.settleMs, "waiting for the page to finish", async () => {
            await tab.page.waitForLoadState("networkidle", { timeout: GALLERY.settleMs - 500 })
            await tab.page.evaluate("document.fonts.ready.then(() => true)")
          }).catch(() => undefined),
        ),
      )
    }

    for (const [index, given] of target.steps.entries()) {
      const tab = tabs.find((t) => t.who === given.as) ?? tabs[0]

      if (stop.signal.aborted || tab === undefined) return

      const step = fillSaved(given, saved)
      const line: StepLine = { who: tab.who, label: label(step), state: "running", detail: "" }

      shown = tab.who
      lines.push(line)

      const since = tab.since

      tab.since = tab.requests.length

      try {
        const ran = await runStep(
          tab.page,
          target.root,
          step,
          () => tab.requests.slice(since),
          stop.signal,
        )

        lap("steps")
        await settle(tab.page, before(index + 1))
        lap("settle")

        if (step.assert !== undefined) {
          await assertAfter(
            tab.page,
            step.assert,
            step.ms ?? ASSERT_MS,
            step.action === "eval",
            stop.signal,
          ).catch((cause: Error) => {
            throw new Problem(`${reason(cause)}${ran.line}`)
          })
          expectThrown(tab.requests.slice(since), ran.threw)
          lap("expect")
        }

        if (stop.signal.aborted) return

        if (step.save !== undefined && ran.saved !== undefined) saved.set(step.save, ran.saved)

        line.state = "ok"
        line.detail = ran.line
      } catch (cause) {
        if (stop.signal.aborted) return

        line.state = "FAILED"
        line.detail = `: ${reason(cause)}`

        const expect = step.action === "expect"

        const aboutData =
          expect && (step.count !== undefined || /\d/.test(step.text ?? step.textIncludes ?? ""))

        if (aboutData && preview && !hinted) {
          hinted = true
          line.detail += PREVIEW_HINT
        }

        // In a preview or a readonly check, a failed expect writes nothing real, so the steps after it run too (up to
        // SOFT_FAILS of them): one call shows every failure. On a live app it stops, before a write it was guarding.
        if (expect && step.save === undefined && (preview || target.blockWrites)) {
          softFails++

          if (softFails < SOFT_FAILS) continue
        }

        return
      }
    }
  }

  const cleanup = async () => {
    closed = true
    await Promise.allSettled([
      ...protocols.map((p) => p.detach().catch(() => undefined)),
      ...contexts.map(async (ctx) => {
        try {
          await ctx.close()
        } catch {
          await ctx.clearCookies().catch(() => undefined)
          await ctx.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined)
          await ctx.close().catch(() => undefined)
        }
      }),
    ])
  }

  try {
    const finished = await new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(
        () => resolve(false),
        Math.max(timeLimit - (Date.now() - started), 1000),
      )

      run()
        .then(
          () => resolve(true),
          (cause: Error) => reject(cause),
        )
        .finally(() => clearTimeout(timer))
    })

    stop.abort()

    const incomplete = finished
      ? null
      : `stopped at the ${timeLimit / 1000}s limit for a check; below is what it saw until then`

    for (const line of lines) {
      if (line.state === "running") {
        line.state = "FAILED"
        line.detail = `: still running at the ${timeLimit / 1000}s limit`
      }
    }

    for (const step of target.steps.slice(lines.length)) {
      const who = target.people.length === 0 ? "" : (step.as ?? target.people[0]?.name ?? "")

      lines.push({ who, label: label(step), state: "not run", detail: "" })
    }

    const steps = lines.map(
      (line) => `${prefix(line.who)}${line.state}: ${line.label}${line.detail}`,
    )

    lap("steps")

    // When no tab ever received a document response (e.g. a wedged remote browser stuck on about:blank),
    // skip reading the DOM and taking screenshots rather than burning two more 5s timeouts on a dead page.
    const nothingLoaded =
      status === null &&
      seen.errors.length > 0 &&
      tabs.every((tab) => tab.document.status === undefined && tab.requests.length === 0)

    const summaries = nothingLoaded
      ? tabs.map(() => EMPTY)
      : await Promise.all(
          tabs.map((tab) =>
            within(READ_LIMIT_MS, "reading the page", () => tab.page.evaluate(SUMMARY)).then(
              (raw) => Option.getOrElse(decodeSummary(String(raw)), () => EMPTY),
              () => EMPTY,
            ),
          ),
        )

    lap("read")

    const current = tabs.find((tab) => tab.who === shown)
    const summary = (current === undefined ? undefined : summaries[tabs.indexOf(current)]) ?? EMPTY

    const gallery = (page: Page) =>
      within(READ_LIMIT_MS, "the screenshot", () =>
        (async () => {
          const session = await page.context().newCDPSession(page)

          try {
            const shot = await session.send("Page.captureScreenshot", {
              format: "webp",
              quality: GALLERY.quality,
              clip: {
                x: 0,
                y: 0,
                width: GALLERY.width,
                height: GALLERY.height,
                scale: GALLERY.scale,
              },
            })

            return Buffer.from(shot.data, "base64")
          } finally {
            await session.detach().catch(() => undefined)
          }
        })(),
      ).then(
        (bytes) => new Uint8Array(bytes),
        () => undefined,
      )

    const screenshot =
      nothingLoaded || target.screenshot === "none" || current === undefined
        ? undefined
        : target.screenshot === "gallery"
          ? await gallery(current.page)
          : await within(READ_LIMIT_MS, "the screenshot", () =>
              current.page.screenshot({ type: "jpeg", quality: 60 }),
            ).then(
              (bytes) => new Uint8Array(bytes),
              () => undefined,
            )

    const dark =
      target.screenshot === "gallery" && current !== undefined && screenshot !== undefined
        ? await within(READ_LIMIT_MS, "switching the page to dark", async () => {
            await current.page.emulateMedia({ colorScheme: "dark" })
            await current.page.evaluate(DARK_SETTLE)
            await current.page
              .waitForLoadState("networkidle", { timeout: 1000 })
              .catch(() => undefined)
          }).then(
            () => gallery(current.page),
            () => undefined,
          )
        : undefined

    const ask = target.card

    const cards: CardsDrawn =
      ask === null
        ? { kind: "none", why: "none asked for" }
        : current === undefined || screenshot === undefined || target.screenshot !== "gallery"
          ? { kind: "none", why: "no picture to draw them from" }
          : await within(CARDS_LIMIT_MS, "drawing the link preview cards", async () => {
              const theme = decodeTheme(await current.page.evaluate(THEME_COLOR))

              return renderCards(
                browser,
                ask,
                { title: summary.title, theme: Option.getOrNull(theme) },
                screenshot,
              )
            }).then(
              (drawn): CardsDrawn => ({ kind: "drawn", cards: drawn }),
              (cause: unknown): CardsDrawn => ({
                kind: "none",
                why: `drawing them failed: ${reason(cause)}`,
              }),
            )

    lap("pictures")

    const share = Math.max(tabs.length, 1)

    const people = tabs.map((tab, index) => {
      const seenThere = summaries[index] ?? EMPTY

      return {
        name: tab.who,
        email: tab.email,
        url: urlShown(tab.page.url(), new URL(target.root)),
        title: seenThere.title,
        text: seenThere.text.slice(0, Math.floor(MAX_TEXT / share)),
        controls: seenThere.controls.slice(0, Math.floor(MAX_CONTROLS / share)),
      }
    })

    const withPeople = target.people.length > 0
    const denied: Array<CheckReport["denied"][number]> = []
    const expectedDenials: Array<CheckReport["denied"][number]> = []
    const failed = [...seen.failed]

    for (const tab of tabs) {
      for (const request of tab.requests) {
        const { status: got, rule } = request

        if (got === null || got < 400 || got === BLOCKED_STATUS) continue

        if (rule !== undefined) {
          const person = tab.who === "" ? null : tab.who

          ;(request.expected ? expectedDenials : denied).push({
            person,
            method: request.method,
            path: request.path,
            rule,
          })
        } else if (!request.expected) {
          push(failed, `${prefix(tab.who)}${got} ${request.method} ${request.path}`)
        }
      }
    }

    const base: CheckReport = {
      url: current === undefined ? "" : urlShown(current.page.url(), new URL(target.root)),
      status,
      title: summary.title,
      errors: seen.errors,
      console: seen.console,
      dialogs: seen.dialogs,
      failedRequests: failed,
      denied,
      expectedDenials,
      blocked: seen.blocked,
      refusedTools: seen.refusedTools,
      steps,
      text: withPeople ? "" : summary.text,
      controls: withPeople ? [] : summary.controls,
      incomplete,
      ms: Date.now() - started,
    }

    const report: CheckReport = withPeople ? { ...base, people } : base

    return { report, screenshot, dark, cards }
  } finally {
    await within(3000, "closing check contexts", cleanup).catch(() => undefined)
  }
}
