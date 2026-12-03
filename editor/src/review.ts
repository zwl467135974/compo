/**
 * Correction as a protocol — the editor side (the iteration list's 3.7).
 * The line's own merge script (demo/portrait-merge.ts) was the prototype:
 * the owner's corrections on a layer are the data, and the agent reads them
 * before it applies any rule. Here that is a gesture instead of a script.
 *
 *   提交修正…   commits a layer as a named revision: its strokes as data
 *               and an overlay picture of them on the photo. The agent must
 *               read it before a rule rewrites a protected layer.
 *   审阅标记     a region and a sentence, drawn on the canvas, from either
 *               hand — the owner's reach the agent, the agent's reach here.
 *
 * Nothing here touches pixels: a revision and a mark are manifest records
 * (additive, any version) and one PNG under images/revisions/. One exception
 * to "any version": a revision holding a stroke that carries what it was
 * painted under — a lock, a selection — takes the document to format 27, the
 * same rule a strokePath writes by (src/paint/stroke-context.ts).
 */
import type { Manifest, Revision, ReviewMark } from '../../src/types.js';
import type { DocumentModel, HistoryEntry } from './document.js';
import type { Viewport } from './viewport.js';
import type { Backend } from './backend.js';
import type { SessionStrokeRecord } from './tools2d.js';
import { handSummary, strokeDelta, strokeOf, type HandSummary, type RevisionStroke, type TileEdit } from '../../src/paint/hand-strokes.js';
import { versionToCarry } from '../../src/paint/stroke-context.js';
import { loadLayerPicture } from './compare.js';
import { openShell } from './dialogs.js';
import { floating } from './histogram.js';

export interface ReviewDeps {
  doc: DocumentModel;
  viewport: Viewport;
  backend: Backend;
  /** this session's stroke records (they outlive a tab switch: filter by `dir`) */
  strokes: () => SessionStrokeRecord[];
  /** the in-app input dialog */
  prompt: (title: string, value: string) => Promise<string | null>;
  /** save the project now — a submitted revision must reach the agent */
  save: () => Promise<void>;
  toast: (text: string, holdMs?: number) => void;
  activeLayerId: () => string | null;
  /** redraw the chrome and the canvas */
  render: () => void;
}

type Rect = [number, number, number, number];

const newId = (prefix: string): string =>
  `${prefix}-${Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, '0')).join('')}`;

const layerName = (doc: DocumentModel, id: string): string => doc.layers.find((l) => l.id === id)?.name ?? id;

/** what waits on the document: revisions the agent has not read, open marks */
export function reviewCount(m: Manifest | null | undefined): { unread: number; open: number } {
  return {
    unread: (m?.revisions ?? []).filter((r) => !r.read).length,
    open: (m?.marks ?? []).filter((k) => !k.resolved).length,
  };
}

/** A layer's picture in document space as it is NOW — a layer painted in
 *  this session shows its session raster, not the file on disk; anything
 *  else is read from its file (it may be hidden: the document keeps no
 *  decoded copy of a hidden layer). */
async function pictureOf(doc: DocumentModel, layerId: string): Promise<HTMLCanvasElement | null> {
  const layer = doc.layers.find((l) => l.id === layerId);
  const m = doc.manifest;
  if (!layer || layer.kind !== 'image' || !m) return null;
  const painted = doc.painted.get(layerId);
  if (!painted) return loadLayerPicture(doc, layerId);
  const canvas = document.createElement('canvas');
  canvas.width = m.canvas.width;
  canvas.height = m.canvas.height;
  const cx = canvas.getContext('2d')!;
  const t = layer.transform;
  const src = painted.canvas;
  cx.imageSmoothingQuality = 'high';
  cx.imageSmoothingEnabled = (t?.width ?? src.width) !== src.width || (t?.height ?? src.height) !== src.height;
  cx.drawImage(src, t?.x ?? 0, t?.y ?? 0, t?.width ?? src.width, t?.height ?? src.height);
  return canvas;
}

const row = (parent: HTMLElement, label: string, el: HTMLElement): void => {
  const r = document.createElement('label');
  r.className = 'dlg-row';
  r.style.marginBottom = '6px';
  const s = document.createElement('span');
  s.textContent = label;
  r.append(s, el);
  parent.append(r);
};

