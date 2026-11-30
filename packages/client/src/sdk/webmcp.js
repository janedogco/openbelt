import { ownApi } from "./db.js"
import { brokered, previewPath, workspaceOrigin } from "./env.js"
import { request } from "./transport.js"

// WebMCP: the app's functions as tools an agent in the person's browser calls, as whoever is viewing (docs/functions.md). Agents read
// the top page's tools, so in the workspace's app frame the frame's page registers them and passes each call here (frame.ts).
// Chrome drops a thrown error's message, so a refusal comes back as the result the agent reads.
/**
 * @param {string} name
 * @param {unknown} input
 */
const runTool = (name, input) =>
  ownApi.fn(name, input ?? null).catch((e) => ({ error: e.message, code: e.code, fix: e.fix }))

const webmcpTools = () => request(previewPath, "/_webmcp").catch(() => [])

export const initWebMcp = () => {
  if (brokered) {
    addEventListener("message", (e) => {
      if (
        e.source !== parent ||
        e.origin !== workspaceOrigin ||
        !e.data ||
        e.data.openbelt !== "webmcp"
      )
        return

      /** @param {Record<string, unknown>} body */
      const reply = (body) => parent.postMessage({ openbelt: "webmcp", ...body }, workspaceOrigin)

      if (e.data.op === "list")
        webmcpTools()
          .then((toolList) => reply({ op: "tools", tools: toolList }))
          .catch(() => {})

      if (e.data.op === "call")
        runTool(String(e.data.name), e.data.input)
          .then((value) => reply({ op: "result", id: e.data.id, value }))
          .catch(() => {})
    })
    parent.postMessage({ openbelt: "webmcp", op: "hello" }, workspaceOrigin)
  } else {
    // Under the public host's bar (a frame of the same origin) the top page is reachable: the tools go there, and leave with this page.
    const top = (() => {
      try {
        return window.top?.document ?? document
      } catch {
        return document
      }
    })()

    const modelContext = top.modelContext ?? (top === document ? navigator.modelContext : undefined)

    if (typeof modelContext?.registerTool === "function") {
      const leaving = new AbortController()

      addEventListener("pagehide", () => leaving.abort())
      webmcpTools()
        .then(
          (
            /** @type {Array<{ name: string; readOnly?: boolean } & Record<string, unknown>>} */ list,
          ) => {
            for (const t of list) {
              const { readOnly, ...tool } = t

              // Current Chrome returns a promise; a refused tool mustn't stop the others.
              try {
                Promise.resolve(
                  modelContext.registerTool?.(
                    {
                      ...tool,
                      ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
                      execute: (/** @type {unknown} */ input) => runTool(t.name, input),
                    },
                    { signal: leaving.signal },
                  ),
                ).catch(() => {})
              } catch {}
            }

            return undefined
          },
        )
        .catch(() => {})
    }
  }
}
