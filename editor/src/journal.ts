/**
 * 崩溃 journal (T21 slice 2): v2 stroke records persist as they commit (a
 * page/process crash loses nothing — localStorage survives both), and the
 * next open of the same project offers them back. Storage is injectable so
 * the recovery logic is testable headless.
 */

import type { DensityStroke, EngineStroke, HandStroke } from '../../src/paint/hand-strokes.js';

/** A committed stroke as the journal keeps it: what can be replayed off the
 *  page — the paint engine's record, or a stroke of the density brush (the
 *  default brush and the eraser; since 2026-11-30 it leaves records too). A
 *  conv or a stamp stroke is not journaled: the first would need the editor's
 *  own walk, the second cannot be replayed. `seq` is the session record's id,
 *  what an undo pops the journal's end by. */
type JournalBase = { layerId: string; seq: number };
export type JournalRecord = JournalBase & { /** epoch ms when the stroke committed */ at: number } & (EngineStroke | DensityStroke);
/** one stroke as it goes into the journal: the same, before the journal stamps it */
export type JournalStroke = JournalBase & (EngineStroke | DensityStroke);

/** What the journal keeps of a committed stroke, or null when it cannot be
 *  replayed off the page (a conv stroke, a stamp stroke). The engine's
 *  record keeps what it was painted under too — the lock, the selection
 *  (format v27) and `target: "mask"` (format v28) — so the recovery replays it
 *  as it was painted. */
export function journalStrokeOf(layerId: string, seq: number, stroke: HandStroke): JournalStroke | null {
  if (stroke.kind === undefined) return { layerId, seq, brush: structuredClone(stroke.brush), points: stroke.points.map((p) => ({ ...p })), seed: stroke.seed, ...(stroke.symmetry !== undefined ? { symmetry: stroke.symmetry } : {}), ...(stroke.lockAlpha ? { lockAlpha: true } : {}), ...(stroke.selection ? { selection: structuredClone(stroke.selection) } : {}), ...(stroke.target === 'mask' ? { target: 'mask' as const } : {}) };
  if (stroke.kind === 'density') return { layerId, seq, ...structuredClone(stroke) };
  return null;
}

export interface JournalEntry {
  dir: string;
  records: JournalRecord[];
  ts: number;
}

const KEY = 'compo-journal';
const MAX_RECORDS = 500;

export interface JournalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Append one committed stroke record for project `dir`. Trims to the last
 *  MAX_RECORDS entries. */
export function journalAppend(
  store: JournalStorage,
  dir: string,
  rec: JournalStroke,
): void {
  if (!dir) return;
  let entry: JournalEntry = { dir, records: [], ts: 0 };
  try {
    const raw = store.getItem(KEY);
    if (raw) {
      const prev = JSON.parse(raw) as JournalEntry;
      // a different project replaces the journal (one slot — the freshest
      // unsaved session wins)
      entry = prev.dir === dir ? prev : { dir, records: [], ts: 0 };
    }
  } catch {
    entry = { dir, records: [], ts: 0 };
  }
  entry.dir = dir;
  entry.records.push({ ...rec, at: Date.now() });
  if (entry.records.length > MAX_RECORDS) entry.records.splice(0, entry.records.length - MAX_RECORDS);
  entry.ts = Date.now();
  try {
    store.setItem(KEY, JSON.stringify(entry));
  } catch {
    // quota — drop the oldest half and retry once
    entry.records.splice(0, Math.floor(entry.records.length / 2));
    try {
      store.setItem(KEY, JSON.stringify(entry));
    } catch {
      store.removeItem(KEY);
    }
  }
}

/** The journal for `dir` (null = nothing to recover). */
export function journalRead(store: JournalStorage, dir: string): JournalEntry | null {
  try {
    const raw = store.getItem(KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw) as JournalEntry;
    if (entry.dir !== dir || entry.records.length === 0) return null;
    return entry;
  } catch {
    return null;
  }
}

/** Clear after a successful recovery (or an explicit discard). */
export function journalClear(store: JournalStorage): void {
  store.removeItem(KEY);
}

/** Drop the newest records again — the strokes they came from were undone.
 *  History is LIFO, so an undone stroke is the newest one appended for its
 *  project; `tail` lists those records in the order they were made and the
 *  journal's end is compared against it from the back, popping each match
 *  and stopping at the first that is not (nothing else is touched). */
export function journalPopTail(store: JournalStorage, dir: string, tail: Array<{ layerId: string; seq: number }>): void {
  try {
    const raw = store.getItem(KEY);
    if (!raw) return;
    const entry = JSON.parse(raw) as JournalEntry;
    if (entry.dir !== dir) return;
    for (let i = tail.length - 1; i >= 0 && entry.records.length > 0; i--) {
      const last = entry.records[entry.records.length - 1];
      if (last.layerId !== tail[i].layerId || last.seq !== tail[i].seq) break;
      entry.records.pop();
    }
    if (entry.records.length === 0) store.removeItem(KEY);
    else store.setItem(KEY, JSON.stringify(entry));
  } catch {
    // the journal is best-effort — an undo must never fail on it
  }
}
