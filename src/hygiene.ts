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
 *  pattern tiles, smart-object originals, animation frames, spot channels
 *  and the correction revisions' overlays. */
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