const select = (doc: DocumentModel, ids: Array<string>, lead: Array<[string, string]> = []): HTMLSelectElement => {
  const sel = document.createElement('select');
  sel.className = 'dlg-input';
  for (const [value, text] of lead) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    sel.append(o);
  }
  for (const id of ids) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = layerName(doc, id);
    sel.append(o);
  }
  return sel;
};

/** a history entry that changed pixels */
type PaintEntry = Extract<HistoryEntry, { type: 'paint' }>;
/** a layer's placement of its raster in the document */
type Placement = { x?: number; y?: number; width?: number; height?: number };

/** what the dialogs call a stroke's tool by */
const TOOL_LABEL: Record<string, string> = { brush: '画笔', eraser: '橡皮', blur: '模糊画笔', smudge: '涂抹', warp: '液化', dodge: '减淡', burn: '加深', sponge: '海绵', clone: '仿制图章', heal: '修复', 'spot-heal': '斑点修复', 'color-replace': '颜色替换', 'background-eraser': '背景橡皮擦', 'pattern-stamp': '图案图章', history: '历史记录画笔' };
export const handToolLabel = (tool: string): string => TOOL_LABEL[tool] ?? tool;
/** the tools whose strokes cannot be replayed from their record, and why, in the owner's words */
const WHY_LABEL: Record<string, string> = {
  clone: '要读取取样点下的像素', heal: '要读取取样点下的像素', 'spot-heal': '要靠空洞四周的像素来填',
  'color-replace': '它的设置不在记录里', 'background-eraser': '它的设置不在记录里', 'pattern-stamp': '要读取图案', history: '要读取一个历史状态',
};

/** The strokes of this session on a layer that are still on the canvas. */
const liveOf = (deps: ReviewDeps, layerId: string): SessionStrokeRecord[] =>
  deps.strokes().filter((r) => r.dir === (deps.doc.dir ?? '') && r.layerId === layerId && !r.undone);

/** what was painted on a layer this session, and whether it can be made again */
const describe = (hand: HandSummary): string => {
  if (!hand.total) return '没有在这一层画过';
  const tools = hand.tools.map((t) => `${handToolLabel(t.tool)} ${t.count}`).join('、');
  const replay = [`可重放 ${hand.exact}`, ...(hand.approx ? [`近似 ${hand.approx}（GPU 画的那条路，±1/255）`] : []), ...(hand.none ? [`不可重放 ${hand.none}`] : [])].join('、');
  const why = hand.tools.filter((t) => WHY_LABEL[t.tool]).map((t) => `${handToolLabel(t.tool)}——${WHY_LABEL[t.tool]}`).join('；');
  return `画了 ${hand.total} 笔（${tools}）：${replay}${why ? `；不可重放的原因：${why}` : ''}`;
};

/** The history entries of a layer that are strokes of this session, oldest first. */
const strokeEditsOf = (doc: DocumentModel, layerId: string): PaintEntry[] => {
  const out: PaintEntry[] = [];
  for (const e of doc.exportHistory().past) if (e.type === 'paint' && e.layerId === layerId && e.strokeSeqs?.length) out.push(e);
  return out;
};

/** The owner's strokes on a layer, alone, in document space: every pixel they
 *  changed, read off the tiles before and after that their history entries
 *  keep — an erasing stroke's marks red, a stroke on the mask cyan. Null when
 *  the history no longer holds them (older than its hundred steps, or another
 *  page's life): the caller shows the layer whole, as before. */
