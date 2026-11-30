import * as Schema from "effect/Schema"

/** On a response refusing check_app's browser an app outside its check: the app refused (check.ts lists it in the report's errors). */
export const OUTSIDE_CHECK_HEADER = "x-openbelt-outside-check"

/** How check_app checks a page that uses `other`: both apps in one preview environment, `other` with its live data. */
const checkTogether = (checked: string, other: string) =>
  `To check a page that uses "${other}", put both apps in one preview: deploy_app({ app: "${checked}", preview: "<env>", keep_others: true }) and deploy_app({ app: "${other}", preview: "<env>", keep_others: true, seed: "live" }) (by its owner, if that isn't you), then check_app({ app: "${checked}", preview: "<env>" }).`

/** What check_app's browser is told when its page reaches app `app`, outside `scope` (the apps its check reaches, the checked app first). */
export const outsideCheck = (scope: ReadonlyArray<string>, app: string) =>
  `check_app reaches only ${scope.map((name) => `"${name}"`).join(", ")}: the app it checks, and in a preview, that preview's other apps. So "${app}" was refused, and nothing was read or changed. ${checkTogether(scope[0] ?? "<app>", app)}`

/** What check_app's browser is told on a host its check holds no session for (another app's, or the workspace's). */
export const strayCheck = (host: string) =>
  `check_app's browser opened ${host}, which this check holds no session for, so it was refused and nothing was read or changed: check_app reaches only the app it checks, and in a preview, that preview's other apps. ${checkTogether("<app>", "<other app>")}`

export const KEYS = [
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
] as const

export const MODIFIERS = ["Shift", "Control", "Alt", "Meta"] as const

export const CHECK_ACTIONS = [
  "click",
  "fill",
  "type",
  "select",
  "check",
  "uncheck",
  "hover",
  "drag",
  "scroll",
  "press",
  "wait",
  "expect",
  "eval",
  "goto",
  "upload",
] as const

const PERSON = /^[a-z0-9-]{1,30}$/

export const PersonName = Schema.String.check(
  Schema.isPattern(PERSON, {
    description: 'A test person: 1-30 lowercase letters, digits and dashes, e.g. "alice"',
  }),
)

export const testEmail = (name: string, app: string) => `${name}@${app}.test`

export const testName = (name: string) =>
  name
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")

export const TEST_PEOPLE_LIVE = 'test people work in previews: deploy with preview: "<env>"'

const SAVED = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/

