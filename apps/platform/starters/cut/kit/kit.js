// The kit's behaviour: what every starter would otherwise write again. An ES module, no dependencies:
//   import { views, rows, picker, dropzone, bytes, toast, confirm, busy, store, saver } from "./kit/kit.js"
//   (pictures: stage, decodeImage, pasteImages, pasteImage, copyImage; options: slider, choose, toggle)
// Each export works on the markup kit.css describes. Text panes (an editor, a view of code) are kit/code.js.

const SPRITE = new URL("brand/icons/sprite.svg", import.meta.url).href

/** The phone's Edit / Preview switch on a .wb with data-view. Each side keeps its own scroll position.
 *  Also keeps --wb-bar (the action bar's height) up to date, for the padding under each side and for toasts, and
 *  --toast-offset, so on a wide screen a toast is centred over the result, not over the line between the sides. */
export function views(wb) {
  const buttons = [...wb.querySelectorAll("[data-view-to]")]
  const scroll = {}
  const show = (name) => {
    if (wb.dataset.view === name) return
    scroll[wb.dataset.view] = window.scrollY
    wb.dataset.view = name
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.viewTo === name))
    window.scrollTo(0, scroll[name] ?? 0)
    wb.dispatchEvent(new CustomEvent("view", { detail: name }))
  }
  for (const b of buttons) b.addEventListener("click", () => show(b.dataset.viewTo))
  const root = document.documentElement
  const bar = wb.querySelector(".wb-act")
  const out = wb.querySelector(".wb-out")
  const measure = () => {
    if (bar?.offsetHeight) root.style.setProperty("--wb-bar", `${bar.offsetHeight}px`)
    const box = out?.getBoundingClientRect()
    const offset = box?.width ? box.left + box.width / 2 - window.innerWidth / 2 : 0
    root.style.setProperty("--toast-offset", `${Math.round(offset)}px`)
  }
  // Measured in the next frame: --wb-bar changes the sides' padding, and changing what is watched while the
  // observer reports makes the browser give up on the rest ("ResizeObserver loop completed…").
  let frame
  const watch = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(measure)
  })
  for (const el of [bar, out, wb]) if (el) watch.observe(el)
  // A .wb-fill side, and a .stage's preview, is as high as what is visible: on a phone, the screen above the keyboard
  // while it is up.
  const vv = window.visualViewport
  if (vv && (wb.classList.contains("wb-fill") || wb.querySelector(".stage"))) {
    const fit = () => root.style.setProperty("--wb-vh", `${Math.round(vv.height)}px`)
    vv.addEventListener("resize", fit)
    fit()
  }
  return { show }
}

/** The nearest ancestor that scrolls on its own, or undefined when the page itself scrolls. */
const scroller = (el) => {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p
  }
  return undefined
}

/** Keys and dragging for .rows, and for a .files list whose .file rows start with a .row-grip. The app owns the data
 *  and draws the rows; kit asks it to change them:
 *  - add(): add an empty row at the end and draw it (synchronously). Called by Enter on the last row, and by Tab
 *    out of the last row's last field, when that row isn't empty. Leave it out where the person doesn't make rows
 *    by typing (a list of files): Enter and Tab then do what they always do there.
 *  - move(from, to): move a row and draw them again (synchronously). Called by Alt+Up/Down, arrows on a grip, and
 *    dropping a dragged grip.
 *  Enter on any other row moves to the next row's first field. */
