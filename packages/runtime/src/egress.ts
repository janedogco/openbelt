// check_app's Chrome reaches the network only through this proxy (browser.ts). It runs pages agents wrote, on the platform's own
// machine: without it a page, or a check's eval step, reads the cloud's metadata service, the engine and anything else on the
// private network by navigating there (a top-level navigation isn't subject to CORS or Chrome's local-network checks).
// OpenBelt's own names go to its own ports only. Any other name is looked up here, refused when one of its addresses is private,
// loopback or link-local, and connected to at the address that was checked, so a name that answers differently the second time
// gets nowhere. Headers that say who is viewing are dropped: a page can't claim to be someone by sending them.
import { lookup } from "node:dns/promises"
import {
  createServer,
  type IncomingMessage,
  request as forward,
  type ServerResponse,
} from "node:http"
import { connect, isIP } from "node:net"
import type { Duplex } from "node:stream"
import { say } from "./observe.ts"

const V4_OCTET = /^(?:0|[1-9]\d{0,2})$/

const parseV4 = (ip: string): readonly [number, number, number, number] | null => {
  const raw = ip.split(".")

  if (raw.length !== 4) return null

  const parts: Array<number> = []

  for (const part of raw) {
    if (!V4_OCTET.test(part)) return null

    const n = Number(part)

    if (n > 255) return null

    parts.push(n)
  }

  const [a = 0, b = 0, c = 0, d = 0] = parts

  return [a, b, c, d]
}

