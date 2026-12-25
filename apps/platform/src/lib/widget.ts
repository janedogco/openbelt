import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const kinds = new Set([
  "vstack",
  "hstack",
  "zstack",
  "card",
  "spacer",
  "divider",
  "text",
  "pill",
  "icon",
  "timer",
  "bar",
  "progress",
  "segments",
  "chart",
  "button",
  "image",
])

const containers = new Set(["vstack", "hstack", "zstack", "card", "button"])

const strings = [
  "align",
  "background",
  "borderColor",
  "text",
  "weight",
  "design",
  "color",
  "pausedText",
  "symbol",
  "tint",
  "trackColor",
  "yLabel",
  "bottomLeftLabel",
  "highlightX",
  "barColor",
  "lineColor",
  "accentColor",
  "action",
  "payload",
  "appSlug",
  "imageUrl",
]

const numbers = [
  "spacing",
  "padding",
  "paddingH",
  "paddingV",
  "width",
  "height",
  "cornerRadius",
  "borderWidth",
  "opacity",
  "size",
  "minScale",
  "targetEpoch",
  "value",
  "barHeight",
]

const integers = ["lines", "filled", "total", "peakIndex"]

const record = Schema.is(Schema.Record(Schema.String, Schema.Json))

const string = Schema.is(Schema.String)

const boolean = Schema.is(Schema.Boolean)

const nonempty = Schema.is(Schema.String.check(Schema.isNonEmpty()))

const help = 'See docs({ page: "apps", section: "iPhone widgets" }).'

export function widgetWarnings(app: string, doc: Schema.Json): string[] {
  const issues: string[] = []

  const warn = (path: string, fix: string) => {
    if (issues.length < 5) issues.push(`iPhone widget ${path}: ${fix}. ${help}`)
  }

  if (!record(doc)) return [`iPhone widget: return an object with a root node. ${help}`]

  if (doc.slug !== app) warn("slug", `use "${app}" so the widget opens this app`)

  for (const key of ["name", "mode", "updatedAt", "background", "textColor"]) {
    if (!nonempty(doc[key])) warn(key, "provide a nonempty string")
  }

  if (!Number.isSafeInteger(doc.version)) warn("version", "use an integer such as 1")

  if (doc.subtitle != null && !string(doc.subtitle)) warn("subtitle", "use a string")

  function visit(node: Schema.Json | undefined, path: string, depth: number) {
    if (issues.length >= 5) return

    if (depth > 32)
      return warn(path, "simplify the layout to at most 32 nested levels for validation")

    if (!record(node)) return warn(path, "provide an object with a kind")
    const kind = node.kind

    if (!string(kind) || !kinds.has(kind))
      return warn(path + ".kind", `choose one of ${[...kinds].join(", ")}`)

    for (const key of strings)
      if (node[key] != null && !string(node[key])) warn(path + "." + key, "use a string")

    for (const key of numbers)
      if (node[key] != null && !Number.isFinite(node[key])) warn(path + "." + key, "use a number")

    for (const key of integers)
      if (node[key] != null && !Number.isSafeInteger(node[key]))
        warn(path + "." + key, "use an integer")

    for (const key of ["maxWidth", "countsDown"])
      if (node[key] != null && !boolean(node[key])) warn(path + "." + key, "use true or false")

    if (
      node.xLabels != null &&
      (!Array.isArray(node.xLabels) || node.xLabels.some((x) => !string(x)))
    )
      warn(path + ".xLabels", "use an array of strings")

    for (const key of ["bars", "line"]) {
      const points = node[key]

      if (
        points != null &&
        (!Array.isArray(points) ||
          points.some(
            (p) =>
              !record(p) ||
              !Number.isSafeInteger(p.x) ||
              !Number.isFinite(p.y) ||
              (p.hi != null && !boolean(p.hi)),
          ))
      )
        warn(path + "." + key, "use points with integer x, numeric y and optional boolean hi")
    }

    if ((kind === "text" || kind === "pill") && !nonempty(node.text))
      warn(path + ".text", "provide a label")

    if (kind === "image" && !nonempty(node.imageUrl))
      warn(path + ".imageUrl", "provide an image URL")

    if (kind === "button") {
      if (node.appSlug !== app) warn(path + ".appSlug", `use "${app}" to route the tap`)

      if (!nonempty(node.action)) warn(path + ".action", "name the action handled by widget-action")
    }

    if (node.children != null && !Array.isArray(node.children))
      return warn(path + ".children", "use an array of nodes")

    if (containers.has(kind) && (!Array.isArray(node.children) || node.children.length === 0))
      warn(path + ".children", "add at least one visible child")

    if (Array.isArray(node.children)) {
      if (!containers.has(kind) && node.children.length)
        warn(path + ".children", "move children into a stack or card")

      for (const [i, child] of node.children.entries()) {
        if (issues.length >= 5) break
        visit(child, `${path}.children[${i}]`, depth + 1)
      }
    }
  }

  visit(doc.root, "root", 0)

  return issues
}

const parse = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

export function staticWidgetWarnings(app: string, text: string) {
  const parsed = parse(text)

  return Option.isSome(parsed)
    ? widgetWarnings(app, parsed.value)
    : [`widget.json: supply valid JSON. ${help}`]
}
