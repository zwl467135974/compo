/**
 * Project hygiene on disk (the iteration list's 3.10) — the node half of
 * `hygiene.ts`: the walk under images/, the deletion, and the snapshot index.
 * The pure half stays free of host APIs because the editor imports it.
 */
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { referencedFiles, unreferencedFrom, SNAPSHOT_DIR, type SnapshotMeta, type Unreferenced } from './hygiene.js';
import type { Manifest } from './types.js';

/** Every file under images/, as the listing takes it */
export function listImageFiles(root: string): Array<[string, number, number]> {
  const out: Array<[string, number, number]> = [];
  const walk = (rel: string): void => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return; // no images/ folder yet: a project with nothing in it
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(child);
      else if (e.isFile()) {
        const st = statSync(join(root, child));
        out.push([child, st.size, st.mtimeMs]);
      }
    }
  };
  walk('images');
  return out;
}

/** The image files under a project that its manifest does not name, largest first */
export function unreferencedFiles(root: string, m: Manifest): Unreferenced[] {
  return unreferencedFrom(listImageFiles(root), referencedFiles(m));
}

/** Deletes them — only inside images/, and only what was listed. A path that
 *  would climb out is refused by name before anything is removed. */
export function deleteUnreferenced(root: string, files: Unreferenced[]): void {
  const base = resolve(root, 'images') + sep;
  for (const { rel } of files) {
    // as given and as resolved: under images/, and no `..` in either separator
    if (!rel.startsWith('images/') || rel.split(/[\\/]/).includes('..') || !resolve(root, rel).startsWith(base)) {
      throw new Error(`prune: "${rel}" is not a file inside images/ — nothing was deleted`);
    }
  }
  for (const { rel } of files) rmSync(resolve(root, rel), { force: true });
}

/** The history snapshots a project holds, newest first — read-only for the
 *  agent: the editor restores them, a file copy from outside would meet its
 *  external-change watch half-way. */
export function listSnapshots(root: string): SnapshotMeta[] {
  const out: SnapshotMeta[] = [];
  let ids: string[] = [];
  try {
    ids = readdirSync(join(root, SNAPSHOT_DIR));
  } catch {
    return out;
  }
  for (const id of ids) {
    try {
      const meta = JSON.parse(readFileSync(join(root, SNAPSHOT_DIR, id, 'snapshot.json'), 'utf8'));
      if (meta && typeof meta.id === 'string' && typeof meta.name === 'string') out.push({ id: meta.id, name: meta.name, at: meta.at ?? 0, label: meta.label });
    } catch {
      // a folder without a readable snapshot.json is not a snapshot
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
