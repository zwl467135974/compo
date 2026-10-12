/**
 * Pixel tools: brush (B), eraser (E), fill, gradient (G), shape (U),
 * eyedropper. Brush/eraser run the shared density-integration Stroke engine
 * non-destructively — display tiles update per pointer move, commit bakes on
 * mouse-up with one undo entry. Fill/gradient/shape write pixels directly
 * through a one-shot stroke. Everything clips to the selection.
 */
import { RasterStore, TILE, tileCoordsFor, tileKey } from '../../src/paint/tiles.js';
import { Stroke } from '../../src/paint/stroke.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';
import type { Viewport } from './viewport.js';

export type PixelTool = 'move' | 'transform' | 'brush' | 'eraser' | 'marquee' | 'ellipse-marquee' | 'lasso' | 'poly-lasso' | 'wand' | 'gradient' | 'shape-rect' | 'shape-roundrect' | 'shape-ellipse' | 'shape-line' | 'type' | 'clone' | 'heal';

export interface PaintState {
  fg: [number, number, number];
  bg: [number, number, number];
  size: number;
  hardness: number; // 0..1
  opacity: number; // 0..1
  tolerance: number;
  featherRadius: number;
  shapeFill: boolean;
  /** 0 = raw pointer, 0.9 = heavy smoothing */
  smoothing: number;
}

interface ActiveStroke {
  stroke: Stroke;
  layerId: string;
  store: RasterStore;
  display: Map<string, Uint8ClampedArray>;
  /** true when coordinates are layer-local (mapped on move) */
  local: boolean;
  scale: number;
}

