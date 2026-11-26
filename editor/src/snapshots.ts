/**
 * History snapshots — the editor side (the iteration list's 3.10). A named
 * state of the whole project the owner can come back to after the undo stack
 * has rolled past it (PS's history snapshots), kept in the project folder:
 *
 *   snapshots/<id>/manifest.json    the document at that moment
 *   snapshots/<id>/snapshot.json    its name, when, and a stamp (size:mtime)
 *                                   of every file its manifest names
 *   snapshots/<id>/files/<rel>      a file's OLD bytes — only once something
 *                                   is about to replace it
 *
 * Copy-on-write is what keeps a snapshot cheap: taking one copies nothing
 * but two small texts. Every project write in the editor goes through a
 * backend wrapped with `doc.beforeOverwrite`, and a snapshot that still shows
 * the file's current bytes keeps them first. Restoring puts the kept copies
 * back, checks the rest against its stamps, and says which files it could not
 * bring back — a file overwritten from outside the editor (an agent's batch
 * writes straight to disk) has no kept copy, and the stamp shows it.
 *
 * The project folder is the truth, so the snapshots live in it and survive a
 * restart. `compo snapshots` lists them for the agent; the editor restores.
 */
import { referencedFiles, SNAPSHOT_DIR, type SnapshotMeta } from '../../src/hygiene.js';
import type { DocumentModel } from './document.js';

export interface Snapshot extends SnapshotMeta {
  /** every file the snapshot's manifest names: "size:mtimeMs" as it was on disk, or "missing" */
  files: Record<string, string>;
  /** the files this snapshot holds a copy of */
  kept: string[];
  /** the files whose bytes were replaced from outside the editor after the
   *  snapshot and before anything kept them: a restore leaves them as they
   *  are and says so, rather than hand back bytes that are not the snapshot's */
  lost: string[];
}

export interface RestoreReport {
  /** put back from a kept copy (or removed: the file did not exist then) */
  copied: string[];
  /** still the same bytes, by size and time — nothing to do */
  unchanged: string[];
  /** changed since the snapshot and never kept: these are NOT the snapshot's */
  missing: string[];
}

const folderOf = (id: string): string => `${SNAPSHOT_DIR}/${id}`;
const recordOf = (id: string): string => `${folderOf(id)}/snapshot.json`;
const MISSING = 'missing';

/** The project's snapshots, newest first — an empty list when it has none.
 *  Also what `doc.snapshots` holds from here on. */
export async function loadSnapshots(doc: DocumentModel): Promise<Snapshot[]> {
  const out: Snapshot[] = [];
  for (const id of await doc.listProjectFolder(SNAPSHOT_DIR)) {
    const text = await doc.readProjectText(recordOf(id));
    if (!text) continue;
    try {
      const s = JSON.parse(text) as Snapshot;
      // snapshot.json is written last: a folder without a readable one was interrupted
      if (typeof s.id === 'string' && typeof s.name === 'string' && s.files && Array.isArray(s.kept)) out.push({ ...s, lost: Array.isArray(s.lost) ? s.lost : [] });
    } catch {
      // not a snapshot
    }
  }
  out.sort((a, b) => b.at - a.at);
  doc.snapshots = out;
  return out;
}

/** A named snapshot of the project as it is on disk. Call it with the
 *  document saved: what is only in memory is not in it. */