function handPicture(doc: DocumentModel, layerId: string, live: SessionStrokeRecord[]): HTMLCanvasElement | null {
  const painted = doc.painted.get(layerId);
  const m = doc.manifest;
  if (!m || (!painted && !doc.paintedMaskLayers.get(layerId))) return null;
  const bySeq = new Map(live.map((r) => [r.seq, r] as const));
  const pixels: TileEdit[] = [];
  const mask: TileEdit[] = [];
  for (const e of strokeEditsOf(doc, layerId)) {
    // only a stroke that erases marks the alpha it took away: a blur spreads alpha thin at an edge, a clone stamp replaces it
    const erase = e.strokeSeqs!.some((seq) => {
      const r = bySeq.get(seq);
      return r !== undefined && (
        (r.kind === undefined && (r.brush as { erase?: unknown }).erase === true)
        || (r.kind === 'density' && r.tool === 'eraser')
        || (r.kind === 'stamp' && r.tool === 'background-eraser')
      );
    });
    if (e.mask) mask.push({ before: e.before, after: e.after, mask: true });
    else pixels.push({ before: e.before, after: e.after, erase });
  }
  const canvas = document.createElement('canvas');
  canvas.width = m.canvas.width;
  canvas.height = m.canvas.height;
  const cx = canvas.getContext('2d')!;
  /** one raster's marks, placed in the document as the layer places that raster */
  const draw = (edits: TileEdit[], width: number, height: number, place: Placement | undefined): void => {
    if (!edits.length) return;
    const sheet = document.createElement('canvas');
    sheet.width = width;
    sheet.height = height;
    sheet.getContext('2d')!.putImageData(new ImageData(strokeDelta(edits, width, height).rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    cx.imageSmoothingQuality = 'high';
    cx.imageSmoothingEnabled = (place?.width ?? width) !== width || (place?.height ?? height) !== height;
    cx.drawImage(sheet, place?.x ?? 0, place?.y ?? 0, place?.width ?? width, place?.height ?? height);
  };
  // the layer's pixels live in its raster, placed by its transform; its mask is a document-sized picture
  if (painted) draw(pixels, painted.store.width, painted.store.height, doc.layers.find((l) => l.id === layerId)?.transform);
  draw(mask, m.canvas.width, m.canvas.height, undefined);
  return pixels.length || mask.length ? canvas : null;
}

/** 图层 › 提交修正… — commit a layer as a named revision. */
export function openSubmitCorrection(deps: ReviewDeps): void {
  const { doc } = deps;
  const m = doc.manifest;
  if (!m) return;
  if (!doc.dir) {
    deps.toast('先保存项目——修正要写进项目文件夹才能交给 agent', 4000);
    return;
  }
  const images = doc.layers.filter((l) => l.kind === 'image' && !l.isGroup).map((l) => l.id);
  if (images.length === 0) {
    deps.toast('没有可以提交的图层');
    return;
  }
  const { body, close } = openShell('提交修正');
  const dialog = body.closest('.dialog') as HTMLElement;

  const layerSel = select(doc, images);
  const active = deps.activeLayerId();
  layerSel.value = images.find((id) => id === active)
    ?? images.find((id) => /修正|fix/i.test(layerName(doc, id)))
    ?? images[images.length - 1];
  row(body, '修正图层', layerSel);

  const nameIn = document.createElement('input');
  nameIn.className = 'dlg-input';
  nameIn.value = `修正 ${(m.revisions ?? []).length + 1}`;
  row(body, '名称', nameIn);

  const noteIn = document.createElement('textarea');
  noteIn.className = 'dlg-input';
  noteIn.rows = 3;
  noteIn.placeholder = '给 agent 的一句话：这条线照我画的为准，不要再按规则重画…';
  row(body, '说明', noteIn);

  const overSel = select(doc, images, [['', '（无——白底）']]);
  overSel.value = images.find((id) => id !== layerSel.value && doc.layers.find((l) => l.id === id)?.faceFit !== undefined)
    ?? images.find((id) => id !== layerSel.value)
    ?? '';
  row(body, '叠图底图', overSel);

  const fadeRow = document.createElement('label');
  fadeRow.className = 'dlg-inline';
  fadeRow.style.marginBottom = '6px';
  const fade = document.createElement('input');
  fade.type = 'checkbox';
  fade.checked = true;
  fadeRow.append(fade, document.createTextNode(' 底图变淡（修正更醒目）'));
  body.append(fadeRow);

  const info = document.createElement('p');
  info.className = 'hint';
  const marksLine = document.createElement('p');
  marksLine.className = 'hint';
  const refresh = (): void => {
    const id = layerSel.value;
    const live = liveOf(deps, id);
    const hand = handSummary(live);
    // the overlay is drawn from the history entries of the strokes: one older than the history's hundred steps is a record still, but not in the picture
    const inHistory = new Set(strokeEditsOf(doc, id).flatMap((e) => e.strokeSeqs ?? [])).size;
    const short = live.length > 0 && inHistory < live.length;
    info.textContent = `这一层本次会话${describe(hand)}。${hand.total ? `叠图只画这些笔画（擦掉的地方标红）${short ? `——历史里只剩最近 ${inHistory} 笔的改动，更早的笔画有记录、不在叠图里` : ''}。` : ''}`;
    const openMarks = (doc.manifest?.marks ?? []).filter((k) => !k.resolved);
    marksLine.textContent = openMarks.length
      ? `随修订提交 ${openMarks.length} 条未解决的审阅标记：${openMarks.map((k) => `「${k.text.slice(0, 18)}」`).join(' ')}`
      : '没有未解决的审阅标记随修订提交。';
  };
  layerSel.addEventListener('change', refresh);
  refresh();

  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = '提交后 agent 必须先读这张叠图，才能对受保护的图层做整层改写——force 也不行。';
  body.append(info, marksLine, hint);

  // Live-refresh summary & marks if undo/redo or mark edits happen behind the open dialog.
  const onDocChanged = (): void => {
    if (!dialog.isConnected) {
      cleanup();
      return;
    }
    refresh();
  };
  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    cleanup();
    close();
  };
  const cleanup = (): void => {
    document.removeEventListener('keydown', onEscape, true);
    window.removeEventListener('compo:doc-changed', onDocChanged);
  };
  window.addEventListener('compo:doc-changed', onDocChanged);
  document.addEventListener('keydown', onEscape, true);
  // 取消 and Escape close without a revision
  dialog.querySelector('[data-act="cancel"]')?.addEventListener('click', () => { cleanup(); close(); });
  const ok = dialog.querySelector('[data-act="ok"]') as HTMLButtonElement;
  ok.addEventListener('click', () => {
    const name = nameIn.value.trim();
    if (!name) {
      nameIn.focus();
      return;
    }
    const layerId = layerSel.value;
    const note = noteIn.value.trim();
    const over = overSel.value;
    const dim = fade.checked;
    ok.disabled = true;
    ok.textContent = '提交中…';
    void (async () => {
      const dir = doc.dir!;
      const id = newId('r');
      const fix = await pictureOf(doc, layerId);
      if (!fix) throw new Error(`读不到图层「${layerName(doc, layerId)}」的像素`);
      const backdrop = over ? await pictureOf(doc, over) : null;
      const cv = document.createElement('canvas');
      cv.width = fix.width;
      cv.height = fix.height;
      const cx = cv.getContext('2d')!;
      cx.fillStyle = '#ffffff';
      cx.fillRect(0, 0, cv.width, cv.height);
      if (backdrop) {
        cx.globalAlpha = dim ? 0.4 : 1;
        cx.drawImage(backdrop, 0, 0);
        cx.globalAlpha = 1;
      }
      // the owner's strokes alone when the history still shows them; else the layer whole
      const live = liveOf(deps, layerId);
      cx.drawImage(handPicture(doc, layerId, live) ?? fix, 0, 0);
      const overlay = `images/revisions/${id}.png`;
      const strokes: RevisionStroke[] = live.map((r) => ({ ...structuredClone(strokeOf(r)), by: 'owner' }));
      const revision: Revision = {
        id, name, by: 'owner', at: Date.now(),
        ...(note ? { note } : {}),
        layer: layerId,
        strokes,
        overlay,
        ...(over ? { over } : {}),
        marks: (doc.manifest?.marks ?? []).filter((k) => !k.resolved).map((k) => k.id),
      };
      // the picture lands before the manifest names it
      await deps.backend.writeImage(dir, overlay, cv.toDataURL('image/png'));
      doc.withUndo('提交修正', (mm) => {
        mm.revisions = [...(mm.revisions ?? []), revision];
        // a record that carries what it was painted under needs 27 on a revision, as on a layer
        const carries = versionToCarry(mm.version as number, ...strokes);
        if (carries) mm.version = carries;
      });
      await deps.save();
      cleanup();
      close();
      deps.render();
      deps.toast(`已提交修订「${name}」——agent 读过它之前不能整层改写受保护的图层`, 5000);
    })().catch((e: unknown) => {
      ok.disabled = false;
      ok.textContent = '确定';
      deps.toast(`提交失败：${e instanceof Error ? e.message : String(e)}`, 8000);
    });
  });
}

/** 图层 › 修订… — the revisions, newest first, with the overlay to look at. */
export function openRevisions(deps: ReviewDeps): void {
  const { doc } = deps;
  const { body, close } = openShell('修订');
  const dialog = body.closest('.dialog') as HTMLElement;
  dialog.querySelector('[data-act="cancel"]')?.remove();
  const ok = dialog.querySelector('[data-act="ok"]') as HTMLButtonElement;
  ok.textContent = '关闭';
  ok.addEventListener('click', close);

  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex; gap:14px; min-width:680px;';
  const list = document.createElement('div');
  list.style.cssText = 'width:300px; max-height:380px; overflow:auto; flex:none;';
  const view = document.createElement('div');
  view.style.cssText = 'flex:1; min-width:340px;';
  wrap.append(list, view);
  body.append(wrap);

  const show = (r: Revision): void => {
    view.textContent = '';
    const cap = document.createElement('p');
    cap.className = 'hint';
    const over = r.over ? `「${layerName(doc, r.over)}」` : '白底';
    const dim = r.unrecorded ? `（另有 ${r.unrecorded} 笔只在这张图里）` : '';
    cap.textContent = `叠图：修正画在${over}上，agent 读的就是这张。${r.strokes.length} 笔作为数据${dim}`;
    const cv = document.createElement('canvas');
    view.append(cap, cv);
    void doc.readProjectBitmap(r.overlay).then((bmp) => {
      const s = Math.min(1, 420 / Math.max(bmp.width, bmp.height));
      cv.width = Math.max(1, Math.round(bmp.width * s));
      cv.height = Math.max(1, Math.round(bmp.height * s));
      cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height);
      bmp.close();
    }).catch((e: unknown) => {
      cap.textContent = `叠图读不到：${e instanceof Error ? e.message : String(e)}`;
    });
  };

  const revs = [...(doc.manifest?.revisions ?? [])].sort((a, b) => b.at - a.at);
  if (revs.length === 0) {
    const none = document.createElement('p');
    none.className = 'hint';
    none.textContent = '还没有修订。在修正图层上画，然后 图层 › 提交修正…';
    list.append(none);
    view.remove();
    wrap.style.minWidth = '320px';
    return;
  }
  const fmt = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  revs.forEach((r, i) => {
    const item = document.createElement('div');
    item.style.cssText = `padding:6px 8px; border-radius:3px; cursor:pointer; ${i === 0 ? 'background:var(--bg);' : ''}`;
    const head = document.createElement('div');
    const state = document.createElement('span');
    state.style.cssText = r.read ? 'color:var(--text-dim);' : 'color:#ffd54a; font-weight:600;';
    state.textContent = r.read ? 'agent 已读' : '未读';
    head.append(document.createTextNode(`${r.name}  `), state);
    const sub = document.createElement('div');
    sub.className = 'hint';
    sub.style.margin = '0';
    const marks = r.marks.length ? ` · ${r.marks.length} 条标记` : '';
    sub.textContent = `${fmt.format(r.at)} · 图层「${layerName(doc, r.layer)}」 · ${r.strokes.length} 笔${marks}`;
    item.append(head, sub);
    if (r.note) {
      const n = document.createElement('div');
      n.style.cssText = 'color:var(--text-dim); font-size:12px;';
      n.textContent = r.note;
      item.append(n);
    }
    if (r.read?.note) {
      const n = document.createElement('div');
      n.style.cssText = 'color:var(--text-dim); font-size:12px;';
      n.textContent = `agent：${r.read.note}`;
      item.append(n);
    }
    item.addEventListener('click', () => {
      for (const el of list.children) (el as HTMLElement).style.background = '';
      item.style.background = 'var(--bg)';
      show(r);
    });
    list.append(item);
  });
  show(revs[0]);
}

