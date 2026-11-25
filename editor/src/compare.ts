/**
 * Linked comparison — a reference layer shown against the work in the same
 * viewport, at the same zoom and pan (the iteration list's 3.1). The
 * floating reference window is a second picture to squint at; this is the
 * difference itself: blink (the two pictures alternate), wipe (the
 * reference left of a draggable divider, the work right of it) and
 * difference (per-channel |reference − composite|).
 *
 * The grid heat is the shared gridCompare kernel drawn as a canvas overlay
 * — over the picture, never into a layer: nothing here touches pixels.
 */
import { gridCompare, type GridCompareResult } from '../../src/paint/grid-compare.js';
export type { GridCompareResult };
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';
import type { Viewport } from './viewport.js';

export type CompareMode = 'off' | 'blink' | 'wipe' | 'difference';
/** the modes and their menu names */
export const COMPARE_MODES: Array<[Exclude<CompareMode, 'off'>, string]> = [['blink', '闪烁'], ['wipe', '擦除'], ['difference', '差值']];
const BLINK_MS = 700;
const DIVIDER_GRAB_PX = 8;

/** A layer's own picture in document space, whatever its visibility. The
 *  reference of a comparison is usually a HIDDEN layer — the photo under the
 *  painting — which the document neither keeps decoded nor renders
 *  (renderLayers composes visible layers only), so the file is read here. */
export async function loadLayerPicture(doc: DocumentModel, layerId: string): Promise<HTMLCanvasElement | null> {
  const layer = doc.layers.find((l) => l.id === layerId);
  const m = doc.manifest;
  if (!layer || layer.kind !== 'image' || !layer.imageFile || !m || !doc.dir) return null;
  if (layer.transform?.rotation) throw new Error(`图层「${layer.name ?? layer.id}」有旋转：先栅格化变换，再对照`);
  const bitmap = await doc.readProjectBitmap(layer.imageFile);
  const canvas = document.createElement('canvas');
  canvas.width = m.canvas.width;
  canvas.height = m.canvas.height;
  const cx = canvas.getContext('2d')!;
  const t = layer.transform;
  cx.imageSmoothingQuality = 'high';
  cx.imageSmoothingEnabled = (t?.width ?? bitmap.width) !== bitmap.width || (t?.height ?? bitmap.height) !== bitmap.height;
  cx.drawImage(bitmap, t?.x ?? 0, t?.y ?? 0, t?.width ?? bitmap.width, t?.height ?? bitmap.height);
  bitmap.close();
  return canvas;
}

export class CompareView {
  mode: CompareMode = 'off';
  referenceId: string | null = null;
  /** the divider's place across the document, 0..1 */
  wipeX = 0.5;
  private showing = false;
  private timer: number | null = null;
  /** the reference picture, keyed by layer and file: it does not depend on
   *  the composite, so it is read once and kept while the comparison runs */
  private cache: { key: string; canvas: HTMLCanvasElement } | null = null;
  private loading = false;

  constructor(private readonly doc: DocumentModel, private readonly viewport: Viewport) {}

  referenceName(): string {
    return this.doc.layers.find((l) => l.id === this.referenceId)?.name ?? this.referenceId ?? '';
  }

  /** Switch mode; a reference without one is refused. Redraws. */
  set(mode: CompareMode, referenceId?: string): void {
    if (referenceId !== undefined) this.referenceId = referenceId;
    if (this.referenceId && !this.doc.layers.some((l) => l.id === this.referenceId)) this.referenceId = null;
    this.mode = mode !== 'off' && this.referenceId ? mode : 'off';
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.showing = false;
    if (this.mode === 'blink') {
      this.timer = window.setInterval(() => {
        this.showing = !this.showing;
        this.viewport.draw();
      }, BLINK_MS);
    }
    this.viewport.draw();
  }

  toggle(mode: Exclude<CompareMode, 'off'>): void {
    this.set(this.mode === mode ? 'off' : mode);
  }

  dispose(): void {
    this.set('off');
  }