export async function takeSnapshot(doc: DocumentModel, name: string, label?: string): Promise<Snapshot> {
  if (!doc.dir || !doc.manifest) throw new Error('先保存项目——快照存在项目文件夹里');
  const id = `${Date.now().toString(36)}-${Array.from(crypto.getRandomValues(new Uint8Array(3))).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  const stats = await doc.projectFileStats();
  const files: Record<string, string> = {};
  for (const rel of referencedFiles(doc.manifest)) {
    const st = stats[rel];
    files[rel] = st ? `${st.size}:${st.mtimeMs}` : MISSING;
  }
  const snapshot: Snapshot = { id, name: name.trim() || '快照', at: Date.now(), label, files, kept: [], lost: [] };
  await doc.writeProjectText(`${folderOf(id)}/manifest.json`, JSON.stringify(doc.manifest, null, 2));
  await doc.writeProjectText(recordOf(id), JSON.stringify(snapshot));
  doc.snapshots = [snapshot, ...(doc.snapshots ?? [])];
  return snapshot;
}

/** Copy-on-write: before `rel` is replaced, every snapshot its manifest
 *  names and that holds no copy of it yet keeps the bytes on disk now — but
 *  only if those are still the bytes it saw. A file rewritten from outside
 *  the editor (an agent's batch writes straight to disk) no longer matches
 *  the snapshot's stamp: there is nothing of the snapshot's left to keep, so
 *  it is recorded as lost, and a restore says so instead of handing back the
 *  other hand's pixels as if they were the snapshot's. */
export async function keepForSnapshots(doc: DocumentModel, rel: string): Promise<void> {
  let onDisk: string | null | undefined;
  for (const s of doc.snapshots ?? []) {
    if (!(rel in s.files) || s.kept.includes(rel) || s.lost.includes(rel)) continue;
    if (s.files[rel] === MISSING) {
      s.kept.push(rel);
    } else {
      if (onDisk === undefined) {
        const st = (await doc.projectFileStats())[rel];
        onDisk = st ? `${st.size}:${st.mtimeMs}` : null;
      }
      if (onDisk !== s.files[rel]) {
        s.lost.push(rel);
      } else {
        try {
          await doc.copyProjectFile(rel, `${folderOf(s.id)}/files/${rel}`);
        } catch {
          continue; // nothing on disk to keep: the stamp will say so at a restore
        }
        s.kept.push(rel);
      }
    }
    await doc.writeProjectText(recordOf(s.id), JSON.stringify(s));
  }
}

/** Puts a snapshot's files and manifest back on disk. The document on screen
 *  does not move: the caller reopens the project (history restarts there). */
export async function restoreSnapshot(doc: DocumentModel, id: string): Promise<RestoreReport> {
  const s = (doc.snapshots ?? await loadSnapshots(doc)).find((x) => x.id === id);
  if (!s) throw new Error('找不到这个快照');
  const manifest = await doc.readProjectText(`${folderOf(id)}/manifest.json`);
  if (!manifest) throw new Error('快照的清单读不出来');
  JSON.parse(manifest); // a damaged record is refused before any file is touched
  const stats = await doc.projectFileStats();
  const report: RestoreReport = { copied: [], unchanged: [], missing: [] };
  for (const [rel, stamp] of Object.entries(s.files)) {
    if (s.kept.includes(rel)) {
      // a file written back is a write like any other: the other snapshots keep the bytes it replaces
      if (stamp === MISSING) await doc.deleteProjectPath(rel);
      else await doc.copyProjectFile(`${folderOf(id)}/files/${rel}`, rel);
      report.copied.push(rel);
    } else if (s.lost.includes(rel)) {
      report.missing.push(rel);
    } else if (stamp === MISSING) {
      // referenced but not on disk then, and never replaced since: as it was
      report.unchanged.push(rel);
    } else {
      const st = stats[rel];
      if (st && `${st.size}:${st.mtimeMs}` === stamp) report.unchanged.push(rel);
      else report.missing.push(rel);
    }
  }
  await doc.writeManifestJson(manifest);
  return report;
}

export async function removeSnapshot(doc: DocumentModel, id: string): Promise<void> {
  await doc.deleteProjectPath(folderOf(id));
  doc.snapshots = (doc.snapshots ?? []).filter((s) => s.id !== id);
}

export async function renameSnapshot(doc: DocumentModel, id: string, name: string): Promise<void> {
  const s = (doc.snapshots ?? []).find((x) => x.id === id);
  if (!s || !name.trim()) return;
  s.name = name.trim();
  await doc.writeProjectText(recordOf(id), JSON.stringify(s));
}

// ---- the history dialog's snapshot rows ──────────────────────────────

export interface SnapshotDeps {
  doc: DocumentModel;
  /** saves, then takes the snapshot: what is only in memory would not be in it */
  take: (name: string) => Promise<void>;
  /** saves, keeps the state being left as a snapshot of its own, puts this one back, reopens the project */
  restore: (id: string) => Promise<void>;
}

const when = (at: number): string => new Date(at).toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const button = (label: string, title: string, run: () => void): HTMLButtonElement => {
  const b = document.createElement('button');
  b.textContent = label;
  b.title = title;
  b.style.padding = '2px 8px';
  b.addEventListener('click', run);
  return b;
};

/** The snapshots of the history dialog: a name and a button, then one row per
 *  snapshot — 回到, an inline rename, 删除. `doc.snapshots` is read on first
 *  display and kept current by every action here. */
export function snapshotSection(deps: SnapshotDeps): HTMLElement {
  const { doc } = deps;
  const heading = document.createElement('div');
  heading.className = 'dlg-section';
  heading.textContent = '快照';
  const head = document.createElement('div');
  head.className = 'dlg-inline';
  head.style.marginBottom = '6px';
  const name = document.createElement('input');
  name.className = 'dlg-input';
  name.placeholder = '快照名称（缺省按序号）';
  name.maxLength = 60;
  const add = document.createElement('button');
  add.textContent = '创建快照';
  add.style.whiteSpace = 'nowrap';
  add.title = '记住整个项目的此刻。撤销栈翻过去了也能回到；存在项目的 snapshots/ 里，重开项目还在';
  head.append(name, document.createTextNode(' '), add);
  const list = document.createElement('div');
  list.style.cssText = 'display:flex; flex-direction:column; gap:4px; max-height:38vh; overflow:auto; margin-bottom:8px;';
  const wrap = document.createElement('div');
  wrap.style.cssText = 'padding-bottom:8px; margin-bottom:6px; border-bottom:1px solid var(--line);';
  wrap.append(heading, head, list);

  const note = (text: string): HTMLElement => {
    const p = document.createElement('p');
    p.className = 'reconcile-notes';
    p.style.margin = '2px 0 2px 4px';
    p.textContent = text;
    return p;
  };
  const busy = (text: string): void => {
    add.disabled = true;
    list.replaceChildren(note(text));
  };
  const idle = (): void => {
    add.disabled = false;
    render();
  };
  const render = (): void => {
    const all = doc.snapshots;
    list.replaceChildren();
    if (!all) {
      list.append(note('读取中…'));
      return;
    }
    if (!all.length) {
      list.append(note('还没有快照。快照只抄两份小文件，之后只有被改写的图层才留一份旧像素。'));
      return;
    }
    for (const s of all) {
      const r = document.createElement('div');
      r.className = 'reconcile-row';
      const what = document.createElement('div');
      what.className = 'what';
      const title = document.createElement('span');
      title.textContent = s.name;
      const meta = document.createElement('span');
      meta.style.cssText = 'color:var(--text-dim); font-size:12px; margin-left:8px;';
      meta.textContent = `${when(s.at)}${s.label ? ` · ${s.label}` : ''}`;
      what.append(title, meta);
      const pick = document.createElement('div');
      pick.className = 'pick';
      pick.append(
        button('回到', `回到「${s.name}」：此前的状态自己成为一个快照，不会丢`, () => {
          busy('正在回到快照…');
          deps.restore(s.id)
            // the project was just reopened: its snapshot index was dropped with the rest, and this list is still on screen
            .then(() => doc.snapshots ?? loadSnapshots(doc))
            .then(idle, (e: unknown) => {
              idle();
              alert(`回到快照失败：${e instanceof Error ? e.message : String(e)}`);
            });
        }),
        button('改名', '重命名这个快照', () => {
          const edit = document.createElement('input');
          edit.className = 'dlg-input';
          edit.value = s.name;
          edit.maxLength = 60;
          edit.style.width = '160px';
          title.replaceWith(edit);
          edit.focus();
          edit.select();
          let done = false;
          const commit = (): void => {
            if (done) return;
            done = true;
            void renameSnapshot(doc, s.id, edit.value).then(render, render);
          };
          edit.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
            if (ev.key === 'Escape') { done = true; render(); }
          });
          edit.addEventListener('blur', commit);
        }),
        button('删除', '删除这个快照（项目本身不动）', () => {
          busy('正在删除…');
          void removeSnapshot(doc, s.id).then(idle, idle);
        }),
      );
      r.append(what, pick);
      list.append(r);
    }
  };
  add.addEventListener('click', () => {
    busy('正在创建快照…');
    deps.take(name.value.trim()).then(() => { name.value = ''; idle(); }, (e: unknown) => { idle(); alert(`创建快照失败：${e instanceof Error ? e.message : String(e)}`); });
  });
  render();
  if (!doc.snapshots) void loadSnapshots(doc).then(render, () => { doc.snapshots = []; render(); });
  return wrap;
}
