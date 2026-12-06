// Text panes for text tools: an editor for what the person gives, and a read-only view with line numbers for what
// they get. Both are CodeMirror 6 (vendor/codemirror.js, made by scripts/codemirror.ts), because a native textarea
// lays out its whole text on every key: 30 ms a key at 200 KB, seconds at 5 MB. CodeMirror draws only the lines on
// screen, so typing stays under a frame at 10 MB, and its caret, selection and keyboard are the phone's own.
// A separate module, so apps that have no text pane never load it:
//   import { code, tokens } from "./kit/code.js"
// Markup: <div class="code-pane" id="…"></div>; code() fills it. kit.css styles the pane, and the colours of tokens.
import {
  Compartment, Decoration, EditorSelection, EditorState, EditorView, RangeSetBuilder, StateEffect, StateField, ViewPlugin,
  defaultKeymap, drawSelection, highlightActiveLine, highlightActiveLineGutter, highlightSelectionMatches, history,
  historyKeymap, keymap, lineNumbers, placeholder, search, searchKeymap, undo,
} from "./vendor/codemirror.js"

/** Tokenizers for code(…, { tokens }): (line, from, to) => [[start, end, class], …], the tokens of one line that
 *  overlap from…to, in order, positions within the line. The classes are kit.css's .tk-*. */
export const tokens = {
  /** JSON, and what people paste as JSON: comments, single quotes and bare words get their own colours too. */
  json(line, from = 0, to = line.length) {
    let i = 0
    // A window into a long line starts where the token under it starts, so a string cut in two still reads as one.
    if (from > 0) {
      let open = -1
      for (; i < from; i++) {
        const c = line.charCodeAt(i)
        if (open >= 0) { if (c === 92) i++; else if (c === 34) open = -1 }
        else if (c === 34) open = i
      }
      if (open >= 0) i = open
      else while (i > 0 && /[\w.+$-]/.test(line[i - 1])) i--
    }
    const out = []
    const n = line.length
    while (i < n && i < to) {
      const c = line[i]
      if (c === " " || c === "\t" || c === "\r") { i++; continue }
      const start = i
      if (c === '"' || c === "'") {
        i++
        while (i < n && line[i] !== c) i += line[i] === "\\" ? 2 : 1
        i = Math.min(n, i + 1)
        let j = i
        while (j < n && (line[j] === " " || line[j] === "\t")) j++
        out.push([start, i, line[j] === ":" ? "tk-key" : "tk-str"])
      } else if (c === "-" || (c >= "0" && c <= "9")) {
        i++
        while (i < n && /[\w.+-]/.test(line[i])) i++
        out.push([start, i, "tk-num"])
      } else if (/[A-Za-z_$]/.test(c)) {
        i++
        while (i < n && /[\w$]/.test(line[i])) i++
        const word = line.slice(start, i)
        let j = i
        while (j < n && (line[j] === " " || line[j] === "\t")) j++
        const cls = line[j] === ":" ? "tk-key" : word === "true" || word === "false" || word === "null" ? "tk-lit" : "tk-err"
        out.push([start, i, cls])
      } else if (c === "/" && line[i + 1] === "/") {
        out.push([start, n, "tk-com"])
        i = n
      } else if (c === "/" && line[i + 1] === "*") {
        const end = line.indexOf("*/", i + 2)
        i = end < 0 ? n : end + 2
        out.push([start, i, "tk-com"])
      } else {
        i++
        if ("{}[],:".includes(c)) out.push([start, i, "tk-punc"])
      }
    }
    return out
  },
}

/** At most this many characters are coloured at a time: far more than a screen holds. */
const MAX_COLOURED = 200_000

/** Colours the lines on screen with a tokenizer; a long line only around what is on screen. */
const highlighter = (tokenize) =>
  ViewPlugin.fromClass(
    class {
      constructor(view) { this.decorations = this.build(view) }
      update(u) { if (u.docChanged || u.viewportChanged || u.geometryChanged) this.decorations = this.build(u.view) }
      build(view) {
        const b = new RangeSetBuilder()
        // A hidden pane can't measure, so what it calls visible may be the whole text: colour it once it shows.
        if (!view.dom.getClientRects().length) return b.finish()
        const marks = {}
        const mark = (cls) => (marks[cls] ??= Decoration.mark({ class: cls }))
        let budget = MAX_COLOURED
        for (let { from, to } of view.visibleRanges) {
          if (budget <= 0) break
          to = Math.min(to, from + budget)
          budget -= to - from
          for (let pos = from; pos <= to; ) {
            const line = view.state.doc.lineAt(pos)
            const a = Math.max(from, line.from) - line.from
            const z = Math.min(to, line.to) - line.from
            for (const [s, e, cls] of tokenize(line.text, a, z)) {
              if (e <= a || s >= z + 2000) continue
              b.add(line.from + s, line.from + e, mark(cls))
            }
            pos = line.to + 1
          }
        }
        return b.finish()
      }
    },
    { decorations: (v) => v.decorations },
  )

