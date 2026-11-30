// Studio toolbar portals, draft status banner, and composer footer.
import { Show } from "solid-js"
import { Portal } from "@solidjs/web"
import {
  IconArchive,
  IconCheck,
  IconLeft,
  IconMonitor,
  IconPhone,
  IconSave,
  IconStop,
  IconUndo,
  IconUp,
} from "./icons.tsx"

export function StudioDraftBanner(props: {
  readonly bannerMount: HTMLElement | null
  readonly headerMount: HTMLElement
  readonly isOpen: () => boolean
  readonly hasUnsaved: () => boolean
  readonly liveVersion: () => string | null
  readonly isArchived: () => boolean
  readonly archiveConfirm: () => boolean
  readonly discardConfirm: () => boolean
  readonly saving: () => boolean
  readonly archiving: () => boolean
  readonly discarding: () => boolean
  readonly restoring: () => boolean
  readonly onSetArchiveConfirm: (next: boolean) => void
  readonly onSetDiscardConfirm: (next: boolean) => void
  readonly onArchive: () => void
  readonly onDiscard: () => void
  readonly onRestore: () => void
}) {
  return (
    <Show
      when={
        props.bannerMount !== null &&
        props.isOpen() &&
        (props.hasUnsaved() || props.liveVersion() === null)
      }
    >
      <Portal mount={props.bannerMount ?? props.headerMount}>
        <div class="st-draft-strip" id="st-draft-strip" role="status">
          <Show
            when={
              (props.liveVersion() === null && props.archiveConfirm()) ||
              (props.liveVersion() !== null && props.discardConfirm())
            }
            fallback={
              <>
                <span class="st-draft-strip-l">
                  <span class="st-draft-dot" aria-hidden="true" />
                  <span>Draft preview</span>
                  <span class="st-draft-strip-sub st-draft-hide-sm">· Only visible to you</span>
                </span>
                <span class="st-draft-strip-r">
                  <span class="st-draft-strip-sub st-draft-hide-sm">
                    {props.liveVersion() === null
                      ? props.isArchived()
                        ? "Archived"
                        : "Unsaved"
                      : "Unsaved changes"}
                  </span>
                  <span class="st-hood-sep st-draft-hide-sm" aria-hidden="true">
                    ·
                  </span>
                  <Show
                    when={props.liveVersion() === null}
                    fallback={
                      <button
                        class="st-hood-action"
                        type="button"
                        id="st-discard"
                        disabled={props.saving() || props.discarding()}
                        onClick={() => props.onSetDiscardConfirm(true)}
                      >
                        <IconUndo />
                        <span>Discard</span>
                      </button>
                    }
                  >
                    <Show
                      when={props.isArchived()}
                      fallback={
                        <button
                          class="st-hood-action"
                          type="button"
                          id="st-archive"
                          disabled={props.saving() || props.archiving()}
                          onClick={() => props.onSetArchiveConfirm(true)}
                        >
                          <IconArchive />
                          <span>Archive</span>
                        </button>
                      }
                    >
                      <button
                        class="st-hood-action"
                        type="button"
                        id="st-restore"
                        disabled={props.saving() || props.restoring()}
                        onClick={() => props.onRestore()}
                      >
                        <span>{props.restoring() ? "Restoring…" : "Restore"}</span>
                      </button>
                    </Show>
                  </Show>
                </span>
              </>
            }
          >
            <Show
              when={props.liveVersion() === null}
              fallback={
                <>
                  <span class="st-draft-strip-l">
                    <span class="st-draft-dot" aria-hidden="true" />
                    <span>Discard unsaved draft?</span>
                  </span>
                  <span class="st-draft-strip-r">
                    <button
                      class="st-hood-cancel"
                      type="button"
                      id="st-discard-cancel"
                      disabled={props.discarding()}
                      onClick={() => props.onSetDiscardConfirm(false)}
                    >
                      Cancel
                    </button>
                    <button
                      class="st-hood-confirm"
                      type="button"
                      id="st-discard-go"
                      disabled={props.discarding()}
                      onClick={() => props.onDiscard()}
                    >
                      {props.discarding() ? "Discarding…" : "Discard"}
                    </button>
                  </span>
                </>
              }
            >
              <span class="st-draft-strip-l">
                <span class="st-draft-dot" aria-hidden="true" />
                <span>Archive this draft?</span>
              </span>
              <span class="st-draft-strip-r">
                <button
                  class="st-hood-cancel"
                  type="button"
                  id="st-archive-cancel"
                  disabled={props.archiving()}
                  onClick={() => props.onSetArchiveConfirm(false)}
                >
                  Cancel
                </button>
                <button
                  class="st-hood-confirm"
                  type="button"
                  id="st-archive-go"
                  disabled={props.archiving()}
                  onClick={() => props.onArchive()}
                >
                  {props.archiving() ? "Archiving…" : "Archive"}
                </button>
              </span>
            </Show>
          </Show>
        </div>
      </Portal>
    </Show>
  )
}

