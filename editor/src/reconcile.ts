/**
 * One document, two hands (the iteration list's 3.6). The owner edits in the
 * editor while an agent writes the same project through ops. The external
 * watch used to offer the whole document to one of them. This merges per
 * layer instead: what only the agent changed is adopted, what only the owner
 * changed stays, and a field both changed is named — never picked silently.
 *
 * Pure: three manifests in (the base as last read from disk, the owner's,
 * the agent's), a manifest and a report out. DocumentModel.adoptExternal
 * applies it; test/reconcile.test.ts runs it in Node.
 */
import type { Manifest } from '../../src/types.js';

export type Side = 'mine' | 'theirs';
export type ConflictKind = 'fields' | 'removed' | 'pixels' | 'order' | 'document';

export interface Conflict {
  /** stable across two runs on the same inputs — the key of the owner's answer */
  key: string;
  kind: ConflictKind;
  /** null for a document-level conflict */
  layerId: string | null;
  /** the fields both hands changed (kind "fields"; empty otherwise) */
  fields: string[];
  /** one sentence for the dialog */
  what: string;
}

export interface ReconcileInput {
  /** layers the owner painted in this session — the agent writing one of
   *  their files is a conflict, not a merge */
  painted?: Iterable<string>;
  /** the same, for masks */
  paintedMasks?: Iterable<string>;
  /** project-relative files whose bytes changed on disk since the base */
  changedFiles?: Iterable<string>;
  /** the owner's answers: conflict key → which hand wins */
  choices?: Record<string, Side>;
}

export interface ReconcileResult {
  manifest: Manifest;
  /** what was adopted — the first half of the dialog, and the undo label */
  applied: string[];
  conflicts: Conflict[];
  /** layers whose session paint the owner gave up (a pixel conflict answered "theirs") */
  dropPaint: string[];
  dropPaintMasks: string[];
}

type Rec = Record<string, unknown>;

/** JSON with object keys sorted: two records that differ only in key order
 *  are the same record (the editor and the ops do not write keys alike). */
function canon(v: unknown): string | undefined {
  return JSON.stringify(v, (_k, x) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Rec)[k]]))
      : x);
}
const same = (a: unknown, b: unknown): boolean => a === b || canon(a) === canon(b);
/** the same record, whatever the key order — the editor asks it of a merged document and the disk */
export const sameRecord = same;
const isStr = (v: unknown): v is string => typeof v === 'string';

const FIELD_LABEL: Record<string, string> = {
  name: '名称', visible: '可见性', opacity: '不透明度', fillOpacity: '填充不透明度', blendMode: '混合模式',
  transform: '位置和大小', mask: '蒙版', maskSourceId: '活蒙版', imageFile: '像素文件', parentId: '所在的组',
  adjustment: '调整', effects: '图层样式', locked: '锁定', lockAlpha: '锁定透明像素', strokes: '笔画记录',
  conv: '涂抹记录', text: '文字', shape: '形状', animation: '帧动画', clipTo: '剪贴', faceFit: '人脸拟合',
  faceParse: '人脸解析', madeBy: '来源', keyframes: '关键帧', isGroup: '组',
};
const fieldLabel = (k: string): string => FIELD_LABEL[k] ?? k;
const list = (ks: string[]): string => ks.map(fieldLabel).join('、');

/** document-level lists of records with an id, and what each is called in
 *  the dialog — they merge item by item (mergeIdList), never as a whole */
const ID_LISTS: Record<string, string> = { paths: '路径', swatches: '色板', marks: '审阅标记', revisions: '修订' };

/** Three-way merge of one record, field by field. A field only one hand
 *  changed takes that hand's value; one both changed (to different values)
 *  takes `prefer`. `touchedBy` is a set, so both hands join it — who wrote a
 *  layer is never something to fight over. */
