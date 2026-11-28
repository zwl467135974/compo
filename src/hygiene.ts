/**
 * Project hygiene (the iteration list's 3.10), the pure half: which files a
 * manifest names, and which of a listing it does not.
 *
 * The portrait's folder held twelve image files no manifest field named.
 * Nine were leftovers; three were inputs a later stage read as files — so a
 * file the manifest does not name is not thereby junk. The listing is the
 * command; deleting is a second, explicit step (the CLI's `--delete`, the
 * editor dialog's button), and both act only inside `images/`.
 *
 * Dual-target, no host APIs: the editor's dialog feeds `unreferencedFrom`
 * its own file listing and its in-memory manifest (a layer it has not saved
 * yet keeps its file); the node side — `hygiene-node.ts` — walks the disk.
 */
import type { Manifest } from './types.js';

/** Every project file a manifest names, whoever reads it — the render, an
 *  export, the editor, a re-run: layer pixels, masks (disabled ones too),
 *  pattern tiles, smart-object originals, animation frames, spot channels,
 *  the correction revisions' overlays, and the file a raster transform's
 *  recipe says it read (`recipe.input`: a re-run in place reads it again). */
export function referencedFiles(m: Manifest): string[] {
  const out = new Set<string>();
  const add = (file: unknown): void => {
    if (typeof file === 'string' && file) out.add(file.split('\\').join('/'));
  };
  for (const l of m.layers) {
    add(l.imageFile);
    add(l.mask?.file);
    add(l.effects?.patternOverlay?.patternFile);
    add(l.smartSource);
    for (const f of l.animation?.frames ?? []) add(f.file);
    add(l.recipe?.input?.file);
  }
  for (const s of m.spotChannels ?? []) add(s.file);
  for (const r of m.revisions ?? []) add(r.overlay);
  return [...out];
}

export interface Unreferenced {
  /** project-relative, forward slashes */
  rel: string;
  size: number;
  mtimeMs: number;
}

/** The files of a listing the manifest does not name, largest first — the
 *  listing is [rel, size, mtimeMs] triples, as the editor's statProject and
 *  the node walk both produce them. */
export function unreferencedFrom(listing: Iterable<[string, number, number]>, referenced: Iterable<string>): Unreferenced[] {
  const named = new Set([...referenced].map((r) => r.split('\\').join('/')));
  const out: Unreferenced[] = [];
  for (const [rel, size, mtimeMs] of listing) if (!named.has(rel)) out.push({ rel, size, mtimeMs });
  return out.sort((a, b) => b.size - a.size || a.rel.localeCompare(b.rel));
}

/** `snapshots/` — where the editor's history snapshots live. A project's
 *  other folders are the owner's; this one is ours. */
export const SNAPSHOT_DIR = 'snapshots';

export interface SnapshotMeta {
  id: string;
  name: string;
  /** epoch ms */
  at: number;
  /** the history label the editor showed when it was taken */
  label?: string;
}

/** A history snapshot's record (`snapshots/<id>/snapshot.json`), the same
 *  for both hands: what it names, what it holds a copy of, and what it lost. */
export interface SnapshotRecord extends SnapshotMeta {
  /** every file the snapshot's manifest names: "size:mtimeMs" as it was on disk, or "missing" */
  files: Record<string, string>;
  /** the files this snapshot holds a copy of, under files/<rel> */
  kept: string[];
  /** the files whose bytes were replaced from the other hand after the
   *  snapshot and before anything kept them: a restore leaves them as they
   *  are and says so, rather than hand back bytes that are not the snapshot's */
  lost: string[];
}

export const MISSING_STAMP = 'missing';
export const stampOf = (st: { size: number; mtimeMs: number }): string => `${st.size}:${st.mtimeMs}`;

/** Whether two stamps describe the same file state. The shell reports a
 *  file's time in whole milliseconds — truncated — and Node in fractional
 *  ones, so one moment reads "…:1234" from one hand and "…:1234.6001" from
 *  the other: the shell's whole millisecond covers [t, t + 1), and a reading
 *  inside it is the same state. Node's number carries the double's last bit
 *  as well: at this size of clock neighbouring doubles lie 0.000244 ms
 *  apart, and a time in the last tenth of a millisecond (.9999) reads as the
 *  next whole one — so the next whole millisecond is taken for the same
 *  state too. (Compared rounded, as it first was, the second half of every
 *  millisecond read as the next one: the two hands took each other's file
 *  for changed, and a snapshot's copy was marked lost.) */
