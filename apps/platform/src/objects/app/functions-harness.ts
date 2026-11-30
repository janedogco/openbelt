import { READS_WATCHED } from "@openbelt/model/contracts"
import { HTTP_ROUTE_LIMITS } from "./http-routes.ts"
import { FUNCTION_LIMITS } from "./functions-protocol.ts"

export const HARNESS = `import { AsyncLocalStorage } from "node:async_hooks"

const load = async (name) => (await import("./fn/" + name + ".js")).default

const show = (v) => {
  if (typeof v === "string") return v
  try { return JSON.stringify(v) } catch { return String(v) }
}

const runs = new AsyncLocalStorage()
const keep = (level) => (...a) => {
  const run = runs.getStore()
  if (run !== undefined && run.logs.length < ${FUNCTION_LIMITS.logLines}) run.logs.push({ level, text: a.map(show).join(" ").slice(0, ${FUNCTION_LIMITS.logChars}) })
}

const NO_BODY = new Set([101, 204, 205, 304])
// fetch and Date are the run's own: defined over the sandbox's.
const set = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
set("fetch", (input, init) => {
  const run = runs.getStore()
  if (run === undefined) return Promise.reject(new TypeError("fetch works only while a function runs, not at a module's top level"))
  return run.track((async () => {
    const request = new Request(input, init)
    const body = request.body === null ? null : new Uint8Array(await request.arrayBuffer()).toBase64()
    const got = await run.call({ op: "fetch", url: request.url, method: request.method, headers: [...request.headers], body })
    return new Response(NO_BODY.has(got.status) || request.method === "HEAD" ? null : Uint8Array.fromBase64(got.body), { status: got.status, statusText: got.statusText, headers: got.headers })
  })())
})

const RealDate = Date
const sawClock = () => {
  const run = runs.getStore()
  if (run !== undefined) run.clock = true
}
function ClockDate(...a) {
  if (new.target === undefined) {
    sawClock()
    return RealDate()
  }
  if (a.length === 0) sawClock()
  return Reflect.construct(RealDate, a, new.target)
}
Object.setPrototypeOf(ClockDate, RealDate)
ClockDate.prototype = RealDate.prototype
ClockDate.now = () => {
  sawClock()
  return RealDate.now()
}
set("Date", ClockDate)

const declare = (grants, what, name) =>
  what === "secret"
    ? "ctx.secrets." + name + " isn't one of " + grants.app + "'s secrets: list it in openbelt.json 'secrets': {'" + name + "': 'what it's for'}, deploy, and give the person the link set_secret returns, where they set its value"
    : "ctx.connections." + name + ": " + grants.app + "'s openbelt.json 'uses' doesn't list '" + name + "': add 'uses': {'" + name + "': 'why the app needs it'} and deploy (the connections tool lists the workspace's)"

const secretsOf = (grants, call) => new Proxy({}, {
  get(_, name) {
    if (name === "hmac") return (secret, text) => {
      if (!Object.hasOwn(grants.secrets, secret)) throw new Error(declare(grants, "secret", secret))
      return call({ op: "hmac", secret, text: typeof text === "string" ? text : JSON.stringify(text) })
    }
    if (typeof name !== "string" || name === "then" || name === "toJSON") return undefined
    if (!Object.hasOwn(grants.secrets, name)) throw new Error(declare(grants, "secret", name))
    const held = grants.secrets[name]
    if (held.problem !== undefined) throw new Error(held.problem)
    return "{{secret:" + name + ":" + grants.nonce + "}}"
  },
  has: (_, name) => Object.hasOwn(grants.secrets, name),
  ownKeys: () => Object.keys(grants.secrets),
  getOwnPropertyDescriptor: (_, name) => Object.hasOwn(grants.secrets, name) ? { enumerable: true, configurable: true } : undefined,
})

const answerOf = (got) => {
  if (got.structured !== null && got.structured !== undefined) return got.structured
  try { return JSON.parse(got.text) } catch { return got.text }
}

const connectionsOf = (grants, call) => new Proxy({}, {
  get(_, connection) {
    if (typeof connection !== "string" || connection === "then" || connection === "toJSON") return undefined
    if (!grants.uses.includes(connection)) throw new Error(declare(grants, "connection", connection))
    const callTool = async (tool, input, options = {}) => answerOf(await call({ op: "tool", connection, tool, input: input ?? {}, as: options.as }))
    return new Proxy({}, {
      get(_, tool) {
        if (tool === "call") return callTool
        if (typeof tool !== "string" || tool === "then" || tool === "toJSON") return undefined
        return (input, options) => callTool(tool, input, options)
      },
    })
  },
})
console.log = keep("info")
console.info = keep("info")
console.debug = keep("info")
console.warn = keep("warn")
console.error = keep("error")

// The input as the function sees it, recording what it reads (contracts.ts InputReads): each object's keys (ones it asked for that
// aren't there too, but not an object's own methods), whether it listed them, and what it read of an array's first items, all
// together. An object comes back as a proxy that records; an array as it is, its first items swapped for theirs, so walking it
// costs nothing. Past READS_WATCHED.objects objects, an object with more keys than READS_WATCHED.keys (a map, to an observed
// type) or a frozen one (a proxy's invariant: it must come back as it is) counts as all read.
const ITEMS = ${READS_WATCHED.items}
const NOT_FIELDS = new Set(["then", "toJSON"])
const reading = (input) => {
  const fresh = () => ({ keys: Object.create(null) })
  const root = fresh()
  const nodes = new WeakMap()
  const proxies = new WeakMap()
  const made = new WeakSet()
  const sampled = new WeakSet()
  let absent = 0
  let objects = 0
  const read = (t, key) => {
    const node = nodes.get(t)
    if (typeof key !== "string" || node.listed || Object.hasOwn(node.keys, key)) return
    if (!Object.hasOwn(t, key) && (key in t || NOT_FIELDS.has(key) || absent++ >= ${READS_WATCHED.absent})) return
    node.keys[key] = fresh()
  }
  const handler = {
    get(t, key, receiver) {
      const got = Reflect.get(t, key, receiver)
      if (got === null || typeof got !== "object") {
        read(t, key)
        return got
      }
      if (typeof key !== "string" || !Object.hasOwn(t, key)) return got
      const into = (nodes.get(t).keys[key] ??= fresh())
      const own = Reflect.getOwnPropertyDescriptor(t, key)
      if (!own.configurable && !own.writable && !Array.isArray(got)) {
        into.listed = true
        return got
      }
      return watch(got, into)
    },
    has(t, key) {
      read(t, key)
      return Reflect.has(t, key)
    },
    getOwnPropertyDescriptor(t, key) {
      read(t, key)
      return Reflect.getOwnPropertyDescriptor(t, key)
    },
    ownKeys(t) {
      nodes.get(t).listed = true
      return Reflect.ownKeys(t)
    },
    set: (t, key, v) => Reflect.set(t, key, v),
  }
  const watch = (value, node) => {
    if (value === null || typeof value !== "object" || made.has(value)) return value
    const known = proxies.get(value)
    if (known !== undefined) return known
    if (Array.isArray(value)) {
      if (sampled.has(value)) return value
      sampled.add(value)
      const items = (node.items ??= fresh())
      for (let i = 0; i < Math.min(value.length, ITEMS); i++)
        if (!Reflect.set(value, i, watch(value[i], items))) node.listed = true
      return value
    }
    if (objects >= ${READS_WATCHED.objects} || Object.keys(value).length > ${READS_WATCHED.keys}) {
      node.listed = true
      return value
    }
    objects += 1
    nodes.set(value, node)
    const proxy = new Proxy(value, handler)
    proxies.set(value, proxy)
    made.add(proxy)
    return proxy
  }
  return { input: watch(input, root), read: input !== null && typeof input === "object" ? root : undefined }
}

const _stringify = JSON.stringify
const _parse = JSON.parse
const _assign = Object.assign
const _Error = Error

class NonRetryableError extends _Error {
  constructor(message) {
    super(message)
    this.name = "NonRetryableError"
    this.code = "non_retryable"
  }
}
set("NonRetryableError", NonRetryableError)

export default class Runner {
  async check(name) {
    const main = await load(name)
    if (main === undefined) return "it has no default export"
    return typeof main === "function" ? null : "its default export is a " + typeof main + ", not a function"
  }

  async run(name, host, input, context, grants, watch) {
    const main = await load(name)
    const started = new Set()
    const track = (promise) => {
      started.add(promise)
      const done = () => started.delete(promise)
      promise.then(done, done)
      return promise
    }
    const call = (op) => track((async () => {
      const reply = await host(_parse(_stringify(op)))
      if (!reply.ok) throw _assign(new _Error(reply.error), { status: reply.status, code: reply.code }, reply.seq === undefined ? {} : { seq: reply.seq }, reply.url === undefined ? {} : { url: reply.url }, reply.tool === undefined ? {} : { tool: reply.tool })
      return reply.value
    })())
    const run = { logs: [], call, clock: false, track, started }
    const watched = watch === true ? reading(input) : { input, read: undefined }
    return runs.run(run, () => this.#run(main, call, watched, context, grants, run))
  }

  #makeCtx(call, context, grants) {
    const collection = (name) => ({
      list: (options = {}) => call({ op: "list", collection: name, limit: options.limit, cursor: options.cursor, where: options.where, orderBy: options.orderBy, search: options.search }),
      get: (id) => call({ op: "get", collection: name, id }),
      add: (data) => call({ op: "add", collection: name, data }),
      set: (id, data, options = {}) => call({ op: "set", collection: name, id, data, ifSeq: options.ifSeq }),
      update: (id, patch, options = {}) => call({ op: "update", collection: name, id, data: patch, ifSeq: options.ifSeq }),
      delete: (id, options = {}) => call({ op: "delete", collection: name, id, ifSeq: options.ifSeq }),
    })

    const db = { collection, collections: () => call({ op: "collections" }) }

    const later = (fn, laterInput = null, options = {}) =>
      call({
        op: "later",
        fn,
        input: laterInput,
        at: options.at instanceof Date ? options.at.toISOString() : options.at,
        in: options.in,
        key: options.key,
        retries: options.retries,
        backoff: options.backoff,
      })
    later.cancel = (key) => call({ op: "laterCancel", key: String(key) })
    later.list = (options = {}) =>
      call({ op: "laterList", prefix: options.prefix, fn: options.fn, limit: options.limit })
    later.NonRetryableError = NonRetryableError

    const cache = {
      get: async (key, options, loader) => {
        if (typeof key !== "string" || key === "")
          throw new _Error("ctx.cache.get: key must be a non-empty string")
        if (typeof options === "function")
          throw new _Error("ctx.cache.get(key, { freshFor, staleFor?, scope? }, loader): options object is required")
        if (typeof loader !== "function")
          throw new _Error("ctx.cache.get(key, options, loader): loader must be a function")
        const opts = options ?? {}
        const checked = await call({
          op: "cacheCheck",
          key,
          freshFor: opts.freshFor,
          staleFor: opts.staleFor,
          scope: opts.scope,
        })
        if (checked.status !== "load") return checked.value
        try {
          const loaded = await loader()
          const value = loaded === undefined ? null : loaded
          await call({
            op: "cachePut",
            claimId: checked.claimId,
            value,
            freshFor: opts.freshFor,
            staleFor: opts.staleFor,
          })
          return value
        } catch (err) {
          await call({
            op: "cacheAbort",
            claimId: checked.claimId,
            error: err instanceof _Error ? err.message : show(err),
          }).catch(() => {})
          throw err
        }
      },
      invalidate: (keyOrPrefix, options = {}) =>
        call({
          op: "cacheInvalidate",
          key: String(keyOrPrefix),
          prefix: options.prefix,
          scope: options.scope,
        }),
    }

    const callFn = (fn, fnInput = null) => call({ op: "call", fn, input: fnInput })

    const notify = (to, notice = {}) =>
      call({ op: "notify", to: (Array.isArray(to) ? to : [to]).map(String), title: String(notice.title ?? ""), body: String(notice.body ?? ""), path: String(notice.path ?? "/") })

    const email = {
      send: (message = {}) => {
        if (message === null || typeof message !== "object")
          return Promise.reject(new _Error("ctx.email.send expects an object: { to, subject, text, html?, replyTo?, inReplyTo?, references?, idempotencyKey? }"))
        const to = message.to === undefined || message.to === null ? [] : (Array.isArray(message.to) ? message.to : [message.to]).map(String)
        const references = message.references === undefined ? undefined : (Array.isArray(message.references) ? message.references : [message.references]).map(String)
        return call({
          op: "email",
          to,
          subject: message.subject === undefined || message.subject === null ? "" : String(message.subject),
          ...(message.text !== undefined ? { text: String(message.text) } : {}),
          ...(message.html !== undefined ? { html: String(message.html) } : {}),
          ...(message.replyTo !== undefined ? { replyTo: String(message.replyTo) } : {}),
          ...(message.inReplyTo !== undefined ? { inReplyTo: String(message.inReplyTo) } : {}),
          ...(references !== undefined ? { references } : {}),
          ...(message.idempotencyKey !== undefined ? { idempotencyKey: String(message.idempotencyKey) } : {}),
        })
      },
    }

    const files = {
      read: async (id) => {
        const file = await call({ op: "fileRead", id: String(id?.id ?? id) })
        return { ...file, bytes: Uint8Array.fromBase64(file.bytes) }
      },
      url: (id, options = {}) => call({ op: "fileUrl", id: String(id?.id ?? id), expiresIn: options.expiresIn }),
      fromUrl: (url, options = {}) => call({ op: "fileFromUrl", url: String(url), name: options.name, type: options.type }),
    }

    const webhooks = {
      url: (fn, options = {}) => call({ op: "webhookUrl", fn: String(fn), key: options.key, expiresIn: options.expiresIn }),
    }

    const ai = {
      run: (req = {}) => call({ op: "ai", request: req }),
      status: () => call({ op: "aiStatus" }),
    }

    return { db, later, cache, NonRetryableError, call: callFn, notify, email, files, webhooks, ai, secrets: secretsOf(grants, call), connections: connectionsOf(grants, call), ...context }
  }

  async #run(main, call, watched, context, grants, run) {
    const logs = run.logs
    const drain = async () => {
      while (run.started.size > 0) await Promise.allSettled([...run.started])
    }

    try {
      const result = await main(watched.input, this.#makeCtx(call, context, grants))
      await drain()
      return { ok: true, json: result === undefined ? "null" : _stringify(result), logs, clock: run.clock, read: watched.read }
    } catch (error) {
      await drain()
      return {
        ok: false,
        error: error instanceof Error ? error.message : show(error),
        code:
          error && typeof error === "object" && typeof error.code === "string"
            ? error.code
            : error instanceof NonRetryableError ||
                (error && typeof error === "object" && error.name === "NonRetryableError")
              ? "non_retryable"
              : undefined,
        url: error && typeof error === "object" && typeof error.url === "string" ? error.url : undefined,
        tool: error && typeof error === "object" && typeof error.tool === "string" ? error.tool : undefined,
        logs,
        clock: run.clock,
      }
    }
  }

  async runHttp(name, host, reqInit, context, grants) {
    const main = await load(name)
    const started = new Set()
    const track = (promise) => {
      started.add(promise)
      const done = () => started.delete(promise)
      promise.then(done, done)
      return promise
    }
    const call = (op) => track((async () => {
      const reply = await host(_parse(_stringify(op)))
      if (!reply.ok) throw _assign(new _Error(reply.error), { status: reply.status, code: reply.code }, reply.seq === undefined ? {} : { seq: reply.seq }, reply.url === undefined ? {} : { url: reply.url }, reply.tool === undefined ? {} : { tool: reply.tool })
      return reply.value
    })())
    const run = { logs: [], call, clock: false, track, started }
    return runs.run(run, () => this.#runHttp(main, call, reqInit, context, grants, run))
  }

  async #runHttp(main, call, reqInit, context, grants, run) {
    const logs = run.logs
    const drain = async () => {
      while (run.started.size > 0) await Promise.allSettled([...run.started])
    }

    try {
      const hasBody = reqInit.method !== "GET" && reqInit.method !== "HEAD" && reqInit.bodyBase64 !== null
      const reqBody = hasBody ? Uint8Array.fromBase64(reqInit.bodyBase64) : null
      const req = new Request(reqInit.url, {
        method: reqInit.method,
        headers: reqInit.headers,
        body: reqBody,
      })
      const resp = await main(req, this.#makeCtx(call, context, grants))
      await drain()
      if (!(resp instanceof Response)) {
        return {
          ok: false,
          error: "HTTP route must return a Response (e.g. new Response(body, { headers }) or Response.json(data))",
          logs,
          clock: run.clock,
        }
      }
      const headers = [...resp.headers]
      let encoding = "empty"
      let body = ""
      if (!NO_BODY.has(resp.status) && resp.__hasBody()) {
        const text = resp.__peekText()
        if (text !== null) {
          if (text.length > ${HTTP_ROUTE_LIMITS.responseBodyBytes}) {
            encoding = "too_large"
            body = String(text.length)
          } else if (text.length > 0) {
            encoding = "utf8"
            body = await resp.text()
          }
        } else {
          const bytes = await resp.bytes()
          if (bytes.byteLength > ${HTTP_ROUTE_LIMITS.responseBodyBytes}) {
            encoding = "too_large"
            body = String(bytes.byteLength)
          } else if (bytes.byteLength > 0) {
            encoding = "base64"
            body = bytes.toBase64()
          }
        }
      }
      return { ok: true, status: resp.status, headers, encoding, body, logs, clock: run.clock }
    } catch (error) {
      await drain()
      return {
        ok: false,
        error: error instanceof Error ? error.message : show(error),
        code: error && typeof error === "object" && typeof error.code === "string" ? error.code : undefined,
        url: error && typeof error === "object" && typeof error.url === "string" ? error.url : undefined,
        tool: error && typeof error === "object" && typeof error.tool === "string" ? error.tool : undefined,
        logs,
        clock: run.clock,
      }
    }
  }
}
`

const fnv = (text: string) => {
  let hash = 0x811c9dc5

  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)

  return (hash >>> 0).toString(36)
}

export const HARNESS_ID = fnv(HARNESS)
