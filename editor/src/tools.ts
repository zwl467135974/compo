/**
 * Pointer tools. Move (V): drag picks the topmost layer under the cursor and
 * offsets its transform, one undo entry per drag. Transform (Ctrl+T): screen-
 * space handles around the active layer — corner drag scales (layer-local
 * frame), drag inside moves, a drag that starts just outside a corner
 * rotates (transform-geometry.ts reads the press); the pointer says which,
 * and a HUD beside it gives the size or the angle; Enter commits, Esc
 * restores the pre-transform snapshot.
 */
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';
import { makeScrubbable } from './dialogs.js';
import { applyLayerWarp, warpPixels, affineFrom3 } from './distort.js';
import { BOX_RING, draggedRotation, hudAngle, hudSize, resizeCursor, rotateFacing, transformHit, type Pt } from './transform-geometry.js';
import { rotateCursor } from './rotate-cursor.js';
import type { Viewport } from './viewport.js';
import type { Layer } from '../../src/types.js';

type Mode = 'idle' | 'move-drag' | 'transform';

interface DragState {
  mode: Mode;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  originW: number;
  originH: number;
  originRotation: number;
  centerDocX: number;
  centerDocY: number;
  startAngle: number;
  before: string;
  handle: number | null; // corner index 0..3, null = move/rotate
  /** unlinked-mask move: the maskPlacement origin captured at drag start
   *  (present only when this drag moves the mask, not the layer) */
  maskX?: number;
  maskY?: number;
  /** this transform drag edits maskPlacement, not layer.transform */
  maskTransform?: boolean;
  /** PS corner-anchored scale (✗50): the OPPOSITE corner stays fixed unless
   *  Alt switches to center-scaling. Signs of the dragged corner. */
  anchorDocX?: number;
  anchorDocY?: number;
  handleSx?: number;
  handleSy?: number;
}

/** PS floating selection: Move-drag inside an active selection cuts the
 *  selected pixels out and drags them as a floating buffer. */
interface FloatState {
  layerId: string;
  canvas: HTMLCanvasElement;
  cutBefore: Map<string, Uint8ClampedArray>;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
}

/** One entry of a multi-layer transform: the layer's pre-transform rect. */
interface TransformTarget {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

/** Multi-layer move/transform (PS Shift/Ctrl multi-select + V / Ctrl+T). */
interface MultiDrag {
  targets: TransformTarget[];
  startX: number;
  startY: number;
  before: string;
  dx: number;
  dy: number;
}

interface MultiTransform {
  targets: TransformTarget[];
  /** union box of all target rects (doc space) */
  box: { x0: number; y0: number; x1: number; y1: number };
  before: string;
}

/** Four-corner distortion (Ctrl-drag a handle): corners in doc space, handle
 *  order TL,TR,BR,BL (Compositor's DistortWarp). Pixels bake on commit. */
interface DistortState {
  layerId: string;
  corners: Array<{ x: number; y: number }>;
  dragIdx: number;
  before: string;
}

export class Tools {
  mode: 'move' | 'transform' = 'move';

  /** move-tool 自动选择 (PS: off by default — the drag moves the ACTIVE
   *  layer; opt-in picks the topmost layer under the pointer, audit ✗49) */
  autoSelect = false;
  private inTransform = false;
  private drag: DragState | null = null;
  /** the pointer a press on the transform box fixed: held through its drag */
  private dragCursor: string | null = null;
  /** the HUD beside the pointer while a corner scales or the box turns:
   *  what it says, and where (screen px) */
  hud: { text: string; x: number; y: number } | null = null;

  /** a move/transform drag is in flight — autosave waits (audit ✗52) */
  /** PS: painting-on-mask mode makes Move (and arrow nudge) move the MASK,
   *  not the layer — only meaningful while the mask is unlinked. Set from
   *  main.ts whenever the mask target toggles. */
  moveMaskOnly = false;

  /** Auto-select hit test (roadmap UI #7): alpha-accurate — a layer only
   *  picks when its rendered pixel under the press is actually opaque, so
   *  transparent regions no longer steal the click. Rect containment
   *  pre-filters (skipped for rotated layers, whose raster leaves the AABB);
   *  the subset render honours masks and effects. */
  private layerAtAlpha(x: number, y: number): string | null {
    const m = this.doc.manifest;
    if (!m) return null;
    for (let i = m.layers.length - 1; i >= 0; i--) {
      const l = m.layers[i];
      // a solid picks too: its pixels are its whole box, a file or not
      const solid = l.kind === 'solid';
      if (l.visible === false || l.isGroup || (l.kind !== 'image' && !solid) || (!solid && !l.imageFile)) continue;
      const t = l.transform;
      if (!(t?.rotation)) {
        // a solid's own size is the canvas's
        const own = solid ? m.canvas : this.doc.assets.get(l.imageFile!);
        const w = t?.width ?? own?.width ?? 0;
        const h = t?.height ?? own?.height ?? 0;
        const bx = t?.x ?? 0;
        const by = t?.y ?? 0;
        if (x < bx - 1 || y < by - 1 || x > bx + w + 1 || y > by + h + 1) continue;
      }
      const cv = this.doc.renderLayers([l.id]);
      if (!cv) continue;
      const px = Math.min(cv.width - 1, Math.max(0, Math.round(x)));
      const py = Math.min(cv.height - 1, Math.max(0, Math.round(y)));
      const a = cv.getContext('2d')!.getImageData(px, py, 1, 1).data[3];
      if (a > 8) return l.id;
    }
    return null;
  }

  get dragActive(): boolean {
    return this.drag !== null || this.multiDrag !== null || this.distort !== null || this.float !== null;
  }
  private float: FloatState | null = null;
  private multiDrag: MultiDrag | null = null;
  private multiDragKind: 'move' | 'scale' | 'rotate' | null = null;
  private multiStart: { x: number; y: number; angle: number } | null = null;
  private multi: MultiTransform | null = null;
  private distort: DistortState | null = null;
  /** guards the async ink-bounds materialization against re-entrant Ctrl+T */
  private materializing = false;
  /** progressive-blur line drag: which endpoint the pointer holds */
  private pbDrag: 'start' | 'end' | null = null;
  private pbBefore: string | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly onStatus: (text: string) => void,
    private readonly selection: Selection | null = null,
  ) {}