/** Places marked in the text (an error, a warning), each with its line tinted, until marked again. */
const setMarks = StateEffect.define()
const marksField = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    set = set.map(tr.changes)
    for (const e of tr.effects) if (e.is(setMarks)) set = e.value
    return set
  },
  provide: (f) => EditorView.decorations.from(f),
})

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--openbelt-color-primary)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--openbelt-font-mono)", lineHeight: "1.6", overscrollBehavior: "contain" },
  ".cm-content": { padding: "var(--openbelt-space-sm) 0", caretColor: "var(--openbelt-color-primary)" },
  ".cm-line": { padding: "0 var(--openbelt-space-md) 0 var(--openbelt-space-xs)" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "color-mix(in srgb, var(--openbelt-color-muted) 75%, transparent)" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "3ch", padding: "0 var(--openbelt-space-2xs) 0 var(--openbelt-space-sm)",
    fontVariantNumeric: "tabular-nums" },
  ".cm-activeLine": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--openbelt-color-primary) 4%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLineGutter": { color: "var(--openbelt-color-primary)" },
  ".cm-cursor, .cm-dropCursor": { borderLeft: "2px solid var(--openbelt-color-primary)" },
  ".cm-selectionBackground": { background: "color-mix(in srgb, var(--openbelt-color-primary) 14%, transparent) !important" },
  "&.cm-focused .cm-selectionBackground": { background: "color-mix(in srgb, var(--openbelt-color-art-blue) 30%, transparent) !important" },
  ".cm-placeholder": { color: "var(--openbelt-color-muted)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--openbelt-color-highlight) 28%, transparent)", borderRadius: "2px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--openbelt-color-highlight) 55%, transparent)" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--openbelt-color-primary) 10%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--openbelt-color-subtle)", color: "var(--openbelt-color-primary)", border: "none" },
  ".cm-panels.cm-panels-bottom": { borderTop: "none" },
  ".cm-search": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", padding: "8px var(--openbelt-space-sm)",
    font: "var(--openbelt-type-body-sm)" },
  ".cm-search br": { display: "none" },
  ".cm-search label": { display: "inline-flex", alignItems: "center", gap: "4px", color: "var(--openbelt-color-muted)" },
  ".cm-textfield": { height: "28px", margin: "0", padding: "0 8px", border: "1px solid transparent", borderRadius: "var(--openbelt-radius-sm)",
    background: "color-mix(in srgb, var(--openbelt-color-primary) 8%, transparent)", color: "inherit", font: "var(--openbelt-type-body-md)" },
  ".cm-textfield:focus": { outline: "none", borderColor: "var(--openbelt-color-primary)" },
  ".cm-button": { height: "28px", margin: "0", padding: "0 10px", border: "none", borderRadius: "var(--openbelt-radius-full)",
    backgroundImage: "none", background: "color-mix(in srgb, var(--openbelt-color-primary) 8%, transparent)", color: "inherit",
    font: "var(--openbelt-type-label)", cursor: "pointer" },
  ".cm-button:hover": { background: "color-mix(in srgb, var(--openbelt-color-primary) 14%, transparent)" },
  ".cm-button:active": { transform: "scale(0.97)" },
  ".cm-search [name=close]": { marginLeft: "auto", padding: "0 6px", fontSize: "18px", lineHeight: "1", color: "var(--openbelt-color-muted)",
    background: "none", border: "none", cursor: "pointer" },
  ".tk-mark-err": { textDecoration: "underline wavy var(--openbelt-color-error)", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
  ".tk-mark-warn": { textDecoration: "underline wavy var(--openbelt-color-warning)", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
  ".tk-line-err": { backgroundColor: "color-mix(in srgb, var(--openbelt-color-error) 10%, transparent)" },
  ".tk-line-warn": { backgroundColor: "color-mix(in srgb, var(--openbelt-color-warning) 10%, transparent)" },
})

