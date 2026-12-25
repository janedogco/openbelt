import type { Page } from "playwright-core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { CheckStep } from "@openbelt/model"
import {
  blockedBy,
  chordOf,
  DONE,
  gotoUrl,
  isCharKey,
  json,
  LOAD_TIMEOUT_MS,
  poll,
  Problem,
  quote,
  RETRY_MS,
  settle,
  sleep,
  within,
} from "./steps-validate.ts"
import {
  chainOf,
  evalStep,
  expect,
  inPage,
  PAGE_LIB,
  pageAnswer,
  visibleOne,
  waitFor,
} from "./steps-inspect.ts"

const choose = (selector: string, wanted: string) =>
  inPage(`
    const el = find(${chainOf(selector)}).find(shown)
    const wanted = ${json(wanted)}
    if (!el) return ${json(`${selector} disappeared before the step could use it`)}
    if (el.tagName !== "SELECT") return "it's a <" + el.tagName.toLowerCase() + ">, not a <select>"
    if (el.disabled) return "the <select> is disabled"
    const options = [...el.options]
    const option = options.find((o) => o.value === wanted) || options.find((o) => clean(o.label) === clean(wanted))
    if (!option) {
      const listed = options.map((o) => clean(o.label) === o.value ? JSON.stringify(o.value) : JSON.stringify(o.value) + " (" + clean(o.label) + ")")
      return "no option has value or label " + JSON.stringify(wanted) + "; its options are " + listed.join(", ")
    }
    if (option.disabled) return "the option " + JSON.stringify(option.value) + " is disabled"
    el.focus()
    el.value = option.value
    el.dispatchEvent(new Event("input", { bubbles: true }))
    el.dispatchEvent(new Event("change", { bubbles: true }))
    return ""
  `)

const Filled = pageAnswer(
  Schema.Union([
    Schema.Struct({ problem: Schema.String }),
    Schema.Struct({ value: Schema.String, type: Schema.String }),
  ]),
)

const FORMATS = new Map([
  ["date", '"YYYY-MM-DD", like "2026-10-26"'],
  ["time", '"HH:MM" (24-hour), like "09:30"'],
  ["datetime-local", '"YYYY-MM-DDTHH:MM", like "2026-10-26T09:30"'],
  ["month", '"YYYY-MM", like "2026-10"'],
  ["week", '"YYYY-Www", like "2026-W43"'],
  ["color", 'a lowercase hex color "#rrggbb", like "#ff8800"'],
  ["range", "a number between its min and max (and on its step)"],
  ["number", "a number (and within its min, max and step)"],
])

/**
 * Set a field's value the way a script does, then tell the page: the native value setter (which
 * frameworks watch), then input and change. No keys are pressed, so an Enter-to-submit handler
 * doesn't fire and a date input gets the whole date. A contenteditable gets the text inserted.
 */
const fillSource = (selector: string, wanted: string) =>
  inPage(`
    const el = find(${chainOf(selector)}).find(shown)
    const wanted = ${json(wanted)}
    const out = (o) => JSON.stringify(o)
    if (!el) return out({ problem: ${json(`${selector} disappeared before the step could use it`)} })
    const tag = el.tagName.toLowerCase()
    if (el.isContentEditable) {
      el.focus()
      const range = document.createRange()
      range.selectNodeContents(el)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      if (wanted === "") document.execCommand("delete")
      else document.execCommand("insertText", false, wanted)
      return out({ value: el.innerText.replace(/\\n$/, ""), type: "contenteditable" })
    }
    if (tag === "select") return out({ problem: "it's a <select>: use the select action, with value its option's value or label" })
    if (tag !== "input" && tag !== "textarea") return out({ problem: "it's a <" + tag + ">, not a field (input, textarea or contenteditable); point selector at the field itself" })
    if (box(el)) return out({ problem: "it's a " + el.type + ": use the check or uncheck action" })
    if (el.type === "file") return out({ problem: "it's a file input: use the upload action, with value the file names to choose (\\"photo.png\\")" })
    if (el.disabled) return out({ problem: "the field is disabled" })
    if (el.readOnly) return out({ problem: "the field is read-only" })
    el.focus()
    const proto = tag === "input" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, wanted)
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: wanted }))
    el.dispatchEvent(new Event("change", { bubbles: true }))
    return out({ value: String(el.value), type: tag === "input" ? el.type : tag })
  `)