function mergeRecord(b: Rec, m: Rec, t: Rec, prefer: Side): { merged: Rec; mine: string[]; theirs: string[]; both: string[] } {
  const merged: Rec = { ...b };
  const mine: string[] = [], theirs: string[] = [], both: string[] = [];
  const set = (k: string, v: unknown): void => {
    if (v === undefined) delete merged[k];
    else merged[k] = v;
  };
  for (const k of new Set([...Object.keys(b), ...Object.keys(m), ...Object.keys(t)])) {
    const bv = b[k], mv = m[k], tv = t[k];
    if (k === 'touchedBy') {
      const u = [...new Set([bv, tv, mv].flatMap((v) => (Array.isArray(v) ? v : [])).filter((w) => w === 'owner' || w === 'agent'))];
      set(k, same(u, bv) ? bv : u);
      continue;
    }
    const mChanged = !same(bv, mv), tChanged = !same(bv, tv);
    if (!mChanged && !tChanged) continue;
    if (mChanged && tChanged) {
      if (same(mv, tv)) { set(k, mv); continue; } // the same edit — no argument
      both.push(k);
      set(k, prefer === 'theirs' ? tv : mv);
    } else if (mChanged) { mine.push(k); set(k, mv); }
    else { theirs.push(k); set(k, tv); }
  }
  return { merged, mine, theirs, both };
}
const changedFields = (b: Rec, t: Rec): string[] => [...mergeRecord(b, b, t, 'theirs').theirs];

/** Three-way merge of a document-level list of records with ids (`paths`,
 *  `swatches`): theirs in their order, then what only the owner added; an
 *  item deleted by one hand but changed by the other is a conflict. */
function mergeIdList(b: unknown, m: unknown, t: unknown, idOf: (r: Rec) => string, what: string, choices: Record<string, Side>):
  { value: Rec[]; applied: string[]; conflicts: Conflict[] } {
  const rows = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []) as Rec[];
  const index = (v: unknown): Map<string, Rec> => new Map(rows(v).map((r) => [idOf(r), r]));
  const B = index(b), M = index(m), T = index(t);
  const byId = new Map<string, Rec>();
  const applied: string[] = [], conflicts: Conflict[] = [];
  const ids = [...new Set([...T.keys(), ...M.keys(), ...B.keys()])];
  for (const id of ids) {
    const br = B.get(id), mr = M.get(id), tr = T.get(id);
    const key = `doc:${what}:${id}`;
    if (!br) {
      if (mr && tr) {
        if (same(mr, tr)) byId.set(id, mr);
        else {
          const r = mergeRecord({}, mr, tr, choices[key] ?? 'mine');
          byId.set(id, r.merged);
          conflicts.push({ key, kind: 'document', layerId: null, fields: r.both.length ? r.both : [...new Set([...r.mine, ...r.theirs])], what: `${what}「${id}」：你和 agent 都新增了同 id 的项目` });
        }
      } else if (mr) byId.set(id, mr);
      else if (tr) { byId.set(id, tr); applied.push(`新增${what}「${id}」`); }
      continue;
    }
    if (!mr || !tr) {
      const other = !mr ? tr : mr;
      if (!other || same(br, other)) {
        if (!tr) applied.push(`agent 删除了${what}「${id}」`);
        continue;
      }
      conflicts.push({ key, kind: 'document', layerId: null, fields: changedFields(br, other), what: !mr ? `你删除了${what}「${id}」，agent 改了它` : `agent 删除了${what}「${id}」，你改了它` });
      const keep = !mr ? choices[key] === 'theirs' : choices[key] !== 'theirs';
      if (keep) byId.set(id, other);
      continue;
    }
    if (same(br, mr)) {
      byId.set(id, tr);
      if (!same(br, tr)) applied.push(`采用 agent 对${what}「${id}」的修改`);
      continue;
    }
    if (same(br, tr) || same(mr, tr)) { byId.set(id, mr); continue; }
    const r = mergeRecord(br, mr, tr, choices[key] ?? 'mine');
    byId.set(id, r.merged);
    if (r.both.length) conflicts.push({ key, kind: 'document', layerId: null, fields: r.both, what: `${what}「${id}」：你改了 ${list([...r.mine, ...r.both])}，agent 也改了 ${list([...r.theirs, ...r.both])}` });
    else applied.push(`合并${what}「${id}」`);
  }
  // retain disk ordering first, with owner-only additions after them
  const value = [...T.keys(), ...M.keys()].filter((id, i, all) => byId.has(id) && all.indexOf(id) === i).map((id) => byId.get(id)!);
  return { value, applied, conflicts };
}

