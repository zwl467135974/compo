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
import { flattenPathAnchors, shapeSubpaths, hitSubpathSegment, type PathAnchor } from './shape.js';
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

  /** all path layers' flattened outlines (per subpath), for hit-testing and
   *  picking */
  private pathLayers(): Array<{ layer: Layer; flat: Array<{ x: number; y: number }> }> {
    const out: Array<{ layer: Layer; flat: Array<{ x: number; y: number }> }> = [];
    for (const l of [...this.doc.layers].reverse()) {
      if (l.isGroup || l.kind !== 'image' || l.shape?.kind !== 'path' || !(l.shape.points?.length || l.shape.subpaths?.length)) continue;
      out.push({ layer: l, flat: shapeSubpaths(l.shape).flatMap((s) => flattenPathAnchors(this.mapToDoc(l, s.points))) });
    }
    return out;
  }

  /** one layer's local anchors mapped to DOC space */
  private mapToDoc(l: Layer, points: PathAnchor[]): PathAnchor[] {
    const shape = l.shape!;
    const t = l.transform!;
    const tw = t.width ?? shape.x1;
    const th = t.height ?? shape.y1;
    const sx = tw / (shape.x1 || tw);
    const sy = th / (shape.y1 || th);
    return points.map((a) => ({
      x: (t.x ?? 0) + a.x * sx,
      y: (t.y ?? 0) + a.y * sy,
      ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
      ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
    }));
  }

  /** one layer's anchors in DOC space (docAnchors' math for any layer) */
  private anchorsOf(l: Layer): PathAnchor[] {
    return shapeSubpaths(l.shape!).flatMap((s) => this.mapToDoc(l, s.points));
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

  /** the two anchor indices of the segment whose flattened outline is within
   *  6 px of p (the pair never spans two subpaths) */
  private hitSegment(anchors: PathAnchor[], subs: number[], p: { x: number; y: number }): [number, number] | null {
    const hit = hitSubpathSegment(anchors, subs, p);
    if (!hit) return null;
    const subLen = subs.filter((s) => s === subs[hit.base]).length;
    return [hit.base + hit.seg, hit.seg + 1 < subLen ? hit.base + hit.seg + 1 : hit.base];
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
    const { layer, anchors, subs } = got;
    const before = this.doc.snapshot();
    const handle = this.hitHandle(anchors, p);
    if (handle) {
      this.drag = { kind: 'handle', layerId: layer.id, startDoc: p, before, idx: handle.idx, handle: handle.handle };
      return true;
    }
    const ai = this.hitAnchor(anchors, p);
    if (ai >= 0) {
      if (alt) {
        this.convertPoint(layer.id, anchors, subs, ai, before);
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
    const seg = this.hitSegment(anchors, subs, p);
    if (seg && !shift) {
      // dragging a segment moves its two bounding anchors (PS reshapes
      // the curve by dragging it; moving both ends is the v1 approximation)
      this.selected.clear();
      this.selected.add(seg[0]);
      this.selected.add(seg[1]);
      this.drag = {
        kind: 'anchor-move', layerId: layer.id, startDoc: p, before,
        orig: anchors.map((a) => ({ ...a, ...(a.h1 ? { h1: { ...a.h1 } } : {}), ...(a.h2 ? { h2: { ...a.h2 } } : {}) })),
        idxs: [seg[0], seg[1]],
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
        got.subs,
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
    await this.engine.bakeAnchors(d.layerId, got.anchors, d.kind === 'path-move' ? '移动路径' : d.kind === 'anchor-move' ? '移动锚点' : '拖动手柄', d.before, got.subs);
  }

  /** Alt+click: smooth ↔ corner (corner = strip handles; smooth = symmetric
   *  handles along the neighbours' tangent, a third of the way out — the
   *  neighbours are the anchor's own subpath's, wrapping inside it) */
  private convertPoint(layerId: string, anchors: PathAnchor[], subs: number[], idx: number, before: string): void {
    const a = anchors[idx];
    const same = anchors.map((_, k) => k).filter((k) => subs[k] === subs[idx]);
    const pos = same.indexOf(idx);
    const prev = anchors[same[(pos - 1 + same.length) % same.length]];
    const next = anchors[same[(pos + 1) % same.length]];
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
    void this.engine.bakeAnchors(layerId, out, '转换锚点', before, subs);
  }

  /** Delete: remove the selected anchors (a lone path keeps ≥ 3 like the pen;
   *  with subpaths, a subpath falling below 3 drops whole — bakeAnchors'
   *  rule) */
  async deleteSelected(): Promise<boolean> {
    if (this.mode !== 'direct' || !this.selected.size) return false;
    const got = this.engine.docAnchors();
    if (!got) return false;
    const lone = new Set(got.subs).size <= 1;
    if (lone && got.anchors.length - this.selected.size < 3) return false;
    const keepIdx = got.anchors.map((_, i) => i).filter((i) => !this.selected.has(i));
    if (!lone) {
      // every subpath would vanish → refuse (a shape layer needs ink)
      const left = new Set(keepIdx.map((i) => got.subs[i]));
      const perSub = new Map<number, number>();
      keepIdx.forEach((i) => perSub.set(got.subs[i], (perSub.get(got.subs[i]) ?? 0) + 1));
      const survivors = [...left].filter((s) => (perSub.get(s) ?? 0) >= 3);
      if (survivors.length === 0) return false;
    }
    const before = this.doc.snapshot();
    const next = keepIdx.map((i) => got.anchors[i]);
    const nextS = keepIdx.map((i) => got.subs[i]);
    this.selected.clear();
    await this.engine.bakeAnchors(got.layer.id, next, '删除锚点', before, nextS);
    return true;
  }

  /** live geometry write into the layer's local anchors (applyAnchorEdit's
   *  mapping), then recompose — subpath layers regroup into their subpaths */
  private setAnchors(layerId: string, docAnchors: PathAnchor[], subs?: number[]): void {
    const l = this.doc.layers.find((x) => x.id === layerId);
    const shape = l?.shape;
    const t = l?.transform;
    if (!l || shape?.kind !== 'path' || !t || !(shape.points?.length || shape.subpaths?.length)) return;
    const tw = t.width ?? 1;
    const th = t.height ?? 1;
    const sx = (shape.x1 || tw) / tw;
    const sy = (shape.y1 || th) / th;
    const toLocal = (a: PathAnchor): PathAnchor => ({
      x: (a.x - (t.x ?? 0)) * sx,
      y: (a.y - (t.y ?? 0)) * sy,
      ...(a.h1 ? { h1: { x: (a.h1.x - (t.x ?? 0)) * sx, y: (a.h1.y - (t.y ?? 0)) * sy } } : {}),
      ...(a.h2 ? { h2: { x: (a.h2.x - (t.x ?? 0)) * sx, y: (a.h2.y - (t.y ?? 0)) * sy } } : {}),
    });
    if (subs && subs.length === docAnchors.length && shape.subpaths && Math.max(...subs) > 0) {
      shape.subpaths = shape.subpaths.map((s, i) => ({
        op: s.op,
        points: docAnchors.filter((_, k) => subs[k] === i).map(toLocal),
      }));
    } else if (shape.subpaths && shape.subpaths.length === 1) {
      shape.subpaths[0].points = docAnchors.map(toLocal);
    } else {
      shape.points = docAnchors.map(toLocal);
    }
    this.doc.notify();
  }
}
