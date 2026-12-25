import { isDeviceTarget } from "../../lib/device-apps.ts"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { type Needs, queryWords, RARE_IN, typos } from "../../lib/words.ts"
import {
  BOOST_PEOPLE,
  deviceSql,
  decodeFields,
  flat,
  INDEXED_SQL,
  indexedText,
  listedOf,
  ORDER,
  type PageAsk,
  type Row,
  type Seen,
  USAGE_FULL,
  USAGE_SQL,
  WEIGHT,
  wordsOf,
} from "./directory-model.ts"

/** How many apps a search on the home page lists at most, best first. */
const SEARCH_LISTED = 1000

/** How many apps the search tool weighs, best words first, before it boosts yours and the ones many people use. */
const SEARCH_WEIGHED = 500

/** How many indexed words a word searched may begin: the ones most apps hold. */
const BEGUN = 40

/** A search's words: each with the indexed words it may mean and how sure (1 as typed, 0.8 a word it begins, 0.6 or 0.45 one or two typos
 * away, a little less when the typo is its first letter), and how many apps hold it. Two words searched may also mean one indexed word
 * run together ("number blocks": "numberblock"). */
type Meaning = { readonly word: string; readonly sure: number }

/**
 * The words the workspace's apps hold and how many apps hold each, kept in memory beside `app_words` so a search can find the words a
 * word searched begins or is a typo of without reading the index. Built on the first search; each reindex counts its app's words in and out.
 */
const makeVocabulary = (counts: Map<string, number>) => {
  let sorted: Array<string> | undefined
  let byLength: Map<number, Array<string>> | undefined

  const derive = () => {
    sorted = [...counts.keys()].toSorted()
    byLength = new Map()

    for (const word of sorted) {
      // A typo is looked for among words people type, not numbers ("expense-log-722").
      if (/[0-9]/.test(word)) continue

      const same = byLength.get(word.length)

      if (same === undefined) byLength.set(word.length, [word])
      else same.push(word)
    }

    return { sorted, byLength }
  }

  return {
    holding: (word: string) => counts.get(word) ?? 0,

    change: (words: Iterable<string>, by: 1 | -1) => {
      for (const word of words) {
        const n = (counts.get(word) ?? 0) + by

        if (n > 0) counts.set(word, n)
        else counts.delete(word)
      }

      sorted = undefined
      byLength = undefined
    },

    /** What `word` may mean; `last` when it is the last word searched, which may be only its start (a search as someone types). */
    meanings: (word: string, last: boolean): ReadonlyArray<Meaning> => {
      const found = new Map<string, number>()

      if (counts.has(word)) found.set(word, 1)

      const known = sorted !== undefined && byLength !== undefined ? { sorted, byLength } : derive()

      if (last && word.length >= 2) {
        let low = 0
        let high = known.sorted.length

        while (low < high) {
          const middle = (low + high) >> 1

          if ((known.sorted[middle] ?? "") < word) low = middle + 1
          else high = middle
        }

        const begun: Array<string> = []

        for (let i = low; known.sorted[i]?.startsWith(word) === true; i++)
          begun.push(known.sorted[i] ?? "")

        for (const b of begun
          .toSorted((x, y) => (counts.get(y) ?? 0) - (counts.get(x) ?? 0))
          .slice(0, BEGUN))
          if (!found.has(b)) found.set(b, 0.8)
      }

      // Typos only for a word nothing holds or begins: the scan reads every word of about its length.
      if (found.size === 0 && word.length >= 4 && !/[0-9]/.test(word)) {
        const most = word.length >= 8 ? 2 : 1

        for (let length = word.length - most; length <= word.length + most; length++)
          for (const near of known.byLength.get(length) ?? []) {
            const edits = typos(word, near, most)

            if (edits <= most)
              found.set(near, (edits === 1 ? 0.6 : 0.45) - (near[0] === word[0] ? 0 : 0.1))
          }
      }

      return [...found].map(([w, sure]) => ({ word: w, sure }))
    },
  }
}

type Vocabulary = ReturnType<typeof makeVocabulary>

