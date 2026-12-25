// Full-viewport lightbox for inspecting staged and sent Studio images.
import { createEffect, Show } from "solid-js"
import { Portal } from "@solidjs/web"
import { IconLeft, IconRight, IconTrash, IconX } from "./icons.tsx"
import type { LightboxState } from "./types.ts"

export function StudioLightbox(props: {
  readonly state: () => LightboxState | null
  readonly onClose: () => void
  readonly onStep: (delta: number) => void
  readonly onRemoveStaged: (id: string) => void
}) {
  createEffect(
    () => props.state() !== null,
    (open) => {
      if (!open) return undefined

      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault()
          props.onClose()
        } else if (e.key === "ArrowLeft") {
          e.preventDefault()
          props.onStep(-1)
        } else if (e.key === "ArrowRight") {
          e.preventDefault()
          props.onStep(1)
        }
      }

      window.addEventListener("keydown", onKey)

      return () => window.removeEventListener("keydown", onKey)
    },
  )

  return (
    <Portal>
      <Show when={props.state()}>
        {(lb) => {
          const item = () => lb().images[lb().index]
          const total = () => lb().images.length

          return (
            <Show when={item()}>
              {(current) => (
                <div
                  class="st-lb"
                  id="st-lightbox"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Image preview"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) props.onClose()
                  }}
                >
                  <button
                    type="button"
                    class="st-lb-close"
                    aria-label="Close"
                    onClick={() => props.onClose()}
                  >
                    <IconX />
                  </button>

                  <Show when={total() > 1}>
                    <button
                      type="button"
                      class="st-lb-nav st-lb-prev"
                      aria-label="Previous image"
                      onClick={() => props.onStep(-1)}
                    >
                      <IconLeft />
                    </button>
                    <button
                      type="button"
                      class="st-lb-nav st-lb-next"
                      aria-label="Next image"
                      onClick={() => props.onStep(1)}
                    >
                      <IconRight />
                    </button>
                  </Show>

                  <div class="st-lb-stage">
                    <img src={current().src} alt={current().name} />
                  </div>

                  <div class="st-lb-bar">
                    <div class="st-lb-meta">
                      <span class="st-lb-name">{current().name}</span>
                      <span class="st-lb-dim">
                        {current().dim !== undefined && current().dim !== ""
                          ? `${current().dim} · ${lb().index + 1} / ${total()}`
                          : `${lb().index + 1} / ${total()}`}
                      </span>
                    </div>
                    <Show when={lb().source === "staged"}>
                      <span class="st-lb-sep" aria-hidden="true" />
                      <button
                        type="button"
                        class="st-lb-act danger"
                        onClick={() => props.onRemoveStaged(current().id)}
                      >
                        <IconTrash />
                        <span>Remove</span>
                      </button>
                    </Show>
                  </div>
                </div>
              )}
            </Show>
          )
        }}
      </Show>
    </Portal>
  )
}
