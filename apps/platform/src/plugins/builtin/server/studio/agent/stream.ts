// Streaming JSON extractor for OpenBelt's `deploy_app` tool-call argument deltas.
// Pulls partial `index.html` (and any preceding `.css` file) token-by-token as the model streams
// `files: [{ path, content }]` so Studio can paint a live scriptless preview before deploy completes.

type StringReaderState = {
  escape: boolean
  unicode: string | null
  value: string
  done: boolean
}

const newReader = (): StringReaderState => ({
  escape: false,
  unicode: null,
  value: "",
  done: false,
})

const stepReader = (state: StringReaderState, ch: string): string => {
  if (state.unicode !== null) {
    state.unicode += ch

    if (state.unicode.length === 4) {
      const code = Number.parseInt(state.unicode, 16)
      const decoded = Number.isNaN(code) ? "" : String.fromCharCode(code)

      state.value += decoded
      state.unicode = null

      return decoded
    }

    return ""
  }

  if (state.escape) {
    state.escape = false
    let decoded: string

    switch (ch) {
      case "n":
        decoded = "\n"
        break
      case "r":
        decoded = "\r"
        break
      case "t":
        decoded = "\t"
        break
      case '"':
        decoded = '"'
        break
      case "\\":
        decoded = "\\"
        break
      case "/":
        decoded = "/"
        break
      case "b":
        decoded = "\b"
        break
      case "f":
        decoded = "\f"
        break
      case "u":
        state.unicode = ""

        return ""
      default:
        decoded = ch
    }

    state.value += decoded

    return decoded
  }

  if (ch === "\\") {
    state.escape = true

    return ""
  }

  if (ch === '"') {
    state.done = true

    return ""
  }

  state.value += ch

  return ch
}

export type DeployHtmlExtractor = {
  /** Feed one raw JSON toolcall delta chunk. Returns true if preview HTML/CSS changed. */
  readonly push: (delta: string) => boolean
  /** Current combined preview HTML (with any streamed .css stitched in), or null if no HTML yet. */
  readonly html: () => string | null
  /** Path of the file currently being streamed (or most recently started), if detected. */
  readonly currentFile: () => string | null
  /** Total decoded bytes streamed for HTML/CSS/JSON so far. */
  readonly bytes: () => number
  /** Tail of the active file content being written (for the collapsed-by-default live stream drawer). */
  readonly tail: (maxChars?: number) => string
  /** Reset state for the next tool call. */
  readonly reset: () => void
}

const FILE_HEADER_RE = /"path"\s*:\s*"([^"]+)"\s*,\s*"content"\s*:\s*"/g

const isHtmlPath = (path: string) =>
  path === "index.html" || path.endsWith("/index.html") || path.endsWith(".html")

const isCssPath = (path: string) => path.endsWith(".css")

export const createDeployHtmlExtractor = (): DeployHtmlExtractor => {
  let buf = ""
  let scanFrom = 0
  let activeKind: "html" | "css" | "other" | null = null
  let activeFile: string | null = null
  let activePos = 0
  let reader = newReader()
  let htmlContent = ""
  let cssContent = ""
  let otherContent = ""
  let lockedHtml = false

  const reset = () => {
    buf = ""
    scanFrom = 0
    activeKind = null
    activeFile = null
    activePos = 0
    reader = newReader()
    htmlContent = ""
    cssContent = ""
    otherContent = ""
    lockedHtml = false
  }

  const push = (delta: string): boolean => {
    if (delta === "") return false
    buf += delta
    let changed = false

    while (true) {
      if (activeKind !== null) {
        let appended = ""

        while (activePos < buf.length && !reader.done) {
          appended += stepReader(reader, buf[activePos] ?? "")
          activePos += 1
        }

        if (appended !== "") {
          if (activeKind === "html") {
            htmlContent += appended
            changed = true
          } else if (activeKind === "css") {
            cssContent += appended
            changed = true
          } else {
            otherContent += appended
          }
        }

        if (!reader.done) break

        if (activeKind === "html") lockedHtml = true
        scanFrom = activePos
        activeKind = null
        reader = newReader()
        continue
      }

      const start = Math.max(0, scanFrom - 96)
      const slice = buf.slice(start)

      FILE_HEADER_RE.lastIndex = 0
      let matched: RegExpExecArray | null = null
      let m: RegExpExecArray | null

      while ((m = FILE_HEADER_RE.exec(slice)) !== null) {
        const absEnd = start + m.index + m[0].length

        if (absEnd <= scanFrom) continue
        matched = m
        break
      }

      if (matched === null) {
        scanFrom = buf.length
        break
      }

      const path = matched[1] ?? ""
      const absEnd = start + matched.index + matched[0].length

      activeFile = path

      if (!lockedHtml && isHtmlPath(path)) {
        activeKind = "html"
        activePos = absEnd
        reader = newReader()
      } else if (isCssPath(path)) {
        activeKind = "css"
        activePos = absEnd
        reader = newReader()
      } else {
        activeKind = "other"
        otherContent = ""
        activePos = absEnd
        reader = newReader()
      }
    }

    return changed
  }

  const html = (): string | null => {
    if (htmlContent === "") return null

    if (cssContent === "") return htmlContent

    if (/<\/head>/i.test(htmlContent)) {
      return htmlContent.replace(/<\/head>/i, `<style>${cssContent}</style></head>`)
    }

    return `<style>${cssContent}</style>\n${htmlContent}`
  }

  const currentFile = () => activeFile

  const bytes = () => buf.length

  const tail = (maxChars = 1600): string => {
    const active =
      activeKind === "html"
        ? htmlContent
        : activeKind === "css"
          ? cssContent
          : activeKind === "other"
            ? otherContent
            : htmlContent !== ""
              ? htmlContent
              : buf

    return active.length <= maxChars ? active : active.slice(-maxChars)
  }

  return { push, html, currentFile, bytes, tail, reset }
}

export const formatBytes = (n: number): string =>
  n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`

export const toolStreamLabel = (name: string, file: string | null): string => {
  if (name === "deploy_app") return file !== null ? `Writing ${file}` : "Writing draft"

  if (name === "check_app") return "Preparing browser check"

  if (name === "app_files") return "Reading app files"

  if (name === "docs" || name === "skills") return "Reading docs"

  return `Preparing ${name}`
}
