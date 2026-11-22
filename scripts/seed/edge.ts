// What `bun run seed --edge` adds to the seeded workspace: the extremes its pages have to hold. Names at each limit and one
// character long, scripts other than Latin (right to left too), emoji, markup that must stay text, long lists (people,
// groups, apps, tokens, calls, asks), one person in every group, a connection with 150 tools and one with none, a maze of
// levels, and more workspaces. Every value here is one the platform accepts; the limits are in model.ts and people.ts
// (a person's name 100 characters, an email 64@190, a group's or app's name 40, a connection's 30, a token's label 60).
import type { SeedApp } from "./apps.ts"

export type EdgePerson = {
  readonly email: string
  /** Unset: invited by email alone, so the pages show the email. */
  readonly name?: string
  readonly role: "admin" | "member"
  readonly status: "active" | "invited" | "removed"
}

const at = (local: string) => `${local}@acme.test`

export const POLLY = at("polly")

export const LONG_NAME =
  "Maximilianna Alexandrinna Theodora Wilhelmina von Hohenzollern-Sigmaringen Fitzgerald-Montgomery III"

export const LONG_EMAIL = `${"maximiliana.alexandrina.theodora.wilhelmina.hohenzollern.the3rd".slice(0, 64)}@subsidiary.international-holdings.acme.test`

export const RTL = at("mohammed")

export const NO_SPACES = at("supercali")

const CURATED: ReadonlyArray<EdgePerson> = [
  { email: LONG_EMAIL, name: LONG_NAME, role: "admin", status: "active" },
  { email: at("q"), name: "Q", role: "member", status: "active" },
  { email: at("nameless"), role: "member", status: "invited" },
  { email: at("wang"), name: "王小明", role: "member", status: "active" },
  { email: at("yamada"), name: "山田 太郎", role: "member", status: "active" },
  { email: at("minjun"), name: "김민준", role: "member", status: "active" },
  { email: RTL, name: "محمد عبد الله الفلاني", role: "admin", status: "active" },
  { email: at("sarah.cohen"), name: "שרה כהן", role: "member", status: "active" },
  { email: at("unicorn"), name: "🦄 Unicorn Ops 🚀", role: "member", status: "active" },
  { email: at("family"), name: "👩‍👩‍👧‍👦 The Family Account", role: "member", status: "active" },
  { email: at("zalgo"), name: "Z̴̢̛a̵̡l̷̨g̸̛o̶̢ T̷e̴s̵t̶", role: "member", status: "active" },
  { email: at("script"), name: '<script>alert("hi")</script>', role: "member", status: "active" },
  {
    email: at("bobby.tables"),
    name: "Robert'); DROP TABLE people;--",
    role: "member",
    status: "active",
  },
  {
    email: at("amp"),
    name: "Ben &amp; Jerry <b>Bold</b> \"Quoted\" 'Single'",
    role: "member",
    status: "active",
  },
  {
    email: NO_SPACES,
    name: "Supercalifragilisticexpialidocious-Antidisestablishmentarianism-Floccinaucinihilipilification",
    role: "member",
    status: "active",
  },
  { email: at("alex.kim"), name: "Alex Kim", role: "member", status: "active" },
  { email: at("alexander.kim"), name: "Alex Kim", role: "member", status: "active" },
  {
    email: "joe+openbelt.testing@mail.eu.acme.test",
    name: "Joe Plus-Address",
    role: "member",
    status: "active",
  },
  { email: at("same.as.email"), name: "same.as.email@acme.test", role: "member", status: "active" },
  { email: at("spaces"), name: "  Lots   Of    Spaces  ", role: "member", status: "active" },
  { email: at("polly"), name: "Polly Groupwell", role: "member", status: "active" },
  { email: at("ronan"), name: "Ronan Departed", role: "member", status: "removed" },
  { email: at("jose"), name: "José Ñúñez-Çelik Ørsted", role: "member", status: "active" },
]

const FIRST = [
  "Aaliyah",
  "Bram",
  "Chiara",
  "Dmitri",
  "Esme",
  "Farid",
  "Greta",
  "Hiroshi",
  "Ines",
  "Jonas",
  "Kalani",
  "Liam",
  "Mei",
  "Nikolai",
  "Olu",
  "Priya",
  "Rafael",
  "Saoirse",
  "Tomás",
  "Ugo",
] as const

const LAST = [
  "Abara",
  "Bergström",
  "Castillo",
  "Dubois",
  "Eriksen",
  "Fontaine",
  "Gallagher",
  "Horvat",
  "Ivanova",
] as const

const ascii = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()

/** A long list: 180 people, every 9th an admin, every 12th still invited, every 15th removed. */
export const CROWD: ReadonlyArray<EdgePerson> = FIRST.flatMap((first, i) =>
  LAST.map((last, j): EdgePerson => {
    const n = i * LAST.length + j

    return {
      email: at(`${ascii(first)}.${ascii(last)}`),
      name: `${first} ${last}`,
      role: n % 9 === 4 ? "admin" : "member",
      status: n % 15 === 7 ? "removed" : n % 12 === 5 ? "invited" : "active",
    }
  }),
)

