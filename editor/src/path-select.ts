/**
 * Path Selection (A) + Direct Selection (family cycle) — PS's black and
 * white arrows for vector paths. Path mode: click picks the topmost path
 * layer under the cursor (it becomes active) and dragging translates the
 * WHOLE path. Direct mode: marquee-select anchors, Shift-click to toggle,
 * drag any selected anchor to move them all together (handles follow),
 * drag a segment to move its bounding anchors, Alt+click an anchor to
 * convert smooth ↔ corner, Delete removes the selected anchors. Commits go
 * through the pen tool's bakeAnchors — one undo entry per gesture, and the
 * op surface already reaches the same geometry (updateLayer patches
 * shape.points; the manifest is the API).
 */
import { flattenPathAnchors, type PathAnchor } from './shape.js';
import type { Layer } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import type { PaintTools } from './tools2d.js';

type Drag =
  | { kind: 'path-move'; layerId: string; startDoc: { x: number; y: number }; orig: PathAnchor[]; before: string }
  | { kind: 'anchor-move'; layerId: string; startDoc: { x: number; y: number }; orig: PathAnchor[]; before: string; idxs: number[] }
  | { kind: 'handle'; layerId: string; startDoc: { x: number; y: number }; before: string; idx: number; handle: 'h1' | 'h2' }
  | { kind: 'marquee'; startDoc: { x: number; y: number } };

