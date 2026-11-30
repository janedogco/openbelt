// Where a journal's records go, and where a replay reads them back (journal.ts records; scripts/replay*.ts read). A sink keeps
// what the recorder hands it: frames (one record each, its JSON text) per object instance, and each instance's starting file.
//
// The rules a sink keeps: `append` never blocks and never throws (a slow or failed disk costs the journal records, never the
// platform a wait: writes go to a thread of their own, journal-writer.ts, behind a bounded queue); what it drops it counts (`dropped`)
// and says, in the journal itself when it can (a `gap` record per object: a replay knows that object's window has a hole), in a
// log line and a metric. Object 0 is the process itself (its start, the statement texts the other records name by number, its
// stats): a reader needs all of it with any object's records.
import { windowSource } from "./journal-bundle.ts"
import type { Frame } from "./journal-format.ts"
import { openWindowSink } from "./journal-window.ts"

/** An object's starting file as a sink kept it: a reference a reader resolves, and which parts were there. */
export type Snapshot = {
  readonly snap: string | null
  readonly has: ReadonlyArray<"db" | "wal">
}

/** What a sink couldn't keep, since it opened. */
export type Dropped = {
  readonly records: number
  readonly bytes: number
  readonly why: Readonly<Record<string, number>>
}

/** What a sink needs from the recorder: a gap record's frame, and where to say it dropped records. */
export type SinkHooks = {
  /** The frame of a record saying object instance `o` lost `n` records before it (why: "behind", "write-failed"). */
  readonly gap: (o: number, n: number, why: string) => Frame
  /** Records were dropped (said once per call; the caller rate-limits its log line). */
  readonly dropped: (why: string, records: number, chars: number, actor?: string) => void
  /** An object's file changed where its undo log couldn't see: its earlier windows can't be rebuilt. */
  readonly cut: (actor: string, why: string) => void
}

export interface Sink {
  /** Keep one record of object instance `o` (0: the process's own). Never blocks, never throws. */
  readonly append: (o: number, frame: Frame) => void
  /** An object instance is about to open `file` (and its WAL): keep them as they are now, its starting state. */
  readonly snapshot: (o: number, file: string) => Snapshot
  /** An object instance stopped (slept or retired): flush and close its segment so sweep can age it out normally. */
  readonly end: (o: number) => void
  /** Hand what's buffered to the disk. */
  readonly flush: () => void
  /** Start a new segment (a window's boundary); a sink with one file per process may do nothing. */
  readonly rotate: () => void
  /** The process stops: flush and release. Called once, from the process's exit. */
  readonly close: () => void
  readonly dropped: () => Dropped
}

/** A journal as a replay reads it: a directory today, a bundle later. */
export interface Source {
  /** The recorded processes, by id (each replays in a worker of its own). */
  readonly processes: () => ReadonlyArray<string>
  /** A process's records: its own first (its start record leads), then every object's, each object's in the order appended. */
  readonly records: (pid: string) => Iterable<Frame>
  /** A path to read a snapshot part from (`Snapshot.snap`, plus "-wal" for the WAL). */
  readonly snapshotPath: (pid: string, snap: string) => string
}

/** The sink a journal writes to (OPENBELT_JOURNAL=<dir>): the rolling window (journal-window.ts). */
export const openSink = (dir: string, hooks: SinkHooks): Sink => openWindowSink(dir, hooks)

/** Open a recorded journal for reading: a directory (a live window, or a bundle opened by replay.ts). */
export const openSource = (path: string): Source => windowSource(path)
