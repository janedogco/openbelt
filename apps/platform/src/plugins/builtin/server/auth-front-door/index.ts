// Built-in front-door authentication plugin (priority 100):
// - local mode: loopback requests without x-forwarded-for sign in as localViewer()
// - tailscale / email modes: proved front-door requests with Tailscale-User-Login sign in as that viewer
// External plugins default to priority 10 and can authenticate via Cloudflare Access, Authelia,
// Authentik, Teleport, or other reverse-proxy headers/JWTs ahead of this built-in fallback.
import { isLoopbackAddress, localViewer } from "@openbelt/runtime/admission"
import * as Effect from "effect/Effect"
import { define } from "../../../kernel/host.ts"

/**
 * A name the front door sent as an RFC 2047 encoded word (=?utf-8?b?...?= or =?utf-8?q?...?=, as
 * tailscale serve and frontdoor.ts send one that isn't ASCII) decoded; any other value as it is.
 */
const encodedWord = (value: string) => {
  const word = /^=\?utf-8\?([bq])\?([^?]*)\?=$/i.exec(value.trim())

  if (word === null) return value

  const [, kind = "", text = ""] = word

  try {
    const bytes =
      kind.toLowerCase() === "b"
        ? Uint8Array.fromBase64(text)
        : Uint8Array.from(text.replaceAll("_", " ").match(/=[0-9a-f]{2}|[^]/gi) ?? [], (c) =>
            c.length === 3 ? Number.parseInt(c.slice(1), 16) : c.charCodeAt(0),
          )

    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    return value
  }
}

export const authFrontDoorPlugin = define({
  id: "auth-front-door",
  effect: (host) =>
    Effect.asVoid(
      host.auth.registerFrontDoor({
        id: "builtin-front-door",
        priority: 100,
        authenticate: (req) =>
          Effect.sync(() => {
            if (req.signIn === "local") {
              return isLoopbackAddress(req.remoteAddress) &&
                req.headers["x-forwarded-for"] === undefined
                ? localViewer()
                : null
            }

            if (!req.frontDoorProved) return null

            const login = (req.headers["tailscale-user-login"] ?? "").trim().toLowerCase()

            if (login === "") return null

            const shown = encodedWord(req.headers["tailscale-user-name"] ?? "")
              .trim()
              .slice(0, 100)

            return { email: login, name: shown === "" ? (login.split("@")[0] ?? login) : shown }
          }),
      }),
    ),
})