export const EDGE_PEOPLE: ReadonlyArray<EdgePerson> = [...CURATED, ...CROWD]

const activeOf = (people: ReadonlyArray<EdgePerson>) =>
  people.flatMap((p) => (p.status === "active" ? [p.email] : []))

const active = activeOf(EDGE_PEOPLE)

const crowdActive = activeOf(CROWD)

const NATO = [
  "alfa",
  "bravo",
  "charlie",
  "delta",
  "echo",
  "foxtrot",
  "golf",
  "hotel",
  "india",
  "juliett",
  "kilo",
  "lima",
  "mike",
  "november",
  "oscar",
  "papa",
  "quebec",
  "romeo",
  "sierra",
  "tango",
  "uniform",
  "victor",
  "whiskey",
  "xray",
  "yankee",
  "zulu",
] as const

export type EdgeGroup = { readonly name: string; readonly members: ReadonlyArray<string> }

/** A group, with Polly in it: she's in every group but the empty one, so her person page lists 34. */
const group = (name: string, members: ReadonlyArray<string>): EdgeGroup => ({
  name,
  members: [...new Set([...members, POLLY])],
})

export const EDGE_GROUPS: ReadonlyArray<EdgeGroup> = [
  group("platform-reliability-and-infrastructure", [LONG_EMAIL, at("q"), RTL]),
  group("x", [at("q")]),
  group("2026", crowdActive.slice(0, 12)),
  group("all-hands", active),
  group("solo", [at("unicorn")]),
  { name: "empty-on-purpose", members: [] },
  group("eng-frontend", crowdActive.slice(10, 25)),
  group("eng-backend", crowdActive.slice(20, 40)),
  group("eng-backend-db", crowdActive.slice(35, 42)),
  ...NATO.map((n, i) =>
    group(
      `squad-${n}`,
      crowdActive.filter((_, k) => k % NATO.length === i),
    ),
  ),
]

type Level = "none" | "read" | "all"

export type EdgeConnection = {
  readonly name: string
  readonly catalog: string
  readonly credential: "workspace" | "person"
  readonly everyone: Level
  readonly groups: Readonly<Record<string, Level>>
  readonly people: Readonly<Record<string, Level>>
  readonly disabled: ReadonlyArray<string>
  readonly markedRead: ReadonlyArray<string>
}

const LEVELS: ReadonlyArray<Level> = ["none", "read", "all"]

export const WAREHOUSE = "enterprise-data-warehouse-prod"

export const MAZE = "access-maze"

export const EDGE_CONNECTIONS: ReadonlyArray<EdgeConnection> = [
  {
    name: WAREHOUSE,
    catalog: "warehouse",
    credential: "workspace",
    everyone: "read",
    groups: { "squad-alfa": "all", "2026": "none" },
    people: { [LONG_EMAIL]: "all" },
    disabled: ["delete_accounts", "delete_invoices", "merge_customers"],
    markedRead: ["export_orders"],
  },
  {
    name: "x",
    catalog: "tiny",
    credential: "workspace",
    everyone: "all",
    groups: {},
    people: {},
    disabled: [],
    markedRead: [],
  },
  {
    name: "zero-tools",
    catalog: "empty",
    credential: "workspace",
    everyone: "read",
    groups: {},
    people: {},
    disabled: [],
    markedRead: [],
  },
  {
    name: MAZE,
    catalog: "maze",
    credential: "workspace",
    everyone: "none",
    groups: Object.fromEntries(
      EDGE_GROUPS.map((g, i) => [g.name, LEVELS[i % LEVELS.length] ?? "none"]),
    ),
    people: Object.fromEntries(
      crowdActive
        .slice(0, 25)
        .map((email, i) => [email, LEVELS[(i + 1) % LEVELS.length] ?? "none"]),
    ),
    disabled: ["delete_report"],
    markedRead: ["run_query"],
  },
]

export const EDGE_TOKENS: ReadonlyArray<{ readonly label: string; readonly days?: number }> = [
  { label: "A token label that is exactly sixty characters long, really!" },
  { label: "x" },
  { label: "🔑 Emoji token 🚀" },
  { label: "東京のノートパソコン" },
  { label: "<b>not bold</b> & friends", days: 7 },
  { label: "Expires tomorrow", days: 1 },
  { label: "Lasts a year", days: 365 },
  ...Array.from({ length: 18 }, (_, i) => {
    const label = `Laptop ${String(i + 1).padStart(2, "0")}`

    const days = [undefined, 30, 90, 365][i % 4]

    return days === undefined ? { label } : { label, days }
  }),
]

