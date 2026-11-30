// Chat feed grouping, lightweight inline Markdown rendering, and live agent progress display.
import { createMemo, For, Show } from "solid-js"
import { IconAlert, IconCheck, IconChevron } from "./icons.tsx"
import type { StudioActivity, StudioItem, StudioView } from "./types.ts"

type StepItem = Extract<StudioItem, { readonly kind: "step" }>

export type FeedBlock =
  | { readonly kind: "you"; readonly id: string; readonly text: string }
  | { readonly kind: "thought"; readonly id: string; readonly text: string }
  | { readonly kind: "agent"; readonly id: string; readonly text: string }
  | { readonly kind: "steps"; readonly id: string; readonly steps: ReadonlyArray<StepItem> }

/** Group consecutive tool steps into one collapsible block per turn (matching Round 6). */
export const groupFeed = (items: ReadonlyArray<StudioItem>): ReadonlyArray<FeedBlock> => {
  const blocks: Array<FeedBlock> = []

  for (const item of items) {
    if (item.kind === "step") {
      const prev = blocks.at(-1)

      if (prev !== undefined && prev.kind === "steps") {
        blocks[blocks.length - 1] = {
          kind: "steps",
          id: prev.id,
          steps: [...prev.steps, item],
        }
      } else {
        blocks.push({ kind: "steps", id: `steps-${item.id}`, steps: [item] })
      }
    } else {
      blocks.push(item)
    }
  }

  return blocks
}

type InlinePart =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "bold"; readonly value: string }
  | { readonly kind: "code"; readonly value: string }

/** Parse lightweight inline Markdown (**bold**, `code`, [label](url)) into safe Solid nodes. */
const parseInline = (raw: string): ReadonlyArray<InlinePart> => {
  const parts: Array<InlinePart> = []
  const re = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g
  let last = 0
  let m: RegExpExecArray | null

  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) parts.push({ kind: "text", value: raw.slice(last, m.index) })

    if (m[1] !== undefined) parts.push({ kind: "bold", value: m[1] })
    else if (m[3] !== undefined) parts.push({ kind: "bold", value: m[3] })
    else if (m[4] !== undefined) parts.push({ kind: "code", value: m[4] })

    last = m.index + m[0].length
  }

  if (last < raw.length) parts.push({ kind: "text", value: raw.slice(last) })

  return parts
}

const InlineText = (props: { readonly text: string }) => {
  const parts = createMemo(() => parseInline(props.text))

  return (
    <For each={parts()}>
      {(part) =>
        part.kind === "bold" ? (
          <strong>{part.value}</strong>
        ) : part.kind === "code" ? (
          <code>{part.value}</code>
        ) : (
          part.value
        )
      }
    </For>
  )
}

export const formatElapsed = (secs: number) => {
  const s = Math.max(0, Math.floor(secs))
  const m = Math.floor(s / 60)
  const r = s % 60

  return `${m}:${String(r).padStart(2, "0")}`
}

export function StudioFeed(props: {
  readonly aiConnected: () => boolean
  readonly connectUrl: () => string
  readonly loaded: () => boolean
  readonly blocks: () => ReadonlyArray<FeedBlock>
  readonly isWorking: () => boolean
  readonly optimisticMsg: () => string | null
  readonly view: () => StudioView
  readonly liveStepLabel: () => string | null
  readonly liveMetaLabel: () => string
  readonly liveHasDrawer: () => boolean
  readonly activity: () => StudioActivity | null
  readonly errorText: () => string | null
  readonly onFeedRef: (el: HTMLDivElement) => void
  readonly onFeedPadRef: (el: HTMLDivElement) => void
}) {
  return (
    <div
      class="st-feed"
      id="studio-feed"
      ref={(el) => {
        props.onFeedRef(el)
      }}
    >
      <Show when={!props.aiConnected()}>
        <div class="st-connect-card">
          <p class="st-connect-title">Connect AI to build</p>
          <p class="st-connect-sub">
            Connect OpenRouter or paste an API key once to build and edit apps.
          </p>
          <a class="btn btn-primary" href={props.connectUrl()}>
            Connect AI
          </a>
        </div>
      </Show>

      <Show
        when={
          props.loaded() &&
          props.blocks().length === 0 &&
          !props.isWorking() &&
          props.optimisticMsg() === null
        }
      >
        <div class="st-empty">Describe what you want to build or change.</div>
      </Show>

      <For each={props.blocks()}>
        {(block) => {
          if (block.kind === "you") {
            return (
              <div class="st-me">
                <span>{block.text}</span>
              </div>
            )
          }

          if (block.kind === "thought") {
            return (
              <details class="st-think">
                <summary>
                  <IconChevron />
                  <span>Thought</span>
                </summary>
                <div class="st-think-body">{block.text}</div>
              </details>
            )
          }

          if (block.kind === "agent") {
            return (
              <div class="st-ai">
                <p>
                  <InlineText text={block.text} />
                </p>
              </div>
            )
          }

          return (
            <details class="st-steps">
              <summary>
                <IconChevron />
                <span>
                  {block.steps.length} {block.steps.length === 1 ? "step" : "steps"}
                </span>
              </summary>
              <ul>
                <For each={block.steps}>
                  {(step) => (
                    <li>
                      {step.failed ? <IconAlert /> : <IconCheck />}
                      <span class="st-step-label">{step.label}</span>
                      <span class="tool">{step.tool}</span>
                    </li>
                  )}
                </For>
              </ul>
            </details>
          )
        }}
      </For>

      <Show when={props.optimisticMsg() !== null}>
        <div class="st-me">
          <span>{props.optimisticMsg()}</span>
        </div>
      </Show>

      <Show when={props.isWorking()}>
        <div class="st-ai st-live">
          <Show when={props.view().text !== ""}>
            <p class="st-streaming-text">
              <InlineText text={props.view().text} />
            </p>
          </Show>
          <Show when={props.liveStepLabel() !== null}>
            <Show
              when={props.liveHasDrawer()}
              fallback={
                <div class="st-working-row">
                  <span class="st-spin" />
                  <span>{props.liveStepLabel()}</span>
                  <Show when={props.liveMetaLabel() !== ""}>
                    <span class="tool">{props.liveMetaLabel()}</span>
                  </Show>
                </div>
              }
            >
              <details class="st-working">
                <summary class="st-working-row">
                  <span class="st-spin" />
                  <span>{props.liveStepLabel()}</span>
                  <Show when={props.liveMetaLabel() !== ""}>
                    <span class="tool">{props.liveMetaLabel()}</span>
                  </Show>
                  <IconChevron />
                </summary>
                <div class="st-working-body">
                  <Show when={(props.activity()?.thinking ?? "") !== ""}>
                    <div class="st-think-body">{props.activity()?.thinking}</div>
                  </Show>
                  <Show when={(props.activity()?.detail ?? "") !== ""}>
                    <pre class="st-working-code">{props.activity()?.detail}</pre>
                  </Show>
                </div>
              </details>
            </Show>
          </Show>
        </div>
      </Show>

      <Show when={!props.isWorking() && props.view().ended !== null}>
        <div class="notice st-ended">
          <IconAlert />
          <span>{props.view().ended}</span>
        </div>
      </Show>

      <Show when={props.errorText() !== null}>
        <div class="notice st-ended">
          <IconAlert />
          <span>{props.errorText()}</span>
        </div>
      </Show>
      <div
        class="st-feed-pad"
        aria-hidden="true"
        ref={(el) => {
          props.onFeedPadRef(el)
        }}
      />
    </div>
  )
}
