/**
 * Histograms in the editor — in the Levels and Curves dialogs, over the
 * backdrop the adjustment reads (the way Photoshop shows it), and as a
 * floating panel over the composite, a layer, or inside the selection. The
 * kernels are the agent's (src/paint/measure.ts): the same numbers on both
 * surfaces.
 */
import { compose, type ComposePlatform } from '../../src/compose.js';
import { histogram, statsOf, type ChannelStats, type Histogram } from '../../src/paint/measure.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';

export type HistSource = 'composite' | 'layer' | 'backdrop';
export type HistView = 'colors' | 'luma' | 'r' | 'g' | 'b';

const platform: ComposePlatform = {
  createCanvas(width, height) {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    c.getContext('2d');
    return c as unknown as ReturnType<ComposePlatform['createCanvas']>;
  },
};

export interface HistPicture {
  hist: Histogram;
  luma: ChannelStats;
  /** the pixels that counted (the selection narrows them) */
  pixels: number;
}

/** everything below a layer — what an adjustment on it reads */
function backdropOf(doc: DocumentModel, layerId: string): HTMLCanvasElement | null {
  const m = doc.manifest;
  if (!m) return null;
  const i = m.layers.findIndex((l) => l.id === layerId);
  if (i <= 0) return null;
  return compose({ ...m, layers: m.layers.slice(0, i) }, doc.assets, platform) as unknown as HTMLCanvasElement;
}

/** the histogram of a source, at document resolution; a live selection is the weight */
export function pictureOf(doc: DocumentModel, source: HistSource, layerId: string | null = null, selection: Selection | null = null): HistPicture | null {
  const m = doc.manifest;
  if (!m) return null;
  let cv: HTMLCanvasElement | null;
  if (source === 'backdrop') cv = layerId ? backdropOf(doc, layerId) : null;
  else if (source === 'layer') cv = layerId ? doc.renderLayers([layerId]) : null;
  else cv = doc.displayComposite ?? doc.composite;
  if (!cv) return null;
  const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
  let weight: Uint8Array | null = null;
  if (selection?.active && selection.getMask() && selection.width === cv.width && selection.height === cv.height) weight = selection.getMask();
  const hist = histogram(d, cv.width, cv.height, weight);
  return { hist, luma: statsOf(hist.luma), pixels: hist.count };
}

/** the counts scaled to the canvas height; the tallest 0.5% of bins are
 *  clipped at the top so one spike does not flatten the rest (PS does) */
export function heightsOf(hist: number[], H: number): Float32Array {
  const counts = hist.filter((n) => n > 0).sort((a, b) => a - b);
  const peak = counts.length ? counts[Math.min(counts.length - 1, Math.floor(counts.length * 0.995))] : 0;
  const out = new Float32Array(hist.length);
  for (let k = 0; k < hist.length; k++) out[k] = peak ? Math.min(1, hist[k] / peak) * (H - 2) : 0;
  return out;
}

/** the histogram drawn into a canvas: the channels in their colours (grey
 *  where they overlap) or one channel in grey */
export function drawHistogram(cv: HTMLCanvasElement, pic: HistPicture, view: HistView): void {
  const ctx = cv.getContext('2d')!;
  const W = cv.width;
  const H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const { hist } = pic;
  const colW = W / hist.bins;
  const single = (h: Float32Array): void => {
    ctx.fillStyle = '#cfcfcf';
    for (let k = 0; k < hist.bins; k++) if (h[k] > 0) ctx.fillRect(k * colW, H - h[k], Math.ceil(colW), h[k]);
  };
  if (view === 'luma') return single(heightsOf(hist.luma, H));
  if (view === 'r') return single(heightsOf(hist.r, H));
  if (view === 'g') return single(heightsOf(hist.g, H));
  if (view === 'b') return single(heightsOf(hist.b, H));
  // colours: what the three channels share in grey, the rest in its colour — overlaps add up
  const hr = heightsOf(hist.r, H);
  const hg = heightsOf(hist.g, H);
  const hb = heightsOf(hist.b, H);
  ctx.fillStyle = '#cfcfcf';
  for (let k = 0; k < hist.bins; k++) {
    const common = Math.min(hr[k], hg[k], hb[k]);
    if (common > 0) ctx.fillRect(k * colW, H - common, Math.ceil(colW), common);
  }
  ctx.globalCompositeOperation = 'lighter';
  const COLOURS = ['#ff0000', '#00ff00', '#0000ff'] as const;
  [hr, hg, hb].forEach((h, c) => {
    ctx.fillStyle = COLOURS[c];
    for (let k = 0; k < hist.bins; k++) {
      const own = h[k] - Math.min(hr[k], hg[k], hb[k]);
      if (own > 0) ctx.fillRect(k * colW, H - h[k], Math.ceil(colW), own);
    }
  });
  ctx.globalCompositeOperation = 'source-over';
}

/** what an adjustment on `layerId` reads — the Levels and Curves dialogs histogram it */
export function histogramPicture(doc: DocumentModel, layerId: string): HistPicture | null {
  return pictureOf(doc, 'backdrop', layerId);
}