export class PaintTools {
  tool: PixelTool = 'brush';
  /** what brush/eraser strokes write into */
  paintTarget: 'pixels' | 'mask' = 'pixels';
  private stroke: ActiveStroke | null = null;
  private strokeIsMask = false;
  private dragStart: { x: number; y: number } | null = null;
  private lassoPoints: Array<{ x: number; y: number }> = [];
  private cursorPos: { x: number; y: number } | null = null;
  private smoothX: number | null = null;
  private smoothY: number | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly selection: Selection,
    private readonly viewport: Viewport,
    public state: PaintState,
    private readonly onStatus: (t: string) => void,
  ) {}

  setTool(t: PixelTool): void {
    this.tool = t;
    this.onStatus(t);
  }

  /** composite RGBA for sampling (wand / eyedropper) */
  private compositePixels(): Uint8ClampedArray | null {
    const c = this.doc.composite;
    if (!c) return null;
    return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  }

  private docPoint(e: PointerEvent): { x: number; y: number } {
    return this.viewport.toDoc(e.offsetX, e.offsetY);
  }

  pointerDown(e: PointerEvent): boolean {
    // returns true when the paint system consumed the event
    const p = this.docPoint(e);
    const mode = e.shiftKey ? 1 : e.altKey ? 2 : 0;
    const t = this.tool;

    if (t === 'brush' || t === 'eraser') {
      // Alt = eyedropper (PS habit)
      if (e.altKey) return this.pick(p.x, p.y);
      const layerId = this.doc.activeLayerId;
      if (!layerId) return false;
      const isMask = this.paintTarget === 'mask';
      const store = isMask ? this.doc.getMaskRaster(layerId) : this.doc.getRaster(layerId);
      if (!store) return false;
      // masks are grayscale: paint with the fg luma
      const [fr, fgc, fb] = this.state.fg;
      const luma = Math.round(0.2126 * fr + 0.7152 * fgc + 0.0722 * fb);
      const color: [number, number, number] = isMask ? [luma, luma, luma] : this.state.fg;
      // paint in LAYER-LOCAL space for pixels (masks stay doc-space — they
      // stretch with the layer); selection clipping applies to masks only
      // this pass since local strokes left doc space
      const local = isMask ? { x: p.x, y: p.y, scale: 1 } : this.doc.docToLocal(layerId, p.x, p.y);
      if (!local) return false;
      const selMask = isMask && this.selection.active ? this.selection.mask : null;
      const stroke = new Stroke(
        store,
        { opacity: this.state.opacity, eraser: t === 'eraser', color, selection: selMask },
        { diameter: Math.max(1, this.state.size / Math.max(local.scale, 1e-6)), hardness: this.state.hardness },
      );
      this.stroke = { stroke, layerId, store, display: new Map(), local: !isMask, scale: local.scale };
      this.strokeIsMask = isMask;
      this.smoothX = null;
      this.smoothY = null;
      this.applyStale(stroke.lineTo(local.x, local.y, e.pressure > 0 ? e.pressure : 1));
      return true;
    }

    if (t === 'marquee' || t === 'ellipse-marquee' || t === 'gradient' || t === 'shape-rect' || t === 'shape-roundrect' || t === 'shape-ellipse' || t === 'shape-line') {
      this.dragStart = p;
      return true;
    }

    if (t === 'lasso') {
      this.lassoPoints = [p];
      return true;
    }

    if (t === 'poly-lasso') {
      if (!this.lassoPoints.length) {
        this.lassoPoints = [p];
      } else {
        const last = this.lassoPoints[this.lassoPoints.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) > 3) this.lassoPoints.push(p);
      }
      return true;
    }

    if (t === 'wand') {
      const rgba = this.compositePixels();
      if (rgba) {
        this.selection.wandFrom(Math.floor(p.x), Math.floor(p.y), rgba, this.state.tolerance, mode);
        this.selectionChanged();
      }
      return true;
    }

    return false;
  }

  pointerMove(e: PointerEvent): void {
    const p = this.docPoint(e);
    this.cursorPos = p;
    const t = this.tool;
    if (t === 'brush' || t === 'eraser') {
      if (this.stroke && e.buttons === 1) {
        // path smoothing: low-pass the pointer position (PS "smoothing")
        const k = this.state.smoothing;
        let lx = this.smoothX === null ? p.x : this.smoothX + (p.x - this.smoothX) * (1 - k);
        let ly = this.smoothY === null ? p.y : this.smoothY + (p.y - this.smoothY) * (1 - k);
        this.smoothX = lx;
        this.smoothY = ly;
        if (this.stroke.local) {
          const mapped = this.doc.docToLocal(this.stroke.layerId, lx, ly);
          if (!mapped) return;
          lx = mapped.x;
          ly = mapped.y;
        }
        this.applyStale(this.stroke.stroke.lineTo(lx, ly, e.pressure > 0 ? e.pressure : 1));
      }
      return;
    }
    if (t === 'lasso' && e.buttons === 1 && this.lassoPoints.length) {
      this.lassoPoints.push(p);
      return;
    }
    if (t === 'poly-lasso') {
      this.cursorPos = p;
      return;
    }
    // drag previews (marquee/shape/gradient) drawn by the viewport overlay
  }

  pointerUp(e: PointerEvent): void {
    const p = this.docPoint(e);
    const t = this.tool;
    const start = this.dragStart;
    this.dragStart = null;

    if (this.stroke && (t === 'brush' || t === 'eraser')) {
      this.finishStroke(t === 'eraser' ? '橡皮' : '笔刷');
      return;
    }

    if (t === 'marquee' && start) {
      this.selection.selectRect(start.x, start.y, p.x, p.y, e.shiftKey ? 1 : e.altKey ? 2 : 0);
      this.selectionChanged();
      return;
    }
    if (t === 'ellipse-marquee' && start) {
      this.selection.selectEllipse(start.x, start.y, p.x, p.y, e.shiftKey ? 1 : e.altKey ? 2 : 0);
      this.selectionChanged();
      return;
    }
    if ((t === 'lasso' || t === 'poly-lasso') && this.lassoPoints.length >= 3) {
      this.selection.selectPolygon(this.lassoPoints, e.shiftKey ? 1 : e.altKey ? 2 : 0);
      this.lassoPoints = [];
      this.selectionChanged();
      return;
    }

    if (t === 'gradient' && start) this.paintGradient(start, p);
    if (t?.startsWith('shape-') && start) this.paintShape(t, start, p, e.shiftKey);
  }

  private applyStale(keys: string[]): void {
    if (!this.stroke) return;
    const sub = this.stroke.stroke.lastSegmentBounds ?? undefined;
    for (const key of keys) {
      const [tx, ty] = key.split(',').map(Number);
      const tile = this.stroke.stroke.renderTile(tx, ty, sub);
      this.stroke.display.set(key, tile);
    }
    this.doc.strokeTilesUpdated(this.stroke.layerId, keys, this.stroke.display, this.strokeIsMask ? 'mask' : 'pixels');
  }

  private finishStroke(label: string): void {
    if (!this.stroke) return;
    const { stroke, layerId } = this.stroke;
    const { before, after, keys } = stroke.commit();
    const wasMask = this.strokeIsMask;
    this.stroke = null;
    this.doc.endStrokeVisual(layerId, wasMask ? 'mask' : 'pixels');
    if (keys.length === 0) return;
    this.doc.pushPaintHistory(layerId, label, before, after, keys, wasMask);
  }

  private pick(x: number, y: number): boolean {
    const rgba = this.compositePixels();
    if (!rgba) return false;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    if (xi < 0 || yi < 0 || xi >= this.viewport.docWidth || yi >= this.viewport.docHeight) return false;
    const i = (yi * this.viewport.docWidth + xi) * 4;
    this.state.fg = [rgba[i], rgba[i + 1], rgba[i + 2]];
    this.onStatus('吸管');
    return true;
  }

  /** Fills the selection (or whole layer) with a solid color — one undo entry. */
  fill(color: [number, number, number], label: string): void {
    const layerId = this.doc.activeLayerId;
    const store = layerId ? this.doc.getRaster(layerId) : null;
    const p = layerId ? this.doc.paintedLayer(layerId) : null;
    if (!layerId || !store || !p || !this.doc.manifest) return;
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const sel = this.selection.active ? this.selection.mask : null;
    const [r, g, b] = color;
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const touched = new Set<string>();
    for (const [tx, ty] of tileCoordsFor(0, 0, W, H)) {
      const key = tileKey(tx, ty);
      const base = store.tiles.get(key);
      const out = new Uint8ClampedArray(TILE * TILE * 4);
      if (base) out.set(base);
      let changed = false;
      for (let y = 0; y < TILE; y++) {
        const dy0 = ty * TILE + y;
        if (dy0 >= H) break;
        for (let x = 0; x < TILE; x++) {
          const dx0 = tx * TILE + x;
          if (dx0 >= W) break;
          if (sel && sel[dy0 * W + dx0] < 8) continue;
          const i = (y * TILE + x) * 4;
          out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
          changed = true;
        }
      }
      if (changed) {
        before.set(key, base?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
        after.set(key, out);
        store.tiles.set(key, out);
        touched.add(key);
        p.dirtyTiles.add(key);
      }
    }
    if (touched.size) {
      this.doc.live.invalidateLayer(layerId);
      this.doc.pushPaintHistory(layerId, label, before, after, [...touched]);
      this.doc.recompose();
    }
  }

  private paintGradient(start: { x: number; y: number }, end: { x: number; y: number }): void {
    const layerId = this.doc.activeLayerId;
    const store = layerId ? this.doc.getRaster(layerId) : null;
    if (!layerId || !store || !this.doc.manifest) return;
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const [r0, g0, b0] = this.state.fg;
    const [r1, g1, b1] = this.state.bg;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len2 = dx * dx + dy * dy || 1;
    const sel = this.selection.active ? this.selection.mask : null;
    const stroke = new Stroke(store, { opacity: 1, eraser: false, color: this.state.fg, selection: sel }, { diameter: 2, hardness: 1 });
    // gradient via per-pixel writes routed through one undo entry
    const p = this.doc.paintedLayer(layerId)!;
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const touched = new Set<string>();
    for (const [tx, ty] of tileCoordsFor(0, 0, W, H)) {
      const key = tileKey(tx, ty);
      const base = store.tiles.get(key);
      const out = new Uint8ClampedArray(TILE * TILE * 4);
      if (base) out.set(base);
      let changed = false;
      for (let y = 0; y < TILE; y++) {
        const dy0 = ty * TILE + y;
        if (dy0 >= H) break;
        for (let x = 0; x < TILE; x++) {
          const dx0 = tx * TILE + x;
          if (dx0 >= W) break;
          if (sel && sel[dy0 * W + dx0] < 8) continue;
          const tproj = ((dx0 - start.x) * dx + (dy0 - start.y) * dy) / len2;
          const tt = Math.max(0, Math.min(1, tproj));
          const i = (y * TILE + x) * 4;
          const r = Math.round(r0 + (r1 - r0) * tt);
          const g = Math.round(g0 + (g1 - g0) * tt);
          const b = Math.round(b0 + (b1 - b0) * tt);
          // source-over onto existing pixels
          const ba = out[i + 3] / 255;
          const na = 1 + ba * 0; // fg at opacity 1 → replaces color, keeps alpha
          void na;
          out[i] = r; out[i + 1] = g; out[i + 2] = b;
          if (ba === 0 && !base) out[i + 3] = 255;
          changed = true;
        }
      }
      if (changed) {
        before.set(key, base?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
        after.set(key, out);
        store.tiles.set(key, out);
        touched.add(key);
        p.dirtyTiles.add(key);
      }
    }
    if (touched.size) {
      this.doc.live.invalidateLayer(layerId);
      this.doc.pushPaintHistory(layerId, '渐变', before, after, [...touched]);
      this.doc.recompose();
    }
    void stroke;
  }

  private paintShape(tool: string, start: { x: number; y: number }, end: { x: number; y: number }, constrain: boolean): void {
    const layerId = this.doc.activeLayerId;
    const store = layerId ? this.doc.getRaster(layerId) : null;
    if (!layerId || !store || !this.doc.manifest) return;
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const sel = this.selection.active ? this.selection.mask : null;
    const kind = tool.slice(6); // rect | ellipse | line
    const [r, g, b] = this.state.fg;
    const p = this.doc.paintedLayer(layerId)!;
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const touched = new Set<string>();

    let x0 = Math.floor(Math.min(start.x, end.x));
    let y0 = Math.floor(Math.min(start.y, end.y));
    let x1 = Math.ceil(Math.max(start.x, end.x));
    let y1 = Math.ceil(Math.max(start.y, end.y));
    if (constrain && kind !== 'line') {
      const side = Math.max(x1 - x0, y1 - y0);
      x1 = x0 + side;
      y1 = y0 + side;
    }
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(W, x1); y1 = Math.min(H, y1);

    for (const [tx, ty] of tileCoordsFor(x0, y0, x1, y1)) {
      const key = tileKey(tx, ty);
      const base = store.tiles.get(key);
      const out = new Uint8ClampedArray(TILE * TILE * 4);
      if (base) out.set(base);
      let changed = false;
      for (let py = Math.max(0, y0 - ty * TILE); py < Math.min(TILE, y1 - ty * TILE); py++) {
        for (let px = Math.max(0, x0 - tx * TILE); px < Math.min(TILE, x1 - tx * TILE); px++) {
          const dx0 = tx * TILE + px;
          const dy0 = ty * TILE + py;
          if (sel && sel[dy0 * W + dx0] < 8) continue;
          let inside = false;
          if (kind === 'rect') inside = true;
          else if (kind === 'roundrect') {
            // rounded rect via corner exclusion: distance to corner centers
            const rr = Math.min(12, (x1 - x0) / 2, (y1 - y0) / 2);
            const lx = Math.min(Math.max(dx0 + 0.5, x0 + rr), x1 - rr);
            const ly = Math.min(Math.max(dy0 + 0.5, y0 + rr), y1 - rr);
            const nearCornerX = Math.min(Math.abs(dx0 + 0.5 - lx), Math.abs(dx0 + 0.5 - lx));
            inside = (dx0 + 0.5 - lx) ** 2 + (dy0 + 0.5 - ly) ** 2 <= rr * rr || ((dx0 + 0.5 >= x0 + rr && dx0 + 0.5 <= x1 - rr) || (dy0 + 0.5 >= y0 + rr && dy0 + 0.5 <= y1 - rr));
          }
          else if (kind === 'ellipse') {
            const nx = (dx0 + 0.5 - (x0 + x1) / 2) / ((x1 - x0) / 2 || 1);
            const ny = (dy0 + 0.5 - (y0 + y1) / 2) / ((y1 - y0) / 2 || 1);
            inside = nx * nx + ny * ny <= 1;
          } else {
            // line thickness 2px around the segment
            const ax = start.x, ay = start.y, bx2 = end.x, by2 = end.y;
            const vx = bx2 - ax, vy = by2 - ay;
            const l2 = vx * vx + vy * vy || 1;
            const tproj = Math.max(0, Math.min(1, ((dx0 - ax) * vx + (dy0 - ay) * vy) / l2));
            const cx2 = ax + vx * tproj;
            const cy2 = ay + vy * tproj;
            inside = (dx0 - cx2) ** 2 + (dy0 - cy2) ** 2 <= 4;
          }
          if (!inside) continue;
          const i = (py * TILE + px) * 4;
          out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
          changed = true;
        }
      }
      if (changed) {
        before.set(key, base?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
        after.set(key, out);
        store.tiles.set(key, out);
        touched.add(key);
        p.dirtyTiles.add(key);
      }
    }
    if (touched.size) {
      this.doc.live.invalidateLayer(layerId);
      this.doc.pushPaintHistory(layerId, '形状', before, after, [...touched]);
      this.doc.recompose();
    }
  }

  private selectionChanged(): void {
    this.doc.notify();
  }

  /** Overlay state for the viewport. */
  get overlay(): {
    lasso: Array<{ x: number; y: number }>;
    dragStart: { x: number; y: number } | null;
    tool: PixelTool;
    cursor: { x: number; y: number } | null;
    brushSize: number;
  } {
    return { lasso: this.lassoPoints, dragStart: this.dragStart, tool: this.tool, cursor: this.cursorPos, brushSize: this.state.size };
  }

  cancelStroke(): void {
    if (this.stroke) {
      this.stroke.stroke.cancel();
      const wasMask = this.strokeIsMask;
      this.stroke = null;
      this.doc.endStrokeVisual(this.doc.activeLayerId ?? '', wasMask ? 'mask' : 'pixels');
    }
    this.lassoPoints = [];
    this.dragStart = null;
  }

  get painting(): boolean {
    return this.stroke !== null;
  }

  /** Test support: run a full mask stroke through the normal pipeline using
   *  document-space points (bypasses screen-event plumbing). */
  debugMaskStroke(pts: Array<[number, number]>, diameter = 60): void {
    const layerId = this.doc.activeLayerId;
    if (!layerId) return;
    const store = this.doc.getMaskRaster(layerId);
    if (!store) return;
    const luma = Math.round(0.2126 * this.state.fg[0] + 0.7152 * this.state.fg[1] + 0.0722 * this.state.fg[2]);
    const gray: [number, number, number] = [luma, luma, luma];
    const stroke = new Stroke(store, { opacity: 1, eraser: false, color: gray, selection: null }, { diameter, hardness: 0.8 });
    const display = new Map<string, Uint8ClampedArray>();
    this.stroke = { stroke, layerId, store, display, local: false, scale: 1 };
    this.strokeIsMask = true;
    let last: string[] = [];
    pts.forEach(([x, y], i) => {
      last = i === 0 ? stroke.lineTo(x, y) : stroke.lineTo(x, y);
      const sub = stroke.lastSegmentBounds ?? undefined;
      for (const key of last) {
        const [tx, ty] = key.split(',').map(Number);
        display.set(key, stroke.renderTile(tx, ty, sub));
      }
      this.doc.strokeTilesUpdated(layerId, last, display, 'mask');
    });
    const { before, after, keys } = stroke.commit();
    this.stroke = null;
    this.doc.endStrokeVisual(layerId, 'mask');
    if (keys.length) this.doc.pushPaintHistory(layerId, '蒙版笔刷', before, after, keys, true);
  }

  /** Fill helpers used by shortcuts (PS: Alt+Backspace / Ctrl+Delete). */
  fillFg(): void {
    this.fill(this.state.fg, '填充前景色');
  }

  fillBg(): void {
    this.fill(this.state.bg, '填充背景色');
  }
}
