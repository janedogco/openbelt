// Studio toolbar portals, mobile Draft/Live bar, and composer footer.
import { For, Show } from "solid-js"
import { Portal } from "@solidjs/web"
import {
  IconArchive,
  IconCircleCheck,
  IconGlobe,
  IconImage,
  IconLeft,
  IconMonitor,
  IconPencil,
  IconPhone,
  IconSave,
  IconStop,
  IconTrash,
  IconUp,
  IconX,
} from "./icons.tsx"
import type { StagedImage, StudioToast } from "./types.ts"

function PreviewVersionSwitch(props: {
  readonly previewTarget: () => "draft" | "live"
  readonly onSetPreviewTarget: (target: "draft" | "live") => void
}) {
  return (
    <div class="seg st-ver-seg" id="st-view-toggle" role="group" aria-label="Preview version">
      <button
        type="button"
        id="st-view-draft"
        aria-pressed={props.previewTarget() === "draft" ? "true" : "false"}
        onClick={() => props.onSetPreviewTarget("draft")}
      >
        <IconPencil />
        <span>Draft</span>
      </button>
      <button
        type="button"
        id="st-view-live"
        aria-pressed={props.previewTarget() === "live" ? "true" : "false"}
        onClick={() => props.onSetPreviewTarget("live")}
      >
        <IconGlobe />
        <span>Live</span>
      </button>
    </div>
  )
}

export function StudioToolbar(props: {
  readonly isDesktop: () => boolean
  readonly backMount: HTMLElement
  readonly headerMount: HTMLElement
  readonly widthMode: () => "desktop" | "phone"
  readonly canCompareLive: () => boolean
  readonly previewTarget: () => "draft" | "live"
  readonly hasUnsaved: () => boolean
  readonly liveVersion: () => string | null
  readonly isArchived: () => boolean
  readonly archiveConfirm: () => boolean
  readonly discardConfirm: () => boolean
  readonly canSave: () => boolean
  readonly saving: () => boolean
  readonly archiving: () => boolean
  readonly discarding: () => boolean
  readonly restoring: () => boolean
  readonly toast: () => StudioToast | null
  readonly onClose: () => void
  readonly onSetWidthMode: (mode: "desktop" | "phone") => void
  readonly onSetPreviewTarget: (target: "draft" | "live") => void
  readonly onSetArchiveConfirm: (next: boolean) => void
  readonly onSetDiscardConfirm: (next: boolean) => void
  readonly onSave: () => void
  readonly onArchive: () => void
  readonly onDiscard: () => void
  readonly onRestore: () => void
}) {
  const confirming = () =>
    (props.liveVersion() === null && props.archiveConfirm()) ||
    (props.liveVersion() !== null && props.discardConfirm())

  return (
    <>
      <Show when={!props.isDesktop()}>
        <Portal mount={props.backMount}>
          <button class="btn btn-ghost" type="button" id="st-done" onClick={() => props.onClose()}>
            <IconLeft />
            Back
          </button>
        </Portal>
      </Show>

      <Portal mount={props.headerMount}>
        <div class="st-ctl-l">
          <Show when={props.canCompareLive()}>
            <PreviewVersionSwitch
              previewTarget={props.previewTarget}
              onSetPreviewTarget={props.onSetPreviewTarget}
            />
          </Show>
          <button
            class="st-dev-btn"
            type="button"
            id="st-width-toggle"
            aria-pressed={props.widthMode() === "phone" ? "true" : "false"}
            aria-label={props.widthMode() === "phone" ? "Desktop width" : "Phone width"}
            title={
              props.widthMode() === "phone" ? "Switch to desktop width" : "Switch to phone width"
            }
            onClick={() =>
              props.onSetWidthMode(props.widthMode() === "phone" ? "desktop" : "phone")
            }
          >
            <Show when={props.widthMode() === "phone"} fallback={<IconMonitor />}>
              <IconPhone />
            </Show>
          </button>
        </div>

        <span class="st-gap" />

        <div class="st-ctl-r">
          <Show
            when={confirming()}
            fallback={
              <>
                <Show when={props.hasUnsaved() || props.liveVersion() === null}>
                  <Show
                    when={props.liveVersion() === null}
                    fallback={
                      <button
                        class="st-ghost-act"
                        type="button"
                        id="st-discard"
                        aria-label="Discard"
                        disabled={props.saving() || props.discarding()}
                        onClick={() => props.onSetDiscardConfirm(true)}
                      >
                        <IconTrash />
                        <span>Discard</span>
                      </button>
                    }
                  >
                    <Show
                      when={props.isArchived()}
                      fallback={
                        <button
                          class="st-ghost-act"
                          type="button"
                          id="st-archive"
                          aria-label="Archive"
                          disabled={props.saving() || props.archiving()}
                          onClick={() => props.onSetArchiveConfirm(true)}
                        >
                          <IconArchive />
                          <span>Archive</span>
                        </button>
                      }
                    >
                      <button
                        class="st-ghost-act"
                        type="button"
                        id="st-restore"
                        disabled={props.saving() || props.restoring()}
                        onClick={() => props.onRestore()}
                      >
                        <span>{props.restoring() ? "Restoring…" : "Restore"}</span>
                      </button>
                    </Show>
                  </Show>
                </Show>

                <button
                  class="btn btn-primary"
                  type="button"
                  id="st-save"
                  aria-busy={props.saving() ? "true" : "false"}
                  disabled={!props.canSave()}
                  onClick={() => props.onSave()}
                >
                  <IconSave />
                  <span>{props.saving() ? "Saving…" : "Save"}</span>
                </button>
              </>
            }
          >
            <Show
              when={props.liveVersion() === null}
              fallback={
                <>
                  <span class="st-confirm-label">Discard draft?</span>
                  <button
                    class="st-confirm-cancel"
                    type="button"
                    id="st-discard-cancel"
                    disabled={props.discarding()}
                    onClick={() => props.onSetDiscardConfirm(false)}
                  >
                    Cancel
                  </button>
                  <button
                    class="st-confirm-go"
                    type="button"
                    id="st-discard-go"
                    disabled={props.discarding()}
                    onClick={() => props.onDiscard()}
                  >
                    {props.discarding() ? "Discarding…" : "Discard"}
                  </button>
                </>
              }
            >
              <span class="st-confirm-label">Archive draft?</span>
              <button
                class="st-confirm-cancel"
                type="button"
                id="st-archive-cancel"
                disabled={props.archiving()}
                onClick={() => props.onSetArchiveConfirm(false)}
              >
                Cancel
              </button>
              <button
                class="st-confirm-go"
                type="button"
                id="st-archive-go"
                disabled={props.archiving()}
                onClick={() => props.onArchive()}
              >
                {props.archiving() ? "Archiving…" : "Archive"}
              </button>
            </Show>
          </Show>
        </div>
      </Portal>

      <Portal>
        <Show when={props.toast()}>
          {(toast) => (
            <div
              class={
                toast().icon === "trash" ? "toast toast-status" : "toast toast-status toast-success"
              }
              id="st-toast"
              role="status"
            >
              <Show
                when={toast().icon === "trash"}
                fallback={<IconCircleCheck class="toast-icon" />}
              >
                <IconTrash class="toast-icon" />
              </Show>
              <p class="toast-title">{toast().text}</p>
            </div>
          )}
        </Show>
      </Portal>
    </>
  )
}

