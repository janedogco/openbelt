import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { type CheckReport, type CheckStep, Refused } from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"

export const ColorSource = Schema.Literals(["config", "theme", "picture", "name"])

export type ColorSource = typeof ColorSource.Type

export type Chosen = { readonly color: string; readonly source: ColorSource }

/** What the app knows when its picture is booked; the page's own title and theme-color come from the browser. */
export type CardAsk = {
  /** The app's name (its slug): the title when its page has none, and the seed of a colour when nothing else gives one. */
  readonly app: string
  /** openbelt.json "title" when set: wins over the page's <title> on its link preview card. */
  readonly title?: string | null
  readonly workspace: string
  readonly description: string
  /** openbelt.json "color", else the colour this version was given before; null to find one. */
  readonly color: Chosen | null
}

export type Cards = {
  readonly backgrounds: string | null
  readonly card: Uint8Array
  readonly private: Uint8Array
  readonly title: string
  readonly color: string
  readonly source: ColorSource
}

/** The cards a picture's browser drew, or why it drew none. */
export type CardsDrawn =
  | { readonly kind: "drawn"; readonly cards: Cards }
  | { readonly kind: "none"; readonly why: string }

export type CheckPerson = {
  readonly name: string
  readonly email: string
  readonly shown: string
  readonly groups: ReadonlyArray<string>
}

export type CheckTarget = {
  readonly by: string | null
  readonly scope:
    | { readonly kind: "apps"; readonly apps: ReadonlyArray<string> }
    | { readonly kind: "picture"; readonly app: string }
  readonly root: string
  readonly path: string
  readonly steps: ReadonlyArray<CheckStep>
  readonly width: number
  readonly height?: number
  readonly screenshotScale?: number
  readonly screenshot: "none" | "report" | "gallery"
  readonly blockWrites: boolean
  readonly people: ReadonlyArray<CheckPerson>
  readonly others: ReadonlyArray<string>
  readonly trace: string
  readonly tools: boolean
  readonly isPublic?: boolean
  readonly card: CardAsk | null
}

export type Checked = {
  readonly report: CheckReport
  readonly screenshot: Uint8Array | undefined
  readonly dark: Uint8Array | undefined
  readonly cards: CardsDrawn
  readonly ms: number
}

export class Checker extends Context.Service<
  Checker,
  {
    readonly check: (target: CheckTarget) => Effect.Effect<Checked, Refused>
  }
>()("openbelt/Checker") {}

export type CheckerFeature = {
  readonly enabled: boolean
  readonly layer: Layer.Layer<Checker, never, Runtime.Browser>
}

export const NOOP_CHECKER_FEATURE: CheckerFeature = {
  enabled: false,
  layer: Layer.succeed(Checker, {
    check: () =>
      Effect.fail(
        new Refused({
          message: "Browser checks and screenshots are disabled (check plugin is off).",
        }),
      ),
  }),
}
