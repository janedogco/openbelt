// A journal record's encoding (journal.ts writes records, scripts/replay*.ts read them; a sink, journal-sink.ts, keeps the frames
// without looking inside). No side effects: a replay's orchestrator reads records without loading the runtime.

/** One record as the recorder encoded it: its JSON text, one line (no newline in it). */
export type Frame = string

/** A decoded record: its kind (`t`), the object instance it belongs to (`o`, absent for the process's own), its fields. */
export type JournalRecord = Record<string, unknown> & { readonly t: string }

/** A frame back to its record. */
export const decodeRecord = (frame: Frame): JournalRecord =>
  // SAFETY: frames are records encodeRecord wrote.
  JSON.parse(frame) as JournalRecord