/** A text pane in a .code-pane. Options:
 *  - value: the text to start with; editable: false for a view of a result (selectable, searchable, not typed in)
 *  - wrap: wrap long lines (off for an editor of code, on for a result on a phone)
 *  - tokens: a tokenizer from `tokens` (or your own) to colour the text
 *  - label: what a screen reader calls it; hint: placeholder text while it is empty (an editor only)
 *  - onChange(pane): after the text changed, for any reason
 *  - onPaste(text): a paste into it; return true to say the app took it (to replace the whole text, say)
 *  Returns { view, text(), length(), set(text), change(changes), undo(), goto(from, to?), mark(marks), wrap(on), focus() }. */
export function code(el, { value = "", editable = true, wrap = false, tokens: tokenize, label, hint, onChange, onPaste } = {}) {
  const wrapping = new Compartment()
  const extensions = [
    theme,
    lineNumbers(),
    highlightActiveLineGutter(),
    drawSelection(),
    search({ top: false }),
    highlightSelectionMatches(),
    marksField,
    wrapping.of(wrap ? EditorView.lineWrapping : []),
    keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]),
    EditorView.contentAttributes.of({ "aria-label": label ?? "Text", autocapitalize: "off", autocorrect: "off", spellcheck: "false",
      translate: "no", ...(editable ? {} : { tabindex: "0" }) }),
  ]
  if (tokenize) extensions.push(highlighter(tokenize))
  if (editable) {
    extensions.push(history(), highlightActiveLine())
    if (hint) extensions.push(placeholder(hint))
  } else extensions.push(EditorState.readOnly.of(true), EditorView.editable.of(false))
  if (onChange) extensions.push(EditorView.updateListener.of((u) => { if (u.docChanged) onChange(pane) }))
  if (onPaste)
    extensions.push(EditorView.domEventHandlers({
      paste(e) {
        const text = e.clipboardData?.getData("text/plain")
        if (text == null || !onPaste(text)) return false
        e.preventDefault()
        return true
      },
    }))
  el.dataset.editable = String(editable)
  const view = new EditorView({ parent: el, state: EditorState.create({ doc: value, extensions }) })
  const length = () => view.state.doc.length
  const pane = {
    view,
    text: () => view.state.doc.toString(),
    length,
    /** Replace the text. Only the part that differs changes, so a result updated as the person types keeps its
     *  scroll position; start: true puts the caret at the start and scrolls there (a file just opened). Undo
     *  brings the old text back. */
    set(text, { start = false } = {}) {
      const old = view.state.doc.toString()
      let a = 0
      const max = Math.min(old.length, text.length)
      while (a < max && old.charCodeAt(a) === text.charCodeAt(a)) a++
      let z = 0
      while (z < max - a && old.charCodeAt(old.length - 1 - z) === text.charCodeAt(text.length - 1 - z)) z++
      const changes = a === old.length && a === text.length ? [] : { from: a, to: old.length - z, insert: text.slice(a, text.length - z) }
      view.dispatch({ changes, userEvent: "input.replace",
        ...(start ? { selection: EditorSelection.cursor(0), effects: EditorView.scrollIntoView(0, { y: "start" }) } : {}) })
    },
    /** Change parts of the text: [{ from, to, insert }], positions in the text as it is. One step for Undo. */
    change(changes) { view.dispatch({ changes, userEvent: "input.fix" }) },
    undo: () => undo(view),
    /** Select from…to (or put the caret at from), scroll it to the middle, and focus the pane. */
    goto(from, to = from) {
      const a = Math.min(from, length())
      view.dispatch({ selection: EditorSelection.single(a, Math.min(to, length())), effects: EditorView.scrollIntoView(a, { y: "center", x: "center" }) })
      view.focus()
    },
    /** Mark places: [{ from, to, tone: "err" | "warn" }]; [] clears. */
    mark(marks) {
      const len = length()
      const ranges = []
      for (const m of marks) {
        let from = Math.max(0, Math.min(m.from, len))
        let to = Math.max(from, Math.min(m.to ?? from + 1, len))
        if (from === to) { if (from > 0) from--; else to = Math.min(len, 1) }
        const line = view.state.doc.lineAt(from)
        ranges.push(Decoration.line({ class: `tk-line-${m.tone}` }).range(line.from))
        if (to > from) ranges.push(Decoration.mark({ class: `tk-mark-${m.tone}` }).range(from, to))
      }
      view.dispatch({ effects: setMarks.of(Decoration.set(ranges, true)) })
    },
    wrap(on) { view.dispatch({ effects: wrapping.reconfigure(on ? EditorView.lineWrapping : []) }) },
    focus: () => view.focus(),
  }
  return pane
}