export function StudioToolbar(props: {
  readonly isDesktop: () => boolean
  readonly backMount: HTMLElement
  readonly headerMount: HTMLElement
  readonly widthMode: () => "desktop" | "phone"
  readonly canSave: () => boolean
  readonly saving: () => boolean
  readonly toastText: () => string | null
  readonly onClose: () => void
  readonly onSetWidthMode: (mode: "desktop" | "phone") => void
  readonly onSave: () => void
}) {
  return (
    <>
      <Show when={!props.isDesktop()}>
        <Portal mount={props.backMount}>
          <button
            class="btn btn-ghost btn-square"
            type="button"
            id="st-done"
            aria-label="Done"
            title="Done"
            onClick={() => props.onClose()}
          >
            <IconLeft />
          </button>
        </Portal>
      </Show>

      <Portal mount={props.headerMount}>
        <span class="st-gap" />
        <div class="seg" role="group" aria-label="Preview width">
          <button
            class="btn btn-square"
            type="button"
            aria-pressed={props.widthMode() === "desktop" ? "true" : "false"}
            aria-label="Desktop width"
            onClick={() => props.onSetWidthMode("desktop")}
          >
            <IconMonitor />
          </button>
          <button
            class="btn btn-square"
            type="button"
            aria-pressed={props.widthMode() === "phone" ? "true" : "false"}
            aria-label="Phone width"
            onClick={() => props.onSetWidthMode("phone")}
          >
            <IconPhone />
          </button>
        </div>
        <button
          class="btn btn-primary"
          type="button"
          id="st-save"
          disabled={!props.canSave()}
          onClick={() => props.onSave()}
        >
          <IconSave />
          <span>{props.saving() ? "Saving…" : "Save"}</span>
        </button>
      </Portal>

      <Portal>
        <Show when={props.toastText() !== null}>
          <div class="toast toast-status" id="st-toast" role="status">
            <IconCheck class="toast-icon" />
            <p class="toast-title">{props.toastText()}</p>
          </div>
        </Show>
      </Portal>
    </>
  )
}

export function StudioComposer(props: {
  readonly prompt: () => string
  readonly isWorking: () => boolean
  readonly sending: () => boolean
  readonly stopping: () => boolean
  readonly onInput: (value: string) => void
  readonly onKeyDown: (e: KeyboardEvent) => void
  readonly onSend: () => void
  readonly onStop: () => void
  readonly onFootRef: (el: HTMLDivElement) => void
  readonly onInputRef: (el: HTMLTextAreaElement) => void
}) {
  return (
    <div
      class="st-foot"
      ref={(el) => {
        props.onFootRef(el)
      }}
    >
      <div class="st-box">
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
            when={props.isWorking() && props.prompt().trim() === ""}
            fallback={
              <button
                class="btn btn-primary st-send"
                type="button"
                id="st-send"
                aria-label="Send"
                disabled={props.sending() || props.prompt().trim() === ""}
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