/** 图层 › 审阅标记 — the marks panel: jump to one, answer it, drop it. */
export function openMarksPanel(deps: ReviewDeps): void {
  const { wrap, body } = floating('marks-panel', '审阅标记', 400);
  document.body.append(wrap);
  let key = '';
  const render = (): void => {
    const m = deps.doc.manifest;
    if (!m) return;
    const marks = m.marks ?? [];
    const next = JSON.stringify([marks, (m.revisions ?? []).map((r) => r.read ?? null)]);
    if (next === key) return;
    key = next;
    body.textContent = '';

    const top = document.createElement('div');
    top.style.cssText = 'display:flex; gap:8px; align-items:center; margin-bottom:4px;';
    const add = document.createElement('button');
    add.textContent = '＋ 添加标记';
    add.title = '在画布上拖出一个区域，松手后写一句话';
    add.addEventListener('click', () => {
      armMark();
      deps.toast('在画布上拖出一个区域，松手后写一句话（Esc 取消）', 4000);
    });
    const count = reviewCount(m);
    const line = document.createElement('span');
    line.className = 'hint';
    line.textContent = `${count.open} 条未解决${count.unread ? ` · ${count.unread} 个修订 agent 未读` : ''}`;
    top.append(add, line);
    body.append(top);
    if (marks.length === 0) {
      const none = document.createElement('p');
      none.className = 'hint';
      none.textContent = '还没有标记。圈出一块，写一句话——它会原样到达 agent。';
      body.append(none);
    }

    const btn = (text: string, title: string, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.textContent = text;
      b.title = title;
      b.style.marginRight = '4px';
      b.addEventListener('click', run);
      return b;
    };
    const order = marks.map((k, n) => ({ k, n: n + 1 }))
      .sort((a, b) => Number(!!a.k.resolved) - Number(!!b.k.resolved) || b.k.at - a.k.at);
    for (const { k, n } of order) {
      const item = document.createElement('div');
      item.style.cssText = `padding:6px 0; border-bottom:1px solid var(--line);${k.resolved ? 'opacity:0.55;' : ''}`;
      const head = document.createElement('div');
      head.style.cssText = 'display:flex; gap:6px; align-items:baseline;';
      const num = document.createElement('span');
      num.style.cssText = `font-weight:600; color:${k.by === 'owner' ? '#ffd54a' : '#5ab0ff'};`;
      num.textContent = `#${n}`;
      const who = document.createElement('span');
      who.className = 'hint';
      who.textContent = k.by === 'owner' ? '你' : 'agent';
      const text = document.createElement('span');
      text.style.flex = '1';
      text.textContent = k.text;
      head.append(num, who, text);
      const sub = document.createElement('div');
      sub.className = 'hint';
      sub.style.margin = '2px 0 4px';
      sub.textContent = `${k.rect.map((v) => Math.round(v)).join(', ')}${k.layerId ? ` · ${layerName(deps.doc, k.layerId)}` : ''}`;
      const acts = document.createElement('div');
      acts.append(btn('定位', '把画布移到这个标记', () => {
        const s = deps.viewport.toScreen(k.rect[0] + k.rect[2] / 2, k.rect[1] + k.rect[3] / 2);
        deps.viewport.panBy(deps.viewport.widthHalf - s.x, deps.viewport.heightHalf - s.y);
        deps.render();
      }));
      if (!k.resolved) {
        acts.append(btn('已解决', '关掉这条标记（你自己处理了）', () => {
          deps.doc.withUndo('标记已解决', (mm) => {
            const at = (mm.marks ?? []).find((x) => x.id === k.id);
            if (at) at.resolved = { by: 'owner', at: Date.now() };
          });
          key = '';
          render();
          deps.render();
        }));
      } else {
        const back = btn('重新打开', '再打开这条标记', () => {
          deps.doc.withUndo('标记重新打开', (mm) => {
            const at = (mm.marks ?? []).find((x) => x.id === k.id);
            if (at) delete at.resolved;
          });
          key = '';
          render();
          deps.render();
        });
        acts.append(back);
      }
      acts.append(btn('删除', '删掉这条标记', () => {
        deps.doc.withUndo('删除审阅标记', (mm) => {
          mm.marks = (mm.marks ?? []).filter((x) => x.id !== k.id);
        });
        key = '';
        render();
        deps.render();
      }));
      item.append(head, sub, acts);
      if (k.resolved) {
        const done = document.createElement('div');
        done.className = 'hint';
        done.style.margin = '4px 0 0';
        done.textContent = `已解决（${k.resolved.by === 'owner' ? '你' : 'agent'}${k.resolved.note ? `：${k.resolved.note}` : ''}）`;
        item.append(done);
      }
      body.append(item);
    }
  };
  render();
  // the other hand writes marks and read-stamps while the panel is open
  const timer = window.setInterval(render, 1000);
  const watch = new MutationObserver(() => {
    if (wrap.isConnected) return;
    window.clearInterval(timer);
    watch.disconnect();
  });
  watch.observe(document.body, { childList: true });
}

