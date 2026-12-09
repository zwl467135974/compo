/**
 * Pixel tools: brush (B), eraser (E), fill, gradient (G), shape (U),
 * eyedropper. Brush/eraser run the shared density-integration Stroke engine
 * non-destructively — display tiles update per pointer move, commit bakes on
 * mouse-up with one undo entry. Fill/gradient/shape write pixels directly
 * through a one-shot stroke. Everything clips to the selection.
 */
import { RasterStore, TILE, tileCoordsFor, tileKey } from '../../src/paint/tiles.js';
import { V2StrokeEngine, buildV2Brush, v2EngineLoaded, v2Grain, v2Sample, v2SessionFor, type V2BrushSpec, type V2StrokePoint, type V2StrokeRecord } from './v2-brush.js';
import { journalAppend, journalStrokeOf } from './journal.js';
import type { ConvStrokeRecord, DensityStroke, EngineStroke, HandStroke, StampStroke } from '../../src/paint/hand-strokes.js';
import { maskPlane, type SelectionRle } from '../../src/paint/stroke-context.js';
import { SelectionRecordCache } from './sel-record-cache.js';
import { snapToAssistant } from './perspective.js';
import { bucketRegion, applyBucket } from '../../src/paint/bucket.js';
import { rasterizeSubpathsCoverage, powerStrokeCoverage, splitSubpathAtRadius, snapAngle } from '../../src/paint/pathfill.js';
import { Stroke } from '../../src/paint/stroke.js';
import { convStamp } from '../../src/paint/conv.js';
import { mapSelectionLocal } from '../../src/paint/selection-map.js';
import { rasterizeShapePixels, flattenPathAnchors, splitSegmentAt, shapeSubpaths, flatShapeAnchors, hitSubpathSegment, fittedBox, paintedBox, type PathAnchor } from './shape.js';
import { evalRamp } from '../../src/paint/ramp.js';
import { penEraserEnd, penPose, penPressure } from './pen-input.js';
import type { Layer, LayerShape, ShapeSubpath } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';
import type { Viewport } from './viewport.js';

export type PixelTool = 'move' | 'transform' | 'brush' | 'eraser' | 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge' | 'marquee' | 'ellipse-marquee' | 'lasso' | 'poly-lasso' | 'lasso-fill' | 'bucket' | 'wand' | 'gradient' | 'shape-rect' | 'shape-roundrect' | 'shape-ellipse' | 'shape-line' | 'pen' | 'type' | 'clone' | 'heal' | 'spot-heal' | 'color-replace' | 'background-eraser' | 'pattern-stamp' | 'history' | 'path-select' | 'rotate-view' | 'eyedropper' | 'hand' | 'zoom' | 'crop';

export interface PaintState {
  fg: [number, number, number];
  bg: [number, number, number];
  size: number;
  hardness: number; // 0..1
  opacity: number; // 0..1
  tolerance: number;
  featherRadius: number;
  shapeFill: boolean;
  /** Align Edges for the next shape layer (the options bar's 对齐边缘) */
  shapeAlign: boolean;
  /** 0 = raw pointer, 0.9 = heavy smoothing */
  smoothing: number;
  /** 防抖模式 (PS Smoothing Mode): raw pointer / exponential low-pass /
   *  pulled string. The v2 engine smooths INSIDE its walk from these fields
   *  (deterministic, replay-exact); the legacy TS brush keeps the capture-
   *  time low-pass. */
  smoothingMode: 'off' | 'ease' | 'pulled' | 'oneEuro';
  /** 绘画对称 (T13)：关 / 垂直 / 水平 / 双轴 / 对角——轴心取画布中心映射到
   *  图层局部；v2 笔刷生效（引擎按 pass 反射+联合合成） */
  symmetryMode: 'off' | 'vertical' | 'horizontal' | 'dual' | 'diagonal';
  /** 透视吸附 (T13)：开启后笔迹方向投影到最近消失点的辅助线（采集时吸附，
   *  记录的点即吸附后的点——重放仍逐位一致） */
  perspectiveSnap: boolean;
  /** 油漆桶 (T14)：连续 / 间隙闭合半径 / 扩展 / 取样所有图层（容差共用
   *  wand 的 tolerance 滑杆） */
  bucketContiguous: boolean;
  bucketGapClose: number;
  bucketExpand: number;
  bucketSampleAll: boolean;
  /** 快速蒙版 (T14)：开=笔画画进蒙版仓（红色叠加显示），关=蒙版变选区
   *  （≥50% 阈值）。蒙版内编辑走独立的会话撤销栈。 */
  quickMask: boolean;
  /** 最近用色 (T15)：会话内按使用顺序，前=最新，hex 去重，≤16 */
  recentColors: string[];
  /** 导入的 .abr 预设 (T18)：会话级——引擎形 brush 片段（v2 对话框直接展开） */
  importedPresets: Array<{
    name: string;
    brush: {
      size: number;
      hardness: number;
      spacing: number;
      angle: number;
      roundness: number;
      aliased?: boolean;
      tipImage?: { width: number; height: number; data: string };
    };
  }>;
  /** brush flow (0..1): per-dab build-up — flow ≠ opacity */
  flow: number;
  /** v2 brush extra spec fields the 设置 dialog edits (spacing, scatter,
   *  dynamics jitters + curves, texture, tips) — translateExtras reshapes
   *  them into the engine's brush JSON at stroke time; absent fields ride
   *  the engine defaults. The dialog's size control (`sizeControl`) is the
   *  one source of pressure size: the options bar's 压感尺寸 box writes it too */
  v2Extras: Record<string, unknown>;
  /** every stroke made this session, one record each, whichever engine
   *  painted it (item 37, human→data; src/paint/hand-strokes.ts): the paint
   *  engine's records (v13), the density brush's, the convolution tools' (v16)
   *  and the stamp tools'. Capped — the exports and the correction revision
   *  read them, and each record flips with its history entry. */
  strokeRecords: SessionStrokeRecord[];
  /** selection boolean for marquee/lasso/wand: 0 new, 1 add, 2 subtract,
   *  3 intersect (the options-bar mode buttons; modifiers override) */
  selectionMode: number;
  /** line-shape stroke width (px) — the shape tool's options bar */
  lineW: number;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  lineCap: 'butt' | 'round' | 'square';
  /** crop ratio (w/h); null = free drag — the crop tool's options bar */
  cropRatio: number | null;
  /** multi-stop ramp override (options bar); null = the classic fg→bg ramp */
  gradientStops: Array<{ pos: number; color: [number, number, number]; alpha?: number }> | null;
  /** gradient options-bar: linear (default) or radial; reverse swaps fg/bg
   *  along the drag (PS 渐变工具's 反向) */
  gradientType: 'linear' | 'radial';
  gradientReverse: boolean;
  /** wand sampling: false = active layer (PS default), true = composite */
  wandSampleAll: boolean;
  /** pen path operation (options bar): 'new' commits its own shape layer;
   *  the four PS booleans merge into the ACTIVE path layer */
  penOp: 'new' | 'combine' | 'subtract' | 'intersect' | 'exclude';
}

/** One committed stroke of this session, in its data form
 *  (src/paint/hand-strokes.ts — the engine's record, a density stroke, a conv
 *  stroke or a stamp). `dir` is the project it was painted in (the session
 *  store outlives a tab switch); `undone` marks a record whose history entry
 *  was undone and never redone — the export and the correction revision skip
 *  it, so the data always matches the canvas. */
type SessionFields = {
  layerId: string;
  dir: string;
  /** monotonic id — what the committing history entry's `strokeSeq` holds */
  seq: number;
  undone?: boolean;
};
export type SessionStrokeRecord =
  | (EngineStroke & SessionFields)
  | (DensityStroke & SessionFields)
  | (ConvStrokeRecord & SessionFields)
  | (StampStroke & SessionFields);

/** the tools that paint through `convStamp` — a drag of one is a trail of
 *  stamps and one history entry (dodge, burn and sponge were left out of the
 *  move and up guards when they joined: a press laid one dab that no history
 *  entry held, a drag did nothing, and a tool change reverted it) */
type ConvTool = 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge';
const isConvTool = (t: PixelTool): t is ConvTool => t === 'blur' || t === 'smudge' || t === 'warp' || t === 'dodge' || t === 'burn' || t === 'sponge';

interface ActiveStroke {
  stroke: Stroke;
  /** the wasm paint engine (paint-engine.ts) — the editor's single brush route */
  v2?: V2StrokeEngine;
  layerId: string;
  store: RasterStore;
  display: Map<string, Uint8ClampedArray>;
  /** true when coordinates are layer-local (mapped on move) */
  local: boolean;
  scale: number;
  /** every local point fed to the stroke, with pressure */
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
  /** the layer-local stamp points this drag visited — the v16 record trail
   *  (human→data: the same list convStrokes persists) */
  points: Array<{ x: number; y: number }>;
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
  /** the stroke in flight was started by the pen's eraser end while the brush
   *  or the eraser was active: it erases, and its moves carry the eraser's
   *  button bit, not the primary one (`strokeHeld`) */
  private strokeEraserEnd = false;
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
  /** 锁定透明像素 (T14)：该图层把着墨限制在已不透明像素（alpha > 0）上 */
  private lockAlphaOn(layerId: string): boolean {
    return this.doc.layers.find((l) => l.id === layerId)?.lockAlpha === true;
  }