export const CheckStep = Schema.Struct({
  as: Schema.optionalKey(PersonName).annotate({
    description:
      "Which test person's browser the step runs in (one of people). Default: the first person.",
  }),
  save: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(SAVED, { description: 'a name like "pollId": letters, digits and _' }),
    ),
  ).annotate({
    description:
      "eval, expect, wait: keep the step's result (eval's return value, else the element's text) as this name; later steps use it as {{name}} in any of their strings",
  }),
  action: Schema.Literals(CHECK_ACTIONS).annotate({
    description:
      'click, hover: the element at selector. fill: set the field at selector (input, textarea, contenteditable; date, time, color and range inputs too) to value as a script does, firing input and change but pressing no keys, then check it holds value (FAILED with what it holds if not). type: click into the field and type value key by key after what it holds, for when keystrokes matter (key handlers, autocomplete; "\\n" presses Enter). select: choose the option of the <select> at selector whose value, or else label, is value (fires input and change). check / uncheck: tick or untick the checkbox or radio at selector (or its label) with a click. drag: drag selector onto the element at to, with the mouse (HTML5 drag events for a draggable element), grabbing it where no control inside it is; it warns when nothing in the page moved, so follow it with expect. scroll: selector into view, or the page to value "top" or "bottom". press: a key to whatever has focus (value: Enter, Tab, Escape, an arrow key, or one character, after modifiers if any: "Shift+Enter", "Control+a"). wait: until selector is in state (default visible), for ms, or until assert is true. expect: assert about selector (text, textIncludes, value, count, visible, checked, attr), retrying for up to ms; or, with status and no selector, about the page\'s last data request (status: 403 for a rule denial). eval: run script in the page; its JSON result is in the step\'s line, and in assert as result (a thrown error is result, with its status and rule, when the step has an assert). goto: open value, a path inside the app (e.g. "admin.html"), or another app\'s page in a preview environment ("/a/<app>/_preview/<env>/"). upload: choose files for the file input at selector (hidden or not) as a person picking them, then fire input and change; value names them, comma-separated ("photo.png", "receipt.pdf,scan.jpg"), and OpenBelt makes each to fit: a real image for .png, .jpg, .webp and .gif, a one-page PDF for .pdf, text for .txt, .csv and .md, else random bytes; "deck.pdf:20MB" makes it that size (up to 200MB). To act as someone, use people and as, not a sign-in page.',
  }),
  selector: Schema.optionalKey(Schema.String).annotate({
    description:
      'Which element: CSS as document.querySelectorAll takes it (e.g. "#list li:nth-child(2) button", ".card:has(.badge)"), or text=Label for the innermost element whose text contains Label (e.g. "text=Save"). Playwright\'s forms work too: :has-text("Buy") and :text-is("Buy") on a part ("li:has-text(\'Milk\') .del"), >> to look inside what the part before found ("#list >> text=Milk >> nth=0"), role=button[name="Save"], label=Email, placeholder=Search. Actions and expect use the first visible match; a match that only shows on hover is hovered into view first.',
  }),
  value: Schema.optionalKey(Schema.String).annotate({
    description:
      'fill: what the field should hold ("" empties it; a date "2026-10-26", a time "09:30", a color "#ff8800"). type: the text to type. select: the option\'s value or label. press: the key or chord. scroll: "top" or "bottom". goto: the path. upload: the file names, comma-separated, each with :<size> if it matters ("photo.png", "big.pdf:20MB"). expect: the field\'s current value.',
  }),
  to: Schema.optionalKey(Schema.String).annotate({
    description: "drag: where to drop it, a selector",
  }),
  state: Schema.optionalKey(
    Schema.Literals(["visible", "hidden", "attached", "detached"]),
  ).annotate({
    description:
      "wait: visible (default; some match is shown), hidden (none shown, or none at all), attached (some match, shown or not), detached (no match at all)",
  }),
  text: Schema.optionalKey(Schema.String).annotate({
    description: "expect: the element's exact visible text (trimmed, whitespace collapsed)",
  }),
  textIncludes: Schema.optionalKey(Schema.String).annotate({
    description: "expect: text the element's visible text contains",
  }),
  count: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: "expect: how many elements match selector, shown or not (0: none)",
  }),
  visible: Schema.optionalKey(Schema.Boolean).annotate({
    description: "expect: whether the element is shown (false also holds when nothing matches)",
  }),
  checked: Schema.optionalKey(Schema.Boolean).annotate({
    description: "expect: whether the element, a checkbox or radio, is ticked",
  }),
  attr: Schema.optionalKey(Schema.Struct({ name: Schema.String, value: Schema.String })).annotate({
    description: 'expect: an attribute\'s value, e.g. { name: "aria-expanded", value: "true" }',
  }),
  script: Schema.optionalKey(Schema.String).annotate({
    description:
      "eval: the body of an async function run in the page; await works, return a JSON value to see it, a throw fails the step. E.g. \"return getComputedStyle(document.querySelector('.badge')).color\"",
  }),
  assert: Schema.optionalKey(Schema.String).annotate({
    description:
      "Any step: a JS expression that must become truthy after the step, checked in the page until ms (default 3000), e.g. \"localStorage.getItem('hideDone') === 'true'\". On an eval, result is what the script returned, or the error it threw ({ message, status, rule }): \"result.status == 403\". Prefer expect for what's on the page.",
  }),
  status: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
  ).annotate({
    description:
      "expect, without selector: the HTTP status the page's last data request (/_db) since this person's previous step answered (its last write, if it made one), e.g. 403 for a write the rules refuse",
  }),
  path: Schema.optionalKey(Schema.String).annotate({
    description:
      'expect with status: only requests to this path or under it, e.g. "/_db/polls/{{pollId}}" (the app\'s name before it is optional)',
  }),
  ms: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30_000 })).annotate({
      description:
        "wait: how long (with nothing else). Otherwise how long to wait for selector, or keep retrying expect and assert (default 3000; up to 30000, for a page waiting on a connection tool, which can take 10-30 seconds)",
    }),
  ),
})