// ---- the mark drag ---------------------------------------------------------

let armed = false;
let drag: { x0: number; y0: number; x1: number; y1: number } | null = null;

/** 图层 › 添加审阅标记 — the next drag on the canvas is a mark. */
export function armMark(): void {
  armed = true;
}

export const markArmed = (): boolean => armed;

export function disarmMark(): void {
  armed = false;
  drag = null;
}

/** the three canvas handlers ask these first; true = the mark took the event */
export function markPointerDown(e: PointerEvent, deps: ReviewDeps): boolean {
  if (!armed || e.button !== 0 || !deps.doc.manifest) return false;
  const p = deps.viewport.toDoc(e.offsetX, e.offsetY);
  drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  return true;
}

export function markPointerMove(e: PointerEvent, deps: ReviewDeps): boolean {
  if (!drag) return false;
  const p = deps.viewport.toDoc(e.offsetX, e.offsetY);
  drag.x1 = p.x;
  drag.y1 = p.y;
  deps.viewport.draw();
  return true;
}

export function markPointerUp(e: PointerEvent, deps: ReviewDeps): boolean {
  if (!drag) return false;
  const { x0, y0, x1, y1 } = drag;
  drag = null;
  armed = false;
  deps.viewport.draw();
  const rect: Rect = [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)];
  if (rect[2] < 3 || rect[3] < 3) {
    deps.toast('区域太小，标记取消');
    return true;
  }
  const m = deps.doc.manifest!;
  const W = m.canvas.width;
  const H = m.canvas.height;
  const x = Math.max(0, rect[0]);
  const y = Math.max(0, rect[1]);
  const clipped: Rect = [x, y, Math.min(W, rect[0] + rect[2]) - x, Math.min(H, rect[1] + rect[3]) - y];
  void (async () => {
    const text = await deps.prompt('审阅标记（一句话）', '');
    if (text === null || !text.trim()) return;
    const active = deps.activeLayerId();
    const mark: ReviewMark = { id: newId('k'), rect: clipped, text: text.trim(), by: 'owner', at: Date.now(), ...(active ? { layerId: active } : {}) };
    deps.doc.withUndo('审阅标记', (mm) => {
      mm.marks = [...(mm.marks ?? []), mark];
    });
    deps.render();
    if (!document.getElementById('marks-panel')) openMarksPanel(deps);
  })().catch((e: unknown) => deps.toast(`标记没加上：${e instanceof Error ? e.message : String(e)}`, 6000));
  return true;
}

