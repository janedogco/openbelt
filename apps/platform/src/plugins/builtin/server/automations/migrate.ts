import type { Plan } from "./manifest.ts"
import type { Personal, Saved } from "./personal.ts"

type Previous = Omit<Plan, "output"> & { output: "game" | "research" }

type Stored = Plan | Previous

function upgrade(plan: Stored): Plan {
  if (plan.output === "game")
    return {
      ...plan,
      output: "app",
      instructions:
        plan.instructions +
        "\nBuild the entire playable game with touch and keyboard controls, scoring and replay.",
    }

  if (plan.output === "research")
    return {
      ...plan,
      output: "text",
      sources: [
        "https://api.github.com/repos/kody-hq/kody/releases?per_page=5",
        "https://api.github.com/repos/UsefulSoftwareCo/executor/releases?per_page=5",
        "https://hn.algolia.com/api/v1/search_by_date?tags=show_hn&hitsPerPage=150&attributesToRetrieve=title,objectID,created_at",
      ],
      instructions:
        plan.instructions +
        "\nConsider the last 72 hours. Skip previously cited items. Cite release html_url or https://news.ycombinator.com/item?id=OBJECTID on separate lines. Note missing sources and say when there is no news.",
    }

  return { ...plan, output: plan.output }
}

type RecordWithPlan<T> = Omit<T, "plan"> & { plan: Stored }

const old = ({ plan }: { plan: Stored }) => plan.output === "game" || plan.output === "research"

type StoredPersonal = {
  saved: readonly RecordWithPlan<Saved>[]
  draft: RecordWithPlan<NonNullable<Personal["draft"]>> | null
}

function current(data: StoredPersonal): data is Personal {
  return !data.saved.some(old) && !(data.draft && old(data.draft))
}

export function migrate(data: StoredPersonal): Personal {
  if (current(data)) return data

  return {
    saved: data.saved.map((s) => ({ ...s, plan: upgrade(s.plan) })),
    draft: data.draft ? { ...data.draft, plan: upgrade(data.draft.plan) } : null,
  }
}