const fill = async (
  page: Page,
  selector: string,
  wanted: string,
  ms: number,
  stop: AbortSignal,
) => {
  await visibleOne(page, selector, ms, stop)

  const raw = await within(5000, "filling the field", () =>
    page.evaluate(fillSource(selector, wanted)),
  )

  const filled = Filled(String(raw))

  if ("problem" in filled) throw new Problem(filled.problem)

  if (filled.value === wanted) return ""

  const format = FORMATS.get(filled.type)

  throw new Problem(
    `the field holds ${quote(filled.value)} after the fill, not ${quote(wanted)}: ${
      format === undefined
        ? "the page changed it as it came in (an input or change handler), or the field doesn't take it (maxlength, pattern)"
        : `a ${filled.type} input takes ${format}, and drops a value in any other form`
    }`,
  )
}

const Uploaded = pageAnswer(
  Schema.Union([
    Schema.Struct({ chose: Schema.Array(Schema.String) }),
    Schema.Struct({ problem: Schema.String }),
  ]),
)

/**
 * Choose files for a file input as a person does: each made in the page to fit its name (a real image for an image's
 * extension, a one-page PDF, text, else random bytes), set on the input with a DataTransfer, then input and change. The input
 * may be hidden: a styled "Choose files" button usually covers one.
 */
const uploadSource = (selector: string, names: string) => `(async () => {${PAGE_LIB}
  const out = (o) => JSON.stringify(o)
  const el = find(${chainOf(selector)})[0]
  if (!el) return out({ problem: ${json(`nothing matches ${selector}`)} })
  if (el.tagName.toLowerCase() !== "input" || el.type !== "file") return out({ problem: "it's a <" + el.tagName.toLowerCase() + (el.type ? " type=" + el.type : "") + ">, not a file input: point selector at the <input type=file> itself, even when a label or button covers it" })
  if (el.disabled) return out({ problem: "the file input is disabled" })
  const wanted = ${json(names)}.split(",").map((n) => n.trim()).filter(Boolean)
  if (wanted.length > 1 && !el.multiple) return out({ problem: "the input takes one file (no multiple attribute), and value names " + wanted.length })
  const units = { b: 1, kb: 1024, mb: 1024 * 1024 }
  const files = []
  for (const one of wanted) {
    const [, name, amount, unit] = /^(.+?)(?::(\\d+(?:\\.\\d+)?)\\s*(b|kb|mb))?$/i.exec(one) ?? [, one]
    const size = amount === undefined ? 0 : Math.round(Number(amount) * units[unit.toLowerCase()])
    if (size > 200 * 1024 * 1024) return out({ problem: one + ": files made for a check go up to 200MB" })
    const ext = (name.split(".").pop() ?? "").toLowerCase()
    const image = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" }[ext]
    let parts
    let type
    if (image) {
      const canvas = document.createElement("canvas")
      canvas.width = 320
      canvas.height = 240
      const g = canvas.getContext("2d")
      g.fillStyle = "#" + (Math.random() * 0xffffff | 0).toString(16).padStart(6, "0")
      g.fillRect(0, 0, 320, 240)
      g.fillStyle = "#fff"
      g.font = "24px sans-serif"
      g.fillText(name, 16, 128)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, image === "image/gif" ? "image/png" : image))
      parts = [blob]
      type = image
    } else if (ext === "pdf") {
      const text = "BT /F1 24 Tf 72 720 Td (" + name.replace(/[()\\\\]/g, "") + ") Tj ET"
      const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", "<< /Length " + text.length + " >>\\nstream\\n" + text + "\\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
      let pdf = "%PDF-1.4\\n"
      const at = []
      objects.forEach((o, i) => { at.push(pdf.length); pdf += (i + 1) + " 0 obj\\n" + o + "\\nendobj\\n" })
      const xref = pdf.length
      pdf += "xref\\n0 " + (objects.length + 1) + "\\n0000000000 65535 f \\n" + at.map((n) => String(n).padStart(10, "0") + " 00000 n \\n").join("") + "trailer\\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\\nstartxref\\n" + xref + "\\n%%EOF\\n"
      parts = [pdf]
      type = "application/pdf"
    } else if (["txt", "csv", "md"].includes(ext)) {
      parts = [ext === "csv" ? "name,amount\\nada,12.50\\n" : "A file for a check: " + name + "\\n"]
      type = { txt: "text/plain", csv: "text/csv", md: "text/markdown" }[ext]
    } else {
      parts = [crypto.getRandomValues(new Uint8Array(Math.min(size || 1024, 65536)))]
      type = ""
    }
    let made = new Blob(parts).size
    while (made < size) {
      const pad = new Uint8Array(Math.min(size - made, 8 * 1024 * 1024))
      parts.push(pad)
      made += pad.length
    }
    files.push(new File(parts, name, { type }))
  }
  const transfer = new DataTransfer()
  for (const file of files) transfer.items.add(file)
  el.files = transfer.files
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }))
  el.dispatchEvent(new Event("change", { bubbles: true }))
  return out({ chose: files.map((f) => f.name + " (" + (f.type || "no type") + ", " + f.size + " bytes)") })
})()`