const privateV4Parts = (a: number, b: number, c: number) =>
  a === 0 ||
  a === 10 ||
  a === 127 ||
  a >= 224 ||
  (a === 100 && b >= 64 && b <= 127) ||
  (a === 169 && b === 254) ||
  (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && b === 168) ||
  (a === 192 && b === 0 && (c === 0 || c === 2)) ||
  (a === 192 && b === 88 && c === 99) ||
  (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
  (a === 203 && b === 0 && c === 113)

const privateV4 = (ip: string) => {
  const parts = parseV4(ip)

  return parts === null ? true : privateV4Parts(parts[0], parts[1], parts[2])
}

const parseV6Side = (side: string): Array<number> | null => {
  if (side === "") return []

  const raw = side.split(":")
  const out: Array<number> = []

  for (let i = 0; i < raw.length; i++) {
    const part = raw[i] ?? ""

    if (part.includes(".")) {
      if (i !== raw.length - 1) return null

      const v4 = parseV4(part)

      if (v4 === null) return null

      out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
    } else {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null

      out.push(Number.parseInt(part, 16))
    }
  }

  return out
}

const parseV6 = (ip: string): ReadonlyArray<number> | null => {
  const bare = ip.toLowerCase().split("%")[0] ?? ""
  const split = bare.split("::")

  if (split.length > 2) return null

  const head = parseV6Side(split[0] ?? "")
  const tail = split.length === 2 ? parseV6Side(split[1] ?? "") : []

  if (head === null || tail === null) return null

  if (split.length === 1) return head.length === 8 ? head : null

  const missing = 8 - head.length - tail.length

  if (missing < 1) return null

  return [...head, ...Array.from<number>({ length: missing }).fill(0), ...tail]
}

const privateV6 = (ip: string) => {
  const h = parseV6(ip)

  if (h === null) return true

  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = h
  const zeroLead5 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0

  // Unspecified (::), loopback (::1), and deprecated IPv4-compatible (::/96)
  if (zeroLead5 && h5 === 0) return true

  // IPv4-mapped (::ffff:0:0/96)
  if (zeroLead5 && h5 === 0xffff) return privateV4Parts(h6 >> 8, h6 & 0xff, h7 >> 8)

  // IPv4-translated / SIIT (::ffff:0:0:0/96)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) return true

  // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48)
  if (
    h0 === 0x0064 &&
    h1 === 0xff9b &&
    (h2 === 0x0001 || (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0))
  )
    return true

  // Discard-only (100::/64)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true

  // Teredo (2001::/32), benchmarking (2001:2::/48), ORCHID (2001:10::/28), documentation (2001:db8::/32)
  if (
    h0 === 0x2001 &&
    (h1 === 0x0000 || (h1 === 0x0002 && h2 === 0x0000) || (h1 & 0xfff0) === 0x0010 || h1 === 0x0db8)
  )
    return true

  // 6to4 (2002::/16): carries an embedded IPv4 address in h1..h2
  if (h0 === 0x2002) return privateV4Parts(h1 >> 8, h1 & 0xff, h2 >> 8)

  // Documentation (3fff::/20, RFC 9637)
  if (h0 === 0x3fff && h1 <= 0x0fff) return true

  // Unique local (fc00::/7), link-local (fe80::/10), deprecated fec0::/10, multicast (ff00::/8)
  return (
    (h0 & 0xfe00) === 0xfc00 ||
    (h0 & 0xffc0) === 0xfe80 ||
    (h0 & 0xffc0) === 0xfec0 ||
    (h0 & 0xff00) === 0xff00
  )
}

/** This machine's, a private network's, link-local (the cloud's metadata service), multicast or reserved. */
export const privateAddress = (address: string) =>
  address.includes(":") ? privateV6(address) : privateV4(address)

/**
 * What a front door says about who is viewing, or where a request came from: session.ts's saysWho, but for OpenBelt's own
 * x-openbelt- headers other than the front door's, which the gateway drops itself (check_app adds one, x-openbelt-readonly, which
 * only narrows what a call may do). This proxy reaches OpenBelt from loopback, which the gateway believes: none may get through.
 */
const FRONT_DOOR =
  /^(tailscale-|cf-|x-forwarded-|forwarded$|x-real-ip$|true-client-ip$|x-openbelt-front-door$)/

const HOST = (process.env["OPENBELT_HOST"] ?? "localhost").toLowerCase()

const BASE_HOST = (process.env["OPENBELT_BASE_HOST"] || HOST).toLowerCase()

/** Where public apps answer anyone (OPENBELT_PUBLIC_HOST), check_app's public: true among them; "" when there is none. */
const PUBLIC_HOST = (process.env["OPENBELT_PUBLIC_HOST"] ?? "").toLowerCase()

const publicName = (name: string) => PUBLIC_HOST !== "" && name.endsWith(`.${PUBLIC_HOST}`)

/** bun run dev's local *.localhost front door port (never set in hosted prod). */
const DOOR_PORT = process.env["OPENBELT_DOOR_PORT"] ?? ""

/** Where OpenBelt answers on this machine: its own port, and bun run dev's door and https ports. */
const OWN_PORTS = new Set(
  ["OPENBELT_PORT", "OPENBELT_DOOR_PORT", "OPENBELT_HTTPS_PORT"].flatMap((name) => {
    const port = process.env[name] ?? ""

    return port === "" ? [] : [port]
  }),
)

const loopbackName = (name: string) => name === "localhost" || name.endsWith(".localhost")

const ownName = (name: string) => {
  if (loopbackName(name) || name === HOST || name === BASE_HOST) return true

  if (!name.endsWith(`.${HOST}`)) return false

  const label = name.slice(0, -(HOST.length + 1))

  return label !== "" && !label.includes(".")
}

type Where = { readonly address: string; readonly port: number } | { readonly refused: string }

/**
 * Behind a front door that signs people in (deploy/signin), check_app's browser can't sign in: OpenBelt's own names over https go
 * to that proxy's listener for it instead (OPENBELT_CHECK_DOOR, host:port), which signs nobody in and only this network reaches.
 */
const CHECK_DOOR = /^(.+):(\d+)$/.exec(process.env["OPENBELT_CHECK_DOOR"] ?? "")

const addressesOf = (name: string) =>
  Promise.race([
    lookup(name, { all: true }).then(
      (found) => found.map((a) => a.address),
      () => [],
    ),
    Bun.sleep(5000).then(() => []),
  ])

const where = async (hostname: string, port: string): Promise<Where> => {
  const name = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")

  // A localhost name is this machine, where only OpenBelt's own ports are OpenBelt:
  // when HOST is localhost, or on bun run dev's local front door (OPENBELT_DOOR_PORT, never set in prod).
  const devDoor = DOOR_PORT !== "" && port === DOOR_PORT

  if (loopbackName(name))
    return (HOST === "localhost" && OWN_PORTS.has(port)) || devDoor
      ? { address: "127.0.0.1", port: Number(port) }
      : { refused: `${name}:${port} isn't one of OpenBelt's ports` }

  // The public host on one of OpenBelt's own ports is this machine (bun run dev, verify); on 443 it is wherever its DNS says.
  if (publicName(name) && ((HOST === "localhost" && OWN_PORTS.has(port)) || devDoor))
    return { address: "127.0.0.1", port: Number(port) }

  if (CHECK_DOOR !== null && ownName(name))
    return port === "443"
      ? { address: (CHECK_DOOR[1] ?? "").replace(/^\[|\]$/g, ""), port: Number(CHECK_DOOR[2]) }
      : { refused: `${name}:${port} isn't allowed when OPENBELT_CHECK_DOOR is configured` }

  const httpsPort = process.env["OPENBELT_HTTPS_PORT"] ?? ""

  if (
    ownName(name) &&
    port !== "80" &&
    port !== "443" &&
    (HOST === "localhost" ? !OWN_PORTS.has(port) : httpsPort === "" || port !== httpsPort)
  )
    return { refused: `${name}:${port} isn't one of OpenBelt's ports` }

  const addresses = isIP(name) === 0 ? await addressesOf(name) : [name]

  if (addresses.length === 0) return { refused: `${name} doesn't resolve` }

  // OpenBelt's own names may point at a private address (a load balancer's, this machine's): they reach only its ports, above.
  const inside = ownName(name) ? undefined : addresses.find(privateAddress)

  if (inside !== undefined)
    return { refused: `${name} is ${inside}, this machine's or a private network's address` }

  return { address: addresses[0] ?? "", port: Number(port) }
}

const refusal = (what: string, why: string) => {
  say("warn", `check_app's browser: ${what} refused: ${why}`, { from: "check_app" })

  return `OpenBelt's check browser reaches OpenBelt's own names and public addresses only: ${why}\n`
}

/** A plain http request, sent on to the checked address with the headers that say who is viewing dropped. */
const answer = async (req: IncomingMessage, res: ServerResponse) => {
  const url = URL.canParse(req.url ?? "") ? new URL(req.url ?? "") : undefined

  if (url === undefined || url.protocol !== "http:") {
    res.writeHead(400).end("not a proxy request\n")

    return
  }

  const port = url.port === "" ? "80" : url.port
  const to = await where(url.hostname, port)

  if ("refused" in to) {
    res
      .writeHead(403, { "content-type": "text/plain" })
      .end(refusal(`${req.method} ${url.origin}`, to.refused))

    return
  }

  const headers = Object.fromEntries(
    Object.entries(req.headers).filter(
      ([name]) => !FRONT_DOOR.test(name) && !name.startsWith("proxy-"),
    ),
  )

  const out = forward(
    {
      host: to.address,
      port: to.port,
      method: req.method,
      path: url.pathname + url.search,
      headers: { ...headers, host: url.host },
    },
    (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers)
      reply.pipe(res)
    },
  )

  out.on("error", () => {
    if (!res.headersSent) res.writeHead(502)

    res.end()
  })
  req.pipe(out)
}