  /** 最近用色：外部（参考窗吸管）改前景色时也记一次 */
  pushRecentPublic(): void {
    this.pushRecent();
  }

  /** 最近用色 (T15)：着墨真的落在图层上时记一次前景色 */
  private pushRecent(): void {
    const hex = `#${this.state.fg.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    const list = this.state.recentColors;
    const at = list.indexOf(hex);
    if (at === 0) return;
    if (at > 0) list.splice(at, 1);
    list.unshift(hex);
    if (list.length > 16) list.length = 16;
  }

  // ---- 快速蒙版 (T14) ----

  /** 进入快速蒙版：当前选区变成可画的红色蒙版（未选中处透明）。 */
  enterQuickMask(): void {
    if (this.qmStore) return;
    const m = this.doc.manifest;
    if (!m) return;
    const W = m.canvas.width;
    const H = m.canvas.height;
    const store = new RasterStore(W, H);
    if (this.selection.active && this.selection.mask) {
      const sel = this.selection.mask;
      const buf = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < W * H; i++) {
        const v = sel[i];
        if (v > 0) {
          buf[i * 4] = 255;
          buf[i * 4 + 3] = v; // partial selection = partial mask
        }
      }
      store.loadFrom(buf, W);
    }
    this.qmStore = store;
    this.qmUndoStack = [];
    this.state.quickMask = true;
    this.viewport.draw();
    this.onStatus('快速蒙版：画笔画进蒙版（红），橡皮擦除；再按 Q 退出变选区');
  }

  toggleQuickMask(): void {
    if (this.qmStore) this.exitQuickMask(true);
    else this.enterQuickMask();
  }

  /** 退出快速蒙版：蒙版（≥50% 阈值）变选区；`commit` false 丢弃。 */
  exitQuickMask(commit: boolean): void {
    if (!this.qmStore) return;
    const m = this.doc.manifest!;
    const W = m.canvas.width;
    const H = m.canvas.height;
    if (commit) {
      const buf = new Uint8ClampedArray(W * H * 4);
      this.qmStore.exportTo(buf, W);
      const mask = new Uint8Array(W * H);
      let any = false;
      for (let i = 0; i < W * H; i++) {
        if (buf[i * 4 + 3] >= 128) {
          mask[i] = 255;
          any = true;
        }
      }
      this.selection.mask = any ? mask : null;
      this.selectionChanged();
    }
    this.qmStore = null;
    this.qmStroke = null;
    this.qmUndoStack = [];
    this.qmCanvas = null;
    this.qmVersion = -1;
    this.state.quickMask = false;
    this.viewport.draw();
  }

  quickMaskActive(): boolean {
    return this.qmStore !== null;
  }

  /** 蒙版仓的叠加位图（缓canvas 按 qmVersion 失效）。 */
  quickMaskCanvas(): HTMLCanvasElement | null {
    if (!this.qmStore) return null;
    if (this.qmCanvas && this.qmVersion === this.qmStoreVersion()) return this.qmCanvas;
    const W = this.qmStore.width;
    const H = this.qmStore.height;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const buf = new Uint8ClampedArray(W * H * 4);
    this.qmStore.exportTo(buf, W);
    cv.getContext('2d')!.putImageData(new ImageData(buf, W, H), 0, 0);
    this.qmCanvas = cv;
    this.qmVersion = this.qmStoreVersion();
    return cv;
  }

  private qmStoreVersion(): number {
    // RasterStore has no version — the stroke-commit path bumps our own counter
    return this.qmEditCount;
  }

  private qmEditCount = 0;

  /** 蒙版内撤销（会话栈；doc 撤销不覆盖快速蒙版编辑）。 */
  quickMaskUndo(): boolean {
    const rec = this.qmUndoStack.pop();
    if (!this.qmStore || !rec) return false;
    for (const [key, before] of rec.before) {
      this.qmStore.tiles.set(key, before.slice());
    }
    this.qmEditCount++;
    this.viewport.draw();
    return true;
  }

  /** lockAlpha enforcement for STROKES: the engines composite onto the base,
   *  so pixels that were transparent stay transparent — restore them from
   *  the before-tiles (in place). */
  private gateStrokeTiles(layerId: string, before: Map<string, Uint8ClampedArray>, after: Map<string, Uint8ClampedArray>): void {
    if (!this.lockAlphaOn(layerId)) return;
    for (const [key, aft] of after) {
      const bef = before.get(key);
      if (!bef) continue;
      for (let i = 0; i < aft.length; i += 4) {
        if (bef[i + 3] === 0 && aft[i + 3] !== 0) {
          aft[i] = bef[i];
          aft[i + 1] = bef[i + 1];
          aft[i + 2] = bef[i + 2];
          aft[i + 3] = bef[i + 3];
        }
      }
    }
  }

  private smoothX: number | null = null;
  private smoothY: number | null = null;
  /** 透视吸附的上一文档点（采集侧状态；与 smoothX 一样每笔重置） */
  private snapPrev: { x: number; y: number } | null = null;
  // ---- 混色笔 / 画布纹理 (T17)：这两条没有实时渲染器——抬笔经会话一次落定 ----
  /** a stroke that lands through the one-shot session entry at pen-up: the
   *  mixer's (no live renderer has mixing semantics), or one under the canvas
   *  grain (a preview without the texture would misreport it). On a mask the
   *  mixer is off and the stroke is the plain brush. */
  private mixerStroke: {
    layerId: string; store: RasterStore; isMask: boolean;
    /** the points in the raster's own space: layer-local for pixels, document space for a mask */
    pts: V2StrokePoint[];
    /** the mixer is on — and may run (never on a mask) */
    mixer: boolean;
    grain: boolean;
    erase: boolean;
    color: [number, number, number];
    /** the layer's scale at pen-down: the size is in doc px, the brush's in the layer's */
    scale: number;
    lockAlpha: boolean; selection: SelectionRle | null;
  } | null = null;
  /** the next session stroke record's monotonic id (see pushStrokeRecord) */
  private strokeSeqNext = 0;
  // ---- 按交点擦除 (T16)：路径面板按钮武装 → 画布下一击执行 ----
  /** 由 main.ts 置为活跃路径 id；pointerDown 消费一次，Esc 取消 */
  pathEraseArm: string | null = null;

  /** 对武装路径在 `at` 处执行按交点擦除：半径 = 画笔大小的一半。 */
  applyPathErase(at: { x: number; y: number }): void {
    const pathId = this.pathEraseArm;
    const path = this.doc.docPaths.find((q) => q.id === pathId);
    this.pathEraseArm = null;
    if (!path) return;
    const radius = Math.max(2, this.state.size / 2);
    this.doc.withUndo('按交点擦除路径', (m) => {
      const mp = m.paths?.find((q) => q.id === pathId);
      if (!mp) return;
      const next: typeof mp.subpaths = [];
      for (const sp of mp.subpaths) {
        const runs = splitSubpathAtRadius(sp.points, at, radius);
        if (runs === null) {
          next.push(sp);
          continue;
        }
        for (const run of runs) next.push({ op: 'combine', points: run });
      }
      if (next.length > 0) mp.subpaths = next;
      else if (m.paths) m.paths = m.paths.filter((q) => q.id !== pathId);
    });
    this.viewport.draw();
  }

  // ---- 快速蒙版 (T14)：文档空间的蒙版仓 + 会话撤销栈 + 叠加缓存 ----
  private qmStore: RasterStore | null = null;
  private qmStroke: { stroke: Stroke } | null = null;
  private qmUndoStack: Array<{ before: Map<string, Uint8ClampedArray>; after: Map<string, Uint8ClampedArray> }> = [];
  private qmVersion = -1;
  private qmCanvas: HTMLCanvasElement | null = null;
  /** the record form of the selection the last stroke started under (sel-record-cache.ts) */
  private selRecord = new SelectionRecordCache();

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

  /** Whether the pointer is still down on the stroke in flight: the primary
   *  button, or the eraser's bit when the pen's eraser end started it */
  private strokeHeld(e: PointerEvent): boolean {
    return (e.buttons & 1) === 1 || (this.strokeEraserEnd && penEraserEnd(e));
  }

  pointerDown(e: PointerEvent): boolean {
    // returns true when the paint system consumed the event
    const p = this.docPoint(e);
    const mode = e.shiftKey ? 1 : e.altKey ? 2 : 0;
    // 按交点擦除 (T16)：武装态的下一击落到路径上（不画任何像素）
    if (this.pathEraseArm) {
      this.applyPathErase(p);
      return true;
    }

    // the pen's eraser end erases under the brush or the eraser: the stroke is
    // the eraser's and the tool stays as it was, so the tip paints again next
    // touch. Its moves carry the eraser's bit, so the eraser tool needs this
    // too — without it the press erases and the moves read as released
    this.strokeEraserEnd = (this.tool === 'brush' || this.tool === 'eraser') && penEraserEnd(e);
    const t = this.strokeEraserEnd ? 'eraser' : this.tool;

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
      // the perspective snap reads the previous sample of THIS stroke (T13) —
      // the press is the first sample's. Seeded here for every route: left
      // empty, the first sample snapped to itself and the stroke ran along the
      // ray through that un-snapped sample, not through the press
      this.snapPrev = { x: p.x, y: p.y };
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
      // a pen's pressure and pose, or a mouse's full pressure (pen-input.ts)
      const pressure = penPressure(e);
      const pose = penPose(e);
    // 快速蒙版 (T14): brush/eraser paint INTO the mask store (red, doc
    // space) — the legacy Stroke engine, one branch of its own
    if (this.state.quickMask && (t === 'brush' || t === 'eraser') && this.qmStore) {
      const params = {
        opacity: this.state.opacity,
        eraser: t === 'eraser',
        color: [255, 0, 0] as [number, number, number],
        selection: null,
        selectionWidth: 0,
      };
      const stroke = new Stroke(this.qmStore, params, { diameter: Math.max(1, this.state.size), hardness: this.state.hardness });
      this.qmStroke = { stroke };
      const pressure = penPressure(e);
      stroke.lineTo(p.x, p.y, pressure);
      return true;
    }
    // 混色笔 / 画布纹理 (T17)：实时渲染器没有混色语义，不带纹理的预览又会
    // 报错这一笔的样子——两条都只累积点，抬笔经会话一次落定（无实时预览，文档化）
    const ex2 = this.state.v2Extras as { mixer?: { enabled?: boolean }; grainEnabled?: boolean } | undefined;
    // what the stroke is painted under (format v27): the layer's lock, and the
    // selection in its record form. Delta1 handles small planes; a plane whose
    // delta1 bytes pass the cap is stored as zlib (format v29) — up to the
    // larger of the cap and an eighth of the plane. Only a selection that also
    // fails that ceiling falls back to the TS density brush. Mask strokes
    // ride the engine too (format v28) as an opaque gray plane painted under the
    // lock — the mixer and the canvas grain included: on a mask the engine
    // paints the mixer as the plain brush, and the grain is the op's own field
    // on every target (format v30).
    const lockAlpha = isMask ? false : this.lockAlphaOn(layerId);
    // the plane is the same from one stroke to the next while the selection
    // stands: its record form is kept, not deflated again at every pen-down
    const selRecord = selMask ? this.selRecord.encode(selMask, selW, store.height) : null;
    const selection = selMask ? selRecord : null;
    const engineRoute = !selMask || selection !== null;
    // without the engine in hand the one-shot entry has nothing to land through: the regular route steps in and falls back to the density brush
    const mixerOn = v2EngineLoaded() && engineRoute && !isMask && t === 'brush' && ex2?.mixer?.enabled === true;
    const grainOn = v2EngineLoaded() && engineRoute && ex2?.grainEnabled === true;
    if (mixerOn || grainOn) {
      this.mixerStroke = { layerId, store, isMask, pts: [v2Sample(local.x, local.y, pressure, pose)], mixer: mixerOn, grain: grainOn, erase: t === 'eraser', color, scale: local.scale, lockAlpha, selection };
      return true;
    }
    // brush and eraser both run through the paint engine (brush.erase on
    // pixels; a black brush on a mask)
    if (engineRoute && (t === 'brush' || t === 'eraser')) {
        const v2 = V2StrokeEngine.tryCreate(store, {
          size: Math.max(0.5, this.state.size / Math.max(local.scale, 1e-6)),
          hardness: this.state.hardness,
          opacity: this.state.opacity,
          flow: this.state.flow,
          color: isMask && t === 'eraser' ? [0, 0, 0] : color,
          erase: isMask ? false : t === 'eraser',
          // the engine's pressure_size shortcut is never set from here: pressure
          // size has one source, the dialog's size control in the extras
          // (`sizeControl: 'penPressure'`), which the options bar's box writes too
          pressureSize: false,
          // the 设置 dialog's extras (spacing, scatter, dynamics jitters and
          // curves, texture, tips) — translateExtras reshapes them into the
          // engine's section-shaped brush JSON
          extras: this.state.v2Extras,
          // smoothing runs INSIDE the engine walk (deterministic, replay-
          // exact) — this.stroke's points stay the raw pointer feed
          smoothing: {
            enabled: this.state.smoothingMode !== 'off' && this.state.smoothing > 0,
            amount: this.state.smoothing,
            pulledString: this.state.smoothingMode === 'pulled',
            // One-Euro: the adaptive cutoff (beta rides the engine default)
            oneEuro: this.state.smoothingMode === 'oneEuro',
          },
          // paint symmetry: the axis center mapped into the points' frame
          // (document space for a mask, layer-local for pixels)
          ...(this.state.symmetryMode !== 'off'
            ? (() => {
                const m = this.doc.manifest;
                const c = m ? (isMask ? { x: m.canvas.width / 2, y: m.canvas.height / 2 } : this.doc.docToLocal(layerId, m.canvas.width / 2, m.canvas.height / 2)) : null;
                return c ? { symmetry: { mode: this.state.symmetryMode, center: [c.x, c.y] as [number, number] } } : {};
              })()
            : {}),
          context: { lockAlpha, selection, plane: selMask },
          ...(isMask ? { target: 'mask' as const } : {}),
        });
        if (v2) {
          v2.onTiles = (tiles) => this.v2TilesLanded(tiles);
          this.stroke = { stroke: null as unknown as Stroke, v2, layerId, store, display: new Map(), local: !isMask, scale: local.scale, points: [], tip, params };
          this.strokeIsMask = isMask;
          this.smoothX = null;
          this.smoothY = null;
          this.stroke.points.push({ x: local.x, y: local.y, p: pressure });
          v2.lineTo(local.x, local.y, pressure, pose);
          return true;
        }
        // engine not loaded yet (or failed) — the legacy TS brush paints
        // this stroke; the next one goes through the engine once boot resolves
      }
      const stroke = new Stroke(store, params, tip);
      this.stroke = { stroke, layerId, store, display: new Map(), local: !isMask, scale: local.scale, points: [], tip, params };
      this.strokeIsMask = isMask;
      this.smoothX = null;
      this.smoothY = null;
      this.stroke.points.push({ x: local.x, y: local.y, p: pressure });
      this.applyStale(stroke.lineTo(local.x, local.y, pressure));
      return true;
    }

    if (isConvTool(t)) {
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
        points: [],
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

    if (t === 'bucket') {
      this.bucketFill(p, e.altKey);
      return true;
    }

    if (t === 'lasso-fill') {
      this.lassoPoints = [p];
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
    if (this.qmStroke) {
      if (this.strokeHeld(e) && (t === 'brush' || t === 'eraser')) {
        const pressure = penPressure(e);
        this.qmStroke.stroke.lineTo(p.x, p.y, pressure);
      }
      return;
    }

    // 混色笔 / 画布纹理：只累积点（无实时预览）——像素在图层局部空间，蒙版在文档空间。
    // Fed as the live route is fed, so the route does not change a stroke's
    // shape: every hardware sample between frames (P.1.1) and the capture-side
    // perspective snap (T13) alike
    if (this.mixerStroke) {
      if (this.strokeHeld(e) && (t === 'brush' || t === 'eraser')) {
        const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        const samples: PointerEvent[] = coalesced.length ? coalesced : [e];
        for (const s of samples) {
          const sp = this.docPoint(s);
          let sx = sp.x;
          let sy = sp.y;
          if (this.state.perspectiveSnap) {
            const snapped = snapToAssistant(sp, this.snapPrev ?? sp, this.doc.manifest?.perspective);
            sx = snapped.x;
            sy = snapped.y;
          }
          this.snapPrev = { x: sx, y: sy };
          const m = this.mixerStroke.isMask ? { x: sx, y: sy } : this.doc.docToLocal(this.mixerStroke.layerId, sx, sy);
          if (m) this.mixerStroke.pts.push(v2Sample(m.x, m.y, penPressure(s), penPose(s)));
        }
      }
      return;
    }

    if (t === 'brush' || t === 'eraser') {
      if (this.stroke && this.strokeHeld(e)) {
        // P1.1: consume every hardware sample between frames — Chromium
        // batches pointermove samples into coalesced events; the live
        // stroke takes them all so fast strokes keep their pressure profile
        // (the T11 drop-point gate reads this path)
        const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        const samples: PointerEvent[] = coalesced.length ? coalesced : [e];
        for (const ev of samples) {
          const sp = this.docPoint(ev);
          // 透视吸附 (T13): project the pointer onto the nearest vanishing-
          // point ray through the previous point — CAPTURE-side, so the
          // recorded points are the snapped ones and replays stay exact
          let sx = sp.x;
          let sy = sp.y;
          if (this.state.perspectiveSnap) {
            const snapped = snapToAssistant(sp, this.snapPrev ?? sp, this.doc.manifest?.perspective);
            sx = snapped.x;
            sy = snapped.y;
          }
          this.snapPrev = { x: sx, y: sy };
          // path smoothing: low-pass the pointer position (PS "smoothing").
          // The v2 engine smooths inside its own walk from brush.smoothing —
          // it gets the RAW pointer feed so the recorded points replay exactly.
          const k = this.stroke.v2 ? 0 : this.state.smoothing;
          let lx = this.smoothX === null ? sx : this.smoothX + (sx - this.smoothX) * (1 - k);
          let ly = this.smoothY === null ? sy : this.smoothY + (sy - this.smoothY) * (1 - k);
          this.smoothX = lx;
          this.smoothY = ly;
          if (this.stroke.local) {
            const mapped = this.doc.docToLocal(this.stroke.layerId, lx, ly);
            if (!mapped) continue;
            lx = mapped.x;
            ly = mapped.y;
          }
          const pressure = penPressure(ev);
          this.stroke.points.push({ x: lx, y: ly, p: pressure });
          if (this.stroke.v2) {
            this.stroke.v2.lineTo(lx, ly, pressure, penPose(ev));
            continue;
          }
          this.applyStale(this.stroke.stroke.lineTo(lx, ly, pressure));
        }
      }
      return;
    }
    if ((t === 'lasso' || t === 'lasso-fill') && (e.buttons & 1) === 1 && this.lassoPoints.length) {
      this.lassoPoints.push(p);
      return;
    }
    if (isConvTool(t) && this.conv && (e.buttons & 1) === 1) {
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
        this.convolutionStamp(x, y, false);
      }
      // one recompose over every tile the trail touched, not one a stamp
      this.convolutionFlush();
      return;
    }
    if (t === 'rotate-view' && this.rotateDrag && (e.buttons & 1) === 1) {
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
    if (t === 'hand' && (e.buttons & 1) === 1) {
      // the hand tool pans exactly like space-drag does
      if (this.handLast) this.viewport.panBy(e.offsetX - this.handLast.x, e.offsetY - this.handLast.y);
      this.handLast = { x: e.offsetX, y: e.offsetY };
      this.viewport.draw();
      return;
    }
    if ((t === 'marquee' || t === 'ellipse-marquee') && this.marqueeMode === 0 && (e.buttons & 1) === 1) {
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
      this.finishStroke(t === 'eraser' || this.strokeEraserEnd ? '橡皮' : '笔刷');
      return;
    }

    if (isConvTool(t) && this.conv) {
      const conv = this.conv;
      this.conv = null;
      this.doc.endStrokeVisual(conv.layerId, 'pixels');
      if (conv.touched.size) {
        const after = new Map<string, Uint8ClampedArray>();
        const store = this.doc.getRaster(conv.layerId)!;
        for (const key of conv.touched) after.set(key, store.tiles.get(key)!);
        const convLabel: Record<string, string> = { blur: '模糊画笔', warp: '液化', smudge: '涂抹', dodge: '减淡', burn: '加深', sponge: '海绵' };
        // the v16 human→data trail: the drag's stamp points persist as a conv
        // record on its history entry (the export writes them as convStrokes
        // ops — the agent replays the softening pass bit-identically)
        const record: ConvStrokeRecord | null = conv.points.length > 0
          ? { kind: 'conv', tool: conv.kind, points: conv.points.map((q) => ({ ...q })), size: Math.round(conv.radius * 2 * 100) / 100, strength: conv.strength, replay: 'exact' }
          : null;
        this.doc.pushPaintHistory(conv.layerId, convLabel[conv.kind] ?? conv.kind, conv.before, after, [...conv.touched], false, record ? [this.registerStrokeRecord(conv.layerId, record)] : undefined);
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
    if (this.mixerStroke) {
      const rec = this.mixerStroke;
      this.mixerStroke = null;
      this.strokeEraserEnd = false;
      if (rec.pts.length === 0) return;
      // a mask is an opaque gray plane: the session seeds from it normalized,
      // and its bytes come back as luma
      const session = v2SessionFor(rec.store, rec.isMask);
      if (!session) return;
      try {
        // under the grain and no mixer the stroke IS the plain brush under a
        // texture: the regular route's settings — smoothing, symmetry, the
        // layer's scale, the brush's opacity. The mixer keeps to its own path.
        const m = this.doc.manifest;
        const axis = !rec.mixer && m && this.state.symmetryMode !== 'off'
          ? (rec.isMask ? { x: m.canvas.width / 2, y: m.canvas.height / 2 } : this.doc.docToLocal(rec.layerId, m.canvas.width / 2, m.canvas.height / 2))
          : null;
        const symmetry = axis && this.state.symmetryMode !== 'off' ? { mode: this.state.symmetryMode, center: [axis.x, axis.y] as [number, number] } : null;
        const spec: V2BrushSpec = {
          // the size is in doc px; a mask's raster is the canvas, so it has no scale to undo
          size: Math.max(0.5, rec.isMask ? this.state.size : this.state.size / Math.max(rec.scale, 1e-6)),
          hardness: this.state.hardness,
          // the mixer carries its paint in its flow; under the grain alone the
          // stroke is the brush, at its opacity
          opacity: rec.mixer ? 1 : this.state.opacity,
          flow: this.state.flow,
          color: rec.isMask && rec.erase ? [0, 0, 0] : rec.color,
          erase: !rec.isMask && rec.erase,
          pressureSize: false,
          extras: this.state.v2Extras,
          ...(rec.mixer ? {} : {
            smoothing: {
              enabled: this.state.smoothingMode !== 'off' && this.state.smoothing > 0,
              amount: this.state.smoothing,
              pulledString: this.state.smoothingMode === 'pulled',
              oneEuro: this.state.smoothingMode === 'oneEuro',
            },
          }),
          ...(symmetry ? { symmetry } : {}),
          ...(rec.isMask ? { target: 'mask' as const } : {}),
        };
        const brush = buildV2Brush(spec);
        // the canvas grain rides beside the brush — the op's own field, which
        // the record then carries at its top level (format v30)
        const grain = rec.grain ? v2Grain(this.state.v2Extras) : null;
        // what the stroke was painted under rides the op: the one-shot entry
        // reads all of it. A mask stroke runs under lockAlpha so the opaque
        // gray plane stays opaque — but its record says so with `target`
        // alone, as the regular route's does (the lock is part of being a mask
        // stroke, never a condition beside it).
        const record: V2StrokeRecord = {
          brush, points: rec.pts.map((q) => ({ ...q })), seed: brush.seed as number,
          ...(symmetry ? { symmetry: { ...symmetry } } : {}),
          ...(!rec.isMask && rec.lockAlpha ? { lockAlpha: true as const } : {}),
          ...(rec.selection ? { selection: rec.selection } : {}),
          ...(grain ? { grain } : {}),
          ...(rec.isMask ? { target: 'mask' as const } : {}),
        };
        const dmg = session.stroke(rec.isMask ? { ...record, lockAlpha: true } : record);
        const src = rec.isMask ? (() => { const b = session.bytes.slice(); maskPlane(b); return b; })() : session.bytes;
        // land the touched tiles with before/after for one undo entry
        const before = new Map<string, Uint8ClampedArray>();
        const after = new Map<string, Uint8ClampedArray>();
        const keys: string[] = [];
        const x0i = Math.max(0, Math.floor(dmg.x0 / TILE));
        const y0i = Math.max(0, Math.floor(dmg.y0 / TILE));
        const x1i = Math.floor(Math.min(rec.store.width - 1, Math.max(dmg.x1 - 1, dmg.x0)) / TILE);
        const y1i = Math.floor(Math.min(rec.store.height - 1, Math.max(dmg.y1 - 1, dmg.y0)) / TILE);
        const targetLayer = rec.isMask ? this.doc.paintedMaskLayers?.get(rec.layerId) : this.doc.paintedLayer(rec.layerId);
        const blank = new Uint8ClampedArray(TILE * TILE * 4);
        for (let ty = y0i; ty <= y1i; ty++) {
          for (let tx = x0i; tx <= x1i; tx++) {
            const key = tileKey(tx, ty);
            const cols = Math.min(TILE, rec.store.width - tx * TILE);
            const rows = Math.min(TILE, rec.store.height - ty * TILE);
            const tile = new Uint8ClampedArray(TILE * TILE * 4);
            for (let y = 0; y < rows; y++) {
              const from = ((ty * TILE + y) * rec.store.width + tx * TILE) * 4;
              for (let x = 0; x < cols; x++) {
                tile[(y * TILE + x) * 4] = src[from + x * 4];
                tile[(y * TILE + x) * 4 + 1] = src[from + x * 4 + 1];
                tile[(y * TILE + x) * 4 + 2] = src[from + x * 4 + 2];
                tile[(y * TILE + x) * 4 + 3] = src[from + x * 4 + 3];
              }
            }
            const base = rec.store.tiles.get(key);
            before.set(key, base?.slice() ?? blank.slice());
            rec.store.tiles.set(key, tile);
            targetLayer?.dirtyTiles.add(key);
            after.set(key, tile);
            keys.push(key);
          }
        }
        if (keys.length > 0) {
          // the mixer is named only when it ran: on a mask its stroke never takes this route (it is the plain brush's)
          const label = rec.mixer ? '混色笔' : rec.grain ? '画布纹理' : rec.erase ? '橡皮' : '笔刷';
          this.doc.live.invalidateLayer(rec.layerId);
          // the record is this stroke's data form: the path painted through
          // the op channel itself, so what it wrote replays bit-exact — it
          // was the one brush path that never recorded (the owner's card
          // came back with whole strokes missing from the export)
          const strokeSeq = this.registerStrokeRecord(rec.layerId, record);
          this.doc.pushPaintHistory(rec.layerId, label, before, after, keys, rec.isMask, [strokeSeq]);
          this.doc.recompose();
          if (!rec.isMask) this.pushRecent();
        }
      } finally {
        session.free();
      }
      return;
    }

    if (this.qmStroke) {
      // the legacy Stroke engine reports its own before/after tiles —
      // one session-undo entry per mask stroke (doc undo doesn't cover
      // quick-mask edits)
      const c = this.qmStroke.stroke.commit();
      this.qmStroke = null;
      if (c.keys.length > 0) {
        this.qmUndoStack.push({ before: c.before, after: c.after });
        if (this.qmUndoStack.length > 50) this.qmUndoStack.shift();
        this.qmEditCount++;
        this.viewport.draw();
      }
      return;
    }

    if (t === 'lasso-fill' && this.lassoPoints.length >= 3) {
      this.lassoFillFill(this.lassoPoints, e.altKey);
      this.lassoPoints = [];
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
    if (!this.stroke) return;
    const sub = this.stroke.stroke.lastSegmentBounds ?? undefined;
    for (const key of keys) {
      const [tx, ty] = key.split(',').map(Number);
      const tile = this.stroke.stroke.renderTile(tx, ty, sub);
      this.stroke.display.set(key, tile);
    }
    this.doc.strokeTilesUpdated(this.stroke.layerId, keys, this.stroke.display, this.strokeIsMask ? 'mask' : 'pixels');
  }

  /** v2 wasm strokes land through the same strokeTilesUpdated path. */
  private v2TilesLanded(tiles: Array<{ key: string; tile: Uint8ClampedArray }>): void {
    if (!this.stroke?.v2) return;
    for (const { key, tile } of tiles) this.stroke.display.set(key, tile);
    this.doc.strokeTilesUpdated(this.stroke.layerId, tiles.map((t2) => t2.key), this.stroke.display, this.strokeIsMask ? 'mask' : 'pixels');
  }

  /** A committed stroke's replay record (v13 strokes-as-data) + the crash
   *  journal — the ONE entry point of every recording path. Returns the
   *  record's id: the history entry that committed the stroke carries it
   *  (`strokeSeq`) so undo/redo flips the record through `onStrokeFlip`. */
  registerStrokeRecord(layerId: string, rec: HandStroke): number {
    // a monotonic id, not the array index — the store's cap drops old
    // records from the front, and a history entry must keep finding its own
    const seq = this.strokeSeqNext++;
    this.state.strokeRecords.push({ layerId, dir: this.doc.dir ?? '', seq, ...structuredClone(rec) });
    if (this.state.strokeRecords.length > 5000) this.state.strokeRecords.splice(0, this.state.strokeRecords.length - 5000);
    // 崩溃 journal (T21)：未保存的记录落 localStorage，崩溃后可恢复（无
    // localStorage 的宿主——无头测试——只是不记；保存成功时清空）。进日志的
    // 是能离开页面重放的那两类：绘画引擎的记录与密度笔刷的
    const storage = (globalThis as { localStorage?: import('./journal.js').JournalStorage }).localStorage;
    if (storage) {
      const journaled = journalStrokeOf(layerId, seq, rec);
      if (journaled) journalAppend(storage, this.doc.dir ?? '', journaled);
    }
    return seq;
  }

  /** The record of a fallback density-brush stroke: the points as they were
   *  fed (what the CPU replay runs from), the tip, the colour, and what makes
   *  it exact again. */
  private densityRecord(active: ActiveStroke, isMask: boolean): DensityStroke {
    return {
      kind: 'density', tool: active.params.eraser ? 'eraser' : 'brush',
      points: active.points.map((q) => ({ x: q.x, y: q.y, pressure: q.p })),
      size: active.tip.diameter, hardness: active.tip.hardness, opacity: active.params.opacity,
      color: [active.params.color[0], active.params.color[1], active.params.color[2]],
      target: isMask ? 'mask' : 'pixels', space: active.local ? 'layer' : 'doc',
      selection: active.params.selection !== null, lockAlpha: this.lockAlphaOn(active.layerId),
      rendered: 'cpu', replay: 'exact',
    };
  }

  private finishStroke(label: string): void {
    if (!this.stroke) return;
    const active = this.stroke;
    const wasMask = this.strokeIsMask;
    this.stroke = null;
    this.strokeEraserEnd = false;
    const densityEntry = (tiles: { before: Map<string, Uint8ClampedArray>; after: Map<string, Uint8ClampedArray>; keys: string[] }, mask: boolean): void => {
      this.doc.pushPaintHistory(active.layerId, label, tiles.before, tiles.after, tiles.keys, mask, [this.registerStrokeRecord(active.layerId, this.densityRecord(active, mask))]);
    };
    if (active.v2) {
      const v2 = active.v2;
      v2.onTiles = null;
      const keys = v2.finish();
      const target = wasMask ? 'mask' : 'pixels';
      if (keys.length === 0) {
        v2.free();
        this.doc.endStrokeVisual(active.layerId, target, keys);
        return;
      }
      // keep the replay record (item 37 human→data) even before the export
      // UI reads it — the record IS the stroke's data form
      const rec = v2.exportRecord();
      const strokeSeq = rec ? this.registerStrokeRecord(active.layerId, rec) : undefined;
      const before = new Map<string, Uint8ClampedArray>();
      const after = new Map<string, Uint8ClampedArray>();
      const targetLayer = wasMask ? this.doc.paintedMaskLayers?.get(active.layerId) : this.doc.paintedLayer(active.layerId);
      for (const key of keys) {
        before.set(key, v2.baselinePixels(key));
        const tile = v2.tilePixels(key);
        after.set(key, tile);
        // bake the session tiles into the store — legacy Stroke.commit()
        // semantics. WITHOUT this the stroke lives only in strokeDisplay:
        // the next stroke seeds from the unchanged store and erases it
        // tile-by-tile (the 后笔擦前笔 bug)
        active.store.tiles.set(key, tile.slice());
        targetLayer?.dirtyTiles.add(key);
      }
      v2.free();
      this.doc.endStrokeVisual(active.layerId, target, keys);
      if (!wasMask) this.pushRecent();
      this.doc.pushPaintHistory(active.layerId, label, before, after, keys, wasMask, strokeSeq === undefined ? undefined : [strokeSeq]);
      return;
    }
    const { before, after, keys } = active.stroke.commit();
    this.doc.endStrokeVisual(active.layerId, wasMask ? 'mask' : 'pixels');
    if (keys.length === 0) return;
    this.gateStrokeTiles(active.layerId, before, after);
    if (!wasMask) this.pushRecent();
    densityEntry({ before, after, keys }, wasMask);
  }

  /** Last eyedropper sample — the overlay draws a color ring here (PS habit). */
  sampleRing: { x: number; y: number; color: [number, number, number] } | null = null;

  /** 描边路径: stroke doc-space closed polylines onto a layer with the
   *  density engine — the pointer brush's own begin/feed/commit path, every
   *  polyline its own Stroke, all landing as ONE undo entry. */
  strokeDocPath(
    layerId: string,
    polys: Array<Array<{ x: number; y: number }>>,
    opts: { eraser: boolean; size: number; hardness: number; opacity: number; color: [number, number, number] },
  ): boolean {
    const layer = this.doc.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image' || layer.isGroup) return false;
    if (layer.locked) return false;
    const store = this.doc.getRaster(layerId);
    if (!store) return false;
    let selMask: Uint8Array | null = null;
    let selW = 0;
    if (this.selection.active) {
      selMask = this.localSelectionFor(layerId, store);
      selW = store.width;
    }
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const keys = new Set<string>();
    let any = false;
    for (const poly of polys) {
      if (poly.length < 2) continue;
      const local: Array<{ x: number; y: number }> = [];
      let scale = 1;
      for (const q of poly) {
        const mm = this.doc.docToLocal(layerId, q.x, q.y);
        if (!mm) return false;
        scale = mm.scale;
        local.push({ x: mm.x, y: mm.y });
      }
      const diameter = Math.max(1, opts.size / Math.max(scale, 1e-6));
      const s = new Stroke(store, {
        opacity: opts.opacity, eraser: opts.eraser, color: opts.color,
        selection: selMask, ...(selMask ? { selectionWidth: selW } : {}),
      }, { diameter, hardness: opts.hardness });
      s.lineTo(local[0].x, local[0].y, 1);
      for (let i = 1; i < local.length; i++) s.lineTo(local[i].x, local[i].y, 1);
      s.lineTo(local[0].x, local[0].y, 1); // closed path: close the stroke
      const c = s.commit();
      if (c.keys.length === 0) continue;
      any = true;
      for (const k of c.keys) {
        if (!keys.has(k)) {
          keys.add(k);
          const b = c.before.get(k);
          if (b) before.set(k, b);
        }
        const a = c.after.get(k);
        if (a) after.set(k, a);
      }
    }
    if (!any) return false;
    this.doc.pushPaintHistory(layerId, opts.eraser ? '描边路径（橡皮）' : '描边路径', before, after, [...keys]);
    // mark the committed tiles dirty + invalidate + recompose in one — the
    // interactive brush gets this from its live phase; a headless stroke
    // must ask for it explicitly (the manifest didn't change)
    this.doc.strokeTilesUpdated(layerId, [...keys], new Map(), 'pixels');
    this.doc.endStrokeVisual(layerId, 'pixels');
    return true;
  }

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
   *  strokes clip against a mask that lives in the same coordinate frame. A
   *  layer that maps nowhere (anisotropic) clips everything: an empty mask. */
  localSelectionFor(layerId: string, store: RasterStore): Uint8Array | null {
    if (!this.selection.active) return null;
    const mapping = this.doc.localMapping(layerId);
    if (!mapping) return new Uint8Array(store.width * store.height);
    return mapSelectionLocal(this.selection.mask!, this.selection.width, this.selection.height, mapping, store.width, store.height);
  }

  /** Puts a convolution stroke's touched tiles on screen. */
  private convolutionFlush(): void {
    const conv = this.conv;
    if (!conv || !conv.touched.size) return;
    const store = this.doc.getRaster(conv.layerId);
    const p = this.doc.paintedLayer(conv.layerId);
    if (!store || !p) return;
    const display = new Map<string, Uint8ClampedArray>();
    for (const key of conv.touched) {
      display.set(key, store.tiles.get(key)!);
      p.dirtyTiles.add(key);
    }
    this.doc.live.invalidateLayer(conv.layerId);
    this.doc.strokeTilesUpdated(conv.layerId, [...conv.touched], display, 'pixels');
  }

  /** One blur/smudge stamp at layer-local (lx,ly): reads the tip region from
   *  the tiles, convolves (3× separable box ≈ gaussian for blur; iterated
   *  color drag for smudge), then writes back weighted by a radial falloff ×
   *  strength × selection. Tiles mutate in place; history is captured by the
   *  pointerUp handler. `show` false leaves the screen to the caller — a
   *  pointer event lays down a whole trail of stamps and shows them once. */
  private convolutionStamp(lx: number, ly: number, show = true): void {
    const conv = this.conv;
    if (!conv) return;
    const store = this.doc.getRaster(conv.layerId);
    const p = this.doc.paintedLayer(conv.layerId);
    if (!store || !p) return;
    // kernels live in shared src/paint/conv.ts so the ops strokePath runs
    // the EXACT interactive math; this wrapper adds live display + undo
    conv.points.push({ x: lx, y: ly });
    convStamp(store, conv, lx, ly);
    if (show) this.convolutionFlush();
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
    const lockAlpha = this.lockAlphaOn(layerId);
    const res = this.forEachDocPixel(layerId, { x0: 0, y0: 0, x1: W, y1: H }, (out, i, _lx, _ly, dx, dy) => {
      if (sel && sel[(dy | 0) * selW + (dx | 0)] < 8) return false;
      if (lockAlpha && out[i + 3] === 0) return false;
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
      return true;
    });
    if (res) {
      this.commitRasterOp(layerId, res, label);
      this.pushRecent();
    }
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
    const lockAlpha = this.lockAlphaOn(layerId);
    const radial = this.state.gradientType === 'radial';
    const rev = this.state.gradientReverse;
    const res = this.forEachDocPixel(layerId, { x0: 0, y0: 0, x1: W, y1: H }, (out, i, _lx, _ly, dxc, dyc) => {
      if (sel && sel[(dyc | 0) * selW + (dxc | 0)] < 8) return false;
      if (lockAlpha && out[i + 3] === 0) return false;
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
      if (this.state.gradientStops?.length) {
        // multi-stop ramp with per-stop alpha: the painted region's alpha
        // follows the ramp (a transparent stop erases toward nothing)
        const [rr, gg, bb, aa] = evalRamp(this.state.gradientStops, tt);
        out[i] = rr;
        out[i + 1] = gg;
        out[i + 2] = bb;
        out[i + 3] = aa;
      } else {
        out[i] = Math.round(r0 + (r1 - r0) * tt);
        out[i + 1] = Math.round(g0 + (g1 - g0) * tt);
        out[i + 2] = Math.round(b0 + (b1 - b0) * tt);
        if (out[i + 3] === 0) out[i + 3] = 255;
      }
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
    // 直线角度吸附 (T16): Shift on the line tool snaps the drag direction
    // to 15° steps (the distance is preserved)
    if (kind === 'line' && constrain) end = snapAngle(start, end, 15);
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

    const align = this.state.shapeAlign ? { alignEdges: true } : {};
    const shape: LayerShape = kind === 'line'
      ? { kind, x0: start.x - bx0, y0: start.y - by0, x1: end.x - bx0, y1: end.y - by0, color: this.state.fg, lineWidth: this.state.lineW, lineStyle: this.state.lineStyle, lineCap: this.state.lineCap, ...align }
      : { kind, x0: 0, y0: 0, x1: w, y1: h, color: this.state.fg, ...(kind === 'roundrect' ? { radius: 12 } : {}), ...align };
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
    const op = this.state.penOp;
    // PS booleans: with a path layer active, the new subpath merges into it
    if (op !== 'new') {
      const active = this.doc.layers.find((x) => x.id === this.doc.activeLayerId);
      if (active?.shape?.kind === 'path' && (active.shape.points?.length || active.shape.subpaths?.length) && active.transform) {
        this.penMergeSubpath(active, pts, op);
        return;
      }
      // no path layer to merge into — status hint, then a plain new shape
      this.doc.onStatusHint?.('没有活动的路径图层，已新建形状');
    }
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
      ...(this.state.shapeAlign ? { alignEdges: true } : {}),
    };
    // Align Edges: the layer's box is what the path paints, on whole pixels —
    // the floor/ceil box above less its margins; the anchors move with it
    let ox = bx0, oy = by0, ow = w, oh = h;
    const painted = shape.alignEdges ? paintedBox(shape) : null;
    const fit = painted ? fittedBox(painted) : null;
    if (fit) {
      ox += fit.x; oy += fit.y; ow = fit.width; oh = fit.height;
      const shift = (p: { x: number; y: number }): { x: number; y: number } => ({ x: p.x - fit.x, y: p.y - fit.y });
      shape.points = shape.points!.map((p) => ({ ...p, ...shift(p), ...(p.h1 ? { h1: shift(p.h1) } : {}), ...(p.h2 ? { h2: shift(p.h2) } : {}) }));
      shape.x1 = ow; shape.y1 = oh;
    }
    void this.pushShapeLayer(shape, ox, oy, ow, oh, '钢笔形状');
  }

  /** boolean commit: append the new pen path to the active layer's shape as a
   *  subpath with `op`, growing the ink box to the union (existing geometry
   *  rebased; PS keeps the layer's fill colour) */
  private penMergeSubpath(layer: Layer, pts: PathAnchor[], op: Exclude<PaintState['penOp'], 'new'>): void {
    const shape = layer.shape!;
    const t = layer.transform!;
    const tw = t.width ?? shape.x1;
    const th = t.height ?? shape.y1;
    const sx = tw / (shape.x1 || tw);
    const sy = th / (shape.y1 || th);
    // existing subpaths → DOC space
    const oldSubs = shapeSubpaths(shape).map((s) => ({
      op: s.op,
      points: s.points.map((a) => ({
        x: (t.x ?? 0) + a.x * sx, y: (t.y ?? 0) + a.y * sy,
        ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
        ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
      })),
    }));
    const all = [...oldSubs, { op, points: pts }];
    const every = all.flatMap((s) => s.points);
    const nx = Math.floor(Math.min(...every.map((q) => q.x)));
    const ny = Math.floor(Math.min(...every.map((q) => q.y)));
    const nw = Math.max(1, Math.ceil(Math.max(...every.map((q) => q.x))) - nx);
    const nh = Math.max(1, Math.ceil(Math.max(...every.map((q) => q.y))) - ny);
    const rebase = (a: PathAnchor): PathAnchor => ({
      x: a.x - nx, y: a.y - ny,
      ...(a.h1 ? { h1: { x: a.h1.x - nx, y: a.h1.y - ny } } : {}),
      ...(a.h2 ? { h2: { x: a.h2.x - nx, y: a.h2.y - ny } } : {}),
    });
    const next: LayerShape = {
      ...shape,
      kind: 'path', x0: 0, y0: 0, x1: nw, y1: nh,
      points: undefined,
      subpaths: all.map((s) => ({ op: s.op, points: s.points.map(rebase) })),
    };
    void this.doc.reRasterShapeLayer(layer.id, {
      w: nw, h: nh, replace: next, origin: { x: nx, y: ny },
      label: op === 'combine' ? '合并形状' : op === 'subtract' ? '减去形状' : op === 'intersect' ? '相交形状' : '排除重叠',
    });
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
    return l?.shape?.kind === 'path' && (l.shape.points?.length || l.shape.subpaths?.length) && l.transform ? l : null;
  }

  /** active path's anchors in DOC space (handles too), plus each anchor's
   *  subpath index — booleans live in the same flat view */
  docAnchors(): { layer: Layer; anchors: PathAnchor[]; subs: number[] } | null {
    const l = this.pathLayer();
    const shape = l?.shape;
    const t = l?.transform;
    if (!l || shape?.kind !== 'path' || !t) return null;
    const tw = t.width ?? shape.x1;
    const th = t.height ?? shape.y1;
    const sx = tw / (shape.x1 || tw);
    const sy = th / (shape.y1 || th);
    const { points, subs } = flatShapeAnchors(shape);
    return {
      layer: l,
      anchors: points.map((a) => ({
        x: (t.x ?? 0) + a.x * sx, y: (t.y ?? 0) + a.y * sy,
        ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
        ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
      })),
      subs,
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
    // 2) anchors: drag to move, Alt+click to delete (deleting a subpath's
    //    last removable anchor drops that whole subpath when others remain)
    for (let i = 0; i < anchors.length; i++) {
      if (Math.hypot(p.x - anchors[i].x, p.y - anchors[i].y) <= 8) {
        if (alt) {
          const subs = got.subs;
          const lone = new Set(subs).size <= 1;
          const inSub = subs.filter((s) => s === subs[i]).length;
          if (lone && anchors.length > 3) {
            void this.bakeAnchors(layer.id, anchors.filter((_, k) => k !== i), '删除锚点', before);
            return true;
          }
          if (!lone && (inSub > 3 || subs.length - inSub >= 3)) {
            const dropSub = inSub <= 3;
            const nextA: PathAnchor[] = [];
            const nextS: number[] = [];
            anchors.forEach((a, k) => {
              const same = subs[k] === subs[i];
              if (k === i || (dropSub && same)) return;
              nextA.push(a);
              nextS.push(subs[k]);
            });
            void this.bakeAnchors(layer.id, nextA, dropSub ? '删除子路径' : '删除锚点', before, nextS);
            return true;
          }
        }
        this.anchorEdit = { layerId: layer.id, kind: 'anchor', idx: i, snapshot: before };
        return true;
      }
    }
    // 3) segment hit: insert an anchor there (de Casteljau split on curves) —
    //    hit-tested per subpath, so boundaries are never phantom segments
    const hit = hitSubpathSegment(anchors, got.subs, p);
    if (hit) {
      const { seg, base } = hit;
      const sIdx = got.subs[base];
      const subAnchors = anchors.filter((_, k) => got.subs[k] === sIdx);
      const split = splitSegmentAt(subAnchors, seg, 0.5);
      const nextSub = split ? split.anchors : (() => {
        const a = subAnchors[seg];
        const b = subAnchors[(seg + 1) % subAnchors.length];
        const vx = b.x - a.x, vy = b.y - a.y;
        const l2 = vx * vx + vy * vy || 1;
        const tt = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
        const out = [...subAnchors];
        out.splice(seg + 1, 0, { x: a.x + vx * tt, y: a.y + vy * tt });
        return out;
      })();
      const order: number[] = [];
      got.subs.forEach((s) => { if (!order.includes(s)) order.push(s); });
      const nextA: PathAnchor[] = [];
      const nextS: number[] = [];
      for (const s of order) {
        if (s === sIdx) {
          nextSub.forEach((a) => { nextA.push(a); nextS.push(s); });
        } else {
          anchors.forEach((a, k) => {
            if (got.subs[k] === s) { nextA.push(a); nextS.push(s); }
          });
        }
      }
      void this.bakeAnchors(layer.id, nextA, '插入锚点', before, nextS);
      return true;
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
    // the mutate target is the normalized flat LOCAL anchor list — with
    // subpaths that is the concatenation, index-aligned with `anchors`
    const pts = flatShapeAnchors(layer.shape!).points;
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
   *  ink box — moved anchors may have left the old one). `subs` (per-anchor
   *  subpath index) switches the write into the multi-subpath form; groups
   *  dropped below 3 anchors disappear, and a single group stays in the
   *  compact `points` shorthand. */
  async bakeAnchors(layerId: string, docAnchors: PathAnchor[], label: string, before?: string, subs?: number[]): Promise<void> {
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
    const rebase = (a: PathAnchor): PathAnchor => ({
      x: a.x - bx0, y: a.y - by0,
      ...(a.h1 ? { h1: { x: a.h1.x - bx0, y: a.h1.y - by0 } } : {}),
      ...(a.h2 ? { h2: { x: a.h2.x - bx0, y: a.h2.y - by0 } } : {}),
    });
    // group by subpath (when given); keep ops from the layer's existing subs
    const prevOps = new Map<number, 'combine' | 'subtract' | 'intersect' | 'exclude'>();
    if (subs) {
      shapeSubpaths(l.shape).forEach((s, i) => prevOps.set(i, s.op));
    }
    const groups = new Map<number, PathAnchor[]>();
    if (subs && subs.length === docAnchors.length) {
      docAnchors.forEach((a, i) => {
        const g = groups.get(subs[i]) ?? [];
        g.push(a);
        groups.set(subs[i], g);
      });
    } else {
      groups.set(0, docAnchors);
    }
    const kept: Array<{ op: 'combine' | 'subtract' | 'intersect' | 'exclude'; points: PathAnchor[] }> = [];
    for (const [k, g] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
      if (g.length < 3) continue;
      kept.push({ op: prevOps.get(k) ?? 'combine', points: g.map(rebase) });
    }
    if (!kept.length) return;
    // write the rebased anchors + box straight into the layer, then run the
    // shared immutable re-raster at 1:1 scale (it snapshots AFTER the mutate
    // — the whole edit is one undo step)
    l.shape = kept.length === 1 && kept[0].op === 'combine'
      ? {
        ...l.shape,
        x1: w, y1: h,
        points: kept[0].points,
        subpaths: undefined,
      }
      : {
        ...l.shape,
        x1: w, y1: h,
        points: undefined,
        subpaths: kept,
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
    if (!l?.shape || l.shape.kind !== 'path' || !(l.shape.points?.length || l.shape.subpaths?.length) || !l.transform) return;
    const t = l.transform;
    const tw = t.width ?? l.shape.x1;
    const th = t.height ?? l.shape.y1;
    const sx = tw / (l.shape.x1 || tw);
    const sy = th / (l.shape.y1 || th);
    const { points, subs } = flatShapeAnchors(l.shape);
    const docA = points.map((a) => ({
      x: (t.x ?? 0) + a.x * sx, y: (t.y ?? 0) + a.y * sy,
      ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
      ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
    }));
    await this.bakeAnchors(layerId, docA, '移动锚点', before, subs);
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
      if (this.stroke.v2) this.stroke.v2.free();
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
    this.stroke = { stroke, layerId, store, display, local: false, scale: 1, points: [], tip: { diameter, hardness: 0.8 }, params: { opacity: 1, eraser: false, color: gray, selection: null, selectionWidth: 0 } };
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

  /** 油漆桶 (T14): flood at the click, layer or composite sampling. The
   *  region math is src/paint/bucket.ts — the SAME code the paintBucket op
   *  runs, so agent and human fills agree bit-for-bit. */
  bucketFill(docPt: { x: number; y: number }, useBg: boolean): void {
    const layerId = this.doc.ensurePaintTarget();
    if (!layerId || !this.doc.manifest) return;
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const local = this.doc.docToLocal(layerId, docPt.x, docPt.y);
    if (!local) return;
    const opts = {
      tolerance: this.state.tolerance / 255,
      contiguous: this.state.bucketContiguous,
      gapClose: this.state.bucketGapClose,
      expand: this.state.bucketExpand,
    };
    const color = useBg ? this.state.bg : this.state.fg;
    const sel = this.selection.active ? this.selection.mask : null;
    const selW = this.selection.width;
    let region: Uint8Array;
    let rw: number;
    let rh: number;
    let localFrame: boolean;
    if (this.state.bucketSampleAll) {
      // sample the composite (the wand's source), flood in doc space
      const comp = this.doc.displayComposite;
      if (!comp) return;
      const cctx = comp.getContext('2d')!;
      const img = cctx.getImageData(0, 0, comp.width, comp.height);
      const sx = Math.floor(docPt.x);
      const sy = Math.floor(docPt.y);
      if (sx < 0 || sy < 0 || sx >= comp.width || sy >= comp.height) return;
      region = bucketRegion(img.data, comp.width, comp.height, sy * comp.width + sx, opts);
      rw = comp.width;
      rh = comp.height;
      localFrame = false;
    } else {
      const store = this.doc.getRaster(layerId);
      if (!store) return;
      const lx = Math.floor(local.x);
      const ly = Math.floor(local.y);
      if (lx < 0 || ly < 0 || lx >= store.width || ly >= store.height) return;
      const buf = new Uint8ClampedArray(store.width * store.height * 4);
      store.exportTo(buf, store.width);
      region = bucketRegion(buf, store.width, store.height, ly * store.width + lx, opts);
      rw = store.width;
      rh = store.height;
      localFrame = true;
    }
    // paint through the region (doc-space gate for selection + composite mode)
    const res = this.writeMaskOnLayer(layerId, color, (lx, ly, dx, dy) => {
      const rx = localFrame ? lx : dx;
      const ry = localFrame ? ly : dy;
      if (rx < 0 || ry < 0 || rx >= rw || ry >= rh) return false;
      if (region[(ry | 0) * rw + (rx | 0)] === 0) return false;
      if (sel && sel[(dy | 0) * selW + (dx | 0)] < 8) return false;
      return true;
    });
    if (res) {
      this.commitRasterOp(layerId, res, '油漆桶');
      this.pushRecent();
    }
  }

  /** PowerStroke 描边 (T16): rasterize each doc-space subpath as a
   *  variable-width ribbon (anchor widths = px diameter, `widths` list maps
   *  cyclically onto each subpath's anchors; absent = `size`). The SAME
   *  powerStrokeCoverage the paintPowerStroke op runs. */
  strokeDocPathWidths(layerId: string, subpaths: Array<Array<{ x: number; y: number; width?: number }>>, opts: { widths: number[]; size: number; opacity: number; color: [number, number, number] }): boolean {
    const store = this.doc.getRaster(layerId);
    const p = this.doc.paintedLayer(layerId);
    if (!store || !p) return false;
    const K = Math.max(1, opts.widths.length);
    const widthAt = (k: number): number => opts.widths[Math.min(opts.widths.length - 1, k)] ?? opts.size;
    let painted = false;
    for (const sp of subpaths) {
      if (sp.length === 0) continue;
      const local = sp.map((q) => {
        const m = this.doc.docToLocal(layerId, q.x, q.y);
        return m ? { x: m.x, y: m.y, width: q.width } : null;
      });
      if (local.some((q) => q === null)) continue;
      // per-anchor widths: the anchor's own saved width wins, else the
      // cyclic list, else `size`
      const anchors = local.map((q, k) => ({ x: q!.x, y: q!.y, width: sp[k].width ?? widthAt(k % K) }));
      const cov = powerStrokeCoverage(anchors, store.width, store.height, opts.size);
      if (!cov) continue;
      painted = true;
      // hits gate on the binary presence; the coverage itself drives the
      // blend (the ribbon's 0.5 px soft edge reads as partial alpha)
      this.writeMaskOnLayer(layerId, opts.color, (lx, ly) => {
        return lx >= 0 && ly >= 0 && lx < store.width && ly < store.height && cov[(ly | 0) * store.width + (lx | 0)] > 0;
      }, {
        opacity: opts.opacity,
        coverAt: (lx, ly) => (lx >= 0 && ly >= 0 && lx < store.width && ly < store.height ? cov[(ly | 0) * store.width + (lx | 0)] : 0),
      });
    }
    return painted;
  }

  /** 套索一手势填充 (T14): rasterize the lasso polygon (doc space) and fill
   *  it — the paintLassoFill op runs the same rasterizer+fill. */
  lassoFillFill(points: Array<{ x: number; y: number }>, useBg: boolean): void {
    const layerId = this.doc.ensurePaintTarget();
    if (!layerId || !this.doc.manifest) return;
    const W = this.doc.manifest.canvas.width;
    const H = this.doc.manifest.canvas.height;
    const cov = rasterizeSubpathsCoverage([{ op: 'combine', points }], W, H);
    if (!cov) return;
    const sel = this.selection.active ? this.selection.mask : null;
    const selW = this.selection.width;
    const color = useBg ? this.state.bg : this.state.fg;
    const res = this.writeMaskOnLayer(layerId, color, (_lx, _ly, dx, dy) => {
      if (dx < 0 || dy < 0 || dx >= W || dy >= H) return false;
      if (cov[(dy | 0) * W + (dx | 0)] <= 0) return false;
      if (sel && sel[(dy | 0) * selW + (dx | 0)] < 8) return false;
      return true;
    });
    if (res) {
      this.commitRasterOp(layerId, res, '套索填充');
      this.pushRecent();
    }
  }

  /** Write a color through a hit-test into the layer's tiles (the shared
   *  tail of bucket / lasso-fill): tiles touched inside the local bbox,
   *  before/after captured for one paint-history entry. The bbox is the
   *  region's frame mapped roughly to local — iterated tiles are clipped
   *  per-pixel by `hits`, so an over-wide bbox only costs scanning. */
  private writeMaskOnLayer(
    layerId: string,
    color: [number, number, number],
    hits: (lx: number, ly: number, dx: number, dy: number) => boolean,
    blend?: { opacity: number; coverAt(lx: number, ly: number, dx: number, dy: number): number },
  ): { keys: string[]; before: Map<string, Uint8ClampedArray> } | null {
    const store = this.doc.getRaster(layerId);
    const p = this.doc.paintedLayer(layerId);
    if (!store || !p) return null;
    const [r, g, b] = color;
    const blank = new Uint8ClampedArray(TILE * TILE * 4);
    const touched = new Set<string>();
    const before = new Map<string, Uint8ClampedArray>();
    for (let ty = 0; ty * TILE < store.height; ty++) {
      for (let tx = 0; tx * TILE < store.width; tx++) {
        const key = tileKey(tx, ty);
        const base = store.tiles.get(key);
        const out = new Uint8ClampedArray(TILE * TILE * 4);
        if (base) out.set(base);
        const cols = Math.min(TILE, store.width - tx * TILE);
        const rows = Math.min(TILE, store.height - ty * TILE);
        let changed = false;
        const lockAlpha = this.lockAlphaOn(layerId);
        for (let y = 0; y < rows; y++) {
          const ly = ty * TILE + y;
          for (let x = 0; x < cols; x++) {
            const lx = tx * TILE + x;
            const d = this.doc.localToDoc(layerId, lx + 0.5, ly + 0.5);
            if (!d || !hits(lx, ly, d.x, d.y)) continue;
            const i = (y * TILE + x) * 4;
            if (lockAlpha && out[i + 3] === 0) continue;
            if (out[i] === r && out[i + 1] === g && out[i + 2] === b && out[i + 3] === 255) continue;
            if (blend) {
              // coverage blend: the colour over-composites at cover×opacity
              const sa = Math.min(1, Math.max(0, blend.coverAt(lx, ly, d.x, d.y))) * blend.opacity;
              if (sa <= 0) continue;
              const da = out[i + 3] / 255;
              const oa = sa + da * (1 - sa);
              out[i] = Math.round((r * sa + out[i] * da * (1 - sa)) / oa);
              out[i + 1] = Math.round((g * sa + out[i + 1] * da * (1 - sa)) / oa);
              out[i + 2] = Math.round((b * sa + out[i + 2] * da * (1 - sa)) / oa);
              out[i + 3] = Math.round(oa * 255);
            } else {
              out[i] = r;
              out[i + 1] = g;
              out[i + 2] = b;
              out[i + 3] = 255;
            }
            changed = true;
          }
        }
        if (changed) {
          before.set(key, base?.slice() ?? blank.slice());
          store.tiles.set(key, out);
          p.dirtyTiles.add(key);
          touched.add(key);
        }
      }
    }
    return { keys: [...touched], before };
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
