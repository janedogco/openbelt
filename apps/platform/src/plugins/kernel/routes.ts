// Route pattern matching for OpenBelt plugin HTTP routes: supports exact paths (`/foo`),
// named path parameters (`/items/:id`), and trailing prefix wildcards (`/proxy/*`),
// ranked by specificity (exact > parameterized > wildcard) with safe URI segment decoding.

export type RouteMatch = {
  readonly specificity: 1 | 2 | 3
  readonly params: Readonly<Record<string, string>>
}

const PARAM_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/

/** Validates a plugin route path pattern; returns an error message when invalid. */
export const validateRoutePattern = (pattern: string): string | undefined => {
  if (!pattern.startsWith("/")) return `route path "${pattern}" must start with "/"`

  const segments = pattern.split("/").slice(1)
  const seenParams = new Set<string>()

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] ?? ""

    if (seg === "*") {
      if (i !== segments.length - 1)
        return `route path "${pattern}": wildcard "*" is only allowed as the final segment`

      continue
    }

    if (seg.includes("*")) {
      return `route path "${pattern}": partial wildcard segment "${seg}" is not supported; use "/*"`
    }

    if (seg.startsWith(":")) {
      const name = seg.slice(1)

      if (!PARAM_NAME.test(name)) {
        return `route path "${pattern}": invalid parameter name ":${name}"`
      }

      if (seenParams.has(name)) {
        return `route path "${pattern}": duplicate parameter name ":${name}"`
      }

      seenParams.add(name)
    }
  }

  return undefined
}

const decodeSegment = (raw: string): string | undefined => {
  try {
    return decodeURIComponent(raw)
  } catch {
    return undefined
  }
}

/**
 * Matches a concrete request `pathname` against a plugin route `pattern`.
 * Exact paths match with specificity 3, `:param` routes with specificity 2, and `/*` routes with 1.
 */
export const matchPluginRoute = (pattern: string, pathname: string): RouteMatch | undefined => {
  if (!pattern.includes(":") && !pattern.endsWith("/*") && pattern !== "/*") {
    return pattern === pathname ? { specificity: 3, params: {} } : undefined
  }

  const patSegs = pattern.split("/").slice(1)
  const reqSegs = pathname.split("/").slice(1)
  const hasWildcard = patSegs[patSegs.length - 1] === "*"

  if (hasWildcard) {
    const fixedCount = patSegs.length - 1

    if (reqSegs.length < fixedCount) return undefined

    const params: Record<string, string> = {}

    for (let i = 0; i < fixedCount; i++) {
      const pat = patSegs[i] ?? ""
      const req = reqSegs[i] ?? ""

      if (pat.startsWith(":")) {
        if (req.length === 0) return undefined

        const decoded = decodeSegment(req)

        if (decoded === undefined) return undefined

        params[pat.slice(1)] = decoded
      } else if (pat !== req) {
        return undefined
      }
    }

    const tailRaw = reqSegs.slice(fixedCount).join("/")
    const tail = decodeSegment(tailRaw)

    if (tail === undefined) return undefined

    params["*"] = tail

    return { specificity: 1, params }
  }

  if (patSegs.length !== reqSegs.length) return undefined

  const params: Record<string, string> = {}

  for (let i = 0; i < patSegs.length; i++) {
    const pat = patSegs[i] ?? ""
    const req = reqSegs[i] ?? ""

    if (pat.startsWith(":")) {
      if (req.length === 0) return undefined

      const decoded = decodeSegment(req)

      if (decoded === undefined) return undefined

      params[pat.slice(1)] = decoded
    } else if (pat !== req) {
      return undefined
    }
  }

  return { specificity: 2, params }
}
