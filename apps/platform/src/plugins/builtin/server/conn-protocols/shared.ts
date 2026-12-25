import * as Effect from "effect/Effect"
import { Refused } from "@openbelt/model"
import {
  isJsonNode as isNode,
  jsonList as list,
  jsonNode as node,
  jsonText as text,
  tagCounts,
  type JsonNode as Node,
} from "../../../contracts/index.ts"

const MAX_UNPICKED = 300

export const MAX_INPUT_CHARS = 16_000

export { isNode, list, node, text, type Node }

export const short = (s: string, n: number) => {
  const line = s.trim().split("\n")[0] ?? ""

  return line.length > n ? `${line.slice(0, n - 3)}...` : line
}

export const pick = <T extends { readonly tags: ReadonlyArray<string> }>(
  connection: string,
  tools: ReadonlyArray<T>,
  tags: ReadonlyArray<string> | null,
): Effect.Effect<ReadonlyArray<T>, Refused> => {
  const counts = tagCounts(tools)

  const shown = counts
    .slice(0, 40)
    .map(([tag, n]) => `${tag} (${n})`)
    .join(", ")

  if (tags === null) {
    if (tools.length <= MAX_UNPICKED) return Effect.succeed(tools)

    return Effect.fail(
      new Refused({
        message: `${connection}'s spec has ${tools.length} operations, past the ${MAX_UNPICKED} a workspace takes without picking: pick the tags it needs with tags (bun run workspace connections add ... --tags repos,users), or tags ["*"] for every one. Its tags: ${shown}${counts.length > 40 ? ", ..." : ""}`,
      }),
    )
  }

  if (tags.includes("*")) return Effect.succeed(tools)

  const unknown = tags.filter((t) => !counts.some(([tag]) => tag === t))

  if (unknown.length > 0)
    return Effect.fail(
      new Refused({
        message: `${connection}'s spec has no tag ${unknown.map((t) => `"${t}"`).join(", ")}: its tags are ${shown}`,
      }),
    )

  return Effect.succeed(
    tools.filter(
      (t) =>
        t.tags.some((tag) => tags.includes(tag)) ||
        (t.tags.length === 0 && tags.includes("(untagged)")),
    ),
  )
}