export function rows(list, { add, move }) {
  const all = () => [...list.querySelectorAll(":scope > .row, :scope > .file")]
  const fields = (row) => [...row.querySelectorAll("input, select, textarea")]
  const empty = (row) => fields(row).every((f) => !f.value.trim())
  const focus = (row, index = 0) => {
    const f = row && fields(row)[index]
    if (f) { f.focus(); f.select?.() }
  }
  const shift = (i, to, index, grip) => {
    if (to < 0 || to >= all().length) return
    move(i, to)
    const row = all()[to]
    grip ? row.querySelector(".row-grip")?.focus() : focus(row, index)
  }

  list.addEventListener("keydown", (e) => {
    const row = e.target.closest(".row, .file")
    if (!row || row.parentElement !== list || e.isComposing) return
    const rs = all()
    const i = rs.indexOf(row)
    const own = fields(row)
    const index = own.indexOf(e.target)
    const grip = e.target.classList.contains("row-grip")
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && (e.altKey || grip)) {
      e.preventDefault()
      shift(i, i + (e.key === "ArrowUp" ? -1 : 1), index, grip)
      return
    }
    if (index < 0 || e.target.tagName === "TEXTAREA") return
    const last = i === rs.length - 1
    if (e.key === "Enter") {
      if (last && !add) return
      e.preventDefault()
      if (!last) return focus(rs[i + 1])
      if (empty(row)) return
      add()
      focus(all()[i + 1])
    } else if (add && e.key === "Tab" && !e.shiftKey && last && index === own.length - 1 && !empty(row)) {
      e.preventDefault()
      add()
      focus(all()[i + 1])
    }
  })

  // Dragging by the grip: the row follows the pointer, the others make room, and the drop asks for the move. Near the
  // top or bottom of what scrolls (the side's own pane, or the page on a phone, above its fixed bar), it scrolls,
  // faster the closer the pointer is, so a row can travel any distance in one drag.
  list.addEventListener("pointerdown", (e) => {
    const grip = e.target.closest(".row-grip")
    if (!grip || e.button !== 0) return
    const row = grip.closest(".row, .file")
    const rs = all()
    const from = rs.indexOf(row)
    const boxes = rs.map((r) => r.getBoundingClientRect())
    const step = rs.length > 1 ? Math.abs(boxes[1].top - boxes[0].top) - boxes[0].height + boxes[from].height : 0
    const pane = scroller(list)
    const scrollTop = () => (pane ? pane.scrollTop : window.scrollY)
    const startY = e.clientY
    const startScroll = scrollTop()
    let pointerY = startY
    let to = from
    let moved = false
    let frame
    e.preventDefault()
    grip.setPointerCapture(e.pointerId)

    const edges = () => {
      if (pane) {
        const box = pane.getBoundingClientRect()
        return [box.top, box.bottom]
      }
      const bar = document.querySelector(".wb-act")
      const covered = bar && getComputedStyle(bar).position === "fixed" ? bar.offsetHeight : 0
      return [0, window.innerHeight - covered]
    }
    const autoscroll = () => {
      frame = undefined
      if (!moved) return
      const [top, bottom] = edges()
      const zone = 56
      // Toward an edge, and only while there are rows still out of sight that way.
      const span = list.getBoundingClientRect()
      const speed = pointerY < top + zone && span.top < top ? -(top + zone - pointerY)
        : pointerY > bottom - zone && span.bottom > bottom ? pointerY - (bottom - zone) : 0
      if (!speed) return
      const by = Math.max(-18, Math.min(18, speed / 3))
      const before = scrollTop()
      pane ? (pane.scrollTop += by) : window.scrollBy(0, by)
      if (scrollTop() !== before) place()
      frame = requestAnimationFrame(autoscroll)
    }
    // Where the row is: how far the pointer moved, plus how far what holds the rows scrolled under it, never past
    // the first or last row's place (or the row would stretch what scrolls, and the scrolling would never end).
    const lo = boxes[0].top - boxes[from].top
    const hi = boxes[rs.length - 1].bottom - boxes[from].bottom
    const place = () => {
      const dy = Math.max(lo, Math.min(hi, pointerY - startY + (scrollTop() - startScroll)))
      row.style.transform = `translateY(${dy}px)`
      const mid = boxes[from].top + boxes[from].height / 2 + dy
      to = from
      for (let j = 0; j < rs.length; j++) {
        const center = boxes[j].top + boxes[j].height / 2
        if (j > from && mid >= center) to = j
        if (j < from && mid <= center && to === from) to = j
      }
      rs.forEach((r, j) => {
        if (j === from) return
        const by = j > from && j <= to ? -step : j < from && j >= to ? step : 0
        r.style.transform = by ? `translateY(${by}px)` : ""
      })
    }
    const onMove = (ev) => {
      pointerY = ev.clientY
      if (!moved && Math.abs(pointerY - startY) < 4) return
      if (!moved) { moved = true; row.classList.add("is-dragging"); list.classList.add("is-sorting") }
      place()
      frame ??= requestAnimationFrame(autoscroll)
    }
    const onUp = () => {
      if (frame) cancelAnimationFrame(frame)
      grip.removeEventListener("pointermove", onMove)
      grip.removeEventListener("pointerup", onUp)
      grip.removeEventListener("pointercancel", onUp)
      for (const r of rs) r.style.transform = ""
      row.classList.remove("is-dragging")
      list.classList.remove("is-sorting")
      if (moved && to !== from) {
        move(from, to)
        all()[to]?.querySelector(".row-grip")?.focus()
      }
    }
    grip.addEventListener("pointermove", onMove)
    grip.addEventListener("pointerup", onUp)
    grip.addEventListener("pointercancel", onUp)
  })
}

const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files")

/** A .pick: its file input, and files dropped on it, call onFile(file, files): the first file, and every file given
 *  (several when the input has `multiple`, or several were dropped). Picking the same file again works. */
export function picker(pick, onFile) {
  const input = pick.querySelector("input[type=file]")
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])]
    input.value = ""
    if (files.length) onFile(files[0], files)
  })
  pick.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    pick.classList.add("is-over")
  })
  pick.addEventListener("dragleave", () => pick.classList.remove("is-over"))
  pick.addEventListener("drop", (e) => {
    pick.classList.remove("is-over")
    const files = [...(e.dataTransfer?.files ?? [])]
    if (!files.length) return
    e.preventDefault()
    onFile(files[0], files)
  })
}

