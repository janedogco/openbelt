// The browser scripts of a deploy that can't run at all: a page whose script doesn't parse opens blank for everyone, and never loads
// the SDK that would bring it the next version. Bun's own HTML parser finds a page's scripts, in one pass over it.
import * as Runtime from "@openbelt/runtime"
import type { HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"

/** A bigger file is a library or a build, not a page written by hand. Parsing is on the server's own thread, so both are small. */
const FILE_BYTES = 64 * 1024

/** What one deploy's check reads in all; past it, files go unchecked. */
const DEPLOY_BYTES = 256 * 1024

const PROBLEMS_SHOWN = 3

const JAVASCRIPT = /^(?:|module|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i

/** What marks a script for browsers from before modules. */
const OLD = ["nomodule", "language", "for"]

const PAGE = /\.html?$/i

const SCRIPT = /\.m?js$/i

type Script = {
  /** The file it loads, or null: `code` is written in the page, from `start` (-1: not found there). */
  readonly src: string | null
  readonly code: string
  readonly start: number
}

const HTML = "http://www.w3.org/1999/xhtml"

/**
 * The scripts a browser runs in `html`: not one in a template, a comment, an attribute or a drawing (svg), nor one that never closes or
 * is for old browsers only. `moved`: a <base> or an import map changes what its addresses name, so they aren't followed.
 */
const scriptsOf = (html: string) => {
  const found: Array<Script> = []
  let templates = 0
  let moved = false
  let open: { readonly src: string | null; code: string } | undefined
  let from = 0

  const pass = (text: string) => {
    const at = html.indexOf(text, from)

    if (at !== -1) from = at + text.length

    return at
  }

  new HTMLRewriter()
    .on("template", {
      element: (element) => {
        if (!element.canHaveContent) return

        templates += 1
        element.onEndTag(() => {
          templates -= 1
        })
      },
    })
    .on("base", {
      element: () => {
        moved = true
      },
    })
    .on("script", {
      element: (element) => {
        open = undefined

        if (!element.canHaveContent || element.namespaceURI !== HTML || templates > 0) return

        const type = element.getAttribute("type") ?? ""

        if (type.toLowerCase() === "importmap") moved = true

        if (!JAVASCRIPT.test(type) || OLD.some((name) => element.hasAttribute(name))) return

        const script = { src: element.getAttribute("src"), code: "" }

        open = script
        element.onEndTag(() => {
          open = undefined
          found.push({
            ...script,
            start: script.src === null && script.code !== "" ? pass(`>${script.code}`) + 1 : 0,
          })
        })
      },
      text: (chunk) => {
        if (open !== undefined) open.code += chunk.text
      },
    })
    .onDocument({
      comments: (comment) => {
        pass(comment.text)
      },
    })
    .transform(html)

  return { scripts: found, moved }
}

/** Where `code` starts in `html`, as blank lines and columns before it: a problem's line and column are then the page's. */
const placed = (html: string, { code, start }: Script) => {
  if (start <= 0) return code

  const before = html.slice(0, start)
  const line = before.split("\n").length - 1

  return `${"\n".repeat(line)}${" ".repeat(start - before.lastIndexOf("\n") - 1)}${code}`
}

const problemsIn = (path: string, html: string) => {
  const problems: Array<string> = []

  for (const script of scriptsOf(html).scripts) {
    if (script.src !== null || Runtime.syntaxProblem(script.code, path) === undefined) continue

    const problem = Runtime.syntaxProblem(placed(html, script), path)

    if (problem !== undefined) problems.push(problem)

    if (problems.length === PROBLEMS_SHOWN) break
  }

  return problems
}

/** The app's own file `asked` names from the file at `path`; undefined: another host's, or a package. */
const fileAt = (asked: string, path: string) => {
  const url = URL.parse(asked, `http://app/${path}`)

  if (url === null || url.host !== "app") return undefined

  try {
    return decodeURIComponent(url.pathname.slice(1))
  } catch {
    return undefined
  }
}

type Files = ReadonlyMap<string, { readonly hash: string; readonly size: number }>

/** A file's text, or undefined: it isn't there, or is past what the check reads. */
type ReadText = (path: string) => Effect.Effect<string | undefined, never, HoldingTurn>

/** The .js files a browser runs as they are: a page loads them as a script, or one of those (or a page's own module) imports them. */
const filesRun = Effect.fnUntraced(function* (files: Files, readText: ReadText) {
  const run = new Set<string>()
  const next: Array<string> = []

  const add = (asked: string, path: string) => {
    const file = fileAt(asked, path)

    if (file === undefined || run.has(file) || !files.has(file)) return

    run.add(file)
    next.push(file)
  }

  const imports = (code: string, path: string) => {
    for (const asked of Runtime.importsOf(code)) if (/^\.{0,2}\//.test(asked)) add(asked, path)
  }

  for (const path of files.keys()) {
    if (!PAGE.test(path)) continue

    const { scripts, moved } = scriptsOf((yield* readText(path)) ?? "")

    for (const script of moved ? [] : scripts)
      if (script.src === null) imports(script.code, path)
      else add(script.src, path)
  }

  for (let path = next.pop(); path !== undefined; path = next.pop())
    imports((yield* readText(path)) ?? "", path)

  return run
})

/** What keeps the pages of `files` from running, of the files in `changed` (the ones this deploy sends, not what it keeps). */
export const pageScriptProblems = Effect.fnUntraced(function* (
  changed: ReadonlyArray<string>,
  files: Files,
  read: ReadText,
) {
  let left = DEPLOY_BYTES

  const readText = Effect.fnUntraced(function* (path: string) {
    const size = files.get(path)?.size ?? 0

    if (size > FILE_BYTES || size > left) return undefined

    left -= size

    return yield* read(path)
  })

  const found: Array<{ readonly path: string; readonly problem: string }> = []

  for (const path of changed) {
    if (/^(?:functions|skills)\//.test(path)) continue

    if (PAGE.test(path))
      for (const problem of problemsIn(path, (yield* readText(path)) ?? ""))
        found.push({ path, problem })
    else if (SCRIPT.test(path)) {
      const problem = Runtime.syntaxProblem((yield* readText(path)) ?? "", path)

      if (problem !== undefined) found.push({ path, problem })
    }
  }

  const run = found.some(({ path }) => SCRIPT.test(path))
    ? yield* filesRun(files, readText)
    : new Set<string>()

  return found
    .filter(({ path }) => PAGE.test(path) || run.has(path))
    .slice(0, PROBLEMS_SHOWN)
    .map(
      ({ path, problem }) =>
        `${path} has a script that can't run, so the page would open broken for everyone: ${problem.replace("\n    at ", " at ")}`,
    )
})
