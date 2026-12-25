import baseCss from "../../../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../../../brand/css/tokens.css" with { type: "text" }
import { DEVICE_PATH } from "../../../../auth/oauth.ts"
import { AVATAR_CSS } from "../../../../lib/colors.ts"
import { headingHtml, icon } from "../../../../web/home/index.ts"
import {
  clientHead,
  deviceTile,
  FOOT_LOGO,
  OB_TILE,
  pairHtml,
} from "../../../../web/pages/shared.ts"
import { ALONE, CLIENT_HEAD_CSS } from "../../../../web/pages/styles.ts"
import { FAVICON_URL } from "../../../../web/ui/favicon.ts"
import { FONTS_CSS } from "../../../../web/ui/fonts.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../../../../web/ui/html.ts"
import { THEME_SCRIPT } from "../../../../web/ui/theme.ts"

/** The page a device sign-in (`openbelt login`) is approved on: the code to check against the terminal, or a box to type it in. */
export type DeviceView =
  | {
      readonly kind: "confirm"
      readonly client: string
      readonly userCode: string
      readonly authorize: string
    }
  | { readonly kind: "enter"; readonly problem: string | null }

const DEVICE_CSS = `
#signin { gap: var(--openbelt-space-sm); }
#signin form { display: grid; gap: var(--openbelt-space-sm); margin: var(--openbelt-space-sm) 0 0; text-align: left; }
#signin form > label:not(.visually-hidden) { font: var(--openbelt-type-label); }
#signin .input { width: 100%; height: 40px; }
#signin .code-input { font: var(--openbelt-type-mono-md); font-size: 24px; letter-spacing: 0.15em; text-transform: uppercase; height: 56px; padding-left: 0.4em; text-align: center; }
#signin .btn { justify-content: center; }
#signin .btn-primary { width: 100%; height: 40px; }
#signin .notice p { overflow-wrap: anywhere; }
@media (max-width: 600px) { #signin { padding-top: calc(env(safe-area-inset-top) + clamp(56px, 15dvh, 112px)); } #signin::before { display: none; } }
#signin .code-shown { margin: 0; padding: var(--openbelt-space-sm); border-radius: var(--openbelt-radius-md); border: 1px solid var(--openbelt-color-border); font: var(--openbelt-type-mono-md); font-size: 28px; letter-spacing: 0.15em; text-align: center; }
`

const problemOf = (problem: string | null): SafeHtml =>
  problem === null
    ? html``
    : html`<div class="notice notice-error" role="alert">
        ${icon("circleX")}
        <div><p>${problem}</p></div>
      </div>`

export const devicePage = (v: DeviceView) =>
  renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="referrer" content="same-origin" />
          <title>Sign in · OpenBelt</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          <style>
            ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(CLIENT_HEAD_CSS)}${rawHtml(DEVICE_CSS)}
          </style>
        </head>
        <body>
          <main class="alone" id="signin">
            ${
              v.kind === "confirm"
                ? html`${pairHtml(deviceTile(v.client), OB_TILE, "arrowLeftRight")}${clientHead("Confirm code", v.client)}
                    <p class="code-shown">${v.userCode}</p>
                    <a class="btn btn-primary" href="${v.authorize}">Continue</a>`
                : html`${headingHtml("h1", "Enter the code from your terminal", null, { cls: "lead" })}${problemOf(v.problem)}
                    <form method="get" action="${DEVICE_PATH}">
                      <label class="visually-hidden" for="code">Code</label
                      ><input
                        class="input code-input"
                        id="code"
                        name="user_code"
                        autocomplete="one-time-code"
                        autocapitalize="characters"
                        spellcheck="false"
                        placeholder="BCDF-GHJK"
                        maxlength="9"
                        required
                        autofocus
                      /><button class="btn btn-primary" type="submit">Continue</button>
                    </form>`
            }${FOOT_LOGO}
          </main>
        </body>
      </html>`,
  )