/** Files dropped anywhere on the page call onFiles(files), with a .drop-over sheet saying `text` while they are
 *  dragged over it. A drop a .pick took already (kit picker()) is left to it. Returns stop(). */
export function dropzone(onFiles, { text = "Drop files to add" } = {}) {
  const over = document.createElement("div")
  over.className = "drop-over"
  over.hidden = true
  over.innerHTML = `<span><svg class="icon icon-lg" aria-hidden="true"><use href="${SPRITE}#upload"/></svg><b></b></span>`
  over.querySelector("b").textContent = text
  document.body.append(over)
  let timer
  // dragover comes again and again while files are over the page; when it stops, they left (or the drop happened).
  const hide = () => { clearTimeout(timer); over.hidden = true }
  const onOver = (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = "copy"
    over.hidden = false
    clearTimeout(timer)
    timer = setTimeout(hide, 400)
  }
  const onLeave = (e) => { if (!e.relatedTarget) hide() }
  const onDrop = (e) => {
    hide()
    if (!hasFiles(e)) return
    const taken = e.defaultPrevented
    e.preventDefault()
    if (taken) return
    const files = [...e.dataTransfer.files]
    if (files.length) onFiles(files)
  }
  document.addEventListener("dragover", onOver)
  document.addEventListener("dragleave", onLeave)
  document.addEventListener("drop", onDrop)
  return () => {
    hide()
    over.remove()
    document.removeEventListener("dragover", onOver)
    document.removeEventListener("dragleave", onLeave)
    document.removeEventListener("drop", onDrop)
  }
}

/** A file's size the way people say it: 840 bytes, 12 KB, 4.2 MB, 1.1 GB. */
export function bytes(n) {
  if (n < 1000) return `${n} ${n === 1 ? "byte" : "bytes"}`
  const [unit, by] = n < 1e6 ? ["KB", 1e3] : n < 1e9 ? ["MB", 1e6] : ["GB", 1e9]
  const v = n / by
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)} ${unit}`
}

let shown
const TONES = { success: "circle-check", error: "circle-x", warning: "triangle-alert" }

/** One toast at a time, at the foot of the page: what just happened, and at most one action (Undo, Print).
 *  tone: "success" | "error" | "warning" | undefined. It goes after `ms`, or when its action is pressed. */
export function toast(text, { tone, action, onAction, ms = action ? 6000 : 3500 } = {}) {
  shown?.close()
  const el = document.createElement("div")
  el.className = `toast toast-status${tone ? ` toast-${tone}` : ""}`
  el.setAttribute("role", tone === "error" || tone === "warning" ? "alert" : "status")
  if (tone) el.innerHTML = `<svg class="toast-icon" aria-hidden="true"><use href="${SPRITE}#${TONES[tone]}"/></svg>`
  const title = document.createElement("span")
  title.className = "toast-title"
  title.textContent = text
  el.append(title)
  let timer
  const close = () => {
    clearTimeout(timer)
    el.remove()
    if (shown?.el === el) shown = undefined
  }
  if (action) {
    const actions = document.createElement("div")
    actions.className = "toast-actions"
    const button = document.createElement("button")
    button.className = "btn btn-primary"
    button.textContent = action
    button.addEventListener("click", () => { close(); onAction?.() })
    actions.append(button)
    el.append(actions)
  }
  const start = () => { timer = setTimeout(close, ms) }
  el.addEventListener("pointerenter", () => clearTimeout(timer))
  el.addEventListener("pointerleave", start)
  document.body.append(el)
  start()
  shown = { el, close }
  return shown
}

/** The question before something goes: resolves true for ok, false for cancel, Escape or a tap outside.
 *  danger: the ok button is the red one, and Cancel takes the focus. */
export function confirm({ title, body, ok = "OK", cancel = "Cancel", danger = false }) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog")
    d.className = "confirm overlay"
    d.innerHTML = `<h2></h2>${body ? "<p></p>" : ""}<div class="btns"><button class="btn btn-secondary" value="cancel"></button><button class="btn ${danger ? "btn-delete" : "btn-primary"}" value="ok"></button></div>`
    d.querySelector("h2").textContent = title
    if (body) d.querySelector("p").textContent = body
    const [no, yes] = d.querySelectorAll("button")
    no.textContent = cancel
    yes.textContent = ok
    for (const b of [no, yes]) b.addEventListener("click", () => d.close(b.value))
    d.addEventListener("click", (e) => { if (e.target === d) d.close("cancel") })
    d.addEventListener("close", () => { d.remove(); resolve(d.returnValue === "ok") })
    document.body.append(d)
    d.showModal()
    ;(danger ? no : yes).focus()
  })
}

/** Draw the eye to a status line a press just ran into (a short shake), instead of saying it again in a toast.
 *  One message in one place: the status line holds what stands; a toast says what a press just did. */
export function nudge(el) {
  el.classList.remove("is-nudged")
  void el.offsetWidth
  el.classList.add("is-nudged")
}

/** A .seg of choices (buttons with data-value): the pressed one is the value. pick(value) is called on a press;
 *  returns set(value) to show a value chosen elsewhere. */
export function choose(group, pick) {
  const buttons = () => [...group.querySelectorAll("button[data-value]")]
  const set = (value) => { for (const b of buttons()) b.setAttribute("aria-pressed", String(b.dataset.value === value)) }
  group.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-value]")
    if (!b || b.getAttribute("aria-pressed") === "true") return
    set(b.dataset.value)
    pick(b.dataset.value)
  })
  return set
}

/** The brand's on/off .switch (<button class="switch" role="switch" aria-checked="false">): a press flips it and calls
 *  pick(on). Returns set(on) to show a value chosen elsewhere (a draft); set() doesn't call pick. */
export function toggle(button, pick) {
  const set = (on) => button.setAttribute("aria-checked", String(on))
  button.addEventListener("click", () => {
    const on = button.getAttribute("aria-checked") !== "true"
    set(on)
    pick(on)
  })
  return set
}

/** Put text on the clipboard. Resolves true, or false where the browser refused (then nothing changed). Call it in
 *  the press itself: Safari allows the clipboard only there. Text that isn't ready yet can be a promise; a promise
 *  that rejects copies nothing. */
export async function copy(text) {
  if (typeof text !== "string" && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      const blob = Promise.resolve(text).then((s) => new Blob([s], { type: "text/plain" }))
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })])
      return true
    } catch {}
  }
  if (typeof text !== "string") {
    try {
      text = await text
    } catch {
      return false
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Older browsers, and pages not allowed the clipboard API: the selection of a field the page makes.
    const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true })
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0"
    document.body.append(ta)
    ta.select()
    let ok = false
    try { ok = document.execCommand("copy") } catch {}
    ta.remove()
    return ok
  }
}

/** A button says what it just did for a moment (Copied), with a check in place of its icon, then goes back:
 *  <button class="btn"><svg class="icon"><use href="…#copy"/></svg><span>Copy</span></button>
 *  A button whose words the app changes (Copy, Copy all) keeps them in data-label, so it goes back to the words of now. */
export function done(button, text = "Copied", ms = 1600) {
  const use = button.querySelector(".icon use")
  const label = button.querySelector(":scope > span")
  button._done ??= { href: use?.getAttribute("href"), text: label?.textContent, aria: button.getAttribute("aria-label") }
  clearTimeout(button._doneTimer)
  if (use) use.setAttribute("href", `${SPRITE}#check`)
  if (label) label.textContent = text
  if (button.hasAttribute("aria-label")) button.setAttribute("aria-label", text)
  button.classList.add("is-done")
  button._doneTimer = setTimeout(() => {
    const was = button._done
    if (use && was.href) use.setAttribute("href", was.href)
    if (label) label.textContent = button.dataset.label ?? was.text
    if (was.aria) button.setAttribute("aria-label", was.aria)
    button.classList.remove("is-done")
    button._done = undefined
  }, ms)
}