/** the histogram strip a dialog shows above its sliders */
export function histogramStrip(pic: HistPicture | null): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = 280;
  cv.height = 64;
  cv.style.cssText = 'display:block;margin:6px 0;background:#1c1c1c;border:1px solid var(--line);';
  if (!pic || !pic.pixels) {
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#9a9a9a';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText('这一层之下没有像素：直方图为空', 10, 36);
    return cv;
  }
  drawHistogram(cv, pic, 'colors');
  cv.title = describe(pic);
  return cv;
}

/** the numbers under a histogram, in words */
export function describe(pic: HistPicture): string {
  const l = pic.luma;
  let black = 0;
  let white = 0;
  for (let v = 0; v <= 2; v++) black += pic.hist.luma[v];
  for (let v = 253; v < 256; v++) white += pic.hist.luma[v];
  const pct = (n: number): string => `${Math.round((n / Math.max(1, pic.pixels)) * 1000) / 10}%`;
  return `像素 ${pic.pixels}  平均 ${l.mean}  标准差 ${l.std}  中位 ${l.p50}  p1–p99 ${l.p1}–${l.p99}  溢出 黑 ${pct(black)} 白 ${pct(white)}`;
}

export const floating = (id: string, title: string, width: number): { wrap: HTMLDivElement; body: HTMLDivElement } => {
  const old = document.getElementById(id);
  if (old) old.remove();
  const wrap = document.createElement('div');
  wrap.id = id;
  wrap.style.cssText = [
    // 90: above the panels in the layout, below the modal dialogs (100) — a
    // panel must never cover the dialog it is read beside
    'position:fixed', 'top:80px', 'right:24px', 'z-index:90',
    'background:var(--panel,#252526)', 'border:1px solid var(--line,#3c3c3c)', 'border-radius:6px',
    'box-shadow:0 6px 24px rgba(0,0,0,.5)', `width:${width}px`, 'user-select:none', 'font-size:12px',
  ].join(';');
  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:6px;padding:6px 8px;cursor:move;background:var(--panel-head,#2d2d2d);border-radius:6px 6px 0 0;';
  const name = document.createElement('span');
  name.textContent = title;
  name.style.flex = '1';
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => wrap.remove());
  head.append(name, closeBtn);
  head.addEventListener('pointerdown', (e) => {
    if (e.target === closeBtn) return;
    const r0 = wrap.getBoundingClientRect();
    const ox = e.clientX - r0.left;
    const oy = e.clientY - r0.top;
    const move = (ev: PointerEvent): void => {
      wrap.style.left = `${ev.clientX - ox}px`;
      wrap.style.top = `${ev.clientY - oy}px`;
      wrap.style.right = 'auto';
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  const body = document.createElement('div');
  body.style.cssText = 'padding:8px;';
  wrap.append(head, body);
  document.body.append(wrap);
  return { wrap, body };
};

/** 直方图 — the floating panel: the composite, the active layer, or what
 *  an adjustment reads, inside the selection when there is one. Refreshes
 *  when the picture, the active layer or the selection changes. */
export function openHistogramPanel(doc: DocumentModel, selection: Selection | null): void {
  const { wrap, body } = floating('histogram-panel', '直方图', 320);
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:6px;align-items:center;margin-bottom:6px;';
  const source = document.createElement('select');
  source.innerHTML = '<option value="composite">合成画面</option><option value="layer">当前图层</option><option value="backdrop">当前图层之下（调整所读）</option>';
  const view = document.createElement('select');
  view.innerHTML = '<option value="colors">颜色</option><option value="luma">亮度</option><option value="r">红</option><option value="g">绿</option><option value="b">蓝</option>';
  const scope = document.createElement('span');
  scope.className = 'hint';
  row.append(source, view, scope);
  const cv = document.createElement('canvas');
  cv.width = 300;
  cv.height = 110;
  cv.style.cssText = 'display:block;background:#1c1c1c;border:1px solid var(--line);';
  const text = document.createElement('div');
  text.style.cssText = 'margin-top:6px;line-height:1.5;min-height:2.9em;white-space:normal;';
  body.append(row, cv, text);
  let key = '';
  const refresh = (): void => {
    if (!document.body.contains(wrap)) {
      window.clearInterval(timer);
      return;
    }
    const id = doc.activeLayerId;
    const next = `${doc.compositeVersion}:${id}:${source.value}:${view.value}:${selection?.active ? 'sel' : ''}`;
    if (next === key) return;
    key = next;
    const pic = pictureOf(doc, source.value as HistSource, id, selection);
    if (!pic || !pic.pixels) {
      cv.getContext('2d')!.clearRect(0, 0, cv.width, cv.height);
      text.textContent = '没有可统计的像素';
      return;
    }
    drawHistogram(cv, pic, view.value as HistView);
    text.textContent = `${selection?.active ? '选区内 · ' : ''}${describe(pic)}`;
  };
  source.addEventListener('change', refresh);
  view.addEventListener('change', refresh);
  const timer = window.setInterval(refresh, 400);
  refresh();
}
