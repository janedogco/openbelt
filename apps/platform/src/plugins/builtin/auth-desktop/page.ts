import baseCss from "../../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../../brand/css/tokens.css" with { type: "text" }
import desktopSignInScriptSource from "@openbelt/client/pages-desktop-signin.browser.js" with { type: "text" }
import { AVATAR_CSS } from "../../../lib/colors.ts"
import { headingHtml, icon, sub } from "../../../web/home/index.ts"
import { FOOT_LOGO } from "../../../web/pages/shared.ts"
import { ALONE, OUTCOME } from "../../../web/pages/styles.ts"
import { FAVICON_URL } from "../../../web/ui/favicon.ts"
import { FONTS_CSS } from "../../../web/ui/fonts.ts"
import { html, rawHtml, renderHtml } from "../../../web/ui/html.ts"
import { THEME_SCRIPT } from "../../../web/ui/theme.ts"

/** System-browser sign-in completion page: verifies OpenBelt Desktop on loopback and hands off a one-time connect ticket. */
export const desktopSignInPage = (o: {
  readonly workspace: string
  readonly device: string
  readonly form: string
  readonly port: number
  readonly next: string
}) =>
  renderHtml(html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <script>
          ${rawHtml(THEME_SCRIPT)}
        </script>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="same-origin" />
        <title>OpenBelt Desktop · ${o.workspace}</title>
        <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
        <style>
          ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(OUTCOME)}
        </style>
      </head>
      <body>
        <main
          class="alone outcome"
          id="desktop-signin"
          data-device="${o.device}"
          data-form="${o.form}"
          data-port="${String(o.port)}"
          data-next="${o.next}"
        >
          <div class="mark" id="ds-mark">${icon("check", "")}</div>
          ${headingHtml(
            "h1",
            "Finishing sign-in…",
            sub("Handing your session to OpenBelt Desktop."),
            {
              cls: "lead",
            },
          )}
          <div class="actions">
            <button class="btn btn-primary" type="button" id="ds-retry" hidden>Try again</button>
            <a class="btn btn-secondary" href="${o.next}">Continue in browser</a>
          </div>
          ${FOOT_LOGO}
        </main>
        <script>
          ${rawHtml(desktopSignInScriptSource)}
        </script>
      </body>
    </html>`)
