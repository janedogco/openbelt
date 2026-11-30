import * as Effect from "effect/Effect"
import type { PersonId } from "@openbelt/model"
import type { PeopleStore } from "./store.ts"

/** The address a person's picture is shown from; its hash versions it, so a browser keeps it until it changes. */
const avatarPath = (person: string, hash: string) => `/_avatars/${person}?v=${hash}`

const workspaceIconPath = (hash: string) => `/_icon?v=${hash}`

export const openAvatars = (store: PeopleStore) => {
  const { sql, rows } = store

  /** Each person's picture, as the address a page shows it at (person id to address), for those who have one. */
  const avatarsAll = Effect.fnUntraced(function* () {
    const all = yield* rows<{ person: string; hash: string }>("SELECT person, hash FROM avatars")

    return Object.fromEntries(all.map((row) => [row.person, avatarPath(row.person, row.hash)]))
  })

  /** Where `email`'s picture is shown from, or null when they have none (their initials stand in). */
  const avatarOf = Effect.fnUntraced(function* (email: string) {
    const [row] = yield* rows<{ person: string; hash: string }>(
      "SELECT a.person, a.hash FROM avatars a JOIN people p ON p.id = a.person WHERE p.email = ? AND p.removed IS NULL",
      email.toLowerCase(),
    )

    return row === undefined ? null : avatarPath(row.person, row.hash)
  })

  const avatarImage = Effect.fnUntraced(function* (person: string) {
    const [row] = yield* rows<{ type: string; body: ArrayBuffer; hash: string }>(
      "SELECT type, body, hash FROM avatars WHERE person = ?",
      person,
    )

    return row === undefined
      ? undefined
      : { type: row.type, body: new Uint8Array(row.body), hash: row.hash }
  })

  /** Where `email`'s picture came from: 'upload', a Google address, or null with none. */
  const avatarSource = Effect.fnUntraced(function* (email: string) {
    const [row] = yield* rows<{ source: string }>(
      "SELECT a.source FROM avatars a JOIN people p ON p.id = a.person WHERE p.email = ?",
      email.toLowerCase(),
    )

    return row?.source ?? null
  })

  const setAvatar = Effect.fnUntraced(function* (
    person: PersonId,
    type: string,
    bytes: Uint8Array<ArrayBuffer>,
    source: string,
  ) {
    const hash = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
      Effect.map((digest) => new Uint8Array(digest).toHex().slice(0, 16)),
    )

    yield* sql.exec(
      `INSERT INTO avatars (person, type, body, hash, source, set_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (person) DO UPDATE SET type = excluded.type, body = excluded.body, hash = excluded.hash,
         source = excluded.source, set_at = excluded.set_at`,
      person,
      type,
      bytes,
      hash,
      source,
      new Date().toISOString(),
    )
  })

  const clearAvatar = Effect.fnUntraced(function* (person: PersonId) {
    yield* sql.exec("DELETE FROM avatars WHERE person = ?", person)
  })

  /** Where the workspace's icon is shown from, or null when it has none (its first letter stands in). */
  const iconOf = Effect.fnUntraced(function* () {
    const [row] = yield* rows<{ hash: string }>("SELECT hash FROM workspace_icon")

    return row === undefined ? null : workspaceIconPath(row.hash)
  })

  const iconImage = Effect.fnUntraced(function* () {
    const [row] = yield* rows<{ type: string; body: ArrayBuffer; hash: string }>(
      "SELECT type, body, hash FROM workspace_icon",
    )

    return row === undefined
      ? undefined
      : { type: row.type, body: new Uint8Array(row.body), hash: row.hash }
  })

  const setWorkspaceIcon = Effect.fnUntraced(function* (
    type: string,
    bytes: Uint8Array<ArrayBuffer>,
    by: string,
  ) {
    const hash = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
      Effect.map((digest) => new Uint8Array(digest).toHex().slice(0, 16)),
    )

    yield* sql.exec(
      `INSERT INTO workspace_icon (id, type, body, hash, set_by, set_at) VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET type = excluded.type, body = excluded.body, hash = excluded.hash,
         set_by = excluded.set_by, set_at = excluded.set_at`,
      type,
      bytes,
      hash,
      by,
      new Date().toISOString(),
    )

    return { icon: workspaceIconPath(hash), hash }
  })

  const clearWorkspaceIcon = Effect.fnUntraced(function* () {
    yield* sql.exec("DELETE FROM workspace_icon")
  })

  return {
    avatarsAll,
    avatarOf,
    avatarImage,
    avatarSource,
    setAvatar,
    clearAvatar,
    iconOf,
    iconImage,
    setWorkspaceIcon,
    clearWorkspaceIcon,
  }
}

export type PeopleAvatars = ReturnType<typeof openAvatars>
