import { CHANGES_DEFAULT_LIMIT, CHANGES_WAIT_MAX_S } from "../app/index.ts"
import { MAX_LIMIT } from "../app/data.ts"
import { readerFor } from "../../auth/door.ts"
import {
  fileNameOf,
  UPLOAD_LINK_FILES,
  UPLOAD_LINK_MS,
  uploadLinkQuery,
  uploadTypeOf,
} from "../../lib/files.ts"
import {
  AppName,
  type BatchWrite,
  ChangePage,
  Collection,
  Doc,
  DocId,
  DocPage,
  Refused,
  testEmail,
} from "@openbelt/model"
import { CHANGES_TASK_WAIT_MAX_S, TASKS_EXTENSION } from "./tasks-core.ts"
import { deleteUpload, fetchPublicFile, storeUpload } from "../app/uploads.ts"
import { type McpContext } from "./context.ts"
import { As, cli, newTrace, Preview, remote, RULE_OPS_OF, Traced } from "./remote.ts"
import { Tool, Toolkit } from "effect/ai"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"

const LIST_DEFAULT = 50

/** As many as a function's or execute's list takes; LIST_BYTES still keeps a page small. */
const LIST_MAX = MAX_LIMIT

const LIST_BYTES = 100_000

export const CollectionList = Tool.make("collection_list", {
  description: `Read an app's documents in one collection, newest first (or filtered/sorted/searched): the same data pages read with db.collection(name).list(). Returns { docs, cursor }: up to limit documents (1-${LIST_MAX}, default ${LIST_DEFAULT}), fewer past about 100 KB. Pass where (object) and orderBy (field or -field) for declared indexes, or search for declared full-text search fields. While cursor isn't null, pass it back for the next page. preview: "<env>" reads that preview environment's data.`,
  parameters: Schema.Struct({
    app: AppName,
    collection: Collection,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: LIST_MAX })).annotate({
        description: `1-${LIST_MAX}, default ${LIST_DEFAULT}`,
      }),
    ),
    cursor: Schema.optionalKey(
      Schema.String.annotate({ description: "The cursor from the previous page, as is" }),
    ),
    where: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Json).annotate({
        description:
          'Filter by declared index fields: { status: "open", cents: { gte: 500 } } (equality or { eq, gt, gte, lt, lte })',
      }),
    ),
    orderBy: Schema.optionalKey(
      Schema.Union([Schema.String, Schema.Array(Schema.String)]).annotate({
        description: 'Sort by declared index fields: "-createdAt" or ["priority", "-createdAt"]',
      }),
    ),
    search: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Full-text search across the collection's declared search fields (BM25 ranked)",
      }),
    ),
    preview: Preview,
  }),
  success: Traced(DocPage.fields),
  failure: Refused,
})
  .annotate(Tool.Title, "List Collection Documents")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const CollectionChanges = Tool.make("collection_changes", {
  description: `What changed in an app's collection since a cursor, oldest first: to follow a collection (a task queue, a channel) without reading it all again. Returns { changes: [{ op, doc }], cursor }: pass cursor back as since. No since: from now; since 0: from the beginning. wait (seconds, up to ${CHANGES_WAIT_MAX_S}, or up to ${CHANGES_TASK_WAIT_MAX_S} when the client supports MCP Tasks) holds the call until something changes; with nothing by then, changes is []. Each document shows once, as it is now (a delete: data null); for every single write, use a trigger. reset: true means since is from before a reset: drop what you kept. preview: "<env>" for that environment's data.`,
  parameters: Schema.Struct({
    app: AppName,
    collection: Collection,
    since: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "The cursor from the last answer; 0: from the beginning; left out: from now",
      }),
    ),
    wait: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: CHANGES_TASK_WAIT_MAX_S })).annotate(
        {
          description: `Seconds to wait for a change when there's none yet (0-${CHANGES_WAIT_MAX_S} synchronous, up to ${CHANGES_TASK_WAIT_MAX_S} with MCP Tasks, default 0)`,
        },
      ),
    ),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: LIST_MAX })).annotate({
        description: `1-${LIST_MAX}, default ${CHANGES_DEFAULT_LIMIT}`,
      }),
    ),
    preview: Preview,
  }),
  success: Traced(ChangePage.fields),
  failure: Refused,
}).annotate(Tool.Readonly, true)

const BYPASS =
  "Only the app's owner and admins bypass rules (not with `as`; a collection only its functions may write is refused: call the function)"

const MAX_BATCH = 500

const Email = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(254))