/** Put the caret after a field's text (some inputs, like date, have no caret: left as they are). */
const caretToEnd = (selector: string) =>
  inPage(`
    const el = find(${chainOf(selector)}).find(shown)
    try { if (el && el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length) } catch {}
    return ""
  `)

const boxState = (selector: string) =>
  inPage(`
    const el = pick(find(${chainOf(selector)}))
    if (!el) return ${json(`nothing matches ${selector}`)}
    const input = el.tagName === "LABEL" ? el.control : el
    if (!input || !box(input)) return "it's a <" + el.tagName.toLowerCase() + ">, not a checkbox, radio or its label"
    return (input.checked ? "on" : "off") + ":" + input.type
  `)

const boxTarget = (selector: string) =>
  inPage(`
    const el = pick(find(${chainOf(selector)}))
    const input = el.tagName === "LABEL" ? el.control : el
    if (shown(el)) return el
    if (shown(input)) return input
    return [...(input.labels || [])].find(shown) || null
  `)

const toggle = async (
  page: Page,
  selector: string,
  want: "on" | "off",
  ms: number,
  stop: AbortSignal,
) => {
  const state = async () =>
    String(await within(5000, "reading the box", () => page.evaluate(boxState(selector))))

  await waitFor(page, selector, "attached", ms, stop)

  const before = await state()

  if (!before.startsWith("on:") && !before.startsWith("off:")) throw new Problem(before)

  if (before.startsWith(`${want}:`)) return ` (already ${want === "on" ? "checked" : "unchecked"})`

  if (before === "on:radio") {
    throw new Problem(
      "a radio unchecks only when another in its group is checked: check that one instead",
    )
  }

  const target = await within(5000, "finding what to click", () =>
    page.evaluateHandle(boxTarget(selector)),
  )

  const element = target.asElement()

  if (element === null) {
    throw new Problem("the box and its labels are all hidden, so a person couldn't click it")
  }

  await within(5000, "the click", () => element.click())
  await poll(1000, stop, async () =>
    (await state()).startsWith(`${want}:`)
      ? DONE
      : {
          not: `clicked it, but it's still ${want === "on" ? "unchecked" : "checked"}: is it disabled, or does the page undo it?`,
        },
  )

  return ""
}

const DragPlan = pageAnswer(
  Schema.Union([
    Schema.Struct({ problem: Schema.String }),
    Schema.Struct({ far: Schema.Literal(true) }),
    Schema.Struct({
      from: Schema.Struct({ x: Schema.Number, y: Schema.Number }),
      to: Schema.Struct({ x: Schema.Number, y: Schema.Number }),
      draggable: Schema.Boolean,
    }),
  ]),
)

const DragSeen = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      start: Schema.Boolean,
      handled: Schema.Boolean,
      moved: Schema.Boolean,
      changes: Schema.Number,
    }),
  ),
)

