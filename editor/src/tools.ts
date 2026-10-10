/**
 * Pointer tools. Move (V): drag picks the topmost layer under the cursor and
 * offsets its transform, one undo entry per drag. Transform (Ctrl+T): screen-
 * space handles around the active layer — corner drag scales (layer-local
 * frame), drag inside moves, drag outside rotates; Enter commits, Esc
 * restores the pre-transform snapshot.
 */
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';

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
}

const HANDLE_HIT = 7; // screen px around a corner handle

export class Tools {
  mode: 'move' | 'transform' = 'move';
  private inTransform = false;
  private drag: DragState | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly onStatus: (text: string) => void,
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
    const layer = this.doc.activeLayer();
    if (!layer || layer.kind !== 'image' || !layer.transform) return;
    this.mode = 'transform';
    this.inTransform = true;
    this.doc.notify();
  }

  commitTransform(): void {
    if (!this.inTransform) return;
    this.inTransform = false;
    this.mode = 'move';
    this.onStatus('移动');
    this.doc.notify();
  }

  cancelTransform(restore = true): void {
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

  private layerGeometry(): { w: number; h: number; cx: number; cy: number } | null {
    const layer = this.doc.activeLayer();
    if (!layer || layer.kind !== 'image' || !layer.transform) return null;
    const asset = this.doc.assets.get(layer.imageFile ?? '');
    const t = layer.transform!;
    const w = t.width ?? asset?.width ?? 0;
    const h = t.height ?? asset?.height ?? 0;
    return { w, h, cx: (t.x ?? 0) + w / 2, cy: (t.y ?? 0) + h / 2 };
  }

  pointerDown(screenX: number, screenY: number, button: number): void {
    if (button !== 0 || !this.doc.manifest) return;
    const docP = this.viewport.toDoc(screenX, screenY);

    if (this.mode === 'move') {
      const hitId = this.viewport.layerAt(docP.x, docP.y);
      if (!hitId) return;
      this.doc.activeLayerId = hitId;
      const layer = this.doc.activeLayer()!;
      const g = this.layerGeometry();
      if (!g || !layer.transform) return;
      this.drag = {
        mode: 'move-drag',
        startX: docP.x,
        startY: docP.y,
        originX: layer.transform.x ?? 0,
        originY: layer.transform.y ?? 0,
        originW: g.w,
        originH: g.h,
        originRotation: layer.transform.rotation ?? 0,
        centerDocX: g.cx,
        centerDocY: g.cy,
        startAngle: 0,
        before: this.doc.snapshot(),
        handle: null,
      };
      return;
    }

    if (this.mode === 'transform') {
      const g = this.layerGeometry();
      if (!g) return;
      const corners = this.doc.activeLayer()!.transform!;
      const before = this.drag?.before ?? this.doc.snapshot();
      // corner handles in screen space
      const a = ((corners.rotation ?? 0) * Math.PI) / 180;
      const cos = Math.cos(a), sin = Math.sin(a);
      const screenCorners = [-1, 1].flatMap((sy) => [-1, 1].map((sx) => {
        const lx = (sx * g.w * cos - sy * g.h * sin) / 2;
        const ly = (sx * g.w * sin + sy * g.h * cos) / 2;
        return this.viewport.toScreen(g.cx + lx, g.cy + ly);
      }));
      let handle: number | null = null;
      screenCorners.forEach((c, i) => {
        if (Math.abs(c.x - screenX) <= HANDLE_HIT && Math.abs(c.y - screenY) <= HANDLE_HIT) handle = i;
      });
      const insideDoc = this.viewport.layerAt(docP.x, docP.y) === this.doc.activeLayerId;
      this.drag = {
        mode: 'transform',
        startX: docP.x,
        startY: docP.y,
        originX: corners.x ?? 0,
        originY: corners.y ?? 0,
        originW: corners.width ?? g.w,
        originH: corners.height ?? g.h,
        originRotation: corners.rotation ?? 0,
        centerDocX: g.cx,
        centerDocY: g.cy,
        startAngle: Math.atan2(docP.y - g.cy, docP.x - g.cx),
        before,
        handle,
      };
      if (!insideDoc && handle === null) this.drag.mode = 'idle'; // rotate uses live move events
    }
  }

  pointerMove(screenX: number, screenY: number): void {
    const d = this.drag;
    if (!d) return;
    const docP = this.viewport.toDoc(screenX, screenY);
    const layer = this.doc.activeLayer();
    if (!layer || !layer.transform) return;

    if (d.mode === 'move-drag') {
      layer.transform.x = Math.round(d.originX + docP.x - d.startX);
      layer.transform.y = Math.round(d.originY + docP.y - d.startY);
      this.doc.recompose();
      return;
    }

    if (d.mode === 'transform' && d.handle !== null) {
      // scale in the layer-local (unrotated) frame: size = distance from
      // center, doubled; center stays fixed
      const a = (-d.originRotation * Math.PI) / 180;
      const vx = docP.x - d.centerDocX;
      const vy = docP.y - d.centerDocY;
      const lx = vx * Math.cos(a) - vy * Math.sin(a);
      const ly = vx * Math.sin(a) + vy * Math.cos(a);
      const w = Math.max(8, Math.round(Math.abs(lx) * 2));
      const h = Math.max(8, Math.round(Math.abs(ly) * 2));
      layer.transform.width = w;
      layer.transform.height = h;
      layer.transform.x = Math.round(d.centerDocX - w / 2);
      layer.transform.y = Math.round(d.centerDocY - h / 2);
      this.doc.recompose();
      return;
    }

    if (d.mode === 'idle' && this.mode === 'transform') {
      // rotate: angle between start and current pointer around the center
      const angle = Math.atan2(docP.y - d.centerDocY, docP.x - d.centerDocX);
      const delta = (angle - d.startAngle) * (180 / Math.PI);
      layer.transform.rotation = Math.round((d.originRotation + delta) * 10) / 10;
      this.doc.recompose();
    }
  }

  pointerUp(): void {
    const d = this.drag;
    if (!d) return;
    const moved = JSON.stringify(this.doc.manifest) !== d.before;
    if (moved && d.mode === 'move-drag') {
      this.doc.pushManifestHistory(d.before, '移动图层');
    } else if (moved && d.mode === 'transform') {
      this.doc.pushManifestHistory(d.before, '变换图层');
    } else if (!moved && this.mode === 'move') {
      this.doc.notify();
    }
    if (this.mode === 'move') this.drag = null;
    else this.drag = { ...d, mode: 'transform', startX: d.startX, startY: d.startY }; // keep 'before' for further handle drags
  }

  /** Transform overlay: bounding box + handles in screen space. */
  drawOverlay(ctx: CanvasRenderingContext2D): void {
    if (this.mode !== 'transform') return;
    const corners = this.viewport.layerCornersScreen();
    if (!corners || corners.length !== 4) return;
    ctx.save();
    ctx.strokeStyle = '#1473e6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    corners.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    for (const c of corners) ctx.fillRect(c.x - 4, c.y - 4, 8, 8);
    ctx.restore();
  }

  get transforming(): boolean {
    return this.mode === 'transform';
  }
}