const KeepAuthor = {
  author: Schema.optionalKey(Email).annotate({
    description:
      'For moving data: keeps who wrote it, e.g. "bob@acme.com" as the author (by default, you). Not with as.',
  }),
  updatedBy: Schema.optionalKey(Email).annotate({
    description: "For moving data: who last wrote it (by default, you). Not with as.",
  }),
}

const IfSeq = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
  description:
    "Write only while the document's seq is still this one (refused if it changed since); 0: only if there's no such document yet (create only)",
})

const NewId = Schema.optionalKey(DocId).annotate({
  description:
    "Create it with this id (refused if there's one already; collection_update changes one). By default, a new random id",
})

const AddDoc = Schema.Struct({ id: NewId, data: Schema.Json, ...KeepAuthor })

const MergeData = Schema.Json.annotate({
  description: "The fields to merge in, or the whole document with replace: true",
})

const UpdateDoc = Schema.Struct({
  id: DocId,
  data: MergeData,
  replace: Schema.optionalKey(Schema.Boolean),
  ifSeq: IfSeq,
  ...KeepAuthor,
})

const Batch = <S extends Schema.Top>(item: S, description: string) =>
  Schema.optionalKey(
    Schema.Array(item).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_BATCH)),
  ).annotate({ description })

const Written = Traced({
  ...Doc.mapFields(Struct.map(Schema.optionalKey)).fields,
  written: Schema.optionalKey(Schema.Number).annotate({ description: "A batch: how many" }),
  docs: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, seq: Schema.Number })),
  ).annotate({ description: "A batch: each document's id and seq, in order" }),
})

export const CollectionAdd = Tool.make("collection_add", {
  description: `Add JSON documents to an app's collection, like db.collection(name).add(data): one (data) or up to ${MAX_BATCH} (docs: [{ data }, ...]) in one go, all or none. For imports and seed data, send groups of 100 rather than one call per document; earlier groups remain if a later one fails. id picks a new document's id. Open pages subscribed to it see them at once. Test data goes in a preview environment (preview: "<env>"), where only its pages see it. ${BYPASS}: as: "alice" adds as that test person there, to seed data from several people. For moving data, author keeps who wrote it.`,
  parameters: Schema.Struct({
    app: AppName,
    collection: Collection,
    id: NewId,
    data: Schema.optionalKey(Schema.Json).annotate({ description: "One document" }),
    docs: Batch(AddDoc, `Up to ${MAX_BATCH} documents, written together: all or none`),
    ...KeepAuthor,
    preview: Preview,
    as: As,
  }),
  success: Written,
  failure: Refused,
})
  .annotate(Tool.Title, "Add Collection Document")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

export const CollectionUpdate = Tool.make("collection_update", {
  description: `Change documents by id, as pages do with update(id, patch): data's fields are merged in (shallow). With replace: true, data replaces it whole, creating it if there's none, like set(id, data). ifSeq: 0 writes only if there's no such document yet. One (id, data) or up to ${MAX_BATCH} (docs: [{ id, data, replace?, ifSeq? }]) in one go, all or none; every refused document is listed. Open pages see changes at once. preview: "<env>" changes that environment's data. ${BYPASS}: as: "bob" writes as that test person. For moving data, author and updatedBy keep who wrote it.`,
  parameters: Schema.Struct({
    app: AppName,
    collection: Collection,
    id: Schema.optionalKey(DocId),
    data: Schema.optionalKey(MergeData),
    replace: Schema.optionalKey(Schema.Boolean),
    ifSeq: IfSeq,
    docs: Batch(UpdateDoc, `Up to ${MAX_BATCH} changes, written together: all or none`),
    ...KeepAuthor,
    preview: Preview,
    as: As,
  }),
  success: Written,
  failure: Refused,
})
  .annotate(Tool.Title, "Update Collection Document")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