  /** the reference in document space; read on first use, so the first
   *  frame after a change shows the work alone and the next one the comparison */
  private reference(): HTMLCanvasElement | null {
    if (!this.referenceId) return null;
    const layer = this.doc.layers.find((l) => l.id === this.referenceId);
    if (!layer) return null;
    const key = `${layer.id}:${layer.imageFile ?? ''}`;
    if (this.cache?.key !== key) {
      if (!this.loading) {
        this.loading = true;
        void loadLayerPicture(this.doc, layer.id)
          .then((canvas) => {
            if (canvas && this.referenceId === layer.id) this.cache = { key, canvas };
          })
          .catch(() => { /* nothing to show: the work stays on screen */ })
          .finally(() => {
            this.loading = false;
            this.viewport.draw();
          });
      }
      return null;
    }
    return this.cache.canvas;
  }

  /** Called by the viewport right after it drew the composite, inside the
   *  same view transform — so the reference lands on the very same pixels. */
  draw(ctx: CanvasRenderingContext2D): void {
    if (this.mode === 'off') return;
    if (this.mode === 'blink' && !this.showing) return;
    const ref = this.reference();
    const m = this.doc.manifest;
    if (!ref || !m) return;
    const W = m.canvas.width * this.viewport.zoom;
    const H = m.canvas.height * this.viewport.zoom;
    const { panX, panY } = this.viewport;
    ctx.save();
    ctx.imageSmoothingEnabled = this.viewport.zoom < 4;
    ctx.imageSmoothingQuality = 'high';
    if (this.mode === 'difference') {
      ctx.globalCompositeOperation = 'difference';
      ctx.drawImage(ref, panX, panY, W, H);
    } else {
      if (this.mode === 'wipe') {
        // the reference on the left of the divider, the work on the right
        ctx.beginPath();
        ctx.rect(panX, panY, W * this.wipeX, H);
        ctx.clip();
      }
      if (this.mode === 'blink') {
        // the two pictures alternate whole: the work leaves the document area first
        ctx.fillStyle = '#3c3c3c';
        ctx.fillRect(panX, panY, W, H);
      }
      ctx.drawImage(ref, panX, panY, W, H);
    }
    ctx.restore();
    if (this.mode === 'wipe') {
      const dx = panX + W * this.wipeX;
      ctx.strokeStyle = '#4cd964';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(dx, panY);
      ctx.lineTo(dx, panY + H);
      ctx.stroke();
      ctx.fillStyle = '#4cd964';
      ctx.beginPath();
      ctx.arc(dx, panY + Math.min(14, H / 2), 5, 0, Math.PI * 2);
      ctx.fill();
    }
    // what is being compared, on the picture
    const label = `对照 · ${this.referenceName()} · ${COMPARE_MODES.find(([k]) => k === this.mode)?.[1] ?? ''}`;
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,0.62)';
    ctx.fillRect(panX + 6, panY + 6, tw + 12, 20);
    ctx.fillStyle = '#e8e8e8';
    ctx.fillText(label, panX + 12, panY + 16);
  }

  /** A pointer press near the divider (wipe mode) starts a divider drag and
   *  reports true — the caller then keeps the press from the paint tools. */
  grabDivider(screenX: number, screenY: number): boolean {
    if (this.mode !== 'wipe' || !this.doc.manifest) return false;
    const dx = this.viewport.panX + this.doc.manifest.canvas.width * this.viewport.zoom * this.wipeX;
    const { panY } = this.viewport;
    const H = this.doc.manifest.canvas.height * this.viewport.zoom;
    if (Math.abs(screenX - dx) > DIVIDER_GRAB_PX || screenY < panY || screenY > panY + H) return false;
    const move = (e: PointerEvent): void => {
      const local = this.viewport.toDoc(e.clientX - this.viewport.canvas.getBoundingClientRect().left, e.clientY - this.viewport.canvas.getBoundingClientRect().top);
      this.wipeX = Math.min(1, Math.max(0, local.x / this.doc.manifest!.canvas.width));
      this.viewport.draw();
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return true;
  }
}

/** The grid heat: the cells of a gridCompare result tinted by ΔE with
 *  their number, drawn over the canvas (screen space, after the ants). */
export class GridHeat {
  private showing = false;
  /** the last comparison — what 开/关 brings back */
  last: GridCompareResult | null = null;
  private rect = { x: 0, y: 0, w: 1, h: 1 };

  constructor(private readonly viewport: Viewport) {}

  get on(): boolean {
    return this.showing;
  }

  /** a result shows it and remembers it; null hides it */
  set(result: GridCompareResult | null, rect?: { x: number; y: number; w: number; h: number }): void {
    if (result) {
      this.last = result;
      if (rect) this.rect = rect;
    }
    this.showing = result !== null;
    this.viewport.draw();
  }

