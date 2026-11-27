import { existsSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

const WWW = resolve(import.meta.dir, "../www")

const PORT = Number(process.env.PORT ?? 4321)

const resolveFile = (pathname: string): string | undefined => {
  const clean = pathname.replace(/^\/+/, "")

  const candidates =
    clean === "" ? ["index.html"] : [clean, join(clean, "index.html"), `${clean}.html`]

  for (const rel of candidates) {
    const abs = resolve(WWW, rel)

    if ((abs === WWW || abs.startsWith(`${WWW}/`)) && existsSync(abs) && statSync(abs).isFile())
      return abs
  }

  return undefined
}

Bun.serve({
  port: PORT,
  fetch: (request) => {
    let pathname: string

    try {
      pathname = decodeURIComponent(new URL(request.url).pathname)
    } catch {
      return new Response("Bad request", { status: 400 })
    }

    const file = resolveFile(pathname)

    return file === undefined
      ? new Response("Not found", { status: 404 })
      : new Response(Bun.file(file))
  },
})

console.log(`www: http://localhost:${PORT}`)
