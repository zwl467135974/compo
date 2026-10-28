/**
 * Pixel tools: brush (B), eraser (E), fill, gradient (G), shape (U),
 * eyedropper. Brush/eraser run the shared density-integration Stroke engine
 * non-destructively — display tiles update per pointer move, commit bakes on
 * mouse-up with one undo entry. Fill/gradient/shape write pixels directly
 * through a one-shot stroke. Everything clips to the selection.
 */
import { RasterStore, TILE, tileCoordsFor, tileKey } from '../../src/paint/tiles.js';
import { Stroke } from '../../src/paint/stroke.js';
import { GpuStrokeEngine, gpuPaintEnabled } from './gpu-stroke.js';
import { rasterizeShapePixels, flattenPathAnchors, splitSegmentAt, type PathAnchor } from './shape.js';
import type { Layer, LayerShape } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';
import type { Viewport } from './viewport.js';

export type PixelTool = 'move' | 'transform' | 'brush' | 'eraser' | 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge' | 'marquee' | 'ellipse-marquee' | 'lasso' | 'poly-lasso' | 'wand' | 'gradient' | 'shape-rect' | 'shape-roundrect' | 'shape-ellipse' | 'shape-line' | 'pen' | 'type' | 'clone' | 'heal' | 'spot-heal' | 'rotate-view' | 'eyedropper' | 'hand' | 'zoom' | 'crop';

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
  /** selection boolean for marquee/lasso/wand: 0 new, 1 add, 2 subtract,
   *  3 intersect (the options-bar mode buttons; modifiers override) */
  selectionMode: number;
  /** line-shape stroke width (px) — the shape tool's options bar */
  lineW: number;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  lineCap: 'butt' | 'round' | 'square';
  /** crop ratio (w/h); null = free drag — the crop tool's options bar */
  cropRatio: number | null;
  /** gradient options-bar: linear (default) or radial; reverse swaps fg/bg
   *  along the drag (PS 渐变工具's 反向) */
  gradientType: 'linear' | 'radial';
  gradientReverse: boolean;
  /** wand sampling: false = active layer (PS default), true = composite */
  wandSampleAll: boolean;
}

interface ActiveStroke {
  stroke: Stroke;
  /** the opt-in WebGPU engine running this stroke instead (设置 › 性能) */
  gpu: GpuStrokeEngine | null;
  layerId: string;
  store: RasterStore;
  display: Map<string, Uint8ClampedArray>;
  /** true when coordinates are layer-local (mapped on move) */
  local: boolean;
  scale: number;
  /** every local point fed to the stroke, with pressure — the CPU-replay
   *  source when the GPU engine breaks mid-stroke */
  points: Array<{ x: number; y: number; p: number }>;
  tip: { diameter: number; hardness: number };
  params: { opacity: number; eraser: boolean; color: [number, number, number]; selection: Uint8Array | null; selectionWidth: number };
}

/** Convolution-stroke state (blur brush / smudge): tiles mutate per stamp,
 *  display mirrors the store, history is captured manually per stroke. */
interface ActiveConvolution {
  kind: 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge';
  layerId: string;
  last: { x: number; y: number } | null;
  spacing: number;
  radius: number;
  strength: number;
  selLocal: Uint8Array | null;
  before: Map<string, Uint8ClampedArray>;
  touched: Set<string>;
  tip: Float32Array | null; // smudge color buffer (w*h*4), set on first stamp
  tipW: number;
  tipH: number;
}

export class PaintTools {
  tool: PixelTool = 'move';
  /** what brush/eraser strokes write into */
  paintTarget: 'pixels' | 'mask' = 'pixels';
  private stroke: ActiveStroke | null = null;

  /** a paint stroke is in flight — autosave waits (audit ✗52) */
  get strokeActive(): boolean {
    return this.stroke !== null;
  }
  private conv: ActiveConvolution | null = null;
  private rotateDrag: { startX: number; startRotation: number } | null = null;
  private strokeIsMask = false;
  private dragStart: { x: number; y: number } | null = null;
  private lassoPoints: Array<{ x: number; y: number }> = [];
  /** pen-tool vertices in doc space — click to add, close on first vertex /
   *  Enter / double-click, Esc discards (PS pen: first click = anchor).
   *  Vertices may carry handles (press-drag pulls them). */
  private penPoints: PathAnchor[] = [];
  /** index of the anchor whose handle the current press-drag is pulling */
  private penDragIdx: number | null = null;
  /** live anchor/handle edit on the active path layer; `snapshot` is taken
   *  at pointerdown — the drag mutates the shape live, so the undo baseline
   *  must predate the first mutation */
  private anchorEdit: { layerId: string; kind: 'anchor' | 'handle'; idx: number; handle?: 'h1' | 'h2'; snapshot: string } | null = null;
  /** marquee drag state: resolved boolean mode + live PS modifiers */
  private marqueeMode = 0;
  private marqueeConstrain = false;
  private marqueeCenter = false;
  /** the crop tool's committed rect (doc space); null while none */
  cropRect: { x: number; y: number; w: number; h: number } | null = null;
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

    if (t === 'eyedropper') {
      return this.pick(p.x, p.y, e.altKey ? 'bg' : 'fg');
    }
    if (t === 'zoom') {
      // click = in, Alt+click = out, anchored at the cursor (PS habit)
      this.viewport.zoomAt(e.altKey ? 1 / 1.5 : 1.5, e.offsetX, e.offsetY);
      return true;
    }
    if (t === 'hand') {
      // anchor the pan; the move handler pans by the delta
      this.handLast = { x: e.offsetX, y: e.offsetY };
      return true;
    }
    if (t === 'crop') {
      this.cropRect = null; // a new drag replaces any committed rect; the
      // generic dragStart branch below picks the gesture up
    }

    if (t === 'brush' || t === 'eraser') {
      // Alt = eyedropper (PS habit)
      if (e.altKey) return this.pick(p.x, p.y);
      const isMask = this.paintTarget === 'mask';
      // pixels: a group/adjustment/absent target auto-creates a paintable
      // layer instead of erroring (PS blocks; the stroke must simply land)
      const layerId = isMask ? this.doc.activeLayerId : this.doc.ensurePaintTarget();
      if (!layerId) return false;
      const store = isMask ? this.doc.getMaskRaster(layerId) : this.doc.getRaster(layerId);
      if (!store) return false;
      // masks are grayscale: paint with the fg luma
      const [fr, fgc, fb] = this.state.fg;
      const luma = Math.round(0.2126 * fr + 0.7152 * fgc + 0.0722 * fb);
      const color: [number, number, number] = isMask ? [luma, luma, luma] : this.state.fg;
      // paint in LAYER-LOCAL space for pixels (masks stay doc-space — they
      // stretch with the layer); the selection is remapped into the same frame
      const local = isMask ? { x: p.x, y: p.y, scale: 1 } : this.doc.docToLocal(layerId, p.x, p.y);
      if (!local) return false;
      let selMask: Uint8Array | null = null;
      let selW = 0;
      if (this.selection.active) {
        if (isMask) {
          selMask = this.selection.mask;
          selW = this.selection.width;
        } else {
          selMask = this.localSelectionFor(layerId, store);
          selW = store.width;
        }
      }
      const diameter = Math.max(1, this.state.size / Math.max(local.scale, 1e-6));
      const params = { opacity: this.state.opacity, eraser: t === 'eraser', color, selection: selMask, selectionWidth: selW };
      const tip = { diameter, hardness: this.state.hardness };
      const pressure = e.pressure > 0 ? e.pressure : 1;
      // the GPU engine takes plain brush/eraser strokes with no selection;
      // everything else runs the CPU engine as always
      const gpu = !isMask && !selMask && gpuPaintEnabled()
        ? GpuStrokeEngine.tryCreate(store, { opacity: params.opacity, eraser: params.eraser, color }, diameter, tip.hardness)
        : null;
      if (gpu) {
        gpu.onTiles = (tiles) => this.gpuTilesLanded(tiles);
        this.stroke = { stroke: null as unknown as Stroke, gpu, layerId, store, display: new Map(), local: !isMask, scale: local.scale, points: [], tip, params };
        this.strokeIsMask = isMask;
        this.smoothX = null;
        this.smoothY = null;
        this.stroke.points.push({ x: local.x, y: local.y, p: pressure });
        gpu.lineTo(local.x, local.y, pressure);
        return true;
      }
      const stroke = new Stroke(store, params, tip);
      this.stroke = { stroke, gpu: null, layerId, store, display: new Map(), local: !isMask, scale: local.scale, points: [], tip, params };
      this.strokeIsMask = isMask;
      this.smoothX = null;
      this.smoothY = null;
      this.stroke.points.push({ x: local.x, y: local.y, p: pressure });
      this.applyStale(stroke.lineTo(local.x, local.y, pressure));
      return true;
    }