export const CollectionDelete = Tool.make("collection_delete", {
  description: `Delete one document by id, or with all: true every document in the collection (to clear test data). Open pages see each delete at once. Returns how many were deleted. preview: "<env>" deletes from that environment's data. ${BYPASS}: as: "bob" deletes as that test person.`,
  parameters: Schema.Struct({
    app: AppName,
    collection: Collection,
    id: Schema.optionalKey(DocId),
    all: Schema.optionalKey(
      Schema.Literal(true).annotate({ description: "Delete every document in the collection" }),
    ),
    preview: Preview,
    as: As,
  }),
  success: Traced({ deleted: Schema.Number }),
  failure: Refused,
})
  .annotate(Tool.Title, "Delete Collection Documents")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const FileUploadUrl = Tool.make("file_upload_url", {
  description:
    "Upload files (pictures, PDFs, audio, video) from your computer to an app's files: returns a 10-minute link storing up to count files (default 1, max 100) plus a ready curl command. POST each file's bytes with header x-openbelt-file-name (never base64 into a tool call); each answers { id, url, name, type, size, sha256 }. The app must exist (deploy_app first); reference each file in a document (collection_add) or it is deleted after 24 hours. For a public URL, use file_from_url; with no shell, add a files.put upload button on the page.",
  parameters: Schema.Struct({
    app: AppName,
    count: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: UPLOAD_LINK_FILES })).annotate({
        description: "How many files the link stores (default 1, at most 100)",
      }),
    ),
    preview: Preview,
  }),
  success: Traced({
    upload: Schema.String.annotate({ description: "Where to POST each file's bytes" }),
    count: Schema.Number.annotate({ description: "How many files it stores" }),
    expires: Schema.String.annotate({ description: "When it stops working" }),
    curl: Schema.String.annotate({ description: "How to upload a folder's files to it" }),
    note: Schema.optionalKey(Schema.String),
  }),
  failure: Refused,
})

const FileFromUrl = Tool.make("file_from_url", {
  description:
    "Copy a file (a picture, PDF, audio, video) at a public https URL into an app's files (where pages' files.put puts them), up to the file limit (app_info uploads.fileLimit). It answers { id, url, name, type, size, sha256 }, as files.put does. The app must exist (deploy_app first); then name the file in one of its documents (collection_add with the answer, or its url, which is what an <img> or link uses), or the file is deleted after 24 hours. For a file on your computer, file_upload_url.",
  parameters: Schema.Struct({
    app: AppName,
    url: Schema.String.annotate({
      description: "The file's public https URL (redirects are followed)",
    }),
    name: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(255)).annotate({
        description: "The file's name (default: the last part of the URL's path)",
      }),
    ),
    preview: Preview,
  }),
  success: Traced({
    id: Schema.String,
    url: Schema.String,
    name: Schema.NullOr(Schema.String),
    type: Schema.String,
    size: Schema.Number,
    sha256: Schema.String,
    note: Schema.optionalKey(Schema.String),
  }),
  failure: Refused,
})

const FileDelete = Tool.make("file_delete", {
  description:
    "Delete a file from an app's files: its bytes, its record and the room it took. Only a file your person uploaded (from a page, file_upload_url or file_from_url), as files.delete in a page. Take it out of the documents that name it as well (collection_update).",
  parameters: Schema.Struct({
    app: AppName,
    id: Schema.String.annotate({
      description: "The file's id, as its upload answered (app_info lists the newest uploads)",
    }),
  }),
  success: Traced({ deleted: Schema.String }),
  failure: Refused,
})

/** The tools that put files in an app's files: only on a server that takes uploads (OPENBELT_UPLOADS), like everything about them. */
export const UploadTools = Toolkit.make(
  FileUploadUrl.annotate(
    Tool.Meta,
    cli([
      "file upload-url <app>",
      "A link that uploads files from your computer to an app's files",
    ]),
  ),
  FileDelete.annotate(
    Tool.Meta,
    cli(["file delete <app> <id>", "Delete a file you uploaded from an app's files"]),
  ),
  FileFromUrl.annotate(
    Tool.Meta,
    cli(["file from-url <app> <url>", "Copy a file at a public URL into an app's files"]),
  ),
)

export const decodeCollectionChanges = Schema.decodeUnknownEffect(
  CollectionChanges.parametersSchema,
)

export const encodeCollectionChanges = Schema.encodeSync(CollectionChanges.successSchema)