/** https and sockets: a tunnel to the checked address. What goes through it is encrypted (https) or a WebSocket's frames. */
const tunnel = async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const target = req.url ?? ""
  const at = target.lastIndexOf(":")
  const portText = at > 0 ? target.slice(at + 1) : ""
  const portNum = Number(portText)

  if (
    at <= 0 ||
    !/^\d+$/.test(portText) ||
    !Number.isInteger(portNum) ||
    portNum < 1 ||
    portNum > 65535
  ) {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\ninvalid CONNECT target\n")

    return
  }

  const to = await where(target.slice(0, at), portText)

  if ("refused" in to) {
    socket.end(`HTTP/1.1 403 Forbidden\r\n\r\n${refusal(`CONNECT ${target}`, to.refused)}`)

    return
  }

  const upstream = connect(to.port, to.address, () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
    upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })

  upstream.on("error", () => socket.destroy())
  socket.on("error", () => upstream.destroy())
}

/** The proxy, on a loopback port of its own; resolves to the port. One per process, for every check's browser. */
export const startEgress = async () => {
  const server = createServer((req, res) => void answer(req, res))

  server.on("connect", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void tunnel(req, socket, head)
  })

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()))

  const address = server.address()

  if (typeof address !== "object" || address === null)
    throw new Error("check_app's egress proxy has no port")

  // It never keeps the process alive: shutdown.ts ends the process when it is done.
  server.unref()

  return address.port
}
