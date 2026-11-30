import { previewPath } from "./env.js"
import { showSheet } from "./sheets.js"
import { json, request, withReturn } from "./transport.js"

/** @typedef {import("./transport.js").SdkError} SdkError */

// Connection tools: the ones this app's openbelt.json "tools" binds, called on this host (so OpenBelt
// knows which app's page it is) as whoever is viewing. OpenBelt decides and holds every token.
export const tools = {
  /**
   * Call "<connection>.<tool>" with input: resolves to { text, content, structuredContent, ms, runsAs, trace }.
   * options.fields: only those parts of the answer, by dot path (["name", "types.type.name"]).
   * @param {string} name
   * @param {Record<string, unknown>} [input]
   * @param {{ fields?: string[]; prompt?: boolean }} [options]
   */
  async call(name, input = {}, options = {}) {
    const label = "tools.call(" + JSON.stringify(name) + ")"

    /**
     * @param {string} message
     * @param {Record<string, unknown>} fields
     * @returns {SdkError}
     */
    const failed = (message, fields) =>
      Object.assign(new Error(message), { tool: name, url: null, openbeltReported: true }, fields)

    /** @type {Response} */
    let response

    try {
      response = await fetch(
        previewPath + "/_tools/call",
        json(
          "POST",
          options.fields ? { tool: name, input, fields: options.fields } : { tool: name, input },
        ),
      )
    } catch (cause) {
      const errCause = /** @type {{ message?: string } | null | undefined} */ (cause)

      const error = failed(
        "couldn't reach OpenBelt: " + (errCause?.message ?? String(cause)) + " (trace none)",
        {
          status: 0,
          code: "unreachable",
          fix: "Check the network and try again",
          trace: null,
        },
      )

      globalThis.__openbelt?.report(label + " failed: " + error.message, null)
      throw error
    }

    const trace = response.headers.get("x-openbelt-trace")
    const body = await response.json().catch(() => null)

    if (!response.ok || body === null) {
      const error = failed(
        ((body && body.error) || response.status + " " + response.statusText) +
          " (trace " +
          trace +
          ")",
        {
          status: response.status,
          code: (body && body.code) || null,
          fix: (body && body.fix) || null,
          url: withReturn(body && body.url),
          setting: (body && body.setting) || null,
          trace,
        },
      )

      if (
        (error.code === "needs_token" || error.code === "needs_consent") &&
        options.prompt !== false
      )
        showSheet(error).catch(() => {})

      // A refusal is an answer, already in app_logs with its trace; a failure is reported too.
      if (response.status >= 500)
        globalThis.__openbelt?.report(label + " failed: " + error.message, trace)

      throw error
    }

    if (body.isError) {
      throw failed(
        name + " failed: " + (body.text || "the tool reported an error") + " (trace " + trace + ")",
        {
          status: 200,
          code: "tool_error",
          fix: "Check the input against the tool's input schema (tools.list() has it)",
          trace,
          result: body,
        },
      )
    }

    return body
  },
  /** The tools this app binds, each as the viewer may use it: usable, or why not (code, message, fix, url). */
  async list() {
    const body = await request(previewPath, "/_tools")
    const out = []

    for (const t of /** @type {Array<{ url?: string } & Record<string, unknown>>} */ (body.tools)) {
      out.push(t.url ? { ...t, url: withReturn(t.url) } : t)
    }

    return out
  },
}