export const openDataToolHandlers = (ctx: McpContext) => {
  const {
    workspaces,
    apps,
    secretsKey,
    caller,
    hostOf,
    through,
    appOf,
    whereOf,
    actingAs,
    ownedRefusal,
    wrote,
    urlReach,
    publicNote,
  } = ctx

  const writeBatch = Effect.fnUntraced(function* (
    app: string,
    collection: string,
    writes: ReadonlyArray<BatchWrite>,
    preview: string | boolean | undefined,
    as: string | undefined,
    many: boolean,
  ) {
    const trace = newTrace()
    const { record, target, me } = yield* appOf(app)
    const env = yield* whereOf(app, record.id, preview)
    const kept = writes.some((w) => (w.author ?? w.updatedBy) !== undefined)

    if (kept && me.standing !== "manage") {
      return yield* new Refused({
        message: `author and updatedBy keep who wrote a document when its app's owner moves data: only ${app}'s owner (${record.owner}) or a workspace admin sets them. Leave them out, and the write is yours.`,
      })
    }

    if (as !== undefined && kept) {
      return yield* new Refused({
        message: `author and updatedBy are for moving data as the workspace: they keep who wrote it. With as, the write is ${testEmail(as, app)}'s own, judged by the rules: leave them out, or drop as.`,
      })
    }

    const by = yield* actingAs(app, env, as, me)

    yield* ownedRefusal(target, env, as, collection, [
      ...new Set(writes.flatMap((w) => RULE_OPS_OF[w.op])),
    ])

    const written = yield* remote(target.writeMany(env, collection, writes, by, trace))

    yield* wrote(env)

    const [doc] = written

    return many || doc === undefined
      ? { written: written.length, docs: written.map((d) => ({ id: d.id, seq: d.seq })), trace }
      : { ...doc, trace }
  })

  const uploadHandlers = UploadTools.toLayer({
    file_delete: Effect.fn("tool.file_delete")(function* (params) {
      const trace = newTrace()
      const { record, me } = yield* appOf(params.app)

      yield* through(params.app, me, "write", undefined, "delete a file it holds")

      const removed = yield* deleteUpload(apps, workspaces, {
        workspaceId: caller().workspace,
        appId: record.id,
        id: params.id,
        by: caller().user,
        trace,
      })

      if (removed.kind === "missing")
        return yield* new Refused({
          message: `there's no file ${params.id} in ${params.app}: app_info lists its newest uploads`,
        })

      if (removed.kind === "theirs")
        return yield* new Refused({
          message: `only ${removed.author}, who uploaded file ${params.id}, can delete it (you're ${caller().user})`,
        })

      return { deleted: params.id, trace }
    }),

    file_upload_url: Effect.fn("tool.file_upload_url")(function* (params) {
      const trace = newTrace()
      const { record, target, me } = yield* appOf(params.app)
      const env = (yield* whereOf(params.app, record.id, params.preview)) ?? ""

      yield* through(params.app, me, "write", env === "" ? undefined : env, "upload files to it")
      const count = params.count ?? 1
      const expires = Math.floor((Date.now() + UPLOAD_LINK_MS) / 1000)

      const query = uploadLinkQuery(
        secretsKey,
        `${caller().workspace}/${record.id}`,
        crypto.randomUUID(),
        caller().user,
        env,
        count,
        expires,
      )

      const upload = `${hostOf(params.app)}/_files?${query}`

      return {
        upload,
        count,
        expires: new Date(expires * 1000).toISOString(),
        ...(yield* publicNote(target)),
        curl:
          count === 1
            ? `curl -sS --data-binary @<file> -H 'x-openbelt-file-name: <its name>' '${upload}'`
            : `for f in <files>; do curl -sS --data-binary @"$f" -H "x-openbelt-file-name: $f" '${upload}'; echo; done`,
        trace,
      }
    }),

    file_from_url: Effect.fn("tool.file_from_url")(function* (params) {
      const trace = newTrace()
      const { record, target, me } = yield* appOf(params.app)
      const env = (yield* whereOf(params.app, record.id, params.preview)) ?? ""

      yield* through(params.app, me, "write", env === "" ? undefined : env, "add a file to it")
      const fetched = yield* fetchPublicFile(params.url, urlReach)

      const named =
        params.name ?? fileNameOf(new URL(fetched.at).pathname.split("/").pop() ?? "") ?? ""

      const stored = yield* storeUpload(apps, workspaces, {
        workspaceId: caller().workspace,
        appId: record.id,
        appName: params.app,
        env,
        author: caller().user,
        trace,
        name: named === "" ? null : named.slice(0, 255),
        type: uploadTypeOf(fetched.contentType, named === "" ? null : named),
        length: fetched.length,
        body: fetched.body,
        link: undefined,
      })

      if (!stored.ok) return yield* new Refused({ message: `${stored.error} (${stored.code})` })

      return { ...stored.file, ...(yield* publicNote(target)), trace }
    }),
  })

  const dataHandlers = {
    collection_list: Effect.fn("tool.collection_list")(function* (
      params: typeof CollectionList.parametersSchema.Type,
    ) {
      const { app, collection, limit, cursor, where, orderBy, search, preview } = params
      const { record, target, me } = yield* appOf(app)
      const env = yield* whereOf(app, record.id, preview)

      const page = yield* remote(
        target.list(
          env,
          readerFor(me, yield* through(app, me, "read", env, "read its data")),
          collection,
          {
            limit: limit ?? LIST_DEFAULT,
            cursor,
            maxBytes: LIST_BYTES,
            where,
            orderBy,
            search,
          },
        ),
      )

      return { ...page, trace: newTrace() }
    }),

    collection_changes: Effect.fn("tool.collection_changes")(function* (
      params: typeof CollectionChanges.parametersSchema.Type,
    ) {
      const { app, collection, since, wait, limit, preview } = params

      if (wait !== undefined && wait > CHANGES_WAIT_MAX_S)
        return yield* new Refused({
          message: `wait is 0-${CHANGES_WAIT_MAX_S}s for synchronous calls (up to ${CHANGES_TASK_WAIT_MAX_S}s when the client declares ${TASKS_EXTENSION})`,
        })

      const { record, target, me } = yield* appOf(app)
      const env = yield* whereOf(app, record.id, preview)

      const page = yield* remote(
        target.changes(env, readerFor(me, yield* through(app, me, "read", env, "read its data")), {
          collection,
          since,
          waitMs: (wait ?? 0) * 1000,
          limit: limit ?? CHANGES_DEFAULT_LIMIT,
          viewer: caller().user,
        }),
      )

      return { ...page, trace: newTrace() }
    }),

    collection_add: Effect.fn("tool.collection_add")(function* (
      params: typeof CollectionAdd.parametersSchema.Type,
    ) {
      const { app, collection, data, docs, preview, as } = params

      if ((data === undefined) === (docs === undefined)) {
        return yield* new Refused({
          message:
            "pass data (one document) or docs: [{ data }, ...] (a batch), not both and not neither",
        })
      }

      if (docs !== undefined && (params.id ?? params.author ?? params.updatedBy) !== undefined) {
        return yield* new Refused({
          message: "with docs, each document carries its own id, author and updatedBy",
        })
      }

      const one = {
        id: params.id,
        data: data ?? null,
        author: params.author,
        updatedBy: params.updatedBy,
      }

      const writes = (docs ?? [one]).map((doc): BatchWrite => ({
        ...(doc.id === undefined
          ? { op: "add", data: doc.data }
          : { op: "set", id: doc.id, data: doc.data, ifSeq: 0 }),
        author: doc.author,
        updatedBy: doc.updatedBy,
      }))

      return yield* writeBatch(app, collection, writes, preview, as, docs !== undefined)
    }),

    collection_update: Effect.fn("tool.collection_update")(function* (
      params: typeof CollectionUpdate.parametersSchema.Type,
    ) {
      const { app, collection, id, data, docs, preview, as } = params
      const single = [id, data, params.replace, params.ifSeq, params.author, params.updatedBy]

      if (docs !== undefined && single.some((value) => value !== undefined)) {
        return yield* new Refused({
          message:
            "with docs, each change carries its own id, data, replace, ifSeq, author and updatedBy: leave them out at the top",
        })
      }

      if (docs === undefined && (id === undefined || data === undefined)) {
        return yield* new Refused({
          message: "pass id and data (one document), or docs: [{ id, data }, ...] (a batch)",
        })
      }

      const one = {
        id: id ?? "",
        data: data ?? null,
        replace: params.replace,
        ifSeq: params.ifSeq,
        author: params.author,
        updatedBy: params.updatedBy,
      }

      const writes = (docs ?? [one]).map((doc): BatchWrite =>
        doc.replace === true
          ? {
              op: "set",
              id: doc.id,
              data: doc.data,
              ifSeq: doc.ifSeq,
              author: doc.author,
              updatedBy: doc.updatedBy,
            }
          : {
              op: "update",
              id: doc.id,
              patch: doc.data,
              ifSeq: doc.ifSeq,
              author: doc.author,
              updatedBy: doc.updatedBy,
            },
      )

      return yield* writeBatch(app, collection, writes, preview, as, docs !== undefined)
    }),

    collection_delete: Effect.fn("tool.collection_delete")(function* (
      params: typeof CollectionDelete.parametersSchema.Type,
    ) {
      const { app, collection, id, all, preview, as } = params
      const trace = newTrace()
      const { record, target, me } = yield* appOf(app)
      const env = yield* whereOf(app, record.id, preview)
      const by = yield* actingAs(app, env, as, me)

      yield* ownedRefusal(target, env, as, collection, ["delete"])

      if (id !== undefined && all === undefined) {
        yield* remote(target.remove(env, collection, id, by, trace))
        yield* wrote(env)

        return { deleted: 1, trace }
      }

      if (id === undefined && all === true) {
        const { deleted } = yield* remote(target.clear(env, collection, by, trace))

        yield* wrote(env)

        return { deleted, trace }
      }

      return yield* new Refused({
        message:
          "pass id to delete one document, or all: true (and no id) to delete every document in the collection",
      })
    }),
  }

  return {
    uploadHandlers,
    dataHandlers,
  }
}