const planDrag = (from: string, to: string) =>
  inPage(`
    const out = (o) => JSON.stringify(o)
    const src = find(${chainOf(from)}).find(shown)
    const dst = find(${chainOf(to)}).find(shown)
    if (!src || !dst) return out({ problem: "the element or where to drop it disappeared" })
    const CONTROL = "button, select, input, textarea, a[href], label, [contenteditable], [role=button]"
    const name = (el) => "<" + el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.classList.length > 0 ? "." + [...el.classList].slice(0, 2).join(".") : "") + ">"
    const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi)
    const inView = (r) => r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
    const covers = new Set()
    const grabPoint = () => {
      const a = src.getBoundingClientRect()
      const at = [0.5, 0.25, 0.75, 0.1, 0.9]
      for (const fy of at) {
        for (const fx of at) {
          const x = clamp(a.left + a.width * fx, 1, innerWidth - 1)
          const y = clamp(a.top + a.height * fy, 1, innerHeight - 1)
          const hit = document.elementFromPoint(x, y)
          if (!hit) continue
          if (!src.contains(hit)) { covers.add(name(hit) + " (on top of it)"); continue }
          const control = hit.closest(CONTROL)
          if (control && control !== src && src.contains(control)) { covers.add(name(control)); continue }
          return { x, y }
        }
      }
      return null
    }
    src.scrollIntoView({ block: "center", inline: "center" })
    if (!grabPoint()) {
      return out({ problem: "there's nowhere to grab " + ${json(from)} + ": every point of it is a control inside it or something over it (" + [...covers].join(", ") + "). Drag by a part of it that isn't a control (a handle, its text), or close what covers it" })
    }
    dst.scrollIntoView({ block: "nearest", inline: "nearest" })
    const draggable = !!src.closest("[draggable=true]")
    const grab = inView(src.getBoundingClientRect()) ? grabPoint() : null
    const b = dst.getBoundingClientRect()
    if (!grab && !draggable) {
      return out({ problem: ${json(from)} + " and " + ${json(to)} + " don't fit on the screen together (" + innerWidth + "x" + innerHeight + "), so a hand couldn't drag one onto the other; check at a wider width, or drag to something nearer" })
    }
    const drop = { x: clamp(b.left + b.width / 2, 1, innerWidth - 1), y: clamp(b.top + Math.min(b.height / 2, 40), 1, innerHeight - 1) }
    const seen = { start: false, handled: false, changes: 0, el: src, parent: src.parentElement, index: src.parentElement ? [...src.parentElement.children].indexOf(src) : -1 }
    seen.observer = new MutationObserver((records) => { seen.changes += records.length })
    seen.observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
    window.__openbeltCheckDrag = seen
    document.addEventListener("dragstart", () => { seen.start = true }, { capture: true, once: true })
    document.addEventListener("drop", (e) => { setTimeout(() => { if (e.defaultPrevented) seen.handled = true }) }, { capture: true, once: true })
    return out(grab ? { from: grab, to: drop, draggable } : { far: true })
  `)

const DRAG_SEEN = `(() => {
  const seen = window.__openbeltCheckDrag
  if (!seen) return JSON.stringify({ start: false, handled: false, moved: false, changes: 0 })
  seen.observer.disconnect()
  const parent = seen.el.parentElement
  const moved = !seen.el.isConnected || parent !== seen.parent || (parent ? [...parent.children].indexOf(seen.el) : -1) !== seen.index
  return JSON.stringify({ start: seen.start, handled: seen.handled, moved, changes: seen.changes })
})()`

const html5Drag = (from: string, to: string) =>
  inPage(`
    const src = find(${chainOf(from)}).find(shown)
    const dst = find(${chainOf(to)}).find(shown)
    if (!src || !dst) return "the element or where to drop it disappeared"
    const a = src.getBoundingClientRect()
    const b = dst.getBoundingClientRect()
    const x = b.left + b.width / 2
    const y = b.top + Math.min(b.height / 2, 40)
    const under = document.elementFromPoint(x, y)
    const at = under !== null && dst.contains(under) ? under : dst
    const dataTransfer = new DataTransfer()
    const init = { bubbles: true, cancelable: true, composed: true, dataTransfer, clientX: x, clientY: y }
    src.dispatchEvent(new DragEvent("dragstart", { ...init, clientX: a.left + a.width / 2, clientY: a.top + a.height / 2 }))
    src.dispatchEvent(new DragEvent("drag", init))
    at.dispatchEvent(new DragEvent("dragenter", init))
    at.dispatchEvent(new DragEvent("dragover", init))
    at.dispatchEvent(new DragEvent("drop", init))
    src.dispatchEvent(new DragEvent("dragend", init))
    return ""
  `)

const NOTHING_MOVED = " (warning: nothing moved in the DOM; follow with expect)"

const drag = async (page: Page, from: string, to: string, ms: number, stop: AbortSignal) => {
  await visibleOne(page, from, ms, stop, false)
  await visibleOne(page, to, ms, stop, false)

  const raw = await within(5000, "getting the drag ready", () => page.evaluate(planDrag(from, to)))
  const plan = DragPlan(String(raw))

  if ("problem" in plan) throw new Problem(plan.problem)

  if ("from" in plan) {
    const { from: start, to: end } = plan

    await within(10_000, "the drag", async () => {
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      // A few pixels first: drag code waits for the pointer to move past a threshold.
      await page.mouse.move(start.x + 6, start.y + 6, { steps: 3 })
      await page.mouse.move(end.x, end.y, { steps: 12 })
      await page.mouse.up()
    })
  }

  const started = await within(5000, "reading the drag", () =>
    page.evaluate("String(!!(window.__openbeltCheckDrag && window.__openbeltCheckDrag.start))"),
  )

  let how = ""

  if (String(started) !== "true" && ("far" in plan || plan.draggable)) {
    const problem = String(await within(5000, "the drag", () => page.evaluate(html5Drag(from, to))))

    if (problem !== "") throw new Problem(problem)

    how = " (HTML5 drag events)"
  }

  await settle(page)

  const seen = Option.getOrElse(
    DragSeen(String(await within(5000, "reading the drag", () => page.evaluate(DRAG_SEEN)))),
    () => ({ start: false, handled: false, moved: false, changes: 0 }),
  )

  return seen.moved || seen.handled || seen.changes > 0 ? how : `${how}${NOTHING_MOVED}`
}