  setTool(tool: 'move' | 'transform'): void {
    if (tool === 'transform') {
      this.enterTransform();
    } else {
      this.cancelTransform(false);
      this.mode = 'move';
    }
    this.onStatus(this.mode === 'move' ? '移动' : '变换');
  }

  enterTransform(): void {
    // Mask-target transform owns the unlinked mask's document-space rect. It
    // works even when the layer itself has no transform. A linked mask moves
    // with its layer, so under it Free Transform is the layer's own — the
    // path below, as it is without the mask target (Compositor: maskAlone =
    // isMaskSelected && !isLinked). Until 2026-12-08 it was refused here with
    // a status line.
    if (this.maskTransformTarget()) {
      this.mode = 'transform';
      this.inTransform = true;
      this.drag = null;
      this.doc.notify();
      return;
    }
    // a layer without a transform (brush-painted, full-canvas import) is
    // dropped by selectionTargets below — bound its ink first (PS shows a
    // boundary box for any content), then run the normal path
    const active = this.doc.activeLayer();
    if (active && active.kind === 'image' && !active.transform
      && new Set(this.doc.selectionIds()).size <= 1) {
      if (this.materializing) return;
      this.materializing = true;
      this.onStatus('准备变换…');
      void this.doc.materializeTransformBox(active.id).then((ok) => {
        this.materializing = false;
        if (!ok) {
          this.onStatus('图层无内容，无法变换');
          return;
        }
        this.enterTransform();
        this.onStatus(this.mode === 'move' ? '移动' : '变换');
      });
      return;
    }
    const targets = this.selectionTargets();
    if (!targets.length) return;
    if (targets.length > 1) {
      const box = this.unionBox(targets)!;
      this.multi = { targets, box, before: this.doc.snapshot() };
      this.mode = 'transform';
      this.inTransform = true;
      this.doc.notify();
      return;
    }
    const layer = this.doc.activeLayer();
    if (!layer || layer.kind !== 'image' || !layer.transform) return;
    this.mode = 'transform';
    this.inTransform = true;
    this.doc.notify();
  }

  commitTransform(): void {
    if (!this.inTransform) return;
    this.hud = null;
    this.dragCursor = null;
    if (this.distort) {
      void this.commitDistort();
      return;
    }
    if (this.multi) {
      const m = this.multi;
      this.multi = null;
      if (JSON.stringify(this.doc.manifest) !== m.before) {
        this.doc.pushManifestHistory(m.before, '变换（多层）');
      }
    }
    this.inTransform = false;
    this.mode = 'move';
    this.onStatus('移动');
    this.doc.notify();
  }

  /** Drops a floating selection without moving it: put the cut baselines back. */
  private restoreFloat(f: FloatState): void {
    const store = this.doc.getRaster(f.layerId);
    if (store) for (const [key, tile] of f.cutBefore) store.tiles.set(key, tile);
    this.doc.live.invalidateLayer(f.layerId);
    this.doc.recompose();
  }

  cancelTransform(restore = true): void {
    if (this.float) {
      this.restoreFloat(this.float);
      this.float = null;
    }
    if (this.distort) {
      const d = this.distort;
      this.distort = null;
      if (restore) {
        this.doc.manifest = JSON.parse(d.before);
        this.doc.recompose();
      }
    }
    if (this.multi) {
      const m = this.multi;
      this.multi = null;
      if (restore) {
        this.doc.manifest = JSON.parse(m.before);
        this.doc.recompose();
      }
    }
    this.multiDrag = null;
    this.hud = null;
    this.dragCursor = null;
    if (!this.inTransform) return;
    this.inTransform = false;
    this.mode = 'move';
    if (restore && this.drag?.before) {
      this.doc.manifest = JSON.parse(this.drag.before);
      this.doc.recompose();
    }
    this.drag = null;
    this.onStatus('移动');
    this.doc.notify();
  }

  /** Snap sources beyond the canvas/other layers (audit ✗68): main.ts feeds
   *  guide positions and — when the editor grid is on — grid lines. */
  guideSource: ((axis: 'x' | 'y') => number[]) | null = null;

  /** Snap candidates: canvas bounds/center + other layers' edges/centers. */
  private snapCandidates(axis: 'x' | 'y', ownOrigin: number, ownSize: number): number[] {
    const m = this.doc.manifest;
    if (!m) return [];
    const extent = axis === 'x' ? m.canvas.width : m.canvas.height;
    const cands = [0, extent, extent / 2];
    // guides + the editor grid (audit ✗68 — guides were purely decorative)
    for (const g of this.guideSource?.(axis) ?? []) cands.push(g);
    for (const l of this.doc.layers) {
      if (l.kind !== 'image' || !l.transform || l.id === this.doc.activeLayerId) continue;
      const asset = this.doc.assets.get(l.imageFile ?? '');
      const size = (axis === 'x' ? l.transform.width ?? asset?.width : l.transform.height ?? asset?.height) ?? 0;
      const origin = axis === 'x' ? l.transform.x ?? 0 : l.transform.y ?? 0;
      cands.push(origin, origin + size, origin + size / 2);
    }
    void ownOrigin; void ownSize;
    return cands;
  }

  /** Snaps a moved layer's origin so any of [origin, center, far edge] lands
   *  on a candidate within threshold. Returns the adjusted origin. */
  snapMove(origin: number, size: number, axis: 'x' | 'y'): number {
    const th = 6 / this.viewport.zoom;
    const cands = this.snapCandidates(axis, origin, size);
    let bestOrigin = origin;
    let bestD = th;
    for (const c of cands) {
      for (const probe of [origin, origin + size / 2, origin + size]) {
        const d = Math.abs(probe - c);
        if (d < bestD) {
          bestD = d;
          bestOrigin = origin + (c - probe);
        }
      }
    }
    return bestOrigin;
  }