export function reconcile(base: Manifest, mine: Manifest, theirs: Manifest, input: ReconcileInput = {}): ReconcileResult {
  const choices = input.choices ?? {};
  const painted = new Set(input.painted ?? []), paintedMasks = new Set(input.paintedMasks ?? []);
  const changedFiles = new Set(input.changedFiles ?? []);
  const byId = (m: Manifest): Map<string, Rec> => new Map(m.layers.map((l) => [l.id, l as unknown as Rec]));
  const B = byId(base), M = byId(mine), T = byId(theirs);
  const merged = new Map<string, Rec>();
  const applied: string[] = [], conflicts: Conflict[] = [];
  const dropPaint: string[] = [], dropPaintMasks: string[] = [];
  const nameOf = (id: string): string => String((M.get(id) ?? T.get(id) ?? B.get(id))?.name ?? id);
  const title = (id: string): string => `「${nameOf(id)}」`;

  // ---- layers, by id ------------------------------------------------------
  const ids = [...new Set([...theirs.layers, ...mine.layers, ...base.layers].map((l) => l.id))];
  for (const id of ids) {
    const b = B.get(id), m = M.get(id), t = T.get(id);
    if (!b) {
      // born on one side since the base
      if (m && t) {
        const r = mergeRecord({}, m, t, choices[`fields:${id}`] ?? 'mine');
        merged.set(id, r.merged);
        if (r.both.length) conflicts.push({ key: `fields:${id}`, kind: 'fields', layerId: id, fields: r.both, what: `${title(id)}：你新建了它，agent 也新建了一个同 id 的图层——你设了 ${list(r.mine)}，agent 设了 ${list(r.theirs)}` });
        else if (r.mine.length || r.theirs.length) applied.push(`合并新建的${title(id)}：你设了 ${list(r.mine)}，agent 设了 ${list(r.theirs)}`);
      } else if (m) merged.set(id, m); // the owner's unsaved layer
      else { merged.set(id, t!); applied.push(`新增图层${title(id)}`); }
      continue;
    }
    if (!m || !t) {
      // gone on one side since the base
      const side = choices[`removed:${id}`] ?? 'mine';
      const fields = !m ? changedFields(b, t!) : changedFields(b, m!);
      if (!fields.length) {
        if (!t) applied.push(`agent 删除了图层${title(id)}`);
        continue; // deleted by one hand, untouched by the other
      }
      conflicts.push({
        key: `removed:${id}`, kind: 'removed', layerId: id, fields,
        what: !m
          ? `${title(id)}：你删除了它，agent 改了它（${list(fields)}）`
          : `${title(id)}：agent 删除了它，你改了它（${list(fields)}）`,
      });
      const keep = !m ? side === 'theirs' : side === 'mine';
      if (keep) merged.set(id, (!m ? t : m)!);
      continue;
    }
    if (same(b, t)) { merged.set(id, m); continue; } // the agent left it alone
    if (same(b, m)) {
      merged.set(id, t);
      applied.push(`采用 agent 对${title(id)}的修改：${list(changedFields(b, t))}`);
      continue;
    }
    const r = mergeRecord(b, m, t, choices[`fields:${id}`] ?? 'mine');
    merged.set(id, r.merged);
    if (r.both.length) {
      conflicts.push({ key: `fields:${id}`, kind: 'fields', layerId: id, fields: r.both, what: `${title(id)}：你改了 ${list([...r.mine, ...r.both])}，agent 也改了 ${list([...r.theirs, ...r.both])}` });
    } else {
      applied.push(`合并${title(id)}：你改了 ${list(r.mine)}，agent 改了 ${list(r.theirs)}`);
    }
  }

  // a group the agent deleted while the owner put a layer into it stays —
  // the child needs its parent. Only a child of the owner's brings it back:
  // a child that is on disk as it was keeps the state the agent left.
  for (const l of [...merged.values()]) {
    const onDisk = isStr(l.id) ? T.get(l.id) : undefined;
    if (onDisk && same(onDisk, l)) continue;
    let parent = isStr(l.parentId) ? l.parentId : null;
    while (parent && !merged.has(parent) && B.has(parent)) {
      merged.set(parent, M.get(parent) ?? B.get(parent)!);
      // its deletion was noted a moment ago — it is no longer news
      const gone = applied.indexOf(`agent 删除了图层${title(parent)}`);
      if (gone >= 0) applied.splice(gone, 1);
      applied.push(`保留了组${title(parent)}——里面有你新建的图层`);
      parent = isStr(B.get(parent)?.parentId) ? (B.get(parent)!.parentId as string) : null;
    }
  }

  // ---- stacking order -----------------------------------------------------
  // the agent's order is the frame (it carries their additions, removals and
  // moves); the owner's own layers and anything kept above go where they sit
  // in the owner's list, beside their nearest surviving neighbour
  const mOrder = mine.layers.map((l) => l.id), bOrder = base.layers.map((l) => l.id);
  const order = theirs.layers.map((l) => l.id).filter((id) => merged.has(id));
  const place = (id: string, inOrder: string[]): void => {
    const at = inOrder.indexOf(id);
    for (let i = at - 1; i >= 0; i--) {
      const p = inOrder[i];
      if (merged.has(p) && order.includes(p)) { order.splice(order.indexOf(p) + 1, 0, id); return; }
    }
    for (let i = at + 1; i < inOrder.length; i++) {
      const n = inOrder[i];
      if (merged.has(n) && order.includes(n)) { order.splice(order.indexOf(n), 0, id); return; }
    }
    order.unshift(id);
  };
  for (const id of mOrder) if (merged.has(id) && !T.has(id) && !order.includes(id)) place(id, mOrder);
  for (const id of bOrder) if (merged.has(id) && !T.has(id) && !order.includes(id)) place(id, bOrder);
  // the owner's own reordering rides on top — unless both hands reordered the
  // same layers, which is named
  const common = new Set(bOrder.filter((id) => merged.has(id) && M.has(id) && T.has(id)));
  const rel = (seq: string[]): string[] => seq.filter((id) => common.has(id));
  const bRel = rel(bOrder), mRel = rel(mOrder), tRel = rel(theirs.layers.map((l) => l.id));
  const sameSeq = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
  const mineMoved = !sameSeq(bRel, mRel), theirsMoved = !sameSeq(bRel, tRel);
  const bothMoved = mineMoved && theirsMoved && !sameSeq(mRel, tRel);
  if (mineMoved || theirsMoved) {
    // whose order: the hand that moved them; the owner's when both did, unless they say otherwise
    const seat = bothMoved ? (choices.order === 'theirs' ? tRel : mRel) : theirsMoved ? tRel : mRel;
    const seats = order.map((id, i) => (common.has(id) ? i : -1)).filter((i) => i >= 0);
    if (seats.length === seat.length) seats.forEach((pos, i) => { order[pos] = seat[i]; });
    if (bothMoved) {
      conflicts.push({ key: 'order', kind: 'order', layerId: null, fields: [], what: '图层顺序：你和 agent 都调整了同一批图层的上下位置' });
    } else {
      applied.push(`图层顺序采用了${mineMoved ? '你的' : 'agent 的'}调整`);
    }
  }

  // ---- pixels -------------------------------------------------------------
  // the agent writing the file of a layer the owner painted this session is
  // the one thing a manifest cannot merge
  const maskFile = (rec: Rec | undefined): string | undefined => {
    const file = (rec?.mask as { file?: unknown } | undefined)?.file;
    return isStr(file) ? file : undefined;
  };
  for (const id of merged.keys()) {
    const here = merged.get(id)!;
    const imageFiles = [here.imageFile, T.get(id)?.imageFile, B.get(id)?.imageFile].filter(isStr);
    const maskFiles = [maskFile(here), maskFile(T.get(id)), maskFile(B.get(id))].filter(isStr);
    if (painted.has(id) && imageFiles.some((f) => changedFiles.has(f))) {
      if (choices[`pixels:${id}`] === 'theirs') {
        dropPaint.push(id);
        applied.push(`${title(id)}的像素采用 agent 的——你这次会话在这一层的笔画已放弃`);
      } else {
        conflicts.push({ key: `pixels:${id}`, kind: 'pixels', layerId: id, fields: ['imageFile'], what: `${title(id)}的像素：你这次会话画过它，agent 也写了它的文件` });
      }
    }
    if (paintedMasks.has(id) && maskFiles.some((f) => changedFiles.has(f))) {
      if (choices[`mask:${id}`] === 'theirs') {
        dropPaintMasks.push(id);
        applied.push(`${title(id)}的蒙版采用 agent 的——你这次会话在这一层蒙版上的笔画已放弃`);
      } else {
        conflicts.push({ key: `mask:${id}`, kind: 'pixels', layerId: id, fields: ['mask'], what: `${title(id)}的蒙版：你这次会话画过它，agent 也写了它的文件` });
      }
    }
  }

  // ---- the document around the layers ------------------------------------
  const out = structuredClone(mine) as Manifest & Rec;
  const docB = base as unknown as Rec, docM = mine as unknown as Rec, docT = theirs as unknown as Rec;
  for (const k of new Set([...Object.keys(docB), ...Object.keys(docM), ...Object.keys(docT)])) {
    if (k === 'layers') continue;
    if (same(docB[k], docM[k])) {
      // the owner left it alone: the agent's value, if they changed it
      if (docT[k] === undefined) delete out[k];
      else out[k] = structuredClone(docT[k]);
      if (!same(docB[k], docT[k])) applied.push(`文档的 ${k === 'canvas' ? '画布' : k} 采用了 agent 的`);
      continue;
    }
    if (same(docB[k], docT[k]) || same(docM[k], docT[k])) continue; // only the owner changed it, or both the same way
    if (k === 'version') { out.version = Math.max(mine.version, theirs.version) as Manifest['version']; continue; }
    // lists of records with ids merge item by item: the owner adds a mark in
    // the editor while the agent resolves another and read-stamps a revision
    if (ID_LISTS[k] !== undefined) {
      const r = mergeIdList(docB[k], docM[k], docT[k], (rec) => String(rec.id ?? rec.name ?? ''), ID_LISTS[k], choices);
      (out as Rec)[k] = r.value;
      applied.push(...r.applied);
      conflicts.push(...r.conflicts);
      continue;
    }
    if (choices[`doc:${k}`] === 'theirs') {
      out[k] = structuredClone(docT[k]);
      applied.push(`文档的 ${k} 采用了 agent 的`);
    } else {
      conflicts.push({ key: `doc:${k}`, kind: 'document', layerId: null, fields: [k], what: `文档设置 ${k}：你改了它，agent 也改了它` });
    }
  }
  out.layers = order.map((id) => merged.get(id)!) as unknown as Manifest['layers'];
  return { manifest: out, applied, conflicts, dropPaint, dropPaintMasks };
}
