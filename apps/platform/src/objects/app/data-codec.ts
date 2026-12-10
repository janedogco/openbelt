import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  type Change,
  Conflict,
  type Doc,
  type Json,
  Missing,
  Refused,
  type Writer,
} from "@openbelt/model"
import type { FieldCondition, QueryOptions } from "./indexes.ts"

export const MAX_LIMIT = 1000

export const DEFAULT_LIMIT = 100

const MAX_DOC = 64_000

export const CHUNK = 500

export type Row = {
  id: string
  collection: string
  data: string
  author: string
  author_name: string
  updated_by: string
  agent: string | null
  created: string
  updated: string
  seq: number
}

export const COLUMNS =
  "id, collection, data, author, author_name, updated_by, agent, created, updated, seq"

export type Committed = {
  readonly change: Change
  readonly before: Doc | null
}

/**
 * A first page of a collection listed with where: what it returned (`ids`) can only change when one of those documents changes or
 * another document comes to match `where`. A document that leaves `where` without being one of them moves nothing on the page.
 */
export type Filtered = {
  readonly collection: string
  readonly where: ReadonlyArray<FieldCondition>
  readonly ids: ReadonlyArray<string>
}

export type RunReads = {
  readonly docs: ReadonlyArray<{
    readonly collection: string
    readonly id: string
    readonly seq: number
  }>
  readonly collections: ReadonlyArray<{
    readonly collection: string
    readonly version: number
  }>
  readonly filtered: ReadonlyArray<Filtered & { readonly version: number }>
  readonly everything: number | null
}

export type Moved = {
  readonly docs: ReadonlyArray<{
    readonly collection: string
    readonly id: string
    readonly before: number
    readonly after: number
  }>
  readonly collections: ReadonlyArray<{
    readonly collection: string
    readonly before: number
    readonly after: number
  }>
  readonly seq: { readonly before: number; readonly after: number }
}

export type RunWrite = {
  readonly collection: string
  readonly id: string
  readonly data: Json | null
  readonly stamp: Stamp
}

export type ListRange = QueryOptions & {
  readonly limit: number
  readonly cursor: string | undefined
  readonly maxBytes?: number | undefined
}

const decodeData = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

export const toDoc = (row: Row): Doc => {
  const doc = {
    id: row.id,
    collection: row.collection,
    data: decodeData(row.data),
    author: row.author,
    authorName: row.author_name,
    updatedBy: row.updated_by,
    created: row.created,
    updated: row.updated,
    seq: row.seq,
  }

  return row.agent === null ? doc : { ...doc, agent: row.agent }
}

const asObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

export const cursorOf = (born: number) => btoa(`born:${born}`)

export const bornOf = (cursor: string) => {
  try {
    const match = /^born:(\d+)$/.exec(atob(cursor))

    return match === null ? undefined : Number(match[1])
  } catch {
    return undefined
  }
}

export const sizeOfDoc = (
  data: Json,
):
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly message: string } => {
  const text = JSON.stringify(data)
  const bytes = Buffer.byteLength(text)

  return bytes > MAX_DOC
    ? { ok: false, message: `documents are limited to 64 KB; this one is ${bytes} bytes` }
    : { ok: true, text }
}

export const sized = (data: Json) => {
  const checked = sizeOfDoc(data)

  return checked.ok
    ? Effect.succeed(checked.text)
    : Effect.fail(new Refused({ message: checked.message }))
}

export const missing = (collection: string, id: string) =>
  new Missing({
    message: `there's no document "${id}" in ${collection}. set(id, data) creates one with that id.`,
  })

export const checkSeq = (
  collection: string,
  id: string,
  before: Doc | null,
  ifSeq: number | undefined,
): Effect.Effect<void, Conflict | Missing> => {
  if (ifSeq === undefined) return Effect.void

  if (before === null) return ifSeq === 0 ? Effect.void : Effect.fail(missing(collection, id))

  if (ifSeq === before.seq) return Effect.void

  return Effect.fail(
    new Conflict({
      message:
        ifSeq === 0
          ? `${collection}/${id} already exists (seq ${before.seq}), and ifSeq 0 only creates. get(id) it and decide: update it with ifSeq: ${before.seq}, or leave it.`
          : `${collection}/${id} changed since you read it: ifSeq was ${ifSeq}, its seq is now ${before.seq}. get(id) the current document, apply your change to it and try again.`,
      seq: before.seq,
    }),
  )
}

export const mergeInto = (collection: string, id: string, before: Doc | null, patch: Json) => {
  const fields = asObject(patch)
  const current = before === null ? Option.some({}) : asObject(before.data)

  return Option.isNone(fields) || Option.isNone(current)
    ? Effect.fail(
        new Refused({
          message: `update merges the fields of a JSON object into a document that is an object; use set(id, data) to replace ${collection}/${id} whole`,
        }),
      )
    : Effect.succeed<Json>({ ...current.value, ...fields.value })
}

export type Stamp = {
  readonly by: Writer
  readonly author?: string | undefined
  readonly updatedBy?: string | undefined
  /** A document copied from elsewhere as it was (a remix): its author's name and its own dates, instead of now. */
  readonly kept?:
    | { readonly authorName: string; readonly created: string; readonly updated: string }
    | undefined
}

/** A document's who-wrote-it fields after a write: its agent is the write's own (none when moving data names updatedBy). */
export const stampOf = (stamp: Stamp, before: Doc | null) => {
  const who = {
    author: stamp.author ?? before?.author ?? stamp.by.author,
    authorName: stamp.kept?.authorName ?? stamp.author ?? before?.authorName ?? stamp.by.name,
    updatedBy: stamp.updatedBy ?? stamp.by.author,
  }

  const agent = stamp.updatedBy === undefined ? stamp.by.agent : undefined

  return agent === undefined ? who : { ...who, agent }
}

export type PlannedWrite =
  | {
      readonly op: "put"
      readonly id: string
      readonly data: Json
      readonly text?: string
      readonly before: Doc | null
      readonly stamp: Stamp
      readonly fresh?: true
    }
  | { readonly op: "delete"; readonly id: string; readonly before: Doc }