export function StudioComposer(props: {
  readonly prompt: () => string
  readonly stagedImages: () => ReadonlyArray<StagedImage>
  readonly isDragging: () => boolean
  readonly isWorking: () => boolean
  readonly sending: () => boolean
  readonly stopping: () => boolean
  readonly onInput: (value: string) => void
  readonly onKeyDown: (e: KeyboardEvent) => void
  readonly onRemoveImage: (id: string) => void
  readonly onInspectImage: (index: number) => void
  readonly onSend: () => void
  readonly onStop: () => void
  readonly onFootRef: (el: HTMLDivElement) => void
  readonly onInputRef: (el: HTMLTextAreaElement) => void
}) {
  const hasContent = () =>
    props.prompt().trim() !== "" || props.stagedImages().some((img) => img.status !== "error")

  const hasPendingUpload = () =>
    props.stagedImages().some((img) => img.status === "encoding" || img.status === "uploading")

  const ringOffset = (pct: number) => {
    const clamped = Math.max(8, Math.min(98, pct))

    return (62.83 * (1 - clamped / 100)).toFixed(2)
  }

  return (
    <div
      class="st-foot"
      ref={(el) => {
        props.onFootRef(el)
      }}
    >
      <div class={props.isDragging() ? "st-box is-drag" : "st-box"}>
        <Show when={props.isDragging()}>
          <div class="st-drop-veil" aria-hidden="true">
            <span>
              <IconImage />
              Drop image to attach
            </span>
          </div>
        </Show>

        <Show when={props.stagedImages().length > 0}>
          <div class="st-att-strip" id="st-att-strip" role="list" aria-label="Attached images">
            <For each={props.stagedImages()}>
              {(img, idx) => (
                <div class="st-thumb-tile" role="listitem" data-upload-status={img.status}>
                  <button
                    type="button"
                    class="st-thumb-open"
                    aria-label={`Preview ${img.name}`}
                    onClick={() => props.onInspectImage(idx())}
                  >
                    <img src={img.url} alt={img.name} />
                    <Show when={img.status === "encoding" || img.status === "uploading"}>
                      <span
                        class="st-prog-veil"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={img.progress}
                        aria-label={`Uploading ${img.name}`}
                      >
                        <span class="st-prog-disc">
                          <svg class="st-ring" viewBox="0 0 24 24" aria-hidden="true">
                            <circle class="st-ring-bg" cx="12" cy="12" r="10" />
                            <circle
                              class="st-ring-fg"
                              cx="12"
                              cy="12"
                              r="10"
                              style={{ "stroke-dashoffset": ringOffset(img.progress) }}
                            />
                          </svg>
                        </span>
                      </span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    class="st-thumb-rm"
                    aria-label={`Remove ${img.name}`}
                    onClick={() => props.onRemoveImage(img.id)}
                  >
                    <IconX />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>

        <textarea
          id="st-prompt"
          ref={(el) => {
            props.onInputRef(el)
          }}
          rows={1}
          placeholder="Describe a change"
          value={props.prompt()}
          onInput={(e) => props.onInput(e.currentTarget.value)}
          onKeyDown={(e) => props.onKeyDown(e)}
        />
        <div class="st-row">
          <span class="st-gap" />
          <Show
            when={props.isWorking() && !hasContent()}
            fallback={
              <button
                class="btn btn-primary st-send"
                type="button"
                id="st-send"
                aria-label="Send"
                disabled={props.sending() || !hasContent() || hasPendingUpload()}
                onClick={() => props.onSend()}
              >
                <IconUp />
              </button>
            }
          >
            <button
              class="btn btn-secondary st-send"
              type="button"
              id="st-stop"
              aria-label="Stop"
              disabled={props.stopping()}
              onClick={() => props.onStop()}
            >
              <IconStop />
            </button>
          </Show>
        </div>
      </div>
    </div>
  )
}