export class PathSelectTool {
  /** 'path' (A) = whole path; 'direct' (family cycle) = anchors */
  mode: 'path' | 'direct' = 'path';
  /** selected anchor indices (direct mode), on the ACTIVE path layer */
  selected = new Set<number>();
  /** live marquee rect in doc space, for the chrome overlay */
  marquee: { x: number; y: number; w: number; h: number } | null = null;
  private drag: Drag | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly engine: PaintTools,
  ) {}

  /** all path layers' flattened outlines, for hit-testing and picking */
  private pathLayers(): Array<{ layer: Layer; flat: Array<{ x: number; y: number }> }> {
    const out: Array<{ layer: Layer; flat: Array<{ x: number; y: number }> }> = [];
    for (const l of [...this.doc.layers].reverse()) {
      if (l.isGroup || l.kind !== 'image' || l.shape?.kind !== 'path' || !l.shape.points?.length) continue;
      out.push({ layer: l, flat: flattenPathAnchors(this.anchorsOf(l)) });
    }
    return out;
  }

  /** one layer's anchors in DOC space (docAnchors' math for any layer) */
  private anchorsOf(l: Layer): PathAnchor[] {
    const shape = l.shape!;
    const t = l.transform!;
    const tw = t.width ?? shape.x1;
    const th = t.height ?? shape.y1;
    const sx = tw / (shape.x1 || tw);
    const sy = th / (shape.y1 || th);
    return shape.points!.map((a) => ({
      x: (t.x ?? 0) + a.x * sx,
      y: (t.y ?? 0) + a.y * sy,
      ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
      ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
    }));
  }

  private hitAnchor(anchors: PathAnchor[], p: { x: number; y: number }): number {
    for (let i = 0; i < anchors.length; i++) {
      if (Math.hypot(p.x - anchors[i].x, p.y - anchors[i].y) <= 8) return i;
    }
    return -1;
  }

  private hitHandle(anchors: PathAnchor[], p: { x: number; y: number }): { idx: number; handle: 'h1' | 'h2' } | null {
    for (let i = 0; i < anchors.length; i++) {
      for (const key of ['h1', 'h2'] as const) {
        const h = anchors[i][key];
        if (h && Math.hypot(p.x - h.x, p.y - h.y) <= 7) return { idx: i, handle: key };
      }
    }
    return null;
  }

  /** segment index whose flattened outline is within 6 px of p */
  private hitSegment(anchors: PathAnchor[], p: { x: number; y: number }): number {
    const flat = flattenPathAnchors(anchors);
    for (let i = 1; i < flat.length; i++) {
      const a = flat[i - 1];
      const b = flat[i];
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const l2 = vx * vx + vy * vy || 1;
      const tt = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
      if (Math.hypot(p.x - a.x - vx * tt, p.y - a.y - vy * tt) <= 6) {
        // flat index → original segment (the pen's walk)
        let seg = 0;
        let remaining = i - 1;
        while (seg < anchors.length - 1 && remaining > 0) {
          const straight = !anchors[seg].h2 && !anchors[seg + 1].h1;
          remaining -= straight ? 1 : 4;
          if (remaining > 0) seg++;
        }
        return seg;
      }
    }
    return -1;
  }

  pointerDown(p: { x: number; y: number }, alt: boolean, shift: boolean): boolean {
    this.marquee = null;
    if (this.mode === 'path') {
      // pick the topmost path under the cursor; drag translates it whole
      for (const { layer, flat } of this.pathLayers()) {
        for (let i = 1; i < flat.length; i++) {
          const a = flat[i - 1];
          const b = flat[i];
          const vx = b.x - a.x;
          const vy = b.y - a.y;
          const l2 = vx * vx + vy * vy || 1;
          const tt = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
          if (Math.hypot(p.x - a.x - vx * tt, p.y - a.y - vy * tt) <= 6) {
            this.doc.activeLayerId = layer.id;
            this.selected.clear();
            this.drag = { kind: 'path-move', layerId: layer.id, startDoc: p, orig: this.anchorsOf(layer), before: this.doc.snapshot() };
            return true;
          }
        }
      }
      this.selected.clear();
      return false;
    }
    // direct mode
    const got = this.engine.docAnchors();
    if (!got) return false;
    const { layer, anchors } = got;
    const before = this.doc.snapshot();
    const handle = this.hitHandle(anchors, p);
    if (handle) {
      this.drag = { kind: 'handle', layerId: layer.id, startDoc: p, before, idx: handle.idx, handle: handle.handle };
      return true;
    }
    const ai = this.hitAnchor(anchors, p);
    if (ai >= 0) {
      if (alt) {
        this.convertPoint(layer.id, anchors, ai, before);
        return true;
      }
      if (shift) {
        if (this.selected.has(ai)) this.selected.delete(ai);
        else this.selected.add(ai);
        return true;
      }
      if (!this.selected.has(ai)) {
        this.selected.clear();
        this.selected.add(ai);
      }
      this.drag = {
        kind: 'anchor-move', layerId: layer.id, startDoc: p, before,
        orig: anchors.map((a) => ({ ...a, ...(a.h1 ? { h1: { ...a.h1 } } : {}), ...(a.h2 ? { h2: { ...a.h2 } } : {}) })),
        idxs: [...this.selected],
      };
      return true;
    }
    const seg = this.hitSegment(anchors, p);
    if (seg >= 0 && !shift) {
      // dragging a segment moves its two bounding anchors (PS reshapes
      // the curve by dragging it; moving both ends is the v1 approximation)
      this.selected.clear();
      this.selected.add(seg);
      this.selected.add(seg + 1);
      this.drag = {
        kind: 'anchor-move', layerId: layer.id, startDoc: p, before,
        orig: anchors.map((a) => ({ ...a, ...(a.h1 ? { h1: { ...a.h1 } } : {}), ...(a.h2 ? { h2: { ...a.h2 } } : {}) })),
        idxs: [seg, seg + 1],
      };
      return true;
    }
    // empty space: marquee (shift = additive)
    if (!shift) this.selected.clear();
    this.drag = { kind: 'marquee', startDoc: p };
    return true;
  }

  pointerMove(p: { x: number; y: number }): void {
    const d = this.drag;
    if (!d) return;
    const dx = p.x - d.startDoc.x;
    const dy = p.y - d.startDoc.y;
    if (d.kind === 'marquee') {
      this.marquee = {
        x: Math.min(d.startDoc.x, p.x),
        y: Math.min(d.startDoc.y, p.y),
        w: Math.abs(dx),
        h: Math.abs(dy),
      };
      return;
    }
    const got = this.engine.docAnchors();
    if (!got || got.layer.id !== d.layerId) return;
    if (d.kind === 'path-move' || d.kind === 'anchor-move') {
      const idxs = d.kind === 'path-move' ? d.orig.map((_, i) => i) : d.idxs;
      this.setAnchors(
        d.layerId,
        d.orig.map((a: PathAnchor, i: number) => (idxs.includes(i)
          ? {
              x: a.x + dx,
              y: a.y + dy,
              ...(a.h1 ? { h1: { x: a.h1.x + dx, y: a.h1.y + dy } } : {}),
              ...(a.h2 ? { h2: { x: a.h2.x + dx, y: a.h2.y + dy } } : {}),
            }
          : a)),
      );
    } else {
      // symmetric handle pull (the pen's live math, anchor fixed)
      this.setAnchors(
        d.layerId,
        got.anchors.map((a: PathAnchor, i: number) => {
          if (i !== d.idx) return a;
          const cur = got.anchors[i];
          const h = { x: p.x, y: p.y };
          const dxh = h.x - cur.x;
          const dyh = h.y - cur.y;
          return d.handle === 'h2'
            ? { ...a, h2: h, h1: { x: cur.x - dxh, y: cur.y - dyh } }
            : { ...a, h1: h, h2: { x: cur.x - dxh, y: cur.y - dyh } };
        }),
      );
    }
  }

  async pointerUp(p: { x: number; y: number }): Promise<void> {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const dx = p.x - d.startDoc.x;
    const dy = p.y - d.startDoc.y;
    if (d.kind === 'marquee') {
      const m = this.marquee;
      this.marquee = null;
      const got = this.engine.docAnchors();
      if (m && got && (m.w > 2 || m.h > 2)) {
        got.anchors.forEach((a: PathAnchor, i: number) => {
          if (a.x >= m.x && a.x <= m.x + m.w && a.y >= m.y && a.y <= m.y + m.h) this.selected.add(i);
        });
      }
      return;
    }
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && d.kind !== 'handle') return; // a click, not a drag
    const got = this.engine.docAnchors();
    if (!got || got.layer.id !== d.layerId) return;
    await this.engine.bakeAnchors(d.layerId, got.anchors, d.kind === 'path-move' ? '移动路径' : d.kind === 'anchor-move' ? '移动锚点' : '拖动手柄', d.before);
  }

  /** Alt+click: smooth ↔ corner (corner = strip handles; smooth = symmetric
   *  handles along the neighbours' tangent, a third of the way out) */
  private convertPoint(layerId: string, anchors: PathAnchor[], idx: number, before: string): void {
    const a = anchors[idx];
    const n = anchors.length;
    // closed paths wrap — the last anchor's next is the first
    const prev = anchors[(idx - 1 + n) % n];
    const next = anchors[(idx + 1) % n];
    let out = anchors;
    if (a.h1 || a.h2) {
      out = anchors.map((q, i) => (i === idx ? { x: q.x, y: q.y } : q));
    } else if (prev && next) {
      const len = Math.min(Math.hypot(next.x - prev.x, next.y - prev.y) / 3, 60);
      const nx = (next.x - prev.x) / (Math.hypot(next.x - prev.x, next.y - prev.y) || 1);
      const ny = (next.y - prev.y) / (Math.hypot(next.x - prev.x, next.y - prev.y) || 1);
      out = anchors.map((q, i) => (i === idx
        ? { x: q.x, y: q.y, h1: { x: q.x - nx * len, y: q.y - ny * len }, h2: { x: q.x + nx * len, y: q.y + ny * len } }
        : q));
    }
    void this.engine.bakeAnchors(layerId, out, '转换锚点', before);
  }

  /** Delete: remove the selected anchors (a path keeps ≥ 3, like the pen) */
  async deleteSelected(): Promise<boolean> {
    if (this.mode !== 'direct' || !this.selected.size) return false;
    const got = this.engine.docAnchors();
    if (!got) return false;
    if (got.anchors.length - this.selected.size < 3) return false;
    const before = this.doc.snapshot();
    const next = got.anchors.filter((_: PathAnchor, i: number) => !this.selected.has(i));
    this.selected.clear();
    await this.engine.bakeAnchors(got.layer.id, next, '删除锚点', before);
    return true;
  }

  /** live geometry write into the layer's local points (applyAnchorEdit's
   *  mapping), then recompose */
  private setAnchors(layerId: string, docAnchors: PathAnchor[]): void {
    const l = this.doc.layers.find((x) => x.id === layerId);
    const shape = l?.shape;
    const t = l?.transform;
    if (!l || shape?.kind !== 'path' || !shape.points || !t) return;
    const tw = t.width ?? 1;
    const th = t.height ?? 1;
    const sx = (shape.x1 || tw) / tw;
    const sy = (shape.y1 || th) / th;
    shape.points = docAnchors.map((a) => ({
      x: (a.x - (t.x ?? 0)) * sx,
      y: (a.y - (t.y ?? 0)) * sy,
      ...(a.h1 ? { h1: { x: (a.h1.x - (t.x ?? 0)) * sx, y: (a.h1.y - (t.y ?? 0)) * sy } } : {}),
      ...(a.h2 ? { h2: { x: (a.h2.x - (t.x ?? 0)) * sx, y: (a.h2.y - (t.y ?? 0)) * sy } } : {}),
    }));
    this.doc.notify();
  }
}
