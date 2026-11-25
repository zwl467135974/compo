/**
 * 崩溃 journal (T21 slice 2): v2 stroke records persist as they commit (a
 * page/process crash loses nothing — localStorage survives both), and the
 * next open of the same project offers them back. Storage is injectable so
 * the recovery logic is testable headless.
 */

export interface JournalRecord {
  layerId: string;
  brush: Record<string, unknown>;
  points: Array<{ x: number; y: number; pressure: number }>;
  seed: number;
  /** epoch ms when the stroke committed */
  at: number;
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
  rec: Omit<JournalRecord, 'at'>,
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
export function journalPopTail(store: JournalStorage, dir: string, tail: Array<{ layerId: string; seed: number }>): void {
  try {
    const raw = store.getItem(KEY);
    if (!raw) return;
    const entry = JSON.parse(raw) as JournalEntry;
    if (entry.dir !== dir) return;
    for (let i = tail.length - 1; i >= 0 && entry.records.length > 0; i--) {
      const last = entry.records[entry.records.length - 1];
      if (last.layerId !== tail[i].layerId || last.seed !== tail[i].seed) break;
      entry.records.pop();
    }
    if (entry.records.length === 0) store.removeItem(KEY);
    else store.setItem(KEY, JSON.stringify(entry));
  } catch {
    // the journal is best-effort — an undo must never fail on it
  }
}