  /** Exact transform values dialog (position/size/angle). */
  openExactValues(): void {
    const mask = this.maskTransformTarget();
    const layer = this.doc.activeLayer();
    if (!mask && (!layer || layer.kind !== 'image' || !layer.transform)) return;
    const t = mask ?? layer!.transform!;
    const before = this.doc.snapshot();
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.innerHTML = `<div class="dialog-head"><span>变换（精确值）</span><span class="dialog-actions"><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div><div class="dialog-body"></div>`;
    const num = (label: string, value: number, step: number, apply: (v: number) => void): void => {
      const row = document.createElement('label');
      row.className = 'dlg-row';
      row.innerHTML = `<span>${label}</span>`;
      const input = document.createElement('input');
      input.type = 'number';
      input.step = String(step);
      input.value = String(Math.round(value * 10) / 10);
      input.style.width = '90px';
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) {
          apply(v);
          this.doc.recompose();
        }
      });
      makeScrubbable(input);
      row.append(input);
      box.querySelector('.dialog-body')!.append(row);
    };
    wrap.append(box);
    document.body.append(wrap);
    num('X', t.x ?? 0, 1, (v) => (t.x = v));
    num('Y', t.y ?? 0, 1, (v) => (t.y = v));
    num('宽', t.width ?? 0, 1, (v) => (t.width = v));
    num('高', t.height ?? 0, 1, (v) => (t.height = v));
    if (!mask) num('角度', (t as { rotation?: number }).rotation ?? 0, 0.1, (v) => ((t as { rotation?: number }).rotation = v));
    box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
      this.doc.pushManifestHistory(before, mask ? '变换蒙版（精确值）' : '变换精确值');
      wrap.remove();
    });
    box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
      this.doc.manifest = JSON.parse(before);
      this.doc.recompose();
      wrap.remove();
    });
  }

  private layerGeometry(): { w: number; h: number; cx: number; cy: number } | null {
    const layer = this.doc.activeLayer();
    // a solid has pixels too, over its transform's box
    if (!layer || (layer.kind !== 'image' && layer.kind !== 'solid') || !layer.transform) return null;
    const asset = this.doc.assets.get(layer.imageFile ?? '');
    const t = layer.transform!;
    const w = t.width ?? asset?.width ?? 0;
    const h = t.height ?? asset?.height ?? 0;
    return { w, h, cx: (t.x ?? 0) + w / 2, cy: (t.y ?? 0) + h / 2 };
  }

  /** The active unlinked mask's document-space rect while the mask target is
   *  selected. Free Transform uses this instead of the layer box. */
  maskTransformTarget(): { x: number; y: number; width: number; height: number } | null {
    const layer = this.doc.activeLayer();
    if (!this.moveMaskOnly || layer?.mask?.maskLinked !== false) return null;
    return layer.mask.maskPlacement ?? null;
  }

  /** The rect Free Transform is currently editing: the unlinked mask's under
   *  the mask target (`mask` is true; those are axis-aligned and cannot
   *  rotate), else the layer's — a linked mask goes with its layer. */
  private transformBox(): { x: number; y: number; w: number; h: number; cx: number; cy: number; rotation: number; mask: boolean } | null {
    const mask = this.maskTransformTarget();
    if (mask) {
      return { x: mask.x, y: mask.y, w: mask.width, h: mask.height, cx: mask.x + mask.width / 2, cy: mask.y + mask.height / 2, rotation: 0, mask: true };
    }
    const layer = this.doc.activeLayer();
    if (!layer || layer.kind !== 'image' || !layer.transform) return null;
    const asset = this.doc.assets.get(layer.imageFile ?? '');
    const t = layer.transform;
    const w = t.width ?? asset?.width ?? 0;
    const h = t.height ?? asset?.height ?? 0;
    return { x: t.x ?? 0, y: t.y ?? 0, w, h, cx: (t.x ?? 0) + w / 2, cy: (t.y ?? 0) + h / 2, rotation: t.rotation ?? 0, mask: false };
  }

  /** The transform box's corners in screen space, TL, TR, BL, BR: the active
   *  layer's, turned as it is, or the upright union round a multi-selection. */
  private boxCorners(): Pt[] | null {
    if (this.multi) {
      const box = this.multi.box;
      const at = (x: number, y: number): Pt => this.viewport.toScreen(x, y);
      return [at(box.x0, box.y0), at(box.x1, box.y0), at(box.x0, box.y1), at(box.x1, box.y1)];
    }
    const box = this.transformBox();
    if (!box) return null;
    const a = (box.rotation * Math.PI) / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    return [-1, 1].flatMap((sy) => [-1, 1].map((sx) =>
      this.viewport.toScreen(box.cx + (sx * box.w * cos - sy * box.h * sin) / 2, box.cy + (sx * box.w * sin + sy * box.h * cos) / 2)));
  }

  /** The pointer over the transform box: the one its press fixed while a
   *  drag runs, else what a press there would start — a resize arrow on a
   *  corner, the rotate pointer just outside one, the move pointer elsewhere. */
  cursorAt(screenX: number, screenY: number): string {
    if (this.distort) return 'move';
    if (this.dragCursor !== null) return this.dragCursor;
    const corners = this.boxCorners();
    if (!corners) return 'move';
    const at = { x: screenX, y: screenY };
    const hit = transformHit(corners, at);
    if (hit?.kind === 'resize') return resizeCursor(corners, hit.index);
    if (hit?.kind === 'rotate') return this.transformBox()?.mask ? 'move' : rotateCursor(rotateFacing(corners, at));
    return 'move';
  }

  /** The HUD beside the pointer: the size while a corner scales, the angle
   *  while the box turns. Screen space, inside the canvas whatever its edge. */
  drawHud(ctx: CanvasRenderingContext2D): void {
    const h = this.hud;
    if (!h) return;
    ctx.save();
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const w = Math.ceil(ctx.measureText(h.text).width) + 14;
    const height = 22;
    let x = h.x + 14;
    let y = h.y + 18;
    const right = ctx.canvas.clientWidth - 6;
    const bottom = ctx.canvas.clientHeight - 6;
    if (x + w > right) x = h.x - 14 - w;
    if (y + height > bottom) y = h.y - 18 - height;
    x = Math.max(6, x);
    y = Math.max(6, y);
    ctx.fillStyle = 'rgba(20,20,22,.88)';
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(Math.round(x) + 0.5, Math.round(y) + 0.5, w, height);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillText(h.text, Math.round(x) + 7, Math.round(y) + height / 2);
    ctx.restore();
  }

  /** A solid that was never moved has no transform: its box is the whole
   *  canvas, and a move gives it that — as a nudge does. */
  private ensureSolidBox(layer: Layer): void {
    if (layer.kind === 'solid' && !layer.transform) {
      layer.transform = { x: 0, y: 0, width: this.doc.manifest!.canvas.width, height: this.doc.manifest!.canvas.height };
    }
  }

  /** Expand the selection into transformable targets: groups contribute
   *  their whole subtree, each layer keeps its pre-op rect. `movable` (a
   *  drag of the whole selection) takes solids too: they move and nudge like
   *  pixels, where Free Transform is a pixel layer's. */
  private selectionTargets(movable = false): TransformTarget[] {
    const wanted = new Set(this.doc.selectionIds());
    if (!wanted.size) return [];
    // groups selected → pull in every descendant image layer
    const subtreeOf = (gid: string): string[] => {
      const out: string[] = [];
      let grew = true;
      const ids = new Set<string>([gid]);
      while (grew) {
        grew = false;
        for (const l of this.doc.layers) {
          if (l.parentId && ids.has(l.parentId) && !ids.has(l.id)) {
            ids.add(l.id);
            grew = true;
          }
        }
      }
      for (const l of this.doc.layers) if (ids.has(l.id) && l.kind === 'image' && !l.isGroup) out.push(l.id);
      return out;
    };
    for (const l of this.doc.layers) {
      if (wanted.has(l.id) && l.isGroup) for (const id of subtreeOf(l.id)) wanted.add(id);
    }
    const out: TransformTarget[] = [];
    for (const l of this.doc.layers) {
      if (!wanted.has(l.id) || l.isGroup || (l.kind !== 'image' && !(movable && l.kind === 'solid'))) continue;
      const asset = this.doc.assets.get(l.imageFile ?? '');
      // a drag's targets: a solid never moved yet is given its box here, so the
      // step's snapshot is taken after
      if (movable && l.kind === 'solid') this.ensureSolidBox(l);
      const t = l.transform;
      if (!t) continue;
      out.push({
        id: l.id,
        x: t.x ?? 0,
        y: t.y ?? 0,
        w: t.width ?? asset?.width ?? 0,
        h: t.height ?? asset?.height ?? 0,
        rot: t.rotation ?? 0,
      });
    }
    return out;
  }

  /** Union box of the targets (doc space). */
  private unionBox(targets: TransformTarget[]): { x0: number; y0: number; x1: number; y1: number } | null {
    if (!targets.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const t of targets) {
      x0 = Math.min(x0, t.x); y0 = Math.min(y0, t.y);
      x1 = Math.max(x1, t.x + t.w); y1 = Math.max(y1, t.y + t.h);
    }
    return { x0, y0, x1, y1 };
  }

  /** Writes a scaled/rotated/moved target back onto its layer. */
  private applyTarget(t: TransformTarget, kind: 'move', dx: number, dy: number): void;
  private applyTarget(t: TransformTarget, kind: 'scale', ucx: number, ucy: number, sx: number, sy: number): void;
  private applyTarget(t: TransformTarget, kind: 'rotate', ucx: number, ucy: number, deg: number): void;
  private applyTarget(t: TransformTarget, kind: 'move' | 'scale' | 'rotate', a: number, b: number, c = 1, d = 1): void {
    const layer = this.doc.layers.find((l) => l.id === t.id);
    if (!layer || !layer.transform) return;
    const tr = layer.transform;
    if (kind === 'move') {
      tr.x = Math.round(t.x + a);
      tr.y = Math.round(t.y + b);
    } else if (kind === 'scale') {
      // free-transform factors around the union center (rotation ignored at
      // the box level, applied to each layer's own frame)
      tr.x = Math.round(a + (t.x - a) * c);
      tr.y = Math.round(b + (t.y - b) * d);
      tr.width = Math.max(1, Math.round(t.w * c));
      tr.height = Math.max(1, Math.round(t.h * d));
    } else {
      // rotate the layer's center around (a,b) by deg; the layer's own
      // rotation gains the same delta (PS multi-rotate semantics)
      const ucx = a, ucy = b, deg = c;
      const rad = (deg * Math.PI) / 180;
      const cx = t.x + t.w / 2;
      const cy = t.y + t.h / 2;
      const nx = ucx + (cx - ucx) * Math.cos(rad) - (cy - ucy) * Math.sin(rad);
      const ny = ucy + (cx - ucx) * Math.sin(rad) + (cy - ucy) * Math.cos(rad);
      tr.x = Math.round(nx - t.w / 2);
      tr.y = Math.round(ny - t.h / 2);
      tr.rotation = draggedRotation(t.rot, deg, false);
    }
  }

  pointerDown(screenX: number, screenY: number, button: number, mods?: { ctrl: boolean }): void {
    if (button !== 0 || !this.doc.manifest) return;
    const docP = this.viewport.toDoc(screenX, screenY);

    if (this.mode === 'move') {
      // the active progressive-blur adjustment's ramp line is edited in
      // place: grab an endpoint handle (10 px, like the reference); anything
      // else falls through to normal layer selection
      const pbActive = this.doc.activeLayer();
      if (pbActive?.kind === 'adjustment' && pbActive.adjustment?.type === 'progressive-blur') {
        const adj = pbActive.adjustment;
        const cv = this.doc.manifest.canvas;
        const startS = this.viewport.toScreen(adj.startX ?? cv.width / 2, adj.startY ?? cv.height * 0.35);
        const endS = this.viewport.toScreen(adj.endX ?? cv.width / 2, adj.endY ?? cv.height);
        if (Math.hypot(endS.x - screenX, endS.y - screenY) <= 10) this.pbDrag = 'end';
        else if (Math.hypot(startS.x - screenX, startS.y - screenY) <= 10) this.pbDrag = 'start';
      }
      if (this.pbDrag) {
        this.pbBefore = this.doc.snapshot();
        return;
      }
      // dragging inside an active selection floats the selected pixels (PS)
      if (this.selection?.active && this.selection.valueAt(Math.floor(docP.x), Math.floor(docP.y)) >= 128) {
        const layer = this.doc.activeLayer();
        if (layer && layer.kind === 'image' && !layer.isGroup && this.doc.docToLocal(layer.id, docP.x, docP.y)) {
          const cut = this.doc.cutSelectedPixels(layer.id, this.selection.mask!);
          if (cut) {
            this.float = {
              layerId: layer.id,
              canvas: cut.floating,
              cutBefore: cut.cutBefore,
              startX: docP.x,
              startY: docP.y,
              dx: 0,
              dy: 0,
            };
            return;
          }
        }
      }
      // multi-selection: dragging any selected layer moves the whole set
      const targets = this.selectionTargets(true);
      if (targets.length > 1) {
        const hitId = this.viewport.layerAt(docP.x, docP.y);
        if (hitId && targets.some((t) => t.id === hitId)) {
          this.doc.activeLayerId = hitId;
          this.multiDrag = { targets, startX: docP.x, startY: docP.y, before: this.doc.snapshot(), dx: 0, dy: 0 };
          this.multiDragKind = 'move';
          return;
        }
        // click outside the selection starts a fresh single-layer drag (PS)
        this.doc.selectedIds.clear();
      }
      // PS move semantics (audit ✗49): the drag moves the ACTIVE layer;
      // "auto-select topmost" is an opt-in (off by default, like PS)
      let targetId: string | null;
      if (this.autoSelect) {
        const hitId = this.layerAtAlpha(docP.x, docP.y);
        if (!hitId) return;
        targetId = hitId;
      } else {
        targetId = this.doc.activeLayerId;
      }
      this.doc.activeLayerId = targetId;
      const layer = this.doc.activeLayer();
      // a locked layer still SELECTS on click (PS) — it just refuses the drag
      if (!layer || layer.locked) return;
      this.ensureSolidBox(layer);
      // mask-target move: an unlinked mask moves even on a transformless
      // layer (its placement lives in document space, not the layer box)
      const unlinked = this.moveMaskOnly && layer.mask?.maskLinked === false && layer.mask.maskPlacement;
      const g = this.layerGeometry();
      if ((!g || !layer.transform) && !unlinked) return;
      this.drag = {
        mode: 'move-drag',
        startX: docP.x,
        startY: docP.y,
        originX: layer.transform?.x ?? 0,
        originY: layer.transform?.y ?? 0,
        originW: g?.w ?? 0,
        originH: g?.h ?? 0,
        originRotation: layer.transform?.rotation ?? 0,
        centerDocX: g?.cx ?? 0,
        centerDocY: g?.cy ?? 0,
        startAngle: 0,
        before: this.doc.snapshot(),
        handle: null,
        ...(unlinked ? { maskX: layer.mask!.maskPlacement!.x, maskY: layer.mask!.maskPlacement!.y } : {}),
      };
      return;
    }

    if (this.mode === 'transform') {
      if (this.multi) {
        // multi-layer free transform: the gestures on the union box, read
        // as a single layer's are
        const box = this.multi.box;
        const hit = transformHit(this.boxCorners()!, { x: screenX, y: screenY });
        const handle = hit?.kind === 'resize' ? hit.index : null;
        const ucx = (box.x0 + box.x1) / 2;
        const ucy = (box.y0 + box.y1) / 2;
        this.multiDrag = { targets: this.multi.targets, startX: docP.x, startY: docP.y, before: this.multi.before, dx: 0, dy: 0 };
        this.multiDragKind = handle !== null ? 'scale' : hit?.kind === 'rotate' ? 'rotate' : 'move';
        this.multiStart = { x: docP.x, y: docP.y, angle: Math.atan2(docP.y - ucy, docP.x - ucx) };
        this.dragCursor = this.cursorAt(screenX, screenY);
        return;
      }
      const box = this.transformBox();
      if (!box) return;
      const before = this.drag?.before ?? this.doc.snapshot();
      const cos = Math.cos((box.rotation * Math.PI) / 180), sin = Math.sin((box.rotation * Math.PI) / 180);
      // the gesture the press starts: a corner's handle, the rotate zone
      // just outside one, or a move
      const hit = transformHit(this.boxCorners()!, { x: screenX, y: screenY });
      let handle = hit?.kind === 'resize' ? hit.index : null;
      if (box.mask) {
        // maskPlacement is an axis-aligned rect: translate + scale only.
        // A press in the rotate zone moves the rect, never the layer.
        handle = hit?.kind === 'resize' ? hit.index : null;
        this.drag = {
          mode: 'transform',
          startX: docP.x,
          startY: docP.y,
          originX: box.x,
          originY: box.y,
          originW: box.w,
          originH: box.h,
          originRotation: 0,
          centerDocX: box.cx,
          centerDocY: box.cy,
          startAngle: 0,
          before,
          handle,
          maskTransform: true,
          ...(handle !== null ? (() => {
            const hsx = handle! % 2 === 1 ? 1 : -1;
            const hsy = handle! >= 2 ? 1 : -1;
            return { anchorDocX: box.cx - hsx * box.w / 2, anchorDocY: box.cy - hsy * box.h / 2, handleSx: hsx, handleSy: hsy };
          })() : {}),
        };
        this.dragCursor = this.cursorAt(screenX, screenY);
        return;
      }
      const active = this.doc.activeLayer()!;
      if (handle !== null && mods?.ctrl && active.kind === 'image') {
        const g = { w: box.w, h: box.h, cx: box.cx, cy: box.cy };
        const docCorners = [-1, 1].flatMap((sy) => [-1, 1].map((sx) => {
          const lx = (sx * g.w * cos - sy * g.h * sin) / 2;
          const ly = (sx * g.w * sin + sy * g.h * cos) / 2;
          return { x: g.cx + lx, y: g.cy + ly };
        }));
        // screen order is TL,TR,BL,BR — distort wants TL,TR,BR,BL
        const ordered = [docCorners[0], docCorners[1], docCorners[3], docCorners[2]].map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
        this.distort = { layerId: active.id, corners: ordered, dragIdx: handle > 1 ? (handle === 2 ? 3 : 2) : handle, before: this.doc.snapshot() };
        active.visible = false;
        this.doc.recompose();
        this.onStatus('扭曲（Enter 应用 · Esc 取消）');
        return;
      }
      this.drag = {
        mode: 'transform',
        startX: docP.x,
        startY: docP.y,
        originX: box.x,
        originY: box.y,
        originW: box.w,
        originH: box.h,
        originRotation: box.rotation,
        centerDocX: box.cx,
        centerDocY: box.cy,
        startAngle: Math.atan2(docP.y - box.cy, docP.x - box.cx),
        before,
        handle,
        // PS scale anchors the OPPOSITE corner (✗50): compute its doc pos
        ...(handle !== null ? (() => {
          const hsx = handle! % 2 === 1 ? 1 : -1;
          const hsy = handle! >= 2 ? 1 : -1;
          const lx = (-hsx * box.w * cos - -hsy * box.h * sin) / 2;
          const ly = (-hsx * box.w * sin + -hsy * box.h * cos) / 2;
          return { anchorDocX: box.cx + lx, anchorDocY: box.cy + ly, handleSx: hsx, handleSy: hsy };
        })() : {}),
      };
      // a press that misses the handles moves the layer — inside the box and
      // on the canvas past the rotate zones alike; between, just outside a
      // corner, it turns. Pixel-alpha must NOT gate the move (a sparse layer
      // like text still drags from its empty areas).
      this.dragCursor = this.cursorAt(screenX, screenY);
      if (hit?.kind === 'rotate') this.drag.mode = 'idle'; // rotate uses live move events
    }
  }

  pointerMove(screenX: number, screenY: number, mods?: { shift?: boolean; alt?: boolean }): void {
    if (this.pbDrag) {
      const layer = this.doc.activeLayer();
      const adj = layer?.kind === 'adjustment' && layer.adjustment?.type === 'progressive-blur' ? layer.adjustment : null;
      if (adj) {
        const docP = this.viewport.toDoc(screenX, screenY);
        if (this.pbDrag === 'end') {
          adj.endX = Math.round(docP.x);
          adj.endY = Math.round(docP.y);
        } else {
          adj.startX = Math.round(docP.x);
          adj.startY = Math.round(docP.y);
        }
        this.doc.recompose();
      }
      return;
    }
    if (this.distort) {
      const docP = this.viewport.toDoc(screenX, screenY);
      this.distort.corners[this.distort.dragIdx] = { x: Math.round(docP.x), y: Math.round(docP.y) };
      this.doc.notify();
      return;
    }
    if (this.float) {
      const docP = this.viewport.toDoc(screenX, screenY);
      this.float.dx = Math.round(docP.x - this.float.startX);
      this.float.dy = Math.round(docP.y - this.float.startY);
      this.doc.notify();
      return;
    }
    if (this.multiDrag && this.multiDragKind) {
      const docP = this.viewport.toDoc(screenX, screenY);
      const d = this.multiDrag;
      if (this.multiDragKind === 'move') {
        const dx = Math.round(docP.x - d.startX);
        const dy = Math.round(docP.y - d.startY);
        // snap correction measured once on the first target, applied to all
        const t0 = d.targets[0];
        const fixX = this.snapMove(t0.x + dx, t0.w, 'x') - (t0.x + dx);
        const fixY = this.snapMove(t0.y + dy, t0.h, 'y') - (t0.y + dy);
        for (const t of d.targets) this.applyTarget(t, 'move', dx + fixX, dy + fixY);
        this.doc.recompose();
        return;
      }
      if (!this.multi || !this.multiStart) return;
      const box = this.multi.box;
      const ucx = (box.x0 + box.x1) / 2;
      const ucy = (box.y0 + box.y1) / 2;
      if (this.multiDragKind === 'scale') {
        const sx = Math.max(0.01, (docP.x - ucx) / (this.multiStart.x - ucx || 1));
        const sy = Math.max(0.01, (docP.y - ucy) / (this.multiStart.y - ucy || 1));
        for (const t of d.targets) this.applyTarget(t, 'scale', ucx, ucy, sx, sy);
        this.doc.recompose();
        return;
      }
      const angle = Math.atan2(docP.y - ucy, docP.x - ucx);
      // the box's turn, on whole degrees — Shift in steps of 15°; every layer
      // takes the same turn about the same point
      const deg = draggedRotation(0, (angle - this.multiStart.angle) * (180 / Math.PI), mods?.shift === true);
      for (const t of d.targets) this.applyTarget(t, 'rotate', ucx, ucy, deg);
      this.hud = { text: hudAngle(deg), x: screenX, y: screenY };
      this.doc.recompose();
      return;
    }
    const d = this.drag;
    if (!d) return;
    const docP = this.viewport.toDoc(screenX, screenY);
    const layer = this.doc.activeLayer();
    if (!layer) return;

    if (d.mode === 'move-drag') {
      // mask-target move: translate the unlinked mask's own placement
      if (d.maskX !== undefined && layer.mask?.maskLinked === false && layer.mask.maskPlacement) {
        layer.mask.maskPlacement.x = Math.round(d.maskX + docP.x - d.startX);
        layer.mask.maskPlacement.y = Math.round((d.maskY ?? 0) + docP.y - d.startY);
        this.doc.recompose();
        return;
      }
      if (!layer.transform) return;
      const rawX = Math.round(d.originX + docP.x - d.startX);
      const rawY = Math.round(d.originY + docP.y - d.startY);
      const asset = this.doc.assets.get(layer.imageFile ?? '');
      const w = layer.transform.width ?? asset?.width ?? 0;
      const h = layer.transform.height ?? asset?.height ?? 0;
      layer.transform.x = Math.round(this.snapMove(rawX, w, 'x'));
      layer.transform.y = Math.round(this.snapMove(rawY, h, 'y'));
      this.doc.recompose();
      return;
    }

    if (d.maskTransform && d.mode === 'transform') {
      const p = this.maskTransformTarget();
      if (!p) return;
      if (d.handle !== null) {
        const sx = d.handleSx ?? 1;
        const sy = d.handleSy ?? 1;
        const useCenter = mods?.alt === true;
        const ax = useCenter ? d.centerDocX : (d.anchorDocX ?? d.centerDocX);
        const ay = useCenter ? d.centerDocY : (d.anchorDocY ?? d.centerDocY);
        let w = Math.max(8, Math.round(Math.abs(docP.x - ax) * (useCenter ? 2 : 1)));
        let h = Math.max(8, Math.round(Math.abs(docP.y - ay) * (useCenter ? 2 : 1)));
        if (mods?.shift) {
          const s = Math.max(w / d.originW, h / d.originH);
          w = Math.max(8, Math.round(d.originW * s));
          h = Math.max(8, Math.round(d.originH * s));
        }
        p.width = w;
        p.height = h;
        p.x = Math.round(ax + sx * w / 2 - w / 2);
        p.y = Math.round(ay + sy * h / 2 - h / 2);
        this.hud = { text: hudSize(w, h), x: screenX, y: screenY };
      } else {
        const x = d.originX + docP.x - d.startX;
        const y = d.originY + docP.y - d.startY;
        p.x = Math.round(this.snapMove(x, d.originW, 'x'));
        p.y = Math.round(this.snapMove(y, d.originH, 'y'));
      }
      this.doc.recompose();
      return;
    }

    // the transform-handle and in-box-move branches below write the layer
    // box — the mask path above is the only one that runs without it
    if (!layer.transform) return;
    if (d.mode === 'transform' && d.handle !== null) {
      // PS scale semantics (✗50): the OPPOSITE corner stays anchored (Alt
      // scales from the center instead); Shift locks the aspect ratio.
      const sx = d.handleSx ?? 1;
      const sy = d.handleSy ?? 1;
      const ar = (d.originRotation * Math.PI) / 180;
      const cos = Math.cos(ar), sin = Math.sin(ar);
      const useCenter = mods?.alt === true;
      const ax = useCenter ? d.centerDocX : (d.anchorDocX ?? d.centerDocX);
      const ay = useCenter ? d.centerDocY : (d.anchorDocY ?? d.centerDocY);
      // pointer in the layer-local frame relative to the anchor
      const vx = docP.x - ax, vy = docP.y - ay;
      const lx = vx * cos + vy * sin;
      const ly = -vx * sin + vy * cos;
      let w = Math.max(8, Math.round(Math.abs(lx) * (useCenter ? 2 : 1)));
      let h = Math.max(8, Math.round(Math.abs(ly) * (useCenter ? 2 : 1)));
      if (mods?.shift) {
        // keep the original aspect: uniform scale from the larger axis
        const s = Math.max(w / d.originW, h / d.originH);
        w = Math.max(8, Math.round(d.originW * s));
        h = Math.max(8, Math.round(d.originH * s));
      }
      layer.transform.width = w;
      layer.transform.height = h;
      // the center sits (sx·w/2, sy·h/2) from the anchor, rotated into doc
      const clx = sx * w / 2, cly = sy * h / 2;
      const cx = ax + clx * cos - cly * sin;
      const cy = ay + clx * sin + cly * cos;
      layer.transform.x = Math.round(cx - w / 2);
      layer.transform.y = Math.round(cy - h / 2);
      this.hud = { text: hudSize(w, h), x: screenX, y: screenY };
      this.doc.recompose();
      return;
    }

    if (d.mode === 'transform' && d.handle === null) {
      // drag inside the box moves the whole layer (PS free-transform move)
      const rawX = Math.round(d.originX + docP.x - d.startX);
      const rawY = Math.round(d.originY + docP.y - d.startY);
      const asset = this.doc.assets.get(layer.imageFile ?? '');
      const w = layer.transform.width ?? asset?.width ?? 0;
      const h = layer.transform.height ?? asset?.height ?? 0;
      layer.transform.x = Math.round(this.snapMove(rawX, w, 'x'));
      layer.transform.y = Math.round(this.snapMove(rawY, h, 'y'));
      this.doc.recompose();
      return;
    }

    if (d.mode === 'idle' && this.mode === 'transform') {
      // rotate: angle between start and current pointer around the center
      const angle = Math.atan2(docP.y - d.centerDocY, docP.x - d.centerDocX);
      const delta = (angle - d.startAngle) * (180 / Math.PI);
      layer.transform.rotation = draggedRotation(d.originRotation, delta, mods?.shift === true);
      this.hud = { text: hudAngle(layer.transform.rotation), x: screenX, y: screenY };
      this.doc.recompose();
    }
  }

  pointerUp(): void {
    this.hud = null;
    this.dragCursor = null;
    if (this.pbDrag) {
      const before = this.pbBefore;
      this.pbDrag = null;
      this.pbBefore = null;
      if (before !== null && JSON.stringify(this.doc.manifest) !== before) {
        this.doc.pushManifestHistory(before, '调整渐进模糊线');
      } else {
        this.doc.notify();
      }
      return;
    }
    if (this.float) {
      const f = this.float;
      this.float = null;
      if (f.dx === 0 && f.dy === 0) this.restoreFloat(f);
      else this.doc.pasteFloating(f.layerId, f.canvas, f.dx, f.dy, '移动选区内容', f.cutBefore);
      this.doc.notify();
      return;
    }
    if (this.multiDrag) {
      const d = this.multiDrag;
      this.multiDrag = null;
      this.multiDragKind = null;
      this.multiStart = null;
      const moved = JSON.stringify(this.doc.manifest) !== d.before;
      if (moved) {
        this.doc.pushManifestHistory(d.before, d.targets.length > 1 ? '移动（多层）' : '移动图层');
      } else {
        this.doc.notify();
      }
      return;
    }
    const d = this.drag;
    if (!d) return;
    const moved = JSON.stringify(this.doc.manifest) !== d.before;
    if (moved && d.mode === 'move-drag') {
      const mk = this.doc.activeLayer()?.mask;
      this.doc.pushManifestHistory(d.before, this.moveMaskOnly && mk?.maskLinked === false ? '移动蒙版' : '移动图层');
    // a turn (mode 'idle' — it reads the live move events) is a transform
    // step as much as a scale or a move is: before this it left no undo
    // entry, so a rotation that was committed could not be taken back
    } else if (moved && (d.mode === 'transform' || d.mode === 'idle')) {
      const layer = this.doc.activeLayer();
      const maskTransform = this.moveMaskOnly && layer?.mask?.maskLinked === false && !!layer.mask.maskPlacement;
      this.doc.pushManifestHistory(d.before, maskTransform ? '变换蒙版' : '变换图层');
      // text layers re-render glyphs at the new box resolution (crisp
      // scaling) — the bake happens after the history push so undo walks
      // back to the pre-transform state cleanly. Shape layers do the same
      // with their geometry instead of baked-pixel resampling.
      if (!maskTransform && layer?.text && layer.transform) {
        void this.doc.rerasterizeTextAt(layer.id, { x: d.originX, y: d.originY, width: d.originW, height: d.originH }).catch(() => {});
      }
      if (!maskTransform && layer?.shape && layer.transform) {
        void this.doc.rerasterizeShapeAt(layer.id, { x: d.originX, y: d.originY, width: d.originW, height: d.originH }).catch(() => {});
      }
    } else if (!moved && this.mode === 'move') {
      this.doc.notify();
    }
    if (this.mode === 'move') this.drag = null;
    else this.drag = { ...d, mode: 'transform', startX: d.startX, startY: d.startY }; // keep 'before' for further handle drags
  }

  /** Transform overlay: floating-selection preview + bounding box + handles.
   *  Wired from main.ts drawOverlays — runs in screen space (the float
   *  preview applies the doc transform itself). */
  drawOverlay(ctx: CanvasRenderingContext2D): void {
    if (this.float) {
      ctx.save();
      this.viewport.applyDocTransform(ctx);
      ctx.drawImage(this.float.canvas, this.float.dx, this.float.dy);
      ctx.restore();
    }
    if (this.multi) {
      // union box + handles around the whole multi-selection
      const box = this.multi.box;
      const corners = [
        this.viewport.toScreen(box.x0, box.y0),
        this.viewport.toScreen(box.x1, box.y0),
        this.viewport.toScreen(box.x1, box.y1),
        this.viewport.toScreen(box.x0, box.y1),
      ];
      ctx.strokeStyle = '#1473e6';
      ctx.lineWidth = 1;
      ctx.beginPath();
      corners.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = '#fff';
      for (const c of corners) ctx.fillRect(c.x - 4, c.y - 4, 8, 8);
      return;
    }
    if (this.distort) {
      // warped preview: the layer drawn as two triangles between its own
      // pixel corners and the dragged shape (the commit path swaps in an
      // exact perspective when the shape is convex)
      const layer = this.doc.layers.find((l) => l.id === this.distort!.layerId);
      const img = layer?.imageFile ? this.doc.assets.get(layer.imageFile) : undefined;
      const t = layer?.transform;
      const screen = this.distort.corners.map((p) => this.viewport.toScreen(p.x, p.y));
      if (img && t) {
        const flipX = t.flipX === true;
        const flipY = t.flipY === true;
        const target: Array<{ x: number; y: number }> = [];
        for (const [cx, cy] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
          const u = flipX ? 1 - cx : cx;
          const v = flipY ? 1 - cy : cy;
          target.push(screen[[0, 1, 3, 2][v * 2 + u]]);
        }
        const w = (img as CanvasImageSource & { width: number }).width;
        const h = (img as CanvasImageSource & { height: number }).height;
        const srcC = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
        const halves: Array<[[number, number, number], [number, number, number]]> = [
          [[0, 1, 2], [0, 1, 2]],
          [[0, 2, 3], [0, 2, 3]],
        ];
        ctx.save();
        for (const [si, ti] of halves) {
          const m = affineFrom3(
            [srcC[si[0]], srcC[si[1]], srcC[si[2]]],
            [target[ti[0]], target[ti[1]], target[ti[2]]],
          );
          if (!m) continue;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(target[ti[0]].x, target[ti[0]].y);
          ctx.lineTo(target[ti[1]].x, target[ti[1]].y);
          ctx.lineTo(target[ti[2]].x, target[ti[2]].y);
          ctx.closePath();
          ctx.clip();
          ctx.setTransform(m[0], m[3], m[1], m[4], m[2], m[5]);
          ctx.drawImage(img as CanvasImageSource, 0, 0);
          ctx.restore();
        }
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = '#1473e6';
      ctx.lineWidth = 1;
      ctx.beginPath();
      screen.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = '#fff';
      for (const c of screen) ctx.fillRect(c.x - 4, c.y - 4, 8, 8);
      ctx.restore();
      return;
    }
    if (this.mode !== 'transform') return;
    const corners = this.boxCorners();
    if (!corners || corners.length !== 4) return;
    ctx.save();
    ctx.strokeStyle = '#1473e6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    // the corners come TL, TR, BL, BR: round the sides, not in that order
    BOX_RING.forEach((k, i) => (i === 0 ? ctx.moveTo(corners[k].x, corners[k].y) : ctx.lineTo(corners[k].x, corners[k].y)));
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    for (const c of corners) ctx.fillRect(c.x - 4, c.y - 4, 8, 8);
    ctx.restore();
  }

  get transforming(): boolean {
    return this.mode === 'transform';
  }

  /** The snapshot the transform's open step is undone to: the first
   *  gesture's, kept across the handle drags that follow it and cleared by
   *  Ctrl+Z inside the transform. Null with no step open — a numeric edit of
   *  the options bar then opens one of its own. */
  stepBefore(): string | null {
    return this.drag?.before ?? this.multi?.before ?? null;
  }

  /** Ctrl+Z during transform mode: revert the current step (live drag /
   *  multi / distort) to its entry snapshot and stay in transform mode.
   *  With no step in flight there is nothing of the transform to undo —
   *  the global stack must not be touched (it holds unrelated history). */
  undoTransformStep(): void {
    this.hud = null;
    this.dragCursor = null;
    if (this.distort) {
      const before = this.distort.before;
      this.distort = null;
      this.doc.manifest = JSON.parse(before);
      const active = this.doc.layers.find((l) => l.id === this.doc.activeLayerId);
      if (active) active.visible = true;
      this.doc.recompose();
      return;
    }
    if (this.multiDrag) {
      const before = this.multiDrag.before;
      this.multiDrag = null;
      this.multiDragKind = null;
      this.multiStart = null;
      this.doc.manifest = JSON.parse(before);
      this.doc.recompose();
      return;
    }
    if (this.drag) {
      const before = this.drag.before;
      this.drag = null;
      this.doc.manifest = JSON.parse(before);
      this.doc.recompose();
      return;
    }
    if (this.multi) {
      // entered multi-transform but hasn't dragged: reset the union box
      this.doc.manifest = JSON.parse(this.multi.before);
      this.doc.recompose();
    }
  }

  /** Bakes the distortion: pixels (and a painted mask) resample through the
   *  corner shape, leaving an ordinary axis-aligned layer over the shape's
   *  whole-pixel bounds — Compositor's DistortWarp commit semantics. Undo
   *  restores the transform; like shape/text re-rasterize, the baked PNG
   *  itself is the new baseline. */
  private async commitDistort(): Promise<void> {
    const d = this.distort;
    if (!d) return;
    this.distort = null;
    this.inTransform = false;
    this.mode = 'move';
    this.onStatus('移动');
    // end the preview-hide before the warp's history snapshot
    const active = this.doc.layers.find((l) => l.id === d.layerId);
    if (active) active.visible = true;
    const ok = await applyLayerWarp(this.doc, d.layerId, d.corners, '扭曲');
    if (!ok) {
      this.doc.manifest = JSON.parse(d.before);
      this.doc.recompose();
    }
  }
}