  draw(ctx: CanvasRenderingContext2D): void {
    if (!this.showing || !this.last) return;
    const { cols, rows, cells } = this.last;
    const { x: rx, y: ry, w: rw, h: rh } = this.rect;
    // the cells are drawn axis-aligned: a rotated view would skew them
    if (((this.viewport.rotation % 360) + 360) % 360 !== 0) return;
    for (const k of cells) {
      if (k.dE < 0) continue;
      const a = this.viewport.toScreen(rx + (k.c * rw) / cols, ry + (k.r * rh) / rows);
      const b = this.viewport.toScreen(rx + ((k.c + 1) * rw) / cols, ry + ((k.r + 1) * rh) / rows);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      const cw = Math.abs(b.x - a.x), ch = Math.abs(b.y - a.y);
      const t = Math.min(1, k.dE / 60);
      ctx.fillStyle = `rgba(${Math.round(255 * Math.min(1, t * 2))},${Math.round(255 * Math.min(1, 2 - t * 2))},40,0.26)`;
      ctx.fillRect(x, y, cw, ch);
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
      if (cw > 24 && ch > 13) {
        const label = k.dE.toFixed(0);
        ctx.font = '11px system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(x + cw / 2 - tw / 2 - 3, y + ch / 2 - 8, tw + 6, 16);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, x + cw / 2 - tw / 2, y + ch / 2);
      }
    }
  }
}

const layerOptions = (doc: DocumentModel): string =>
  doc.layers.filter((l) => l.kind === 'image' && !l.isGroup).map((l) => `<option value="${l.id}">${(l.name ?? l.id).replace(/[<>&]/g, '')}</option>`).join('');

