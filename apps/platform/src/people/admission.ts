import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { DEFAULT_LEVEL, newMemberOf, type PersonId, type Viewer } from "@openbelt/model"
import type { PeopleStore } from "./store.ts"
import type { PeopleTokens } from "./tokens.ts"
import { type Admission, toMember } from "./types.ts"

export const openAdmission = (store: PeopleStore, tokens: PeopleTokens) => {
  const { sql, kv, rows, commit, deps, joining, byEmail, add, admins, activeCount } = store
  const { disconnect, listed, shut, billing } = deps

  const seen = new Set<string>()

  /** When this process last wrote each person's seen time: at most one write an hour each. */
  const seenWritten = new Map<string, number>()

  /** An admin's View as: the person as they are, read only. Anyone else, or someone not here, is turned away as signed out. */
  const viewedAs = Effect.fnUntraced(function* (email: string, by: string) {
    const admin = yield* byEmail(by)
    const found = yield* byEmail(email)

    if (
      admin === null ||
      admin.status === "removed" ||
      admin.role !== "admin" ||
      found === null ||
      found.status === "removed"
    )
      return { kind: "signed_out" } satisfies Admission

    return { kind: "member", person: toMember(found) } satisfies Admission
  })

  /** Whether `email` may sign in here: anyone not removed in an open workspace; in an invite-only one, someone invited or a member. */
  const mayJoin = Effect.fnUntraced(function* (email: string) {
    const found = yield* byEmail(email)

    if (found === null) return joining() === "open"

    return found.status !== "removed"
  })

  /** Where `email` stands here, for the base host's consent page: in, invited (by whom), removed or never; and who the admins are. */
  const standing = Effect.fnUntraced(function* (email: string) {
    const found = yield* byEmail(email)

    return {
      status: found === null ? ("none" as const) : found.status,
      invitedBy: found !== null && found.status === "invited" ? found.invitedBy : null,
      admin: found !== null && found.status !== "removed" && found.role === "admin",
      admins: yield* admins(),
      people: yield* activeCount(),
    }
  })

  /**
   * `viewer` makes this workspace (from the base host): its first person, an admin, and invite-only from the start. Again for the
   * same person changes nothing; false when anyone else is already in it.
   */
  const found = Effect.fnUntraced(function* (viewer: Viewer) {
    const [other] = yield* rows<{ email: string }>(
      "SELECT email FROM people WHERE email != ? LIMIT 1",
      viewer.email,
    )

    if (other !== undefined) return false

    yield* commit(
      Effect.gen(function* () {
        const person = yield* add(viewer.email, {
          name: viewer.name,
          role: "admin",
          invitedBy: null,
          joined: new Date().toISOString(),
        })

        yield* sql.exec(
          "UPDATE people SET role = 'admin', removed = NULL, removed_by = NULL, joined = COALESCE(joined, ?) WHERE id = ?",
          new Date().toISOString(),
          person.id,
        )
        kv.put("joining", "invite")
      }),
    )

    return true
  })

  /**
   * A placeholder admin for a workspace nobody has signed in to yet (a trial, trials.ts): in from the start, the workspace invite-only, and
   * a token for it good for `days`.
   */
  const placeholder = Effect.fnUntraced(function* (email: string, name: string, days: number) {
    return yield* commit(
      Effect.gen(function* () {
        const person = yield* add(email, {
          name,
          role: "admin",
          invitedBy: null,
          joined: new Date().toISOString(),
        })

        kv.put("joining", "invite")

        return {
          person,
          token: (yield* tokens.mint(person, days, "trial agent", "every", DEFAULT_LEVEL)).token,
        }
      }),
    )
  })

  /**
   * `viewer` becomes the placeholder (a trial claimed, trials.ts): the same person, so what it made is theirs and its tokens are
   * theirs, with no end. Someone already in the workspace as that email (the agent invited them) is folded into it.
   */
  const takeOver = Effect.fnUntraced(function* (placeholderId: PersonId, viewer: Viewer) {
    yield* commit(
      Effect.gen(function* () {
        const already = yield* byEmail(viewer.email)
        const now = new Date().toISOString()

        if (already !== null && already.id !== placeholderId) {
          yield* sql.exec(
            "UPDATE api_tokens SET revoked = ?, revoked_why = ? WHERE person = ? AND revoked IS NULL",
            now,
            `${viewer.email} claimed the workspace: their placeholder's tokens are theirs`,
            already.id,
          )
          yield* sql.exec("DELETE FROM group_members WHERE person = ?", already.id)
          yield* sql.exec("DELETE FROM visits WHERE person = ?", already.id)
          yield* sql.exec("DELETE FROM people WHERE id = ?", already.id)
        }

        yield* sql.exec(
          "UPDATE people SET email = ?, name = ?, role = 'admin', removed = NULL, removed_by = NULL, joined = COALESCE(joined, ?) WHERE id = ?",
          viewer.email,
          viewer.name,
          now,
          placeholderId,
        )
        yield* sql.exec(
          "UPDATE api_tokens SET expires = NULL WHERE person = ? AND revoked IS NULL",
          placeholderId,
        )
        yield* sql.exec(
          "UPDATE apps SET owner = ? WHERE owner_person = ?",
          viewer.email,
          placeholderId,
        )
        yield* listed(viewer.email)
      }),
    )
  })

  /** Someone signed out: their open pages close (the SDK reloads them, which signs in again where they still are). */
  const closePages = Effect.fnUntraced(function* (email: string, why: string) {
    const person = yield* byEmail(email)

    if (person === null) return 0

    const apps = (yield* rows<{ app: string }>(
      "SELECT app FROM visits WHERE person = ?",
      person.id,
    )).map((v) => v.app)

    return yield* disconnect(email, apps, why, "signed_out")
  })

  /** Each person's last visit (email to time), for People's Last seen. */
  const seenAll = Effect.fnUntraced(function* () {
    const foundRows = yield* rows<{ email: string; seen: string | null }>(
      "SELECT email, seen FROM people WHERE removed IS NULL",
    )

    const seenAt: Record<string, string> = {}

    for (const r of foundRows) if (r.seen !== null) seenAt[r.email] = r.seen

    return seenAt
  })

  const admit = Effect.fnUntraced(function* (viewer: Viewer | null) {
    if (shut() !== undefined) return { kind: "trial" } satisfies Admission

    const policy = joining()

    if (viewer === null) {
      return policy === "open"
        ? ({ kind: "anonymous" } satisfies Admission)
        : ({ kind: "signed_out" } satisfies Admission)
    }

    if (viewer.viewedBy !== undefined) return yield* viewedAs(viewer.email, viewer.viewedBy)

    // A new member is only ever viewed as: nobody signs in as one.
    if (newMemberOf(viewer.email) !== undefined) return { kind: "signed_out" } satisfies Admission

    const person = yield* byEmail(viewer.email)

    if (person === null) {
      if (policy === "invite") {
        return {
          kind: "not_invited",
          email: viewer.email,
        } satisfies Admission
      }

      const allowed = yield* Effect.result(billing.checkAddPerson(yield* activeCount()))

      if (Result.isFailure(allowed))
        return {
          kind: "plan_limit",
          email: viewer.email,
          message: allowed.failure.message,
        } satisfies Admission

      const isLocalAdmin = deps.localAdmin === viewer.email

      const added = yield* add(viewer.email, {
        name: viewer.name,
        role: isLocalAdmin ? "admin" : "member",
        invitedBy: null,
        joined: new Date().toISOString(),
      })

      yield* Effect.logInfo(`people: ${viewer.email} joined on their first visit`)

      return { kind: "member", person: toMember(added) } satisfies Admission
    }

    if (person.status === "removed") {
      return {
        kind: "removed",
        email: person.email,
        removed: person.removed,
        by: person.removedBy,
      } satisfies Admission
    }

    let role = person.role

    if (
      deps.localAdmin === viewer.email &&
      person.role !== "admin" &&
      (yield* admins()).length === 0
    ) {
      yield* sql.exec("UPDATE people SET role = 'admin' WHERE id = ?", person.id)
      role = "admin"
    }

    if (person.status === "invited" || person.name !== viewer.name) {
      yield* sql.exec(
        "UPDATE people SET joined = COALESCE(joined, ?), name = ? WHERE id = ?",
        new Date().toISOString(),
        viewer.name,
        person.id,
      )
    }

    if (Date.now() - (seenWritten.get(person.id) ?? 0) > 3_600_000) {
      seenWritten.set(person.id, Date.now())
      yield* sql.exec(
        "UPDATE people SET seen = ? WHERE id = ?",
        new Date().toISOString(),
        person.id,
      )
    }

    return {
      kind: "member",
      person: { ...toMember(person), role, name: viewer.name },
    } satisfies Admission
  })

  const visited = Effect.fnUntraced(function* (person: PersonId, app: string) {
    const key = `${person}/${app}`

    if (seen.has(key)) return

    yield* sql.exec(
      "INSERT INTO visits (person, app) VALUES (?, ?) ON CONFLICT DO NOTHING",
      person,
      app,
    )
    seen.add(key)
  })

  return {
    mayJoin,
    standing,
    found,
    placeholder,
    takeOver,
    closePages,
    seenAll,
    admit,
    visited,
  }
}