    if (t === 'blur' || t === 'smudge' || t === 'warp' || t === 'dodge' || t === 'burn' || t === 'sponge') {
      const layerId = this.doc.ensurePaintTarget();
      const store = layerId ? this.doc.getRaster(layerId) : null;
      if (!layerId || !store) return false;
      const mapped = this.doc.docToLocal(layerId, p.x, p.y);
      if (!mapped) return false;
      this.conv = {
        kind: t,
        layerId,
        last: null,
        spacing: Math.max(2, (this.state.size / mapped.scale) * 0.15),
        radius: this.state.size / 2 / mapped.scale,
        strength: Math.max(0.05, this.state.opacity),
        selLocal: this.selection.active ? this.localSelectionFor(layerId, store) : null,
        before: new Map(),
        touched: new Set(),
        tip: null,
        tipW: 0,
        tipH: 0,
      };
      this.convolutionStamp(mapped.x, mapped.y);
      return true;
    }

    if (t === 'rotate-view') {
      this.rotateDrag = { startX: e.offsetX, startRotation: this.viewport.rotation };
      return true;
    }

    if (t === 'marquee' || t === 'ellipse-marquee' || t === 'gradient' || t === 'shape-rect' || t === 'shape-roundrect' || t === 'shape-ellipse' || t === 'shape-line' || t === 'crop') {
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

    if (t === 'pen') {
      // anchor-level editing of the ACTIVE path layer first (PS shows the
      // active path's anchors with the pen): drag moves, Alt+click deletes,
      // clicking a segment inserts an anchor
      if (!this.penPoints.length) {
        const edit = this.penHitEdit(p, e.altKey);
        if (edit) return true;
      }
      // clicking back on the first anchor closes the path (PS semantics);
      // 8 doc px absorbs hand jitter at any zoom level
      if (this.penPoints.length >= 3 && Math.hypot(p.x - this.penPoints[0].x, p.y - this.penPoints[0].y) <= 8) {
        this.penCommit();
        return true;
      }
      const last = this.penPoints[this.penPoints.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 2) {
        this.penPoints.push({ ...p });
        // press-DRAG after placing pulls the outgoing handle (PS pen);
        // resolved on pointerup — a no-drag click stays a corner anchor
        this.penDragIdx = this.penPoints.length - 1;
      }
      return true;
    }

    if (t === 'wand') {
      // PS default: sample the ACTIVE layer; 拼合颜色 (all layers) is the
      // opt-in (audit ✗58 — compo was inverted AND unconfigurable)
      const rgba = this.wandSamplePixels();
      if (rgba) {
        this.selection.wandFrom(Math.floor(p.x), Math.floor(p.y), rgba, this.state.tolerance, this.selectionBoolean(e));
        this.selectionChanged();
      }
      return true;
    }

    return false;
  }