/** The clipboard's text, for a Paste button. Throws where the browser won't say (the person can still paste into a
 *  field with the keyboard or a long press). */
export async function paste() {
  if (!navigator.clipboard?.readText) throw new Error("This browser doesn’t let a button paste. Paste into the text instead.")
  try {
    return await navigator.clipboard.readText()
  } catch {
    throw new Error("The browser didn’t allow pasting. Paste into the text instead.")
  }
}

/** A text file's text: UTF-8 (with or without a byte order mark) or UTF-16 with one. Throws NotText for a file
 *  that holds something other than text (a picture, a zip). */
export class NotText extends Error {}
export async function readText(file) {
  const buf = new Uint8Array(await file.arrayBuffer())
  const [a, b] = buf
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(buf)
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(buf)
  // Text has no NUL bytes; nearly every other kind of file has some near its start.
  if (buf.subarray(0, 8192).includes(0)) throw new NotText(`${file.name} isn’t a text file.`)
  return new TextDecoder("utf-8").decode(buf)
}

/** Save text or a Blob as a file in the person's downloads. */
export function download(data, name, type = "text/plain") {
  const blob = data instanceof Blob ? data : new Blob([data], { type: `${type};charset=utf-8` })
  const href = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement("a"), { href, download: name })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 60_000)
  return blob.size
}

/** A long list in an element that scrolls, drawn only where it is on screen: rows of one height, each an element the
 *  list reuses as it scrolls. draw(i, row) fills row for item i (a row keeps its element while it stays in view;
 *  row.dataset.i says which item it shows). height() is a row's height in pixels, read again when the pane
 *  changes size; top() the room above the first row, for a sticky head that takes no room in the flow
 *  (margin-bottom: minus its height). The list is a <div class="virtual"> added at the end of scroller, an element
 *  with overflow: auto; the rows are .virtual > div. Returns { size(count, width?), redraw(), reveal(i) }. */