type Actions = { readonly [A in CheckStep["action"]]: () => Promise<string> }

export const actionOf = (page: Page, root: string, step: CheckStep, stop: AbortSignal) => {
  const ms = step.ms ?? RETRY_MS
  const selector = step.selector ?? ""

  const onOne = async (
    limit: number,
    what: string,
    act: (handle: Awaited<ReturnType<typeof visibleOne>>) => Promise<void>,
  ) => {
    const handle = await visibleOne(page, selector, ms, stop)

    await within(limit, what, () =>
      act(handle).catch((cause: unknown) => {
        throw new Problem(`${what} didn't happen: ${blockedBy(cause)}`)
      }),
    )

    return ""
  }

  // Playwright gives up a moment before the step does, so its reason (what covers the element) reaches the report.
  const ACT_MS = 4500

  const actions: Actions = {
    click: () => onOne(5000, "the click", (handle) => handle.click({ timeout: ACT_MS })),
    hover: () => onOne(5000, "the hover", (handle) => handle.hover({ timeout: ACT_MS })),
    fill: () => fill(page, selector, step.value ?? "", ms, stop),
    type: () =>
      onOne(10_000, "typing", async (handle) => {
        await handle.click({ timeout: ACT_MS })
        await page.evaluate(caretToEnd(selector))
        await page.keyboard.type(step.value ?? "")
      }),
    select: async () => {
      await visibleOne(page, selector, ms, stop)

      const problem = String(
        await within(5000, "choosing the option", () =>
          page.evaluate(choose(selector, step.value ?? "")),
        ),
      )

      if (problem !== "") throw new Problem(problem)

      return ""
    },
    check: () => toggle(page, selector, "on", ms, stop),
    uncheck: () => toggle(page, selector, "off", ms, stop),
    drag: () => drag(page, selector, step.to ?? "", ms, stop),
    upload: async () => {
      const made = Uploaded(
        String(
          await within(60_000, "making and choosing the files", () =>
            page.evaluate(uploadSource(selector, step.value ?? "")),
          ),
        ),
      )

      if ("problem" in made) throw new Problem(made.problem)

      return ` → chose ${made.chose.join(", ")}`
    },
    scroll: async () => {
      if (step.selector !== undefined) {
        return onOne(5000, "scrolling", (handle) => handle.scrollIntoViewIfNeeded())
      }

      await within(5000, "scrolling", () =>
        page.evaluate(
          step.value === "top"
            ? "window.scrollTo(0, 0)"
            : "window.scrollTo(0, document.documentElement.scrollHeight)",
        ),
      )

      return ""
    },
    press: async () => {
      const chord = chordOf(step.value ?? "")

      await within(5000, "the key press", async () => {
        if (chord === undefined) return

        for (const modifier of chord.modifiers) await page.keyboard.down(modifier)

        const key = chord.named ?? (isCharKey(chord.key) ? chord.key : undefined)

        if (key === undefined || (chord.modifiers.length === 0 && chord.named === undefined)) {
          await page.keyboard.type(chord.key)
        } else {
          await page.keyboard.press(key)
        }

        for (const modifier of chord.modifiers.toReversed()) await page.keyboard.up(modifier)
      })

      return ""
    },
    wait: async () => {
      if (step.selector !== undefined) {
        await waitFor(page, selector, step.state ?? "visible", ms, stop)
      } else if (step.ms !== undefined) {
        await sleep(ms)
      }

      return ""
    },
    expect: async () => {
      await expect(page, step, selector, ms, stop)

      return ""
    },
    eval: async () => (await evalStep(page, step)).line,
    goto: async () => {
      const response = await within(LOAD_TIMEOUT_MS + 1000, "loading the page", () =>
        page.goto(gotoUrl(root, step.value ?? ""), {
          waitUntil: "load",
          timeout: LOAD_TIMEOUT_MS,
        }),
      )

      if (response !== null && response.status() >= 400) {
        throw new Problem(`the page answered ${response.status()}`)
      }

      return ""
    },
  }

  return actions[step.action]()
}