/** 对照图层… — pick the reference layer and the mode. */
export function openCompareDialog(doc: DocumentModel, compare: CompareView): void {
  if (!doc.manifest) return;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.style.minWidth = '300px';
  box.innerHTML = `<div class="dialog-head"><span>对照</span><span class="dialog-actions">
    <button data-act="off">关闭对照</button><button data-act="cancel">取消</button></span></div>
  <div class="liquify-opts" style="flex-direction:column;align-items:stretch;gap:8px;">
    <label>对照图层 <select id="cmp-layer" style="flex:1">${layerOptions(doc)}</select></label>
    <label>方式 <select id="cmp-mode">${COMPARE_MODES.map(([k, name]) => `<option value="${k}">${name}</option>`).join('')}</select></label>
    <span class="hint">参考图层与当前画面同倍率、同位置叠在一起：闪烁来回切换，擦除左右分屏（拖动绿线），差值显示逐像素差别。</span>
  </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const layerSel = box.querySelector('#cmp-layer') as HTMLSelectElement;
  const modeSel = box.querySelector('#cmp-mode') as HTMLSelectElement;
  layerSel.value = compare.referenceId && doc.layers.some((l) => l.id === compare.referenceId) ? compare.referenceId : (doc.activeLayerId ?? layerSel.value);
  modeSel.value = compare.mode === 'off' ? 'blink' : compare.mode;
  const close = (): void => wrap.remove();
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  box.querySelector('[data-act="off"]')!.addEventListener('click', () => {
    compare.set('off');
    close();
  });
  wrap.addEventListener('change', () => compare.set(modeSel.value as CompareMode, layerSel.value));
  compare.set(modeSel.value as CompareMode, layerSel.value);
}

/** 网格对比… — the face panel's grid compare for any two pictures: a
 *  reference layer against what the canvas shows, over a rect (the
 *  selection's bounds when asked) and only inside the selection's mask. */
export function openGridCompareDialog(doc: DocumentModel, viewport: Viewport, selection: Selection | null, heat: GridHeat): void {
  const m = doc.manifest;
  if (!m) return;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.style.minWidth = '340px';
  box.innerHTML = `<div class="dialog-head"><span>网格对比</span><span class="dialog-actions">
    <button data-act="run">对比</button><button data-act="clear">清除热图</button><button data-act="cancel">关闭</button></span></div>
  <div class="liquify-opts" style="flex-direction:column;align-items:stretch;gap:8px;">
    <label>对照图层 <select id="gc-layer" style="flex:1">${layerOptions(doc)}</select></label>
    <label>列 <input id="gc-cols" type="number" min="2" max="60" value="10" style="width:64px"> 行 <input id="gc-rows" type="number" min="2" max="60" value="12" style="width:64px"></label>
    <label><input id="gc-sel" type="checkbox" ${selection?.active ? '' : 'disabled'}> 只比较选区内${selection?.active ? '' : '（先建立选区）'}</label>
    <div id="gc-out" style="max-height:220px;overflow:auto;font-size:12px;line-height:1.5;white-space:pre;"></div>
    <span class="hint">逐格 ΔE（对照图层 vs 当前画面）与边缘能量；最差的格子排在前面，热图画在画布上，不改任何像素。</span>
  </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const layerSel = box.querySelector('#gc-layer') as HTMLSelectElement;
  const colsEl = box.querySelector('#gc-cols') as HTMLInputElement;
  const rowsEl = box.querySelector('#gc-rows') as HTMLInputElement;
  const selEl = box.querySelector('#gc-sel') as HTMLInputElement;
  const out = box.querySelector('#gc-out') as HTMLDivElement;
  // the reference defaults to the layer the compare uses, else the one below the active
  const activeAt = doc.layers.findIndex((l) => l.id === doc.activeLayerId);
  layerSel.value = doc.layers[Math.max(0, activeAt - 1)]?.id ?? layerSel.value;
  const close = (): void => wrap.remove();
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  box.querySelector('[data-act="clear"]')!.addEventListener('click', () => {
    heat.set(null);
    out.textContent = '';
  });
  box.querySelector('[data-act="run"]')!.addEventListener('click', () => void (async () => {
    try {
      const cols = Math.max(2, Math.min(60, Math.round(Number(colsEl.value) || 10)));
      const rows = Math.max(2, Math.min(60, Math.round(Number(rowsEl.value) || 12)));
      out.textContent = '比较中…';
      const work = doc.displayComposite ?? doc.composite;
      const ref = await loadLayerPicture(doc, layerSel.value);
      if (!work || !ref) throw new Error('没有可比较的画面');
      // the rect: the selection's bounds when asked, else the whole canvas
      let rect = { x: 0, y: 0, w: m.canvas.width, h: m.canvas.height };
      const sel = selEl.checked && selection?.active ? selection.getMask() : null;
      if (sel) {
        let x0 = m.canvas.width, y0 = m.canvas.height, x1 = -1, y1 = -1;
        for (let y = 0; y < m.canvas.height; y++) {
          for (let x = 0; x < m.canvas.width; x++) {
            if (sel[y * m.canvas.width + x] < 128) continue;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
        if (x1 >= x0) rect = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      }
      const a = ref.getContext('2d')!.getImageData(rect.x, rect.y, rect.w, rect.h).data;
      const b = work.getContext('2d')!.getImageData(rect.x, rect.y, rect.w, rect.h).data;
      // a pixel counts only under the selection, and only where the reference has pixels
      const mask = new Uint8Array(rect.w * rect.h);
      let any = false;
      for (let i = 0; i < mask.length; i++) {
        const sx = rect.x + i % rect.w, sy = rect.y + Math.floor(i / rect.w);
        mask[i] = a[i * 4 + 3] >= 128 && (!sel || sel[sy * m.canvas.width + sx] >= 128) ? 255 : 0;
        if (mask[i]) any = true;
      }
      if (!any) throw new Error('对照图层在这个区域里没有像素');
      const r = gridCompare(a, b, rect.w, rect.h, cols, rows, mask);
      heat.set(r, rect);
      const worst = r.worst.filter((k) => k.dE >= 0).slice(0, 12)
        .map((k) => `第 ${k.r + 1} 行 第 ${k.c + 1} 列  ΔE ${k.dE.toFixed(1)}  (${Math.round(rect.x + ((k.c + 0.5) * rect.w) / cols)}, ${Math.round(rect.y + ((k.r + 0.5) * rect.h) / rows)})  边缘 ${k.ep.toFixed(0)}→${k.er.toFixed(0)}`)
        .join('\n');
      out.textContent = `平均 ΔE ${r.meanDE.toFixed(1)}   p90 ${r.p90DE.toFixed(1)}   最大 ${r.maxDE.toFixed(1)}\n区域 [${rect.x}, ${rect.y}, ${rect.w}, ${rect.h}]  ${cols}×${rows}\n\n最差的格子（文档像素坐标，边缘能量 对照→画面）：\n${worst}`;
    } catch (e) {
      out.textContent = `失败：${e instanceof Error ? e.message : String(e)}`;
    }
  })());
}