export function virtual(scroller, { height, draw, top: topOf = () => 0, spare = 6 }) {
  const list = document.createElement("div")
  list.className = "virtual"
  scroller.append(list)
  const rows = []
  let count = 0
  let h = height()
  let top = topOf()
  let frame
  const paint = () => {
    frame = undefined
    const first = Math.max(0, Math.floor((scroller.scrollTop - top) / h) - spare)
    const last = Math.min(count, Math.ceil((scroller.scrollTop - top + scroller.clientHeight) / h) + spare)
    // Rows still in range keep their element; the rest are reused for the items that came into view.
    const free = []
    const kept = new Map()
    for (const row of rows) {
      const i = Number(row.dataset.i)
      if (row.dataset.i !== "" && i >= first && i < last && !kept.has(i)) kept.set(i, row)
      else free.push(row)
    }
    for (let i = first; i < last; i++) {
      let row = kept.get(i)
      if (!row) {
        row = free.pop()
        if (!row) { row = document.createElement("div"); list.append(row); rows.push(row) }
        row.hidden = false
        row.dataset.i = String(i)
        row.style.transform = `translateY(${top + i * h}px)`
        draw(i, row)
      }
    }
    for (const row of free) { row.hidden = true; row.dataset.i = "" }
  }
  const schedule = () => { frame ??= requestAnimationFrame(paint) }
  scroller.addEventListener("scroll", schedule, { passive: true })
  new ResizeObserver(() => {
    const next = height()
    if (next !== h || topOf() !== top) { h = next; top = topOf(); list.style.height = `${top + count * h}px`; redraw() } else schedule()
  }).observe(scroller)
  const redraw = () => {
    for (const row of rows) row.dataset.i = ""
    paint()
  }
  return {
    /** How many items there are now (and how wide the rows are, for a table); draws them again. */
    size(n, width) {
      count = n
      list.style.height = `${top + count * h}px`
      if (width !== undefined) list.style.width = `${width}px`
      redraw()
    },
    redraw,
    /** Scroll so item i is in view (no scroll if it is). */
    reveal(i) {
      const y = top + i * h
      if (y < scroller.scrollTop + top) scroller.scrollTop = y - top
      else if (y + h > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = y + h - scroller.clientHeight
      paint()
    },
  }
}

/** A slider as an option (an .opt with .range and an <output>): keeps the output saying format(value) and the track
 *  filled up to the thumb, and calls onInput(value), a number, on every move. Returns set(value) for a value given
 *  elsewhere (a draft, a reset); set() doesn't call onInput.
 *  With an <input class="input num"> in place of the output, the number can be typed too: a number in the slider's
 *  range moves it at once; one outside it marks the field (aria-invalid) and calls onInvalid(words), and leaving the
 *  field brings it into range. onInvalid("") says the field is fine again. */
export function slider(input, { format = String, onInput, onInvalid } = {}) {
  const out = input.parentElement.querySelector("output")
  const num = input.parentElement.querySelector("input.num")
  const min = () => Number(input.min || 0)
  const max = () => Number(input.max || 100)
  const step = () => Number(input.step) || 1
  const show = () => {
    const v = Number(input.value)
    input.style.setProperty("--fill", `${((v - min()) / (max() - min() || 1)) * 100}%`)
    if (out) out.textContent = format(v)
  }
  const invalid = (bad) => {
    if (num.hasAttribute("aria-invalid") === bad) return
    if (bad) num.setAttribute("aria-invalid", "true")
    else num.removeAttribute("aria-invalid")
    onInvalid?.(bad ? `Choose a number from ${min()} to ${max()}.` : "")
  }
  input.addEventListener("input", () => {
    show()
    if (num) { num.value = input.value; invalid(false) }
    onInput?.(Number(input.value))
  })
  if (num) {
    num.addEventListener("input", () => {
      const v = Number(num.value)
      const ok = num.value.trim() !== "" && Number.isFinite(v) && v >= min() && v <= max() && (v - min()) % step() === 0
      invalid(!ok)
      if (!ok || v === Number(input.value)) return
      input.value = String(v)
      show()
      onInput?.(v)
    })
    num.addEventListener("change", () => {
      num.value = input.value
      invalid(false)
    })
    num.addEventListener("keydown", (e) => { if (e.key === "Enter") num.blur() })
    num.value = input.value
  }
  show()
  return (value) => {
    input.value = String(value)
    if (num) { num.value = input.value; invalid(false) }
    show()
  }
}

/** A picture fitted to its .stage: the stage's canvas is kept as big as fits in the stage (never past `max` screen
 *  pixels per unit of the picture), sharp on the screen it is on, for a picture `size(width, height)` units big.
 *  draw(ctx, k) paints it, ctx already scaled to the picture's units (k canvas pixels to a unit); it runs again when
 *  the stage changes size and after redraw() (once per frame however often it is asked). point(event) is where a
 *  pointer is, in the picture's units, and scale() how many screen pixels a unit takes, for a finger's reach. */
export function stage(el, { draw, max = 2 }) {
  const canvas = el.querySelector("canvas") ?? el.appendChild(document.createElement("canvas"))
  const ctx = canvas.getContext("2d")
  let w = 1
  let h = 1
  let frame
  const paint = () => {
    cancelAnimationFrame(frame)
    frame = undefined
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const k = canvas.width / w
    ctx.setTransform(k, 0, 0, k, 0, 0)
    draw(ctx, k)
  }
  const fit = () => {
    const cs = getComputedStyle(el)
    const bw = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    const bh = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
    if (bw <= 0 || bh <= 0) return
    const k = Math.min(bw / w, bh / h, max)
    const cw = Math.max(1, Math.floor(w * k))
    const ch = Math.max(1, Math.floor(h * k))
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    canvas.style.width = `${cw}px`
    canvas.style.height = `${ch}px`
    canvas.width = Math.round(cw * dpr)
    canvas.height = Math.round(ch * dpr)
    paint()
  }
  new ResizeObserver(fit).observe(el)
  return {
    canvas,
    size(width, height) {
      if (width === w && height === h) return void (frame ??= requestAnimationFrame(paint))
      w = width
      h = height
      fit()
    },
    redraw() { frame ??= requestAnimationFrame(paint) },
    point(e) {
      const r = canvas.getBoundingClientRect()
      return { x: ((e.clientX - r.left) * w) / r.width, y: ((e.clientY - r.top) * h) / r.height }
    },
    scale: () => canvas.getBoundingClientRect().width / w,
  }
}

/** A picture file decoded for a canvas: { image, width, height }, its orientation from the photo's own data. Throws
 *  NotImage, with words to show, for a file this browser can't draw (not a picture, or HEIC outside Safari). */
export class NotImage extends Error {}
export async function decodeImage(blob) {
  const name = blob.name ? `${blob.name} ` : "This file "
  try {
    const image = await createImageBitmap(blob, { imageOrientation: "from-image" })
    return { image, width: image.width, height: image.height }
  } catch {}
  // Where createImageBitmap refuses the file (SVG, some browsers' HEIC), an <img> may still draw it.
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth) throw new Error("empty")
    return { image, width: image.naturalWidth, height: image.naturalHeight }
  } catch {
    throw new NotImage(/^image\//.test(blob.type)
      ? `${name}can’t be opened in this browser. Save it as PNG or JPEG, then try again.`
      : `${name}isn’t a picture.`)
  }
}