export type CheckStep = typeof CheckStep.Type

const Denial = Schema.Struct({
  person: Schema.NullOr(Schema.String).annotate({
    description: "The test person whose page sent it; null for the signed-out page",
  }),
  method: Schema.String,
  path: Schema.String.annotate({
    description:
      'Inside the app, e.g. "/_db/polls/p1"; another app\'s from the workspace\'s root, e.g. "/a/lunch/_db/votes"',
  }),
  rule: Schema.String.annotate({ description: 'Which rule refused it, e.g. "rules.polls.update"' }),
})

export const CheckReport = Schema.Struct({
  url: Schema.String.annotate({ description: "The page the browser ended on" }),
  status: Schema.NullOr(Schema.Number).annotate({ description: "The page's HTTP status" }),
  title: Schema.String,
  errors: Schema.Array(Schema.String).annotate({
    description: "Uncaught errors and unhandled rejections, each with its stack",
  }),
  console: Schema.Array(Schema.String).annotate({
    description: "console.error and console.warn calls (an Error argument with its stack)",
  }),
  dialogs: Schema.Array(Schema.String).annotate({
    description: "alert, confirm and prompt dialogs the page opened; each was accepted (OK)",
  }),
  failedRequests: Schema.Array(Schema.String).annotate({
    description:
      "Requests that failed or got a 4xx or 5xx no step expected; rule denials are in denied instead",
  }),
  denied: Schema.Array(Denial).annotate({
    description:
      "Writes openbelt.json's rules refused (403) that no expect status step asked for: an answer, not an error, but check it was meant",
  }),
  expectedDenials: Schema.Array(Denial).annotate({
    description:
      "Writes the rules refused that an expect status step, or an eval's assert on the error it threw, asked for",
  }),
  steps: Schema.Array(Schema.String).annotate({
    description:
      '"ok: <step>" (an eval\'s ends "→ <its JSON result>"), "FAILED: <step>: <why>" (the check stops there, except after a failed expect in a preview or a readonly check, which goes on to the next step, stopping at the third), or "not run: <step>"; with people, each starts with whose it was, "[bob] "',
  }),
  blocked: Schema.Array(Schema.String).annotate({
    description:
      'With readonly: true, the writes the browser didn\'t send, e.g. "POST /a/kanban/_db/cards"; the page got a 423 for each',
  }),
  refusedTools: Schema.Array(Schema.String).annotate({
    description:
      'The page\'s tools.call refusals (403), each the tool and its code, e.g. "[alice] linear.list_issues: test_person": an answer the page got, not a failed request',
  }),
  text: Schema.String.annotate({
    description: "The page's visible text (first 3000 characters); empty with people (see people)",
  }),
  controls: Schema.Array(Schema.String).annotate({
    description:
      "Visible buttons, links and fields: tag#id, label, current value, and a <select>'s options",
  }),
  notes: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description:
      'What check_app read differently from what was sent, and keys it ignored, e.g. "step 2: read timeout as ms" or "step 3 (wait): ignored until; did you mean assert?". Absent when it read everything as sent',
  }),
  incomplete: Schema.NullOr(Schema.String).annotate({
    description:
      "Why the check stopped early (its time limit), or null; what's here is what it saw until then",
  }),
  people: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        email: Schema.String,
        url: Schema.String,
        title: Schema.String,
        text: Schema.String,
        controls: Schema.Array(Schema.String),
      }),
    ),
  ).annotate({
    description:
      "With people: each person's page at the end (their last page): text and controls are here, shared out of the same caps, and the top-level text and controls are empty",
  }),
  ms: Schema.Number,
})

export type CheckReport = typeof CheckReport.Type

export const BrowserReport = Schema.Struct({
  kind: Schema.Literals(["error", "unhandledrejection", "console.error", "sdk", "load"]),
  message: Schema.String,
  page: Schema.String,
  at: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  trace: Schema.optionalKey(Schema.String),
})