  /** Wand sampling source: the active layer's doc-space render, or the
   *  flattened composite when the bar's 采样 says so. */
  private wandSamplePixels(): Uint8ClampedArray | null {
    if (!this.state.wandSampleAll) {
      const layer = this.doc.activeLayer();
      if (layer && layer.kind === 'image' && !layer.isGroup) {
        const rendered = this.doc.renderLayers([layer.id]);
        if (rendered) {
          return rendered.getContext('2d')!.getImageData(0, 0, rendered.width, rendered.height).data;
        }
      }
    }
    return this.compositePixels();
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
        const pressure = e.pressure > 0 ? e.pressure : 1;
        this.stroke.points.push({ x: lx, y: ly, p: pressure });
        if (this.stroke.gpu) {
          this.stroke.gpu.lineTo(lx, ly, pressure);
          // the GPU engine died on this segment (device loss, degenerate
          // dispatch) — continue the stroke on the CPU, replaying so far
          if (this.stroke.gpu.broken) this.cpuReplay(this.stroke);
          return;
        }
        this.applyStale(this.stroke.stroke.lineTo(lx, ly, pressure));
      }
      return;
    }
    if (t === 'lasso' && e.buttons === 1 && this.lassoPoints.length) {
      this.lassoPoints.push(p);
      return;
    }
    if ((t === 'blur' || t === 'smudge' || t === 'warp') && this.conv && e.buttons === 1) {
      const mapped = this.doc.docToLocal(this.conv.layerId, p.x, p.y);
      if (!mapped) return;
      // walk from the last stamp to the pointer in fixed spacing steps so
      // fast drags still lay down a continuous convolution trail
      let { x, y } = this.conv.last ?? { x: mapped.x, y: mapped.y };
      const dist = Math.hypot(mapped.x - x, mapped.y - y);
      const steps = Math.max(1, Math.ceil(dist / this.conv.spacing));
      for (let i = 1; i <= steps; i++) {
        x += (mapped.x - x) / (steps - i + 1);
        y += (mapped.y - y) / (steps - i + 1);
        this.convolutionStamp(x, y);
      }
      return;
    }
    if (t === 'rotate-view' && this.rotateDrag && e.buttons === 1) {
      const deg = this.rotateDrag.startRotation + (e.offsetX - this.rotateDrag.startX) * 0.4;
      this.viewport.rotation = ((deg % 360) + 360) % 360;
      if (e.shiftKey) this.viewport.snapRotation();
      else this.viewport.draw();
      return;
    }
    if (t === 'poly-lasso') {
      this.cursorPos = p;
      return;
    }
    if (t === 'pen') {
      // pull the just-placed anchor's handles (press-drag = curve)
      if (this.penDragIdx !== null && this.penPoints[this.penDragIdx]) {
        const a = this.penPoints[this.penDragIdx];
        const dx = p.x - a.x;
        const dy = p.y - a.y;
        if (Math.hypot(dx, dy) > 3) {
          a.h2 = { x: p.x, y: p.y };
          a.h1 = { x: a.x - dx, y: a.y - dy };
        }
        return;
      }
      // live anchor/handle edit on the active path layer
      if (this.anchorEdit) {
        this.applyAnchorEdit(p);
        return;
      }
      return;
    }
    if (t === 'hand' && e.buttons === 1) {
      // the hand tool pans exactly like space-drag does
      if (this.handLast) this.viewport.panBy(e.offsetX - this.handLast.x, e.offsetY - this.handLast.y);
      this.handLast = { x: e.offsetX, y: e.offsetY };
      this.viewport.draw();
      return;
    }
    if ((t === 'marquee' || t === 'ellipse-marquee') && this.marqueeMode === 0 && e.buttons === 1) {
      // PS: Shift constrains to square/circle, Alt draws from the center —
      // live, decided while dragging, only in "new selection" mode
      this.marqueeConstrain = e.shiftKey;
      this.marqueeCenter = e.altKey;
    }
    // drag previews (marquee/shape/gradient) drawn by the viewport overlay
  }

  private handLast: { x: number; y: number } | null = null;

  pointerUp(e: PointerEvent): void {
    const p = this.docPoint(e);
    const t = this.tool;
    const start = this.dragStart;
    this.dragStart = null;
    this.handLast = null;

    if (this.stroke && (t === 'brush' || t === 'eraser')) {
      this.finishStroke(t === 'eraser' ? '橡皮' : '笔刷');
      return;
    }

    if ((t === 'blur' || t === 'smudge' || t === 'warp') && this.conv) {
      const conv = this.conv;
      this.conv = null;
      this.doc.endStrokeVisual(conv.layerId, 'pixels');
      if (conv.touched.size) {
        const after = new Map<string, Uint8ClampedArray>();
        const store = this.doc.getRaster(conv.layerId)!;
        for (const key of conv.touched) after.set(key, store.tiles.get(key)!);
        const convLabel: Record<string, string> = { blur: '模糊画笔', warp: '液化', smudge: '涂抹', dodge: '减淡', burn: '加深', sponge: '海绵' };
        this.doc.pushPaintHistory(conv.layerId, convLabel[conv.kind] ?? conv.kind, conv.before, after, [...conv.touched]);
      }
      return;
    }

    if (t === 'rotate-view') {
      if (e.shiftKey) this.viewport.snapRotation();
      this.rotateDrag = null;
      return;
    }

    if ((t === 'marquee' || t === 'ellipse-marquee') && start) {
      const [ax, ay, bx, by] = this.marqueeRect(start, p, e);
      if (t === 'marquee') this.selection.selectRect(ax, ay, bx, by, this.marqueeMode);
      else this.selection.selectEllipse(ax, ay, bx, by, this.marqueeMode);
      this.selectionChanged();
      return;
    }
    if ((t === 'lasso' || t === 'poly-lasso') && this.lassoPoints.length >= 3) {
      this.selection.selectPolygon(this.lassoPoints, this.selectionBoolean(e));
      this.lassoPoints = [];
      this.selectionChanged();
      return;
    }
    if (t === 'crop' && start) {
      const x0 = Math.min(start.x, p.x), y0 = Math.min(start.y, p.y);
      const x1 = Math.max(start.x, p.x), y1 = Math.max(start.y, p.y);
      let cw = x1 - x0;
      let ch = y1 - y0;
      if (cw >= 2 && ch >= 2) {
        // a ratio preset re-fits the rect inside the drag (larger axis
        // wins), keeping its center — PS crop ratio behavior
        const ratio = this.state.cropRatio;
        if (ratio && ratio > 0) {
          if (cw / ch > ratio) cw = ch * ratio;
          else ch = cw / ratio;
        }
        this.cropRect = {
          x: (x0 + x1) / 2 - cw / 2,
          y: (y0 + y1) / 2 - ch / 2,
          w: cw,
          h: ch,
        };
      }
      return;
    }

    if (t === 'gradient' && start) this.paintGradient(start, p);
    if (t?.startsWith('shape-') && start) void this.paintShapeLayer(t, start, p, e.shiftKey);

    if (t === 'pen') {
      // end of the handle-draw: a no-drag press stays a corner anchor
      if (this.penDragIdx !== null) {
        const a = this.penPoints[this.penDragIdx];
        if (a && Math.hypot((a.h2?.x ?? a.x) - a.x, (a.h2?.y ?? a.y) - a.y) <= 3) {
          delete a.h1;
          delete a.h2;
        }
        this.penDragIdx = null;
        return;
      }
      // end of an anchor/handle edit — bake one immutable re-raster step
      if (this.anchorEdit) {
        const { layerId, snapshot } = this.anchorEdit;
        this.anchorEdit = null;
        void this.commitAnchorEdit(layerId, snapshot);
      }
    }
  }

  private applyStale(keys: string[]): void {
    if (!this.stroke || this.stroke.gpu) return;
    const sub = this.stroke.stroke.lastSegmentBounds ?? undefined;
    for (const key of keys) {
      const [tx, ty] = key.split(',').map(Number);
      const tile = this.stroke.stroke.renderTile(tx, ty, sub);
      this.stroke.display.set(key, tile);
    }
    this.doc.strokeTilesUpdated(this.stroke.layerId, keys, this.stroke.display, this.strokeIsMask ? 'mask' : 'pixels');
  }

  /** GPU readbacks landing: the display tiles arrive a beat after the
   *  pointer update that rendered them. */
  private gpuTilesLanded(tiles: Array<{ key: string; tile: Uint8ClampedArray }>): void {
    if (!this.stroke?.gpu) return;
    for (const { key, tile } of tiles) this.stroke.display.set(key, tile);
    this.doc.strokeTilesUpdated(this.stroke.layerId, tiles.map((t2) => t2.key), this.stroke.display, 'pixels');
  }

  /** Rebuilds a live stroke record on the CPU engine, replaying every recorded
   *  point — the recovery path when the GPU engine breaks mid-stroke: the
   *  artist's stroke must land, not vanish. */
  private cpuReplay(rec: ActiveStroke): void {
    if (!rec.gpu) return;
    rec.gpu.onTiles = null;
    const gpu = rec.gpu;
    rec.gpu = null;
    rec.stroke = new Stroke(rec.store, rec.params, rec.tip);
    const saved = this.stroke;
    this.stroke = rec;
    for (const q of rec.points) this.applyStale(rec.stroke.lineTo(q.x, q.y, q.p));
    this.stroke = saved;
    gpu.destroy();
  }

  private finishStroke(label: string): void {
    if (!this.stroke) return;
    const active = this.stroke;
    const wasMask = this.strokeIsMask;
    this.stroke = null;
    if (active.gpu) {
      const gpu = active.gpu;
      gpu.onTiles = null;
      void gpu.settle().then(() => {
        const { before, after, keys } = gpu.commit();
        this.doc.endStrokeVisual(active.layerId, 'pixels');
        if (keys.length > 0) {
          this.doc.pushPaintHistory(active.layerId, label, before, after, keys);
          return;
        }
        if (gpu.broken && active.points.length > 0) {
          // the engine died before landing anything — replay on the CPU
          this.cpuReplay(active);
          const c = active.stroke.commit();
          if (c.keys.length === 0) return;
          this.doc.pushPaintHistory(active.layerId, label, c.before, c.after, c.keys);
        }
      }).catch(() => {
        this.doc.endStrokeVisual(active.layerId, 'pixels');
        if (active.points.length > 0) {
          this.cpuReplay(active);
          const c = active.stroke.commit();
          if (c.keys.length === 0) return;
          this.doc.pushPaintHistory(active.layerId, label, c.before, c.after, c.keys);
        }
      });
      return;
    }
    const { before, after, keys } = active.stroke.commit();
    this.doc.endStrokeVisual(active.layerId, wasMask ? 'mask' : 'pixels');
    if (keys.length === 0) return;
    this.doc.pushPaintHistory(active.layerId, label, before, after, keys, wasMask);
  }

  /** Last eyedropper sample — the overlay draws a color ring here (PS habit). */
  sampleRing: { x: number; y: number; color: [number, number, number] } | null = null;

  private pick(x: number, y: number, target: 'fg' | 'bg' = 'fg'): boolean {
    const rgba = this.compositePixels();
    if (!rgba) return false;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    if (xi < 0 || yi < 0 || xi >= this.viewport.docWidth || yi >= this.viewport.docHeight) return false;
    const i = (yi * this.viewport.docWidth + xi) * 4;
    const color: [number, number, number] = [rgba[i], rgba[i + 1], rgba[i + 2]];
    if (target === 'bg') this.state.bg = color;
    else this.state.fg = color;
    this.sampleRing = { x: xi + 0.5, y: yi + 0.5, color };
    this.onStatus(target === 'bg' ? '吸管 → 背景' : '吸管');
    // keep the toolbar swatches in step with what was picked
    const hex = `#${color.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    const el = document.getElementById(target === 'bg' ? 'bg-color' : 'fg-color') as HTMLInputElement | null;
    if (el && el.value !== hex) el.value = hex;
    return true;
  }

  /** The doc-space selection remapped into the layer's LOCAL frame — local
   *  strokes clip against a mask that lives in the same coordinate frame. */
  localSelectionFor(layerId: string, store: RasterStore): Uint8Array | null {
    if (!this.selection.active) return null;
    const sel = this.selection.mask!;
    const docW = this.selection.width;
    const docH = this.selection.height;
    const out = new Uint8Array(store.width * store.height);
    for (let y = 0; y < store.height; y++) {
      for (let x = 0; x < store.width; x++) {
        const d = this.doc.localToDoc(layerId, x + 0.5, y + 0.5);
        if (!d || d.x < 0 || d.y < 0 || d.x >= docW || d.y >= docH) continue;
        out[y * store.width + x] = sel[(d.y | 0) * docW + (d.x | 0)];
      }
    }
    return out;
  }

  /** One blur/smudge stamp at layer-local (lx,ly): reads the tip region from
   *  the tiles, convolves (3× separable box ≈ gaussian for blur; iterated
   *  color drag for smudge), then writes back weighted by a radial falloff ×
   *  strength × selection. Tiles mutate in place; history is captured by the
   *  pointerUp handler. */
  private convolutionStamp(lx: number, ly: number): void {
    const conv = this.conv;
    if (!conv) return;
    const store = this.doc.getRaster(conv.layerId);
    const p = this.doc.paintedLayer(conv.layerId);
    if (!store || !p) return;
    const r = Math.max(1, conv.radius);
    const x0 = Math.max(0, Math.floor(lx - r));
    const y0 = Math.max(0, Math.floor(ly - r));
    const x1 = Math.min(store.width, Math.ceil(lx + r));
    const y1 = Math.min(store.height, Math.ceil(ly + r));
    if (x1 <= x0 || y1 <= y0) return;
    const w = x1 - x0;
    const h = y1 - y0;

    // read the tip region
    const buf = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const tile = store.tiles.get(tileKey((x0 + x) / TILE | 0, (y0 + y) / TILE | 0));
        const i = (y * w + x) * 4;
        if (!tile) continue;
        const ti = (((y0 + y) % TILE) * TILE + ((x0 + x) % TILE)) * 4;
        buf[i] = tile[ti]; buf[i + 1] = tile[ti + 1]; buf[i + 2] = tile[ti + 2]; buf[i + 3] = tile[ti + 3];
      }
    }

    if (conv.kind === 'warp') {
      // forward warp (PS 液化/向前变形): pixels inside the brush move along
      // the drag delta, weighted by the radial falloff. Backward-mapped with
      // bilinear sampling so the result has no holes.
      const dx = lx - (conv.last ? conv.last.x : lx);
      const dy = ly - (conv.last ? conv.last.y : ly);
      if (conv.last && (Math.abs(dx) > 1e-3 || Math.abs(dy) > 1e-3)) {
        const m = Math.ceil(Math.hypot(dx, dy)) + 1;
        const mx0 = Math.max(0, Math.floor(lx - r - m));
        const my0 = Math.max(0, Math.floor(ly - r - m));
        const mx1 = Math.min(store.width, Math.ceil(lx + r + m));
        const my1 = Math.min(store.height, Math.ceil(ly + r + m));
        const mw = mx1 - mx0;
        const mh = my1 - my0;
        if (mw > 0 && mh > 0) {
          const buf = new Float32Array(mw * mh * 4);
          for (let y = 0; y < mh; y++) {
            for (let x = 0; x < mw; x++) {
              const tile = store.tiles.get(tileKey(((mx0 + x) / TILE) | 0, ((my0 + y) / TILE) | 0));
              const i = (y * mw + x) * 4;
              if (!tile) continue;
              const ti = (((my0 + y) % TILE) * TILE + ((mx0 + x) % TILE)) * 4;
              buf[i] = tile[ti]; buf[i + 1] = tile[ti + 1]; buf[i + 2] = tile[ti + 2]; buf[i + 3] = tile[ti + 3];
            }
          }
          const out = buf.slice();
          const sample = (px: number, py: number, i: number): void => {
            const cx = Math.min(mw - 1, Math.max(0, px - mx0));
            const cy = Math.min(mh - 1, Math.max(0, py - my0));
            const x0i = Math.floor(cx);
            const y0i = Math.floor(cy);
            const x1i = Math.min(mw - 1, x0i + 1);
            const y1i = Math.min(mh - 1, y0i + 1);
            const fx = cx - x0i;
            const fy = cy - y0i;
            for (let ch = 0; ch < 4; ch++) {
              const a00 = buf[(y0i * mw + x0i) * 4 + ch];
              const a10 = buf[(y0i * mw + x1i) * 4 + ch];
              const a01 = buf[(y1i * mw + x0i) * 4 + ch];
              const a11 = buf[(y1i * mw + x1i) * 4 + ch];
              out[i + ch] = (a00 * (1 - fx) + a10 * fx) * (1 - fy) + (a01 * (1 - fx) + a11 * fx) * fy;
            }
          };
          for (let y = Math.max(0, Math.ceil(ly - r)); y < Math.min(store.height, Math.ceil(ly + r)); y++) {
            for (let x = Math.max(0, Math.ceil(lx - r)); x < Math.min(store.width, Math.ceil(lx + r)); x++) {
              const fx = x + 0.5 - lx;
              const fy = y + 0.5 - ly;
              const dist = Math.hypot(fx, fy);
              if (dist >= r) continue;
              const falloff = Math.pow(Math.cos((dist / r) * (Math.PI / 2)), 1.5) * conv.strength;
              const sel = conv.selLocal ? conv.selLocal[y * store.width + x] / 255 : 1;
              if (sel <= 0) continue;
              // out is laid out as the (mw×mh) region, not the store grid
              const i = ((y - my0) * mw + (x - mx0)) * 4;
              sample(x + 0.5 - dx * falloff * sel, y + 0.5 - dy * falloff * sel, i);
            }
          }
          this.writeRegionDirect(store, p, conv, mx0, my0, mw, mh, out);
        }
      }
      conv.last = { x: lx, y: ly };
      return;
    }
    if (conv.kind === 'blur') {
      // 3 passes of separable box blur ≈ gaussian (same trick as adjustments)
      const radius = Math.max(1, Math.round(r * 0.35));
      let src = buf.slice();
      const tmp = new Float32Array(w * h * 4);
      for (let pass = 0; pass < 3; pass++) {
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            let a0 = 0, a1 = 0, a2 = 0, a3 = 0, n = 0;
            for (let k = -radius; k <= radius; k++) {
              const sx = Math.min(w - 1, Math.max(0, x + k));
              const i = (y * w + sx) * 4;
              a0 += src[i]; a1 += src[i + 1]; a2 += src[i + 2]; a3 += src[i + 3]; n++;
            }
            const i = (y * w + x) * 4;
            tmp[i] = a0 / n; tmp[i + 1] = a1 / n; tmp[i + 2] = a2 / n; tmp[i + 3] = a3 / n;
          }
        }
        for (let x = 0; x < w; x++) {
          for (let y = 0; y < h; y++) {
            let a0 = 0, a1 = 0, a2 = 0, a3 = 0, n = 0;
            for (let k = -radius; k <= radius; k++) {
              const sy = Math.min(h - 1, Math.max(0, y + k));
              const i = (sy * w + x) * 4;
              a0 += tmp[i]; a1 += tmp[i + 1]; a2 += tmp[i + 2]; a3 += tmp[i + 3]; n++;
            }
            const i = (y * w + x) * 4;
            src[i] = a0 / n; src[i + 1] = a1 / n; src[i + 2] = a2 / n; src[i + 3] = a3 / n;
          }
        }
      }
      // write back: radial falloff × strength × selection
      this.convWriteBack(store, p, conv, x0, y0, w, h, src, buf, lx, ly, r);
    } else if (conv.kind === 'dodge' || conv.kind === 'burn' || conv.kind === 'sponge') {
      // PS tone tools (✗15): each pixel maps to its FULL-effect target —
      // dodge = gamma 1/1.6 (lighten), burn = gamma 1.6 (darken), sponge =
      // saturation ×2 — and convWriteBack mixes toward it by falloff×strength
      const out = buf.slice();
      for (let i = 0; i < out.length; i += 4) {
        const luma = 0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2];
        for (let ch = 0; ch < 3; ch++) {
          const v = out[i + ch];
          if (conv.kind === 'dodge') out[i + ch] = 255 * Math.pow(v / 255, 1 / 1.6);
          else if (conv.kind === 'burn') out[i + ch] = 255 * Math.pow(v / 255, 1.6);
          else out[i + ch] = luma + (v - luma) * 2;
        }
      }
      this.convWriteBack(store, p, conv, x0, y0, w, h, out, buf, lx, ly, r);
    } else {
      // smudge: the tip buffer DRAGS colors — deposit first (blend the
      // carried colors over the fresh sample), then pick the written mix back
      // up as the new tip. Converging the tip toward the sample before
      // writing would just rewrite the current pixels (a no-op).
      if (!conv.tip || conv.tipW !== w || conv.tipH !== h) {
        conv.tip = buf.slice();
        conv.tipW = w;
        conv.tipH = h;
      }
      const tip = conv.tip;
      const mix = Math.min(1, conv.strength * 0.85);
      for (let i = 0; i < buf.length; i += 4) {
        const ta = tip[i + 3] / 255; // transparent tip carries no color
        for (let ch = 0; ch < 3; ch++) {
          tip[i + ch] = buf[i + ch] + (tip[i + ch] - buf[i + ch]) * mix * ta;
        }
        tip[i + 3] = buf[i + 3] + (tip[i + 3] - buf[i + 3]) * mix;
      }
      this.convWriteBack(store, p, conv, x0, y0, w, h, tip, buf, lx, ly, r);
    }
    conv.last = { x: lx, y: ly };
  }

  /** Direct (unmixed) write-back for warp stamps: falloff already lives in
   *  the displacement; display + history capture are shared with blur/smudge. */
  private writeRegionDirect(
    store: RasterStore,
    p: { dirtyTiles: Set<string> },
    conv: ActiveConvolution,
    x0: number, y0: number, w: number, h: number,
    src: Float32Array,
  ): void {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const tx = ((x0 + x) / TILE) | 0;
        const ty = ((y0 + y) / TILE) | 0;
        const key = tileKey(tx, ty);
        let tile = store.tiles.get(key);
        if (!tile) {
          tile = new Uint8ClampedArray(TILE * TILE * 4);
          store.tiles.set(key, tile);
        }
        if (!conv.before.has(key)) conv.before.set(key, tile.slice());
        const ti = (((y0 + y) % TILE) * TILE + ((x0 + x) % TILE)) * 4;
        for (let ch = 0; ch < 4; ch++) tile[ti + ch] = src[i + ch];
        conv.touched.add(key);
        p.dirtyTiles.add(key);
      }
    }
    const display = new Map<string, Uint8ClampedArray>();
    for (const key of conv.touched) display.set(key, store.tiles.get(key)!);
    this.doc.live.invalidateLayer(conv.layerId);
    this.doc.strokeTilesUpdated(conv.layerId, [...conv.touched], display, 'pixels');
  }

  /** Shared write-back for convolution stamps with before-capture. */
  private convWriteBack(
    store: RasterStore,
    p: { dirtyTiles: Set<string> },
    conv: ActiveConvolution,
    x0: number, y0: number, w: number, h: number,
    src: Float32Array,
    orig: Float32Array,
    lx: number, ly: number, r: number,
  ): void {
    const display = new Map<string, Uint8ClampedArray>();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x0 + x + 0.5 - lx;
        const dy = y0 + y + 0.5 - ly;
        const d = Math.sqrt(dx * dx + dy * dy) / r;
        if (d >= 1) continue;
        const falloff = Math.pow(Math.cos(Math.min(1, d) * Math.PI / 2), 1.5);
        const sel = conv.selLocal ? conv.selLocal[(y0 + y) * store.width + (x0 + x)] / 255 : 1;
        const s = falloff * conv.strength * sel;
        if (s <= 0) continue;
        const i = (y * w + x) * 4;
        const tx = (x0 + x) / TILE | 0;
        const ty = (y0 + y) / TILE | 0;
        const key = tileKey(tx, ty);
        let tile = store.tiles.get(key);
        if (!tile) {
          tile = new Uint8ClampedArray(TILE * TILE * 4);
          store.tiles.set(key, tile);
        }
        if (!conv.before.has(key)) conv.before.set(key, tile.slice());
        const ti = (((y0 + y) % TILE) * TILE + ((x0 + x) % TILE)) * 4;
        for (let ch = 0; ch < 4; ch++) {
          tile[ti + ch] = orig[i + ch] + (src[i + ch] - orig[i + ch]) * s;
        }
        conv.touched.add(key);
        p.dirtyTiles.add(key);
      }
    }
    for (const key of conv.touched) display.set(key, store.tiles.get(key)!);
    this.doc.live.invalidateLayer(conv.layerId);
    this.doc.strokeTilesUpdated(conv.layerId, [...conv.touched], display, 'pixels');
  }

  /** Shared local-space pixel iterator for one-shot raster ops (fill /
   *  gradient / shape). Walks the layer's LOCAL tiles over a doc-space rect;
   *  the callback writes into the tile buffer and gets both frames so
   *  selection and shape tests stay doc-space while writes land on the
   *  natural-size raster. Returns touched keys + before snapshots, or null
   *  when the layer isn't paintable (anisotropic transform). */
  private forEachDocPixel(
    layerId: string,
    docRect: { x0: number; y0: number; x1: number; y1: number },
    cb: (out: Uint8ClampedArray, i: number, localX: number, localY: number, docX: number, docY: number) => boolean,
  ): { keys: string[]; before: Map<string, Uint8ClampedArray> } | null {
    const store = this.doc.getRaster(layerId);
    const p = this.doc.paintedLayer(layerId);
    if (!store || !p) return null;
    // doc rect → local rect via corner mapping (uniform scale + flips)
    const corners: Array<[number, number]> = [
      [docRect.x0, docRect.y0], [docRect.x1, docRect.y0],
      [docRect.x0, docRect.y1], [docRect.x1, docRect.y1],
    ];
    let lx0 = Infinity, ly0 = Infinity, lx1 = -Infinity, ly1 = -Infinity;
    for (const [cx, cy] of corners) {
      const m = this.doc.docToLocal(layerId, cx, cy);
      if (!m) return null;
      lx0 = Math.min(lx0, m.x); lx1 = Math.max(lx1, m.x);
      ly0 = Math.min(ly0, m.y); ly1 = Math.max(ly1, m.y);
    }
    // the raster ends at its natural size — walking past it would create
    // out-of-grid tiles that break exportTo (and silently grow the layer)
    lx0 = Math.max(0, Math.floor(lx0));
    ly0 = Math.max(0, Math.floor(ly0));
    lx1 = Math.min(store.width, Math.ceil(lx1));
    ly1 = Math.min(store.height, Math.ceil(ly1));
    if (lx1 <= lx0 || ly1 <= ly0) return { keys: [], before: new Map() };
    const docW = this.doc.manifest!.canvas.width;
    const docH = this.doc.manifest!.canvas.height;
    const touched = new Set<string>();
    const before = new Map<string, Uint8ClampedArray>();
    const blank = new Uint8ClampedArray(TILE * TILE * 4);
    for (const [tx, ty] of tileCoordsFor(lx0, ly0, lx1, ly1)) {
      const key = tileKey(tx, ty);
      const base = store.tiles.get(key);
      const out = new Uint8ClampedArray(TILE * TILE * 4);
      if (base) out.set(base);
      const cols = Math.min(TILE, store.width - tx * TILE);
      const rows = Math.min(TILE, store.height - ty * TILE);
      let changed = false;
      for (let y = 0; y < rows; y++) {
        const ly = ty * TILE + y;
        if (ly < ly0 || ly >= ly1) continue;
        for (let x = 0; x < cols; x++) {
          const lx = tx * TILE + x;
          if (lx < lx0 || lx >= lx1) continue;
          const d = this.doc.localToDoc(layerId, lx + 0.5, ly + 0.5);
          if (!d || d.x < docRect.x0 || d.x >= docRect.x1 || d.y < docRect.y0 || d.y >= docRect.y1) continue;
          if (d.x < 0 || d.y < 0 || d.x >= docW || d.y >= docH) continue;
          if (cb(out, (y * TILE + x) * 4, lx, ly, d.x, d.y)) changed = true;
        }
      }
      if (changed) {
        before.set(key, base?.slice() ?? blank.slice());
        store.tiles.set(key, out);
        p.dirtyTiles.add(key);
        touched.add(key);
      }
    }
    return { keys: [...touched], before };
  }

  /** Captures before/after for the given tiles and pushes one paint-history
   *  entry — shared tail of fill/gradient/shape. */
  private commitRasterOp(layerId: string, res: { keys: string[]; before: Map<string, Uint8ClampedArray> }, label: string): void {
    if (!res.keys.length) return;
    const store = this.doc.getRaster(layerId)!;
    const after = new Map<string, Uint8ClampedArray>();
    for (const key of res.keys) after.set(key, store.tiles.get(key)!);
    this.doc.live.invalidateLayer(layerId);
    this.doc.pushPaintHistory(layerId, label, res.before, after, res.keys);
    this.doc.recompose();
  }

  /** Strokes the selection border with the foreground color (PS: 编辑 >
   *  描边). The band is dilation minus erosion of the ≥128 mask at half
   *  the requested width, so the stroke centers on the border. */
  strokeSelection(width: number): void {
    const layerId = this.doc.ensurePaintTarget();
    if (!layerId || !this.doc.manifest) return;
    if (!this.selection.active || !this.selection.mask) return;
    const sel = this.selection.mask;
    const selW = this.selection.width;
    const selH = this.selection.height;
    const half = Math.max(1, Math.round(width / 2));
    const band = borderBand(sel, selW, selH, half);
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const [r, g, b] = this.state.fg;
    const res = this.forEachDocPixel(layerId, { x0: 0, y0: 0, x1: W, y1: H }, (out, i, _lx, _ly, dx, dy) => {
      if (!band[(dy | 0) * selW + (dx | 0)]) return false;
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
      return true;
    });
    if (res) this.commitRasterOp(layerId, res, `描边 ${width}px`);
  }

  /** Fills the selection (or whole layer) with a solid color — one undo entry.
   *  A non-raster target (adjustment/group/none) auto-creates a layer, same
   *  as the brush: the fill the artist asked for has to appear. */
  fill(color: [number, number, number], label: string): void {
    const layerId = this.doc.ensurePaintTarget();
    if (!layerId || !this.doc.manifest) return;
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const sel = this.selection.active ? this.selection.mask : null;
    const selW = this.selection.width;
    const [r, g, b] = color;
    const res = this.forEachDocPixel(layerId, { x0: 0, y0: 0, x1: W, y1: H }, (out, i, _lx, _ly, dx, dy) => {
      if (sel && sel[(dy | 0) * selW + (dx | 0)] < 8) return false;
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
      return true;
    });
    if (res) this.commitRasterOp(layerId, res, label);
  }

  private paintGradient(start: { x: number; y: number }, end: { x: number; y: number }): void {
    const layerId = this.doc.ensurePaintTarget();
    if (!layerId || !this.doc.manifest) return;
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const [r0, g0, b0] = this.state.fg;
    const [r1, g1, b1] = this.state.bg;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len2 = dx * dx + dy * dy || 1;
    const sel = this.selection.active ? this.selection.mask : null;
    const selW = this.selection.width;
    const radial = this.state.gradientType === 'radial';
    const rev = this.state.gradientReverse;
    const res = this.forEachDocPixel(layerId, { x0: 0, y0: 0, x1: W, y1: H }, (out, i, _lx, _ly, dxc, dyc) => {
      if (sel && sel[(dyc | 0) * selW + (dxc | 0)] < 8) return false;
      let tt: number;
      if (radial) {
        // distance from the drag start, clamped at the drag radius
        const r = Math.sqrt((dxc - start.x) * (dxc - start.x) + (dyc - start.y) * (dyc - start.y));
        tt = Math.max(0, Math.min(1, r / Math.sqrt(len2)));
      } else {
        const tproj = ((dxc - start.x) * dx + (dyc - start.y) * dy) / len2;
        tt = Math.max(0, Math.min(1, tproj));
      }
      if (rev) tt = 1 - tt;
      out[i] = Math.round(r0 + (r1 - r0) * tt);
      out[i + 1] = Math.round(g0 + (g1 - g0) * tt);
      out[i + 2] = Math.round(b0 + (b1 - b0) * tt);
      if (out[i + 3] === 0) out[i + 3] = 255;
      return true;
    });
    if (res) this.commitRasterOp(layerId, res, '渐变');
  }

  /** PS shape semantics: a drag creates a SHAPE LAYER — pixels rasterized
   *  from LayerShape metadata (layer-local geometry), editable by re-opening
   *  the dialog, exactly like text layers. */
  private async paintShapeLayer(tool: string, start: { x: number; y: number }, end: { x: number; y: number }, constrain: boolean): Promise<void> {
    const m = this.doc.manifest;
    if (!m) return;
    const kind = tool.slice(6) as LayerShape['kind'];
    let bx0 = Math.floor(Math.min(start.x, end.x));
    let by0 = Math.floor(Math.min(start.y, end.y));
    let bx1 = Math.ceil(Math.max(start.x, end.x));
    let by1 = Math.ceil(Math.max(start.y, end.y));
    if (constrain && kind !== 'line') {
      const side = Math.max(bx1 - bx0, by1 - by0);
      bx1 = bx0 + side;
      by1 = by0 + side;
    }
    bx0 = Math.max(0, bx0);
    by0 = Math.max(0, by0);
    bx1 = Math.min(m.canvas.width, bx1);
    by1 = Math.min(m.canvas.height, by1);
    let w = bx1 - bx0;
    let h = by1 - by0;
    if (kind === 'line') {
      // a perfectly horizontal/vertical drag has a zero-height/width box —
      // pad to 1px so the stroke still lands (PS always draws the line)
      if (w < 1) { w = 1; bx1 = bx0 + 1; }
      if (h < 1) { h = 1; by1 = by0 + 1; }
    }
    if (w < 1 || h < 1) return;

    const shape: LayerShape = kind === 'line'
      ? { kind, x0: start.x - bx0, y0: start.y - by0, x1: end.x - bx0, y1: end.y - by0, color: this.state.fg, lineWidth: this.state.lineW, lineStyle: this.state.lineStyle, lineCap: this.state.lineCap }
      : { kind, x0: 0, y0: 0, x1: w, y1: h, color: this.state.fg, ...(kind === 'roundrect' ? { radius: 12 } : {}) };
    await this.pushShapeLayer(shape, bx0, by0, w, h, `形状 — ${kind}`);
  }

  /** Pen commit: the clicked vertices become one closed-path shape layer.
   *  Fewer than 3 points can't enclose an area — PS discards those too. */
  penCommit(): void {
    const m = this.doc.manifest;
    const pts = this.penPoints;
    this.penPoints = [];
    this.penDragIdx = null;
    if (!m || pts.length < 3) { this.doc.notify(); return; }
    const bx0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.x))));
    const by0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.y))));
    const bx1 = Math.min(m.canvas.width, Math.ceil(Math.max(...pts.map((p) => p.x))));
    const by1 = Math.min(m.canvas.height, Math.ceil(Math.max(...pts.map((p) => p.y))));
    const w = bx1 - bx0;
    const h = by1 - by0;
    if (w < 1 || h < 1) { this.doc.notify(); return; }
    const shape: LayerShape = {
      kind: 'path', x0: 0, y0: 0, x1: w, y1: h,
      points: pts.map((p) => ({
        x: p.x - bx0, y: p.y - by0,
        ...(p.h1 ? { h1: { x: p.h1.x - bx0, y: p.h1.y - by0 } } : {}),
        ...(p.h2 ? { h2: { x: p.h2.x - bx0, y: p.h2.y - by0 } } : {}),
      })),
      color: this.state.fg,
    };
    void this.pushShapeLayer(shape, bx0, by0, w, h, '钢笔形状');
  }

  penCancel(): void {
    if (!this.penPoints.length) return;
    this.penPoints = [];
    this.penDragIdx = null;
    this.doc.notify();
  }

  // ---- anchor-level editing of the ACTIVE pen-path layer ----------------

  private pathLayer(): Layer | null {
    const l = this.doc.layers.find((x) => x.id === this.doc.activeLayerId);
    return l?.shape?.kind === 'path' && l.shape.points?.length && l.transform ? l : null;
  }

  /** active path's anchors in DOC space (handles too) */
  private docAnchors(): { layer: Layer; anchors: PathAnchor[] } | null {
    const l = this.pathLayer();
    const shape = l?.shape;
    const t = l?.transform;
    if (!l || shape?.kind !== 'path' || !shape.points || !t) return null;
    const tw = t.width ?? shape.x1;
    const th = t.height ?? shape.y1;
    const sx = tw / (shape.x1 || tw);
    const sy = th / (shape.y1 || th);
    return {
      layer: l,
      anchors: shape.points.map((a) => ({
        x: (t.x ?? 0) + a.x * sx, y: (t.y ?? 0) + a.y * sy,
        ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
        ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
      })),
    };
  }

  /** pointerdown on the active path: anchor (drag / Alt-delete), handle end
   *  (drag), segment (insert, curve-aware). Returns true when consumed. */
  private penHitEdit(p: { x: number; y: number }, alt: boolean): boolean {
    const got = this.docAnchors();
    if (!got) return false;
    const { layer, anchors } = got;
    const before = this.doc.snapshot();
    // 1) handle ends first — they sit away from anchors
    for (let i = 0; i < anchors.length; i++) {
      for (const key of ['h1', 'h2'] as const) {
        const h = anchors[i][key];
        if (h && Math.hypot(p.x - h.x, p.y - h.y) <= 7) {
          this.anchorEdit = { layerId: layer.id, kind: 'handle', idx: i, handle: key, snapshot: this.doc.snapshot() };
          return true;
        }
      }
    }
    // 2) anchors: drag to move, Alt+click to delete
    for (let i = 0; i < anchors.length; i++) {
      if (Math.hypot(p.x - anchors[i].x, p.y - anchors[i].y) <= 8) {
        if (alt && anchors.length > 3) {
          const next = anchors.filter((_, k) => k !== i);
          void this.bakeAnchors(layer.id, next, '删除锚点', before);
          return true;
        }
        this.anchorEdit = { layerId: layer.id, kind: 'anchor', idx: i, snapshot: before };
        return true;
      }
    }
    // 3) segment hit: insert an anchor there (de Casteljau split on curves)
    const flat = flattenPathAnchors(anchors);
    for (let i = 1; i < flat.length; i++) {
      const a = flat[i - 1];
      const b = flat[i];
      const vx = b.x - a.x, vy = b.y - a.y;
      const l2 = vx * vx + vy * vy || 1;
      const tt = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
      if (Math.hypot(p.x - a.x - vx * tt, p.y - a.y - vy * tt) <= 6) {
        // flat index i-1 → original segment index: count originals passed
        let seg = 0;
        let remaining = i - 1;
        while (seg < anchors.length - 1 && remaining > 0) {
          const straight = !anchors[seg].h2 && !anchors[seg + 1].h1;
          remaining -= straight ? 1 : 4;
          if (remaining > 0) seg++;
        }
        const split = splitSegmentAt(anchors, seg, 0.5);
        if (split) {
          void this.bakeAnchors(layer.id, split.anchors, '插入锚点', before);
        } else {
          const hit = { x: a.x + vx * tt, y: a.y + vy * tt };
          const next = [...anchors];
          next.splice(seg + 1, 0, { x: hit.x, y: hit.y });
          void this.bakeAnchors(layer.id, next, '插入锚点', before);
        }
        return true;
      }
    }
    return false;
  }

  /** live drag update (anchor move / symmetric handle pull) in doc space */
  private applyAnchorEdit(p: { x: number; y: number }): void {
    const got = this.docAnchors();
    if (!got || got.layer.id !== this.anchorEdit?.layerId) return;
    const { layer, anchors } = got;
    const t = layer.transform!;
    const tw = t.width ?? 1;
    const th = t.height ?? 1;
    const sx = (layer.shape!.x1 || tw) / tw;
    const sy = (layer.shape!.y1 || th) / th;
    const toLocal = (q: { x: number; y: number }): { x: number; y: number } =>
      ({ x: (q.x - (t.x ?? 0)) * sx, y: (q.y - (t.y ?? 0)) * sy });
    const edit = this.anchorEdit;
    const pts = layer.shape!.points!;
    if (edit.kind === 'anchor') {
      const a = anchors[edit.idx];
      if (!a) return;
      const cur = pts[edit.idx];
      const nl = toLocal(p);
      const dx = nl.x - cur.x;
      const dy = nl.y - cur.y;
      cur.x = nl.x;
      cur.y = nl.y;
      if (cur.h1) { cur.h1.x += dx; cur.h1.y += dy; }
      if (cur.h2) { cur.h2.x += dx; cur.h2.y += dy; }
    } else {
      const a = anchors[edit.idx];
      if (!a) return;
      const cur = pts[edit.idx];
      const nl = toLocal(p);
      // symmetric handles (PS smooth point): moving one mirrors the other
      const h = { x: nl.x, y: nl.y };
      const dx = h.x - cur.x;
      const dy = h.y - cur.y;
      if (edit.handle === 'h2') {
        cur.h2 = { x: h.x, y: h.y };
        cur.h1 = { x: cur.x - dx, y: cur.y - dy };
      } else {
        cur.h1 = { x: h.x, y: h.y };
        cur.h2 = { x: cur.x - dx, y: cur.y - dy };
      }
    }
    this.doc.notify();
  }

  /** re-raster the layer from edited doc-space anchors (rebased to a fresh
   *  ink box — moved anchors may have left the old one) */
  private async bakeAnchors(layerId: string, docAnchors: PathAnchor[], label: string, before?: string): Promise<void> {
    const l = this.doc.layers.find((x) => x.id === layerId);
    const m = this.doc.manifest;
    if (!l?.shape || l.shape.kind !== 'path' || !m) return;
    const flat = flattenPathAnchors(docAnchors);
    const bx0 = Math.max(0, Math.floor(Math.min(...flat.map((q) => q.x))));
    const by0 = Math.max(0, Math.floor(Math.min(...flat.map((q) => q.y))));
    const bx1 = Math.min(m.canvas.width, Math.ceil(Math.max(...flat.map((q) => q.x))));
    const by1 = Math.min(m.canvas.height, Math.ceil(Math.max(...flat.map((q) => q.y))));
    const w = Math.max(1, bx1 - bx0);
    const h = Math.max(1, by1 - by0);
    // write the rebased anchors + box straight into the layer, then run the
    // shared immutable re-raster at 1:1 scale (it snapshots AFTER the mutate
    // — the whole edit is one undo step)
    l.shape = {
      ...l.shape,
      x1: w, y1: h,
      points: docAnchors.map((a) => ({
        x: a.x - bx0, y: a.y - by0,
        ...(a.h1 ? { h1: { x: a.h1.x - bx0, y: a.h1.y - by0 } } : {}),
        ...(a.h2 ? { h2: { x: a.h2.x - bx0, y: a.h2.y - by0 } } : {}),
      })),
    };
    const t = l.transform;
    if (t) {
      t.x = bx0;
      t.y = by0;
      t.width = w;
      t.height = h;
    }
    await this.doc.reRasterShapeLayer(layerId, { w, h, fromW: w, fromH: h, label, ...(before ? { before } : {}) });
  }

  /** pointerup handler: rebase the live-edited local anchors (they may have
   *  left the old ink box) through the doc-space bake */
  private async commitAnchorEdit(layerId: string, before: string): Promise<void> {
    const l = this.doc.layers.find((x) => x.id === layerId);
    if (!l?.shape || l.shape.kind !== 'path' || !l.shape.points || !l.transform) return;
    const t = l.transform;
    const tw = t.width ?? l.shape.x1;
    const th = t.height ?? l.shape.y1;
    const sx = tw / (l.shape.x1 || tw);
    const sy = th / (l.shape.y1 || th);
    const docA = l.shape.points.map((a) => ({
      x: (t.x ?? 0) + a.x * sx, y: (t.y ?? 0) + a.y * sy,
      ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
      ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
    }));
    await this.bakeAnchors(layerId, docA, '移动锚点', before);
  }

  /** anchors of the active path layer, for the viewport overlay (pen tool) */
  get penAnchorsOverlay(): PathAnchor[] | null {
    if (this.tool !== 'pen' || this.penPoints.length) return null;
    return this.docAnchors()?.anchors ?? null;
  }

  /** Shared shape-layer commit: rasterize at (w,h), save pixels, push the
   *  layer with `shape` metadata (drag shape tools + pen all land here). */
  private async pushShapeLayer(shape: LayerShape, bx0: number, by0: number, w: number, h: number, name: string): Promise<void> {
    const m = this.doc.manifest;
    if (!m) return;
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const idata = cv.getContext('2d')!.createImageData(w, h);
    rasterizeShapePixels(idata.data, w, h, shape);
    cv.getContext('2d')!.putImageData(idata, 0, 0);
    const dataUrl = cv.toDataURL('image/png');

    const dir = await this.doc.backendDir();
    if (!dir) return;
    const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-s`).slice(0, 8);
    const rel = `images/${id}.png`;
    await this.doc.backendWriteImage(rel, dataUrl);
    this.doc.attachAsset(rel, dataUrl);
    const before = this.doc.snapshot();
    m.layers.push({
      id, name, kind: 'image', imageFile: rel,
      transform: { x: bx0, y: by0, width: w, height: h },
      shape,
    });
    this.doc.pushManifestHistory(before, '新建形状');
    this.doc.activeLayerId = id;
    this.doc.recompose();
  }

  private selectionChanged(): void {
    this.doc.notify();
  }

  /** Overlay state for the viewport. */
  get overlay(): {
    lasso: Array<{ x: number; y: number }>;
    pen: Array<{ x: number; y: number }>;
    dragStart: { x: number; y: number } | null;
    tool: PixelTool;
    cursor: { x: number; y: number } | null;
    brushSize: number;
  } {
    return { lasso: this.lassoPoints, pen: this.penPoints, dragStart: this.dragStart, tool: this.tool, cursor: this.cursorPos, brushSize: this.state.size };
  }

  cancelStroke(): void {
    if (this.conv) {
      const conv = this.conv;
      this.conv = null;
      const store = this.doc.getRaster(conv.layerId);
      if (store) for (const [key, tile] of conv.before) store.tiles.set(key, tile);
      this.doc.endStrokeVisual(conv.layerId, 'pixels');
      this.doc.live.invalidateLayer(conv.layerId);
      this.doc.recompose();
    }
    if (this.stroke) {
      if (this.stroke.gpu) this.stroke.gpu.destroy();
      else this.stroke.stroke.cancel();
      const wasMask = this.strokeIsMask;
      this.stroke = null;
      this.doc.endStrokeVisual(this.doc.activeLayerId ?? '', wasMask ? 'mask' : 'pixels');
    }
    this.rotateDrag = null;
    this.lassoPoints = [];
    // pen points SURVIVE the tool switch (audit ✗71): PS keeps the working
    // path; Esc on the pen tool or a commit clears it
    this.penDragIdx = null;
    this.anchorEdit = null;
    this.dragStart = null;
  }

  get painting(): boolean {
    return this.stroke !== null || this.conv !== null;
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
    this.stroke = { stroke, gpu: null, layerId, store, display, local: false, scale: 1, points: [], tip: { diameter, hardness: 0.8 }, params: { opacity: 1, eraser: false, color: gray, selection: null, selectionWidth: 0 } };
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

  /** PS booleans for selection tools: the options-bar mode, overridden by
   *  modifiers while a selection exists (Shift add, Alt subtract, both
   *  intersect); without one, Shift/Alt keep their constrain/center meaning. */
  private selectionBoolean(e: { shiftKey: boolean; altKey: boolean }): number {
    let mode = this.state.selectionMode ?? 0;
    if (mode === 0 && this.selection.active) {
      if (e.shiftKey && e.altKey) mode = 3;
      else if (e.shiftKey) mode = 1;
      else if (e.altKey) mode = 2;
    }
    return mode;
  }

  /** Final marquee rect with the live PS modifiers applied: Shift squares
   *  the drag up, Alt mirrors it around the start point (center-out). */
  private marqueeRect(start: { x: number; y: number }, p: { x: number; y: number }, e: { shiftKey: boolean; altKey: boolean }): [number, number, number, number] {
    this.marqueeMode = this.selectionBoolean(e);
    let ax = start.x, ay = start.y, bx = p.x, by = p.y;
    if (this.marqueeMode === 0) {
      const constrain = this.marqueeConstrain || e.shiftKey;
      const center = this.marqueeCenter || e.altKey;
      if (constrain) {
        const side = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
        const sx = bx >= ax ? 1 : -1, sy = by >= ay ? 1 : -1;
        bx = ax + sx * side;
        by = ay + sy * side;
      }
      if (center) return [2 * ax - bx, 2 * ay - by, bx, by];
    }
    return [ax, ay, bx, by];
  }

  /** PS Delete: clear the selection (or the whole active layer) to nothing.
   *  Clearing an auto-created empty layer would be invisible noise — a
   *  non-raster target instead gets an honest status hint. */
  clearSelection(): void {
    const layerId = this.doc.activeLayerId;
    if (!layerId || !this.doc.manifest) return;
    const target = this.doc.layers.find((l) => l.id === layerId);
    if (!target || target.kind !== 'image' || !(target.imageFile || this.doc.painted.has(target.id))) {
      this.onStatus('删除：当前图层没有可清除的像素（调整/编组）——请选择图像图层');
      return;
    }
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const sel = this.selection.active ? this.selection.mask : null;
    const selW = this.selection.width;
    const res = this.forEachDocPixel(layerId, { x0: 0, y0: 0, x1: W, y1: H }, (out, i, _lx, _ly, dx, dy) => {
      if (sel && sel[(dy | 0) * selW + (dx | 0)] < 8) return false;
      out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0;
      return true;
    });
    if (res) this.commitRasterOp(layerId, res, '清除');
  }

  /** Applies the crop tool's rect (Enter / double-click). */
  applyCrop(): boolean {
    if (!this.cropRect) return false;
    const { x, y, w, h } = this.cropRect;
    this.cropRect = null;
    this.doc.crop(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    return true;
  }

  cancelCrop(): void {
    this.cropRect = null;
  }
}

/** Selection-border band at radius r: dilate(≥128) − erode(≥128), as 0/1.
 *  Separable box morphology (O(n·r), fine for a one-shot stroke op). */
function borderBand(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < bin.length; i++) bin[i] = mask[i] >= 128 ? 1 : 0;
  const pass = (src: Uint8Array, grow: boolean): Uint8Array => {
    const tmp = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        let acc = grow ? 0 : 1;
        for (let k = -r; k <= r; k++) {
          const xx = x + k;
          if (xx < 0 || xx >= W) {
            if (!grow) { acc = 0; break; }
            continue;
          }
          acc = grow ? Math.max(acc, src[row + xx]) : Math.min(acc, src[row + xx]);
        }
        tmp[row + x] = acc;
      }
    }
    const out = new Uint8Array(W * H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) {
        let acc = grow ? 0 : 1;
        for (let k = -r; k <= r; k++) {
          const yy = y + k;
          if (yy < 0 || yy >= H) {
            if (!grow) { acc = 0; break; }
            continue;
          }
          acc = grow ? Math.max(acc, tmp[yy * W + x]) : Math.min(acc, tmp[yy * W + x]);
        }
        out[y * W + x] = acc;
      }
    }
    return out;
  };
  const dil = pass(bin, true);
  const ero = pass(bin, false);
  const band = new Uint8Array(W * H);
  for (let i = 0; i < band.length; i++) band[i] = dil[i] !== ero[i] ? 1 : 0;
  return band;
}
