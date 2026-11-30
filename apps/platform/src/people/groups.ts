import * as Effect from "effect/Effect"
import { type Group, Refused } from "@openbelt/model"
import type { PeopleStore } from "./store.ts"
import { decodePersonId, isGroupIcon } from "./types.ts"

export const openGroups = (store: PeopleStore) => {
  const { rows } = store

  const groupMembers = Effect.fnUntraced(function* (name: string) {
    return yield* rows<{ id: string; email: string }>(
      `SELECT p.id, p.email FROM group_members m JOIN people p ON p.id = m.person
       WHERE m.grp = ? ORDER BY p.email`,
      name,
    )
  })

  const groupOf = Effect.fnUntraced(function* (name: string) {
    const [row] = yield* rows<{
      name: string
      source: string
      external_id: string | null
      icon: string | null
    }>("SELECT name, source, external_id, icon FROM groups WHERE name = ?", name)

    if (row === undefined) {
      const names = (yield* rows<{ name: string }>("SELECT name FROM groups ORDER BY name")).map(
        (r) => r.name,
      )

      return yield* new Refused({
        message: `there's no group "${name}"${names.length === 0 ? " (the workspace has none yet; groups/create makes one)" : `: the workspace has ${names.join(", ")}`}`,
      })
    }

    const members = (yield* groupMembers(row.name)).map((m) => ({
      id: decodePersonId(m.id),
      email: m.email,
    }))

    const icon = isGroupIcon(row.icon) ? { icon: row.icon } : {}

    const group: Group =
      row.source === "scim" && row.external_id !== null
        ? { name: row.name, source: "scim", externalId: row.external_id, members, ...icon }
        : { name: row.name, source: "openbelt", members, ...icon }

    return group
  })

  const openbelt = Effect.fnUntraced(function* (name: string) {
    const group = yield* groupOf(name)

    if (group.source !== "openbelt") {
      return yield* new Refused({
        message: `the group "${name}" is synced from your directory (SCIM), so change it there`,
        said: `"${name}" comes from your directory. Change it there.`,
      })
    }

    return group
  })

  const groups = Effect.fnUntraced(function* () {
    const names = yield* rows<{ name: string }>("SELECT name FROM groups ORDER BY name")

    return yield* Effect.forEach(names, (g) => groupOf(g.name).pipe(Effect.orDie))
  })

  return { groupMembers, groupOf, openbelt, groups }
}

export type PeopleGroups = ReturnType<typeof openGroups>