const imageOf = (items) => {
  for (const item of items ?? []) {
    if (item.kind === "file" && item.type.startsWith("image/")) return item.getAsFile()
  }
}
const named = (blob, type = blob.type) => new File([blob], `Pasted ${new Date().toLocaleString("sv").replace(/:/g, ".")}.${type.split("/")[1]?.replace("jpeg", "jpg") || "png"}`, { type })

/** Pictures pasted anywhere on the page (Ctrl/Cmd+V) call onFile(file). Text pasted into a field stays the field's.
 *  Returns stop(). */
export function pasteImages(onFile) {
  const onPaste = (e) => {
    const file = imageOf(e.clipboardData?.items)
    if (!file) return
    const field = e.target.closest?.("input, textarea, [contenteditable='true']")
    if (field && e.clipboardData.types.includes("text/plain")) return
    e.preventDefault()
    onFile(file.name && file.name !== "image.png" ? file : named(file))
  }
  document.addEventListener("paste", onPaste)
  return () => document.removeEventListener("paste", onPaste)
}

/** The clipboard's picture as a File, for a Paste button (call it in the press). Throws, with words to show, where
 *  the clipboard holds no picture or the browser won't say (the person can still press Ctrl/Cmd+V). */
export async function pasteImage() {
  const keys = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘V" : "Ctrl+V"
  if (!navigator.clipboard?.read) throw new Error(`This browser doesn’t let a button paste. Press ${keys} instead.`)
  let items
  try {
    items = await navigator.clipboard.read()
  } catch {
    throw new Error(`The browser didn’t allow pasting. Press ${keys} instead.`)
  }
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith("image/"))
    if (type) return named(await item.getType(type), type)
  }
  throw new Error("There’s no picture on the clipboard. Copy one first.")
}

/** Put a picture on the clipboard. png is a PNG Blob or a promise of one: call copyImage in the press itself, with the
 *  promise, because Safari allows the clipboard only there. Resolves true, or false where the browser refused. */
export async function copyImage(png) {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": Promise.resolve(png) })])
    return true
  } catch {
    return false
  }
}

/** Run work() with the button busy (a spinner, no second press), and return what work returns. */
export async function busy(button, work) {
  button.classList.add("is-busy")
  button.setAttribute("aria-busy", "true")
  try {
    return await work()
  } finally {
    button.classList.remove("is-busy")
    button.removeAttribute("aria-busy")
  }
}

