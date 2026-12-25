// Chat feed grouping, lightweight inline Markdown rendering, and live agent progress display.
import { createMemo, For, Show } from "solid-js"
import { IconAlert, IconCheck, IconChevron } from "./icons.tsx"
import { studioImageUrl } from "./images.ts"
import type {
  LightboxImage,
  OptimisticMessage,
  StudioActivity,
  StudioItem,
  StudioItemImage,
  StudioView,
} from "./types.ts"

type StepItem = Extract<StudioItem, { readonly kind: "step" }>

export type FeedBlock =
  | {
      readonly kind: "you"
      readonly id: string
      readonly text: string
      readonly images?: ReadonlyArray<StudioItemImage>
    }
  | { readonly kind: "thought"; readonly id: string; readonly text: string }
  | { readonly kind: "agent"; readonly id: string; readonly text: string }
  | {
      readonly kind: "matches"
      readonly id: string
      readonly matches: NonNullable<StepItem["matches"]>
    }
  | { readonly kind: "steps"; readonly id: string; readonly steps: ReadonlyArray<StepItem> }

/** Group consecutive tool steps into one collapsible block per turn (matching Round 6). */
export const groupFeed = (items: ReadonlyArray<StudioItem>): ReadonlyArray<FeedBlock> => {
  const blocks: Array<FeedBlock> = []

  for (const item of items) {
    if (item.kind === "step") {
      if (item.matches?.length) {
        blocks.push({ kind: "matches", id: item.id, matches: item.matches })
        continue
      }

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
  readonly app: string
  readonly aiConnected: () => boolean
  readonly connectUrl: () => string
  readonly blocks: () => ReadonlyArray<FeedBlock>
  readonly isWorking: () => boolean
  readonly optimisticMsg: () => OptimisticMessage | null
  readonly view: () => StudioView
  readonly liveStepLabel: () => string | null
  readonly liveMetaLabel: () => string
  readonly liveHasDrawer: () => boolean
  readonly activity: () => StudioActivity | null
  readonly errorText: () => string | null
  readonly onInspectSent: (images: ReadonlyArray<LightboxImage>, index: number) => void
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

      <For each={props.blocks()}>
        {(block) => {
          if (block.kind === "matches")
            return (
              <ul class="st-matches">
                <For each={block.matches}>
                  {(app) => (
                    <li>
                      <div class="st-thumb" aria-hidden="true">
                        {(app.title || app.name).slice(0, 1).toUpperCase()}
                        <Show when={app.shot}>
                          {(shot) => (
                            <img
                              alt=""
                              src={
                                "/a/" +
                                encodeURIComponent(app.name) +
                                "/_shot?v=" +
                                encodeURIComponent(shot())
                              }
                              onError={(event) => {
                                event.currentTarget.hidden = true
                              }}
                            />
                          )}
                        </Show>
                      </div>
                      <div>
                        <strong>{app.title || app.name}</strong>
                        <Show when={app.description && app.description !== (app.title || app.name)}>
                          <span>{app.description}</span>
                        </Show>
                      </div>
                    </li>
                  )}
                </For>
              </ul>
            )

          if (block.kind === "you") {
            const imgs = block.images ?? []

            if (imgs.length > 0) {
              const lbImages: ReadonlyArray<LightboxImage> = imgs.map((img, i) => ({
                id: img.id,
                src: studioImageUrl(props.app, img.id),
                name: imgs.length === 1 ? "Attached image" : `Attached image ${i + 1}`,
              }))

              return (
                <div class="st-turn-me">
                  <div class="st-sent-thumbs">
                    <For each={lbImages}>
                      {(img, idx) => (
                        <button
                          type="button"
                          class="st-sent-tile"
                          aria-label={`Preview ${img.name}`}
                          onClick={() => props.onInspectSent(lbImages, idx())}
                        >
                          <img src={img.src} alt={img.name} loading="lazy" />
                        </button>
                      )}
                    </For>
                  </div>
                  <Show when={block.text.trim() !== ""}>
                    <div class="st-me">
                      <span>{block.text}</span>
                    </div>
                  </Show>
                </div>
              )
            }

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

      <Show when={props.optimisticMsg()}>
        {(msg) => (
          <Show
            when={msg().images.length > 0}
            fallback={
              <div class="st-me">
                <span>{msg().text}</span>
              </div>
            }
          >
            <div class="st-turn-me">
              <div class="st-sent-thumbs">
                <For each={msg().images}>
                  {(img, idx) => (
                    <button
                      type="button"
                      class="st-sent-tile"
                      aria-label={`Preview ${img.name}`}
                      onClick={() =>
                        props.onInspectSent(
                          msg().images.map((item) => ({
                            id: item.id,
                            src: item.url,
                            name: item.name,
                          })),
                          idx(),
                        )
                      }
                    >
                      <img src={img.url} alt={img.name} />
                    </button>
                  )}
                </For>
              </div>
              <Show when={msg().text.trim() !== ""}>
                <div class="st-me">
                  <span>{msg().text}</span>
                </div>
              </Show>
            </div>
          </Show>
        )}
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
