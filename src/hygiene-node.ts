/**
 * Project hygiene on disk (the iteration list's 3.10) — the node half of
 * `hygiene.ts`: the walk under images/, the deletion, and the snapshot index.
 * The pure half stays free of host APIs because the editor imports it.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { keepForSnapshotSync, parseSnapshotRecord, referencedFiles, stampOf, unreferencedFrom, SNAPSHOT_DIR, type SnapshotMeta, type SnapshotRecord, type Unreferenced } from './hygiene.js';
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
 *  would climb out is refused by name before anything is removed. A history
 *  snapshot's manifest may still name a file the project's no longer does:
 *  each one is kept for the snapshots before it goes. */
export function deleteUnreferenced(root: string, files: Unreferenced[]): void {
  const base = resolve(root, 'images') + sep;
  for (const { rel } of files) {
    // as given and as resolved: under images/, and no `..` in either separator
    if (!rel.startsWith('images/') || rel.split(/[\\/]/).includes('..') || !resolve(root, rel).startsWith(base)) {
      throw new Error(`prune: "${rel}" is not a file inside images/ — nothing was deleted`);
    }
  }
  for (const { rel } of files) {
    keepForSnapshots(root, rel);
    rmSync(resolve(root, rel), { force: true });
  }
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

/** Copy-on-write for the agent's hand. `applyOps` writes straight to disk,
 *  where the editor's backend wrapper never sees it, so a snapshot's files
 *  used to be lost to every agent batch that touched them — the stamps and
 *  the `lost` marks said so afterwards. Before a batch replaces `rel`, the
 *  project's snapshots keep its bytes: the editor's own decision (the same
 *  three steps, `keepForSnapshotSync`), over the records on disk. The editor
 *  reads a record again before it decides, so the two hands cannot overwrite
 *  each other's. */
export function keepForSnapshots(root: string, rel: string): void {
  const dir = join(root, SNAPSHOT_DIR);
  let ids: string[] = [];
  try {
    ids = readdirSync(dir);
  } catch {
    return; // no snapshots/ folder: nothing to keep for
  }
  let onDisk: string | null | undefined;
  for (const id of ids) {
    let s: SnapshotRecord | null = null;
    try {
      s = parseSnapshotRecord(readFileSync(join(dir, id, 'snapshot.json'), 'utf8'));
    } catch {
      continue; // a folder without a readable record was interrupted, or is not ours
    }
    if (!s) continue;
    const changed = keepForSnapshotSync(s, rel, {
      stamp: () => {
        if (onDisk === undefined) {
          let st: Stats | null = null;
          try {
            st = statSync(join(root, rel));
          } catch {
            // nothing on disk: the record will say so
          }
          onDisk = st ? stampOf(st) : null;
        }
        return onDisk;
      },
      copy: () => {
        const to = join(dir, id, 'files', rel);
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(join(root, rel), to);
      },
    });
    if (changed) writeFileSync(join(dir, id, 'snapshot.json'), JSON.stringify(s));
  }
}

/** A project file's absolute path as the snapshot records name it
 *  (project-relative, forward slashes); null for a path outside the project. */
function relUnderRoot(root: string, abs: string): string | null {
  const rel = relative(resolve(root), resolve(abs)).split(sep).join('/');
  return rel && rel !== '..' && !rel.startsWith('../') ? rel : null;
}

/** `keepForSnapshots` for a file given by its absolute path. */
export function keepForSnapshotsAt(root: string, abs: string): void {
  const rel = relUnderRoot(root, abs);
  if (rel) keepForSnapshots(root, rel);
}

/** Writes a project file for an op — the one way the op channel replaces a
 *  file's bytes. Like every editor write it is copy-on-write for the history
 *  snapshots first, so an agent's batch no longer costs a snapshot the files
 *  it touches. */
export function writeProjectFile(root: string, rel: string, bytes: Uint8Array): void {
  keepForSnapshots(root, rel);
  mkdirSync(dirname(resolve(root, rel)), { recursive: true });
  writeFileSync(resolve(root, rel), bytes);
}

/** The same for a file given by its absolute path. */
export function writeProjectPath(root: string, abs: string, bytes: Uint8Array): void {
  const rel = relUnderRoot(root, abs);
  if (rel) keepForSnapshots(root, rel);
  writeFileSync(abs, bytes);
}