let db
const open = () =>
  (db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("kit", 1)
    req.onupgradeneeded = () => req.result.createObjectStore("kv")
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
const tx = async (mode, fn) => {
  const conn = await open()
  return new Promise((resolve, reject) => {
    const t = conn.transaction("kv", mode)
    const req = fn(t.objectStore("kv"))
    t.oncomplete = () => resolve(req.result)
    t.onerror = t.onabort = () => reject(t.error)
  })
}

/** What the app keeps in this browser (IndexedDB, so a picture fits): structured values by key. Nothing leaves it. */
export const store = {
  get: (key) => tx("readonly", (s) => s.get(key)),
  set: (key, value) => tx("readwrite", (s) => s.put(value, key)),
  delete: (key) => tx("readwrite", (s) => s.delete(key)),
}

/** save() at most once per `ms` while the person types, and at once when the page is hidden or closed.
 *  Returns schedule(); call it after every change. save may be async; a failure goes to onError once. */
export function saver(save, { ms = 400, onError } = {}) {
  let timer
  let failed = false
  const run = async () => {
    clearTimeout(timer)
    timer = undefined
    try {
      await save()
    } catch (err) {
      if (!failed) onError?.(err)
      failed = true
    }
  }
  const flush = () => { if (timer) run() }
  addEventListener("pagehide", flush)
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush() })
  return () => {
    clearTimeout(timer)
    timer = setTimeout(run, ms)
  }
}

// ---- Full apps: an editor's pieces ----

/** A dialog with a title, a close button and what it holds (the brand's .sheet; from the foot on a phone). It closes on
 *  Close, Escape or a tap outside it; onClose() runs once it has. Returns { close, el }. */
export function sheet(title, body, { wide = false, onClose } = {}) {
  const d = document.createElement("dialog")
  d.className = `sheet overlay${wide ? " sheet-wide" : ""}`
  d.setAttribute("aria-label", title)
  d.innerHTML = `<div class="sheet-head"><h2></h2><button type="button" class="btn btn-ghost btn-square" aria-label="Close"><svg class="icon" aria-hidden="true"><use href="${SPRITE}#x"/></svg></button></div>`
  d.querySelector("h2").textContent = title
  if (body) d.append(body)
  const close = () => { if (d.open) d.close() }
  d.querySelector(".sheet-head > button").addEventListener("click", close)
  // A press on the backdrop lands on the dialog itself, outside its box.
  d.addEventListener("pointerdown", (e) => {
    if (e.target !== d) return
    const r = d.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close()
  })
  d.addEventListener("close", () => { d.remove(); onClose?.() })
  document.body.append(d)
  d.showModal()
  return { close, el: d }
}

let floating
/** A menu at a point ({ x, y }, a right-click's) or under an element (the button that opens it), kept on the screen.
 *  items: [{ label, icon, kbd, onClick, danger, disabled } | "-"], icon a sprite name or an <svg>. Arrow keys move
 *  through it, Escape or a press outside closes it. One at a time. Returns { close, el }. */
export function menu(at, items) {
  floating?.close()
  const opener = at instanceof Element ? at : document.activeElement
  const m = document.createElement("div")
  m.className = "menu overlay is-floating"
  m.setAttribute("role", "menu")
  for (const it of items) {
    if (!it) continue
    if (it === "-") {
      m.append(Object.assign(document.createElement("div"), { className: "menu-sep" }))
      continue
    }
    const b = document.createElement("button")
    b.type = "button"
    b.className = `menu-item${it.danger ? " is-danger" : ""}`
    b.setAttribute("role", "menuitem")
    b.disabled = !!it.disabled
    if (typeof it.icon === "string") b.insertAdjacentHTML("beforeend", `<svg class="icon" aria-hidden="true"><use href="${SPRITE}#${it.icon}"/></svg>`)
    else if (it.icon) b.append(it.icon)
    else b.append(Object.assign(document.createElement("span"), { className: "menu-pad" }))
    b.append(Object.assign(document.createElement("span"), { className: "menu-label", textContent: it.label }))
    if (it.kbd) b.append(Object.assign(document.createElement("span"), { className: "kbd", textContent: it.kbd }))
    b.addEventListener("click", () => {
      close()
      it.onClick?.()
    })
    m.append(b)
  }
  document.body.append(m)
  const r = m.getBoundingClientRect()
  let x
  let y
  if (at instanceof Element) {
    const a = at.getBoundingClientRect()
    x = a.right - r.width > 8 ? a.right - r.width : a.left
    y = a.bottom + 4 + r.height > innerHeight - 8 ? a.top - 4 - r.height : a.bottom + 4
  } else ({ x, y } = at)
  m.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`
  m.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`
  const buttons = () => [...m.querySelectorAll(".menu-item:not(:disabled)")]
  const onDown = (e) => { if (!m.contains(e.target)) close() }
  const onKey = (e) => {
    const bs = buttons()
    const i = bs.indexOf(document.activeElement)
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      close()
      opener?.focus?.()
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      e.stopPropagation()
      bs[(i + (e.key === "ArrowDown" ? 1 : -1) + bs.length) % bs.length]?.focus()
    } else if (e.key === "Tab") close()
  }
  const close = () => {
    m.remove()
    removeEventListener("pointerdown", onDown, true)
    removeEventListener("keydown", onKey, true)
    if (floating?.el === m) floating = undefined
  }
  // Listened for after this press is over, so the press that opened it doesn't close it.
  setTimeout(() => {
    if (!m.isConnected) return
    addEventListener("pointerdown", onDown, true)
    addEventListener("keydown", onKey, true)
  })
  // Opened from the keyboard, the first item takes the focus; from a pointer, Down arrow gives it.
  if (at instanceof Element && at.matches(":focus-visible")) buttons()[0]?.focus({ preventScroll: true })
  floating = { close, el: m }
  return floating
}