/** the marks on the canvas overlay, and the mark being dragged out */
export function drawMarks(ctx: CanvasRenderingContext2D, viewport: Viewport, m: Manifest | null | undefined): void {
  const box = (r: Rect): void => {
    const a = viewport.toScreen(r[0], r[1]);
    const b = viewport.toScreen(r[0] + r[2], r[1] + r[3]);
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  };
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.font = '11px sans-serif';
  (m?.marks ?? []).forEach((k, i) => {
    ctx.strokeStyle = k.by === 'owner' ? 'rgba(255,213,74,0.95)' : 'rgba(90,176,255,0.95)';
    ctx.setLineDash(k.resolved ? [3, 3] : []);
    box(k.rect);
    ctx.setLineDash([]);
    if (k.resolved) return;
    const a = viewport.toScreen(k.rect[0], k.rect[1]);
    ctx.fillStyle = k.by === 'owner' ? '#ffd54a' : '#5ab0ff';
    ctx.beginPath();
    ctx.arc(a.x, a.y, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), a.x, a.y + 0.5);
  });
  if (drag) {
    const a = viewport.toScreen(Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1));
    const b = viewport.toScreen(Math.max(drag.x0, drag.x1), Math.max(drag.y0, drag.y1));
    ctx.fillStyle = 'rgba(255,213,74,0.14)';
    ctx.strokeStyle = '#ffd54a';
    ctx.setLineDash([4, 3]);
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  }
  ctx.restore();
}
