# Vendored files

Loaded from this folder, never from a CDN, so a remix carries everything the app needs. Only an app that imports
`../code.js` loads it.

| File | What | From | Licence |
|---|---|---|---|
| `codemirror.js` | CodeMirror 6: the text panes of `../code.js` (editing, line numbers, search, undo, drawing only the lines on screen) | npm `@codemirror/state@6.7.6`, `@codemirror/view@6.44.2`, `@codemirror/commands@6.11.2`, `@codemirror/search@6.7.3` and what they depend on, bundled and minified into one ES module by `scripts/codemirror.ts` in the starters repo | MIT, `LICENSE-codemirror.txt` |

Why a library: a `<textarea>` lays out its whole text on every key. Measured in Chrome, a key takes about 30 ms at
200 KB, 0.5 s at 2 MB and 2.6 s at 5 MB. CodeMirror draws only the lines on screen and keeps the phone's own caret,
selection and keyboard (its text is a `contenteditable`): a key takes 8 to 15 ms at 5 and 10 MB, a 5 MB single line
included.