/** A .fold's head opens and closes it (.is-open, aria-expanded). onToggle(open) is told each time. */
export function fold(section, onToggle) {
  const b = section.querySelector(":scope > .fold-head > button")
  const set = (open) => {
    section.classList.toggle("is-open", open)
    b.setAttribute("aria-expanded", String(open))
  }
  set(section.classList.contains("is-open"))
  b.addEventListener("click", () => {
    const open = !section.classList.contains("is-open")
    set(open)
    onToggle?.(open)
  })
  return set
}

/** Drag across a label to change the number beside it, as in a design tool: each 2px is one step (ten with Shift).
 *  value() is the number when the drag starts; onChange(number) on every move. */
export function scrub(label, { value, onChange, step = 1 }) {
  label.classList.add("scrub")
  label.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const x0 = e.clientX
    const v0 = value()
    label.setPointerCapture(e.pointerId)
    label.classList.add("is-scrubbing")
    const move = (ev) => onChange(v0 + Math.round((ev.clientX - x0) / 2) * step * (ev.shiftKey ? 10 : 1))
    const up = () => {
      label.classList.remove("is-scrubbing")
      label.removeEventListener("pointermove", move)
      label.removeEventListener("pointerup", up)
      label.removeEventListener("pointercancel", up)
    }
    label.addEventListener("pointermove", move)
    label.addEventListener("pointerup", up)
    label.addEventListener("pointercancel", up)
  })
}

/** The line above an editor's dock (.ed-split) resizes it: dragging it, or Up and Down with it focused, sets `prop`
 *  (--ed-dock) on `el` between min and max() pixels. With a `key`, the height is kept in this browser for next time. */
export function split(handle, el, { prop = "--ed-dock", min = 140, max = () => innerHeight - 260, key } = {}) {
  const dock = () => el.querySelector(".ed-dock") ?? handle.nextElementSibling
  const set = (px) => {
    const v = `${Math.round(Math.max(min, Math.min(max(), px)))}px`
    el.style.setProperty(prop, v)
    return v
  }
  const keep = (v) => { if (key) try { localStorage.setItem(key, v) } catch {} }
  if (key) try {
    const v = localStorage.getItem(key)
    if (v) el.style.setProperty(prop, v)
  } catch {}
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault()
    handle.setPointerCapture(e.pointerId)
    handle.classList.add("is-dragging")
    const y0 = e.clientY
    const h0 = dock().getBoundingClientRect().height
    let v
    const move = (ev) => { v = set(h0 - (ev.clientY - y0)) }
    const up = () => {
      handle.classList.remove("is-dragging")
      handle.removeEventListener("pointermove", move)
      handle.removeEventListener("pointerup", up)
      handle.removeEventListener("pointercancel", up)
      if (v) keep(v)
    }
    handle.addEventListener("pointermove", move)
    handle.addEventListener("pointerup", up)
    handle.addEventListener("pointercancel", up)
  })
  handle.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
    e.preventDefault()
    e.stopPropagation()
    keep(set(dock().getBoundingClientRect().height + (e.key === "ArrowUp" ? 16 : -16)))
  })
}

let probe
/** A colour from CSS (a token, light-dark(), var()) as the rgb() a canvas can paint with, in the theme of `el`. */
export function cssColor(value, el = document.body) {
  if (!probe) {
    probe = document.createElement("i")
    probe.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none"
  }
  if (probe.parentElement !== el) el.append(probe)
  probe.style.color = ""
  probe.style.color = value
  return getComputedStyle(probe).color
}

/** fn() whenever the page's theme changes: the device's light or dark setting, or <html data-theme>. Returns stop(). */
export function onTheme(fn) {
  const mq = matchMedia("(prefers-color-scheme: dark)")
  const run = () => fn()
  mq.addEventListener("change", run)
  const mo = new MutationObserver(run)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
  return () => {
    mq.removeEventListener("change", run)
    mo.disconnect()
  }
}