export function sameStamp(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a === MISSING_STAMP || b === MISSING_STAMP) return false;
  const [sa, ta] = a.split(':');
  const [sb, tb] = b.split(':');
  if (sa !== sb) return false;
  const lo = Math.min(Number(ta), Number(tb));
  const hi = Math.max(Number(ta), Number(tb));
  return hi - lo < 0.0015 || (Number.isInteger(lo) && hi <= lo + 1.0002);
}

/** A record as it reads back: null for what is not a snapshot's (a folder
 *  without a readable record was interrupted, or is not ours). */
export function parseSnapshotRecord(text: string): SnapshotRecord | null {
  try {
    const s = JSON.parse(text) as SnapshotRecord;
    // snapshot.json is written last: a folder without a readable one was interrupted
    if (typeof s.id !== 'string' || typeof s.name !== 'string' || !s.files || !Array.isArray(s.kept)) return null;
    return { ...s, lost: Array.isArray(s.lost) ? s.lost : [] };
  } catch {
    return null;
  }
}

/** Copy-on-write — the decision both hands make before a project file is
 *  replaced, in three steps with no IO in them (the editor's IO is the
 *  backend's and asynchronous, the agent's is the file system's and
 *  synchronous; the rule is one):
 *
 *  1. `planKeep` — does this snapshot care about `rel`? A file it did not
 *     hold when it was taken is marked kept with nothing under it (a restore
 *     removes it); otherwise the bytes on disk have to be looked at.
 *  2. `judgeKeep` — with the stamp of what is on disk now (null: nothing
 *     is): a file already rewritten from the other hand no longer matches
 *     the snapshot's stamp, there is nothing of the snapshot's left to
 *     keep, so it is recorded as lost and a restore says so instead of
 *     handing back the other hand's pixels as if they were the
 *     snapshot's. Else the caller copies the file.
 *  3. `markKept` — after the copy.
 *
 *  A record the steps changed has to be written back. */
export type KeepPlan = 'none' | 'kept-empty' | 'needs-stamp';
export function planKeep(s: SnapshotRecord, rel: string): KeepPlan {
  if (!(rel in s.files) || s.kept.includes(rel) || s.lost.includes(rel)) return 'none';
  return s.files[rel] === MISSING_STAMP ? 'kept-empty' : 'needs-stamp';
}
export function judgeKeep(s: SnapshotRecord, rel: string, onDisk: string | null): 'lost' | 'copy' {
  if (!sameStamp(onDisk, s.files[rel])) {
    s.lost.push(rel);
    return 'lost';
  }
  return 'copy';
}
export function markKept(s: SnapshotRecord, rel: string): void {
  s.kept.push(rel);
}

/** The three steps for a hand with synchronous IO (the agent's file
 *  system). The record is updated in place; the answer is whether it must be
 *  written back. */
export function keepForSnapshotSync(s: SnapshotRecord, rel: string, io: { stamp: () => string | null; copy: () => void }): boolean {
  const plan = planKeep(s, rel);
  if (plan === 'none') return false;
  if (plan === 'kept-empty') {
    markKept(s, rel);
    return true;
  }
  if (judgeKeep(s, rel, io.stamp()) === 'lost') return true;
  try {
    io.copy();
  } catch {
    return false; // nothing on disk to keep: the stamp will say so at a restore
  }
  markKept(s, rel);
  return true;
}

/** The three steps for a hand with asynchronous IO (the editor's backend). */
export async function keepForSnapshot(s: SnapshotRecord, rel: string, io: { stamp: () => Promise<string | null>; copy: () => Promise<void> }): Promise<boolean> {
  const plan = planKeep(s, rel);
  if (plan === 'none') return false;
  if (plan === 'kept-empty') {
    markKept(s, rel);
    return true;
  }
  if (judgeKeep(s, rel, await io.stamp()) === 'lost') return true;
  try {
    await io.copy();
  } catch {
    return false; // nothing on disk to keep: the stamp will say so at a restore
  }
  markKept(s, rel);
  return true;
}