export const openDirectorySearch = (
  sql: DurableObjectStorage["sql"],
  rows: (
    where: string,
    ...bindings: ReadonlyArray<unknown>
  ) => Effect.Effect<Array<Row>, never, HoldingTurn>,
) => {
  /** How much more each of `ids` counts for `who`: twice when theirs, up to twice more when many use it. */
  const boostsOf = Effect.fnUntraced(function* (
    ids: ReadonlyArray<string>,
    who: { readonly owner: string; readonly person: string },
  ) {
    const among = JSON.stringify(ids)

    const used = yield* (yield* sql.exec<{ app_id: string; people: number; mine: number }>(
      `SELECT app_id, COUNT(*) AS people, MAX(person = ?) AS mine FROM app_users
       WHERE app_id IN (SELECT value FROM json_each(?)) GROUP BY app_id`,
      who.person,
      among,
    )).toArray()

    const owned = yield* (yield* sql.exec<{ id: string }>(
      "SELECT id FROM apps WHERE owner = ? AND id IN (SELECT value FROM json_each(?))",
      who.owner,
      among,
    )).toArray()

    const people = new Map(used.map((u) => [u.app_id, u.people] as const))
    const made = new Set(owned.map((o) => o.id))
    const ran = new Set(used.filter((u) => u.mine === 1).map((u) => u.app_id))

    return new Map(
      [...new Set([...people.keys(), ...made])].map((id) => {
        const n = people.get(id) ?? 0
        const others = n - (ran.has(id) ? 1 : 0)

        const uses = [
          made.has(id) ? "you made it" : ran.has(id) ? "you use it" : "",
          others > 0
            ? `${others} ${ran.has(id) ? "other " : ""}${others === 1 ? "person uses" : "people use"} it`
            : "",
        ]
          .filter((u) => u !== "")
          .join("; ")

        return [
          id,
          {
            boost:
              1 +
              (made.has(id) || ran.has(id) ? 1 : 0) +
              Math.min(1, Math.log2(1 + n) / Math.log2(1 + BOOST_PEOPLE)),
            uses,
          },
        ] as const
      }),
    )
  })

  let vocabulary: Vocabulary | undefined

  const vocabularyNow = Effect.fnUntraced(function* () {
    if (vocabulary !== undefined) return vocabulary

    const counted = yield* (yield* sql.exec<{ word: string; n: number }>(
      "SELECT word, COUNT(*) AS n FROM app_words WHERE word != '' GROUP BY word",
    )).toArray()

    vocabulary = makeVocabulary(new Map(counted.map((c) => [c.word, c.n] as const)))

    return vocabulary
  })

  /** Index the app's words again, from its record and its entry: after either changes. */
  const reindex = Effect.fn("Directory.reindex")(function* (appId: string) {
    const [row] = yield* rows("WHERE a.id = ?", appId)

    const before = (yield* (yield* sql.exec<{ word: string }>(
      "SELECT word FROM app_words WHERE app_id = ? AND word != ''",
      appId,
    )).toArray()).map((w) => w.word)

    yield* sql.exec("DELETE FROM app_words WHERE app_id = ?", appId)
    vocabulary?.change(before, -1)

    if (row === undefined) {
      yield* sql.exec("DELETE FROM app_indexed WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM app_users WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM app_opens WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM device_apps WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM app_pins WHERE app_id = ?", appId)
      yield* sql.exec("DELETE FROM app_collection_items WHERE app_id = ?", appId)

      return
    }

    yield* sql.exec(
      `INSERT INTO app_indexed (app_id, text) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET text = excluded.text`,
      appId,
      indexedText(row),
    )

    const found = [...wordsOf(row, row.fields === null ? undefined : decodeFields(row.fields))]

    // An app with no words to find it by still gets a row (the empty word, which no search asks for): builds before app_indexed
    // take an app with no row as never indexed, and would index it again and again.
    const words: ReadonlyArray<readonly [string, number]> = found.length === 0 ? [["", 0]] : found

    yield* sql.exec(
      `INSERT INTO app_words (word, app_id, weight) VALUES ${words.map(() => "(?, ?, ?)").join(", ")}`,
      ...words.flatMap(([word, weight]) => [word, appId, weight]),
    )
    vocabulary?.change(
      found.map(([word]) => word),
      1,
    )
  })

  /**
   * The apps holding the words of `query`, the ones holding the most first, then by score: each word searched counts its best indexed
   * meaning, as much as the app holds it (WEIGHT) × how sure the meaning is × how rare (fewer apps holding it count more). `hit` says
   * the app holds a rare one (in under 1 in RARE_IN apps, in its name, description or a field's name; or in at most 2 apps anywhere), what
   * the search tool needs to list an app. `within` limits it to some apps (SQL over `a`, the apps table); SQLite reads every app holding
   * a word, and only the best `most` reach JavaScript.
   */
  const matched = Effect.fnUntraced(function* (
    query: string,
    most: number,
    within?: { readonly where: string; readonly bindings: ReadonlyArray<unknown> },
  ) {
    const words = queryWords(query)

    if (words.length === 0) return { words, apps: [] }

    const known = yield* vocabularyNow()

    const [counted] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM apps",
    )).toArray()

    const total = counted?.n ?? 0
    const rare = Math.max(2, Math.ceil(total / RARE_IN))

    const meant = words.map((w, i) => ({
      covers: [i],
      means: known.meanings(w, i === words.length - 1),
    }))

    for (let i = 0; i + 1 < words.length; i++) {
      const together = known.meanings(`${words[i]}${words[i + 1]}`, i + 2 === words.length)

      if (together.length > 0) meant.push({ covers: [i, i + 1], means: together })
    }

    // (indexed word, the word searched it stands for, what it counts per weight, the weight that makes it a rare hit, how sure).
    const counts = meant.flatMap(({ covers, means }) => {
      const holding = Math.min(
        total,
        means.reduce((n, m) => n + known.holding(m.word), 0),
      )

      const idf = 1 + Math.log((total + 1) / (holding + 1))
      const need = holding <= 2 ? WEIGHT.line : holding <= rare ? WEIGHT.field : 99
      // A word run together from two searched counts half for each, and a fifth more for being found whole.
      const share = covers.length === 1 ? 1 : 1.2 / covers.length

      return means.flatMap((m) =>
        covers.map((i) => [m.word, i, m.sure * idf * share, need, m.sure] as const),
      )
    })

    if (counts.length === 0) return { words, apps: [] }

    const apps = yield* (yield* sql.exec<{
      id: string
      name: string
      title: string | null
      covered: number
      score: number
      hit: number
    }>(
      `WITH m (word, qi, s, need, sure) AS (VALUES ${counts.map(() => "(?, ?, ?, ?, ?)").join(", ")}),
       per AS (SELECT w.app_id, m.qi, MAX(w.weight * m.s) AS best, MAX(w.weight * m.sure >= m.need) AS hit
         FROM app_words w JOIN m ON m.word = w.word
         ${within === undefined ? "" : `JOIN apps a ON a.id = w.app_id WHERE ${within.where}`}
         GROUP BY w.app_id, m.qi)
       SELECT per.app_id AS id, a.name, d.title, COUNT(*) AS covered, SUM(per.best) AS score, MAX(per.hit) AS hit
       FROM per JOIN apps a ON a.id = per.app_id LEFT JOIN directory d ON d.app_id = a.id
       GROUP BY per.app_id ORDER BY covered DESC, hit DESC, score DESC LIMIT ?`,
      ...counts.flat(),
      ...(within?.bindings ?? []),
      most,
    )).toArray()

    return { words, apps }
  })

  /** How much `person` uses each of `ids` (usage), when they're known: a search ranks their own apps higher. */
  const usageOf = Effect.fnUntraced(function* (person: string | null, ids: ReadonlyArray<string>) {
    if (person === null || ids.length === 0) return new Map<string, number>()

    return new Map(
      (yield* (yield* sql.exec<{ app_id: string; used: number }>(
        `SELECT o.app_id, ${USAGE_SQL} AS used FROM app_opens o WHERE o.person = ? AND o.app_id IN (SELECT value FROM json_each(?))`,
        person,
        JSON.stringify(ids),
      )).toArray()).map((o) => [o.app_id, o.used] as const),
    )
  })

  /**
   * The apps the home page lists for `query`, best first: those holding the most of its words (at least half), each scoring at least a
   * quarter of the best, an app named what was searched first; the ones many people opened rank higher among those that match as well.
   */
  const searched = Effect.fnUntraced(function* (
    query: string,
    within: { readonly where: string; readonly bindings: ReadonlyArray<unknown> },
    person: string | null,
  ) {
    const { words, apps } = yield* matched(query, SEARCH_LISTED, within)
    const most = apps[0]?.covered ?? 0

    if (most === 0 || most * 2 < words.length) return []

    const kept = apps.filter((a) => a.covered === most)

    const opened = new Map(
      (yield* (yield* sql.exec<{ app_id: string; n: number }>(
        `SELECT app_id, COUNT(*) AS n FROM app_opens WHERE app_id IN (SELECT value FROM json_each(?)) GROUP BY app_id`,
        JSON.stringify(kept.map((k) => k.id)),
      )).toArray()).map((o) => [o.app_id, o.n] as const),
    )

    const yours = yield* usageOf(
      person,
      kept.map((k) => k.id),
    )

    const ranked = kept
      .map((k) => ({
        id: k.id,
        name: k.name,
        title: k.title,
        score:
          k.score *
          (1 + Math.min(1, Math.log2(1 + (opened.get(k.id) ?? 0)) / Math.log2(1 + BOOST_PEOPLE))) *
          (1 + Math.min(1, (yours.get(k.id) ?? 0) / USAGE_FULL)),
      }))
      .toSorted((x, y) => y.score - x.score)

    const top = ranked[0]?.score ?? 0
    const best = ranked.filter((r) => r.score * 4 >= top)

    const exact = (r: { readonly name: string; readonly title: string | null }) =>
      flat(r.name) === flat(query) || (r.title !== null && flat(r.title) === flat(query))

    const named = best.filter(exact)

    return [...named, ...best.filter((r) => !exact(r))].map((r) => r.id)
  })

  /** Up to `limit` apps whose words aren't indexed from their name and description as they are now. */
  const unindexed = Effect.fnUntraced(function* (limit: number) {
    return (yield* (yield* sql.exec<{ id: string }>(
      `SELECT a.id FROM apps a LEFT JOIN directory d ON d.app_id = a.id LEFT JOIN app_indexed i ON i.app_id = a.id
       WHERE i.text IS NULL OR i.text != ${INDEXED_SQL} LIMIT ?`,
      limit,
    )).toArray()).map((r) => r.id)
  })

  /** Up to `limit` apps that haven't sent an entry yet. */
  const unentered = Effect.fnUntraced(function* (limit: number) {
    return (yield* (yield* sql.exec<{ id: string }>(
      "SELECT a.id FROM apps a LEFT JOIN directory d ON d.app_id = a.id WHERE d.app_id IS NULL LIMIT ?",
      limit,
    )).toArray()).map((r) => r.id)
  })

  /** A page of the apps `ask` names; a search ranks the ones `person` (an email, when known) uses most higher (usage). */
  const page = Effect.fn("Directory.page")(function* (ask: PageAsk, person: string | null) {
    const catClause =
      ask.category === undefined
        ? ""
        : " AND EXISTS (SELECT 1 FROM directory dc WHERE dc.app_id = a.id AND dc.category = ?)"

    const catBindings = ask.category === undefined ? [] : [ask.category]

    const personal = person !== null ? ask.filter : undefined

    const constraints = {
      pinned: " AND EXISTS (SELECT 1 FROM app_pins p WHERE p.person = ? AND p.app_id = a.id)",
      new: " AND NOT EXISTS (SELECT 1 FROM app_opens o WHERE o.person = ? AND o.app_id = a.id)",
      recent: " AND EXISTS (SELECT 1 FROM app_opens o WHERE o.person = ? AND o.app_id = a.id)",
    }

    const constraint = isDeviceTarget(personal)
      ? ` AND EXISTS(SELECT 1 FROM directory d WHERE d.app_id=a.id AND (${deviceSql[personal]}))`
      : personal
        ? constraints[personal]
        : ""

    const scope = ask.outsideCollection ?? ask.collection

    const collection =
      scope === undefined
        ? ""
        : ` AND ${ask.outsideCollection ? "NOT " : ""}EXISTS (
      SELECT 1 FROM app_collection_items i JOIN app_collections c ON c.id=i.collection_id
      WHERE c.person=? AND c.id=? AND i.app_id=a.id)`

    const within = {
      where: `(? = '' OR a.owner = ?) AND ${ask.seen.where}${catClause}${constraint}${collection}`,
      bindings: [
        ask.owner ?? "",
        ask.owner ?? "",
        ...ask.seen.bindings,
        ...catBindings,
        ...(personal && !isDeviceTarget(personal) && person !== null ? [person] : []),
        ...(scope === undefined ? [] : [person ?? "", scope]),
      ],
    }

    const recent =
      (personal === "recent" || (ask.outsideCollection && !ask.q.trim())) && person !== null

    const order = recent
      ? "(SELECT o.last FROM app_opens o WHERE o.app_id = a.id AND o.person = ?) DESC, a.name"
      : ORDER[ask.sort]

    if (ask.q.trim() === "") {
      const [counted] = yield* (yield* sql.exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM apps a WHERE ${within.where}`,
        ...within.bindings,
      )).toArray()

      const shown = yield* rows(
        `WHERE ${within.where} ORDER BY ${order} LIMIT ? OFFSET ?`,
        ...within.bindings,
        ...(recent ? [person] : []),
        ask.limit,
        ask.offset,
      )

      return { apps: shown.map(listedOf), total: counted?.n ?? 0 }
    }

    const found = yield* searched(ask.q, within, person)

    // Most used (the default) lists a search best first, the ones many people opened ranking higher; another sort orders what matched.
    if (ask.sort === "people" && !recent) {
      const ids = found.slice(ask.offset, ask.offset + ask.limit)

      const listed = new Map(
        (yield* rows("WHERE a.id IN (SELECT value FROM json_each(?))", JSON.stringify(ids))).map(
          (r) => [r.id, listedOf(r)] as const,
        ),
      )

      return {
        apps: ids.flatMap((id) => {
          const app = listed.get(id)

          return app === undefined ? [] : [app]
        }),
        total: found.length,
      }
    }

    const shown = yield* rows(
      `WHERE a.id IN (SELECT value FROM json_each(?)) ORDER BY ${order} LIMIT ? OFFSET ?`,
      JSON.stringify(found),
      ...(recent ? [person] : []),
      ask.limit,
      ask.offset,
    )

    return { apps: shown.map(listedOf), total: found.length }
  })

  /**
   * A page of the apps an agent's picker lists (Settings, Agents; the consent page): those `seen` names whose name, description or
   * owner holds `q` as typed, by name, with how many there are. A plain match, not the search's ranking: a person picking types
   * part of a name and expects every app that holds it.
   */
  const picks = Effect.fn("Directory.picks")(function* (ask: {
    readonly q: string
    readonly offset: number
    readonly limit: number
    readonly seen: Seen
  }) {
    const typed = ask.q.trim().toLowerCase()
    const like = `%${typed.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

    const where = `${ask.seen.where} AND (? = '' OR lower(a.name) LIKE ? ESCAPE '\\' OR lower(COALESCE(d.title, '')) LIKE ? ESCAPE '\\' OR lower(a.description) LIKE ? ESCAPE '\\' OR lower(a.owner) LIKE ? ESCAPE '\\')`
    const bindings = [...ask.seen.bindings, typed, like, like, like, like]

    const [counted] = yield* (yield* sql.exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM apps a LEFT JOIN directory d ON d.app_id = a.id WHERE ${where}`,
      ...bindings,
    )).toArray()

    const shown = yield* rows(
      `WHERE ${where} ORDER BY lower(COALESCE(d.title, a.name)), a.name LIMIT ? OFFSET ?`,
      ...bindings,
      ask.limit,
      ask.offset,
    )

    return { apps: shown.map(listedOf), total: counted?.n ?? 0 }
  })

  /**
   * The few apps best matching `query`, best first: those with a rare word for the search tool, those with
   * any for code mode's workspace.search (a function many apps have, like send, still finds some). Given `who`, an app that is theirs
   * (they made it or use it) scores twice, and one many people use up to twice more (BOOST_PEOPLE or more): in a workspace of 100,000
   * apps, the expenses app everyone uses outranks the dozens of look-alikes that hold the same words.
   */
  const find = Effect.fn("Directory.find")(function* (
    query: string,
    limit: number,
    seen: Seen,
    needs: Needs = "rare",
    who?: { readonly owner: string; readonly person: string },
  ) {
    const { words, apps } = yield* matched(query, SEARCH_WEIGHED, seen)

    // Yours count twice, so the ones the best SEARCH_WEIGHED by their words alone left out are weighed too.
    const yours =
      who === undefined
        ? []
        : (yield* matched(query, SEARCH_WEIGHED, {
            where: `(a.owner = ? OR a.id IN (SELECT app_id FROM app_users WHERE person = ?)) AND ${seen.where}`,
            bindings: [who.owner, who.person, ...seen.bindings],
          })).apps

    const weighed = [...new Map([...apps, ...yours].map((a) => [a.id, a] as const)).values()]

    const boosts =
      who === undefined
        ? new Map<string, { readonly boost: number; readonly uses: string }>()
        : yield* boostsOf(
            weighed.map((a) => a.id),
            who,
          )

    // An app is found by a rare word it holds (`hit`), or, when it is yours or many people use it, by holding every word searched.
    const scored = weighed.flatMap((a) => {
      const boost = boosts.get(a.id)?.boost ?? 1
      const found = needs === "any" || a.hit === 1 || (boost > 1 && a.covered === words.length)

      return found && a.score > 0 ? [{ id: a.id, score: a.score * boost }] : []
    })

    const sorted = scored.toSorted((x, y) => y.score - x.score)
    const top = sorted[0]?.score ?? 0

    const best = sorted
      .filter((m) => m.score * 2 >= top)
      .slice(0, limit)
      .map((m) => m.id)

    if (best.length === 0) return []

    const found = new Map(
      (yield* rows(`WHERE a.id IN (${best.map(() => "?").join(", ")})`, ...best)).map((r) => [
        r.id,
        listedOf(r),
      ]),
    )

    return best.flatMap((id) => {
      const app = found.get(id)

      return app === undefined ? [] : [{ ...app, uses: boosts.get(id)?.uses ?? null }]
    })
  })

  return { reindex, unindexed, unentered, page, picks, find }
}