/** A long note, as someone pastes a paragraph into an ask. */
const ESSAY = Array.from(
  { length: 12 },
  () => "I need this for the quarterly board pack, and the finance team said to ask here first.",
).join(" ")

export const EDGE_ASKS: ReadonlyArray<readonly [email: string, connection: string, note: string]> =
  [
    [at("q"), WAREHOUSE, ESSAY],
    [RTL, WAREHOUSE, "أحتاج هذا لتقرير الربع"],
    [at("unicorn"), WAREHOUSE, "🙏🙏🙏"],
    [at("script"), WAREHOUSE, '<img src=x onerror=alert("ask")>'],
    ...crowdActive
      .slice(40, 80)
      .map(
        (email, i) =>
          [
            email,
            i % 2 === 0 ? WAREHOUSE : MAZE,
            i % 3 === 0 ? "" : `For report #${i + 1}`,
          ] as const,
      ),
  ]

/** Agents' calls: crowd members calling tools they may and may not, so Events pages through hundreds. */
export const EDGE_CALLS: ReadonlyArray<readonly [email: string, tool: string]> = crowdActive
  .slice(0, 60)
  .flatMap((email, i) => [
    [email, `${WAREHOUSE}.list_orders`] as const,
    [email, `${WAREHOUSE}.${i % 2 === 0 ? "delete_accounts" : "create_invoices"}`] as const,
    [email, `${MAZE}.${i % 3 === 0 ? "write_report" : "read_report"}`] as const,
    [email, "x.ping"] as const,
  ])

/** More workspaces you're in, one at the longest name. */
export const EDGE_WORKSPACES = [
  "initech",
  "hooli",
  "northwind-traders-international-holdings",
  "z",
  "umbrella",
  "piedpiper",
] as const

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c)

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:2rem;max-width:60rem}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #8884;padding:.25rem .5rem;text-align:left}</style>
</head><body><h1>${esc(title)}</h1>
${body}
</body></html>
`

const app = (
  name: string,
  by: string,
  title: string,
  description: string | undefined,
  body = "<p>An app the edge seed made.</p>",
): SeedApp => ({
  app: name,
  by,
  files: [
    { path: "index.html", content: page(title, body) },
    {
      path: "openbelt.json",
      content: `${JSON.stringify(description === undefined ? {} : { description }, null, 2)}\n`,
    },
  ],
})

const LONG_DESCRIPTION =
  "Every metric the quarterly business review needs in one view: revenue by region and product line, churn and expansion, the pipeline by stage, hiring against plan, and the board's open questions, each with the query behind it and who owns the number, refreshed each morning before the leadership sync."

const rows = Array.from(
  { length: 2000 },
  (_, i) =>
    `<tr><td>${i + 1}</td><td>Order ${String(100000 + i)}</td><td>${["Open", "Shipped", "Returned"][i % 3]}</td><td>$${((i * 37) % 9000) / 100}</td></tr>`,
).join("")

const ADJECTIVES = [
  "daily",
  "team",
  "quick",
  "shared",
  "weekly",
  "smart",
  "tiny",
  "big",
  "open",
  "night",
] as const

const NOUNS = ["standup", "tracker", "planner", "board", "notes"] as const

/** 50 more apps, so the gallery pages and search have something to page through. */
const GALLERY: ReadonlyArray<SeedApp> = ADJECTIVES.flatMap((adjective, i) =>
  NOUNS.map((noun, j) => {
    const owner = crowdActive[(i * NOUNS.length + j) % crowdActive.length] ?? POLLY

    return app(
      `${adjective}-${noun}`,
      owner,
      `${adjective[0]?.toUpperCase()}${adjective.slice(1)} ${noun}`,
      `The ${adjective} ${noun} for squad ${NATO[(i + j) % NATO.length]}`,
    )
  }),
)

export const EDGE_APPS: ReadonlyArray<SeedApp> = [
  app(
    "quarterly-business-review-dashboard-2026",
    LONG_EMAIL,
    "Quarterly business review dashboard 2026",
    LONG_DESCRIPTION,
  ),
  app("x", at("q"), "X", ""),
  app("no-description", POLLY, "No description", undefined),
  app(
    "unicode-showcase",
    RTL,
    "Unicode 🌍 世界 مرحبا שלום",
    "مرحبا بالعالم, mixed right-to-left and left-to-right text, 日本語, 한국어 and emoji 🎉👩‍👩‍👧‍👦",
  ),
  app(
    "markup-in-description",
    at("script"),
    "<i>Markup</i> in the title",
    '<img src=x onerror=alert("description")> & "quotes" & <b>tags</b> stay text',
  ),
  app(
    "long-table",
    NO_SPACES,
    "Two thousand orders",
    "A page with a 2,000-row table",
    `<table><thead><tr><th>#</th><th>Order</th><th>Status</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>`,
  ),
  app("orphaned-app", at("ronan"), "Orphaned app", "Its owner was removed from the workspace"),
  ...GALLERY,
]
