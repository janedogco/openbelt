import baseCss from "../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../brand/css/components.css" with { type: "text" }
import tokensCss from "../../../brand/css/tokens.css" with { type: "text" }
import wordmarkSvg from "../../../brand/logo/openbelt.svg" with { type: "text" }
import { renderClient } from "./client/inline.ts"
// oxlint-disable-next-line import/default -- Bun text import (with { type: "text" }) returns the raw JS module source as default
import sdkSource from "./client/sdk.browser.js" with { type: "text" }
import { CONNECTION_LABELS } from "./home.ts"
import { TOAST_CSS } from "./toast.ts"

const UPDATE_ICON =
  '<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>'

const SHEET_CSS = (() => {
  const blocks = [...tokensCss.matchAll(/:root(?:\[data-theme="light"\])? \{([^}]*)\}/g)]
  const dark = blocks[0]?.[1] ?? ""
  const light = blocks[1]?.[1] ?? ""

  const scrim = [...componentsCss.matchAll(/^\.scrim(?:\.open)? \{[^}]*\}/gm)]
    .map((m) => m[0])
    .join("\n")

  // The page's reduced motion and squircle corners (base.css) don't reach into the sheet's shadow root.
  const still =
    /^@media \(prefers-reduced-motion: reduce\) \{\n[^@]*?\n\}$/m.exec(baseCss)?.[0] ?? ""

  const squircle = (
    /^@supports \(corner-shape: squircle\) \{\n[\s\S]*?\n\}$/m.exec(baseCss)?.[0] ?? ""
  ).replace(":root {", ":host {")

  const shadowToastCss = TOAST_CSS.replace(
    ':root[data-theme="light"] .toast',
    ':host([data-theme="light"]) .toast',
  ).replace(':root[data-theme="system"] .toast', ':host(:not([data-theme="dark"])) .toast')

  return `:host { all: initial; ${dark} }
@media (prefers-color-scheme: light) { :host { ${light} } }
:host([data-theme="dark"]) { ${dark} }
:host([data-theme="light"]) { ${light} }
${squircle}
${scrim}
.scrim { z-index: 2147483647; background: color-mix(in srgb, var(--openbelt-color-neutral) 64%, transparent); }
@media (prefers-color-scheme: light) { .scrim { background: color-mix(in srgb, var(--openbelt-color-primary) 32%, transparent); } }
${shadowToastCss}
.toast { z-index: 2147483647; }
.toast:focus { outline: none; }
${still}`
})()

const TEMPLATE = renderClient(sdkSource, {
  __SHEET_CSS__: JSON.stringify(SHEET_CSS),
  __UPDATE_ICON__: JSON.stringify(UPDATE_ICON),
  __CONNECTION_LABELS__: JSON.stringify(Object.fromEntries(CONNECTION_LABELS)),
  __OPENBELT_WORDMARK__: JSON.stringify(wordmarkSvg.trim()),
})

const fnv1a = (text: string) => {
  let hash = 0x811c9dc5

  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)

  return (hash >>> 0).toString(16).padStart(8, "0")
}

export const SDK_VERSION = fnv1a(TEMPLATE)

export const SDK_JS = TEMPLATE.replace("__SDK_VERSION__", () => SDK_VERSION)
