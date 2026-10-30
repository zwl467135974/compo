/**
 * Pure shape rasterizer — the single source of shape geometry: the shape
 * tool's first draw, the shape-edit dialog's re-rasterization and the
 * document's post-transform re-raster all go through here, so they can't
 * drift apart. No DOM imports: this module is safe for workers and Node
 * tests too (the text rasterizer in text-tool.ts follows the same split).
 */
import type { LayerShape, PathAnchor, ShapeSubpath, ShapeStrokeSpec } from '../../src/types.js';
import { flattenPathAnchors, rasterizeSubpathsCoverage } from '../../src/paint/pathfill.js';

export type { PathAnchor } from '../../src/types.js';
export { flattenPathAnchors } from '../../src/paint/pathfill.js';

/** Stroke coverage of a flattened closed boundary: per-segment distance
 *  field (round caps per segment → round joins), dash phase carried along
 *  the boundary arc (dashed 3w/2w, dotted 0.5w disc/2w — the line shape's
 *  pattern). Binary, same contract as the fill kernel. */
function strokeCoverage(boundary: Array<{ x: number; y: number }>, W: number, H: number, spec: ShapeStrokeSpec): Uint8Array {
  const cov = new Uint8Array(W * H);
  const lw = Math.min(500, Math.max(1, spec.width));
  const half = lw / 2;
  const style = spec.style ?? 'solid';
  let phase = 0; // arc length consumed so far (dash continuity)
  const n = boundary.length;
  for (let s = 0; s < n; s++) {
    const a = boundary[s];
    const b = boundary[(s + 1) % n];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const l2 = vx * vx + vy * vy;
    if (l2 === 0) continue;
    const len = Math.sqrt(l2);
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - half - 1));
    const x1 = Math.min(W - 1, Math.ceil(Math.max(a.x, b.x) + half + 1));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - half - 1));
    const y1 = Math.min(H - 1, Math.ceil(Math.max(a.y, b.y) + half + 1));
    const on = style === 'dashed' ? Math.max(4, lw * 3) : Math.max(1, lw * 0.5);
    const off = style === 'dashed' ? Math.max(3, lw * 2) : Math.max(3, lw * 2);
    const seg = style === 'solid' ? 0 : on + off;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - a.x;
        const dy = y + 0.5 - a.y;
        const tRaw = (dx * vx + dy * vy) / l2;
        const t = Math.max(0, Math.min(1, tRaw));
        const cx = a.x + vx * t;
        const cy = a.y + vy * t;
        if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > half * half) continue;
        if (style !== 'solid') {
          // dash gate by arc position (t=1 endpoint disc closes dotted spans)
          const sAt = phase + t * len;
          const p = ((sAt % seg) + seg) % seg;
          const atEnd = tRaw > 1 || (t === 1 && Math.hypot(x + 0.5 - b.x, y + 0.5 - b.y) <= half);
          if (p > on && !atEnd) continue;
        }
        cov[y * W + x] = 1;
      }
    }
    phase += len;
  }
  return cov;
}

/** A path shape's subpaths, normalized: the `points` shorthand reads as one
 *  combine subpath. All anchor editing works on this flat view. */
export function shapeSubpaths(shape: LayerShape): ShapeSubpath[] {
  return shape.subpaths ?? (shape.points ? [{ op: 'combine', points: shape.points }] : []);
}

/** Flattened local anchors + per-anchor subpath index (the editing view). */
export function flatShapeAnchors(shape: LayerShape): { points: PathAnchor[]; subs: number[] } {
  const subsL = shapeSubpaths(shape);
  const points: PathAnchor[] = [];
  const subs: number[] = [];
  subsL.forEach((s, i) => {
    s.points.forEach((a) => {
      points.push(a);
      subs.push(i);
    });
  });
  return { points, subs };
}

/** Hit-test a point against every subpath's flattened outline (6 px). On a
 *  hit returns the segment index WITHIN its subpath and that subpath's base
 *  (global) anchor index — insert/delete stay inside their own subpath, and
 *  subpath boundaries are never phantom segments. */
export function hitSubpathSegment(
  anchors: PathAnchor[],
  subs: number[],
  p: { x: number; y: number },
): { seg: number; base: number } | null {
  const subCount = subs.length ? Math.max(...subs) + 1 : 0;
  for (let s = 0; s < subCount; s++) {
    const idxs: number[] = [];
    for (let i = 0; i < anchors.length; i++) if (subs[i] === s) idxs.push(i);
    const subAnchors = idxs.map((i) => anchors[i]);
    if (subAnchors.length < 2) continue;
    const flat = flattenPathAnchors(subAnchors);
    for (let i = 1; i < flat.length; i++) {
      const a = flat[i - 1];
      const b = flat[i];
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const l2 = vx * vx + vy * vy || 1;
      const tt = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
      if (Math.hypot(p.x - a.x - vx * tt, p.y - a.y - vy * tt) <= 6) {
        // flat index → original segment within this subpath (the pen's walk)
        let seg = 0;
        let remaining = i - 1;
        while (seg < subAnchors.length - 1 && remaining > 0) {
          const straight = !subAnchors[seg].h2 && !subAnchors[seg + 1].h1;
          remaining -= straight ? 1 : 4;
          if (remaining > 0) seg++;
        }
        return { seg, base: idxs[0] };
      }
    }
  }
  return null;
}

/** Figma's cubic–arc–cubic corner construction at `smoothing` (Compositor
 *  1.5.3's smoothedRectangle): the boundary polyline in the corner-local
 *  frame — corner at origin, shape interior toward −x/+y — as x,y pairs
 *  running from (−reach, 0) to (0, reach), monotone in x. */
export function squircleCorner(smoothing: number, r: number): Float64Array {
  const reach = (1 + smoothing) * r;
  const angle = smoothing * Math.PI / 4;
  const tangent = r * Math.tan(angle / 2);
  const c = tangent * Math.cos(angle);
  const d = tangent * Math.sin(angle);
  const arcLength = r * Math.SQRT2 * Math.sin((1 - smoothing) * Math.PI / 4);
  const b = (reach - arcLength - c - d) / 3;
  const a = 2 * b;
  const pts: number[] = [-reach, 0];
  const cubic = (p0: number[], p1: number[], p2: number[], p3: number[], steps: number): void => {
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      pts.push(
        u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
      );
    }
  };
  cubic([-reach, 0], [-reach + a, 0], [-reach + a + b, 0], [-reach + a + b + c, d], 8);
  const sweep = Math.PI / 2 - 2 * angle;
  for (let i = 1; i <= 12; i++) {
    const th = -Math.PI / 2 + angle + sweep * i / 12;
    pts.push(-r + r * Math.cos(th), r + r * Math.sin(th));
  }
  const arcEnd = [-r + r * Math.cos(-angle), r + r * Math.sin(-angle)];
  cubic(arcEnd, [0, reach - a - b], [0, reach - a], [0, reach], 8);
  return new Float64Array(pts);
}

/** Boundary y at x over a monotone-x polyline of x,y pairs. */
export function polylineYAt(poly: Float64Array, x: number): number {
  for (let i = 2; i < poly.length; i += 2) {
    if (x <= poly[i]) {
      const x0 = poly[i - 2], y0 = poly[i - 1], x1 = poly[i], y1 = poly[i + 1];
      return x1 === x0 ? y0 : y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return poly[poly.length - 1];
}

/** de Casteljau split of one closed-path segment at parameter t: inserts a
 *  smooth anchor and gives BOTH halves proper handles, so inserting on a
 *  curved segment never flattens it. Returns null for straight segments
 *  (callers insert a plain anchor at the projected point). */
export function splitSegmentAt(
  anchors: PathAnchor[],
  segIdx: number,
  t = 0.5,
): { anchors: PathAnchor[]; insertAt: number } | null {
  const a = anchors[segIdx];
  const b = anchors[(segIdx + 1) % anchors.length];
  const c1 = a.h2 ?? a;
  const c2 = b.h1 ?? b;
  if (c1 === a && c2 === b) return null;
  const lerp = (p: { x: number; y: number }, q: { x: number; y: number }, k: number) => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });
  const m01 = lerp(a, c1, t), m12 = lerp(c1, c2, t), m23 = lerp(c2, b, t);
  const m012 = lerp(m01, m12, t), m123 = lerp(m12, m23, t);
  const hit = lerp(m012, m123, t);
  const first = { x: a.x, y: a.y, ...(a.h1 ? { h1: { ...a.h1 } } : {}), h2: m012 };
  const mid = { x: hit.x, y: hit.y, h1: m012, h2: m123 };
  const second = { x: b.x, y: b.y, h1: m123, ...(b.h2 ? { h2: { ...b.h2 } } : {}) };
  const out = [...anchors];
  out.splice(segIdx, 2, first, mid, second);
  return { anchors: out, insertAt: segIdx + 1 };
}

export function rasterizeShapePixels(data: Uint8ClampedArray, W: number, H: number, shape: LayerShape): void {
  const [r, g, b] = shape.color;
  const { kind, x0, y0, x1, y1 } = shape;
  const radius = kind === 'roundrect' ? shape.radius ?? 12 : 0;
  // squircle corners: smoothing backs off as the corners run out of room,
  // keeping the requested radius (radius 0 disables it entirely)
  const rr0 = Math.min(radius, (x1 - x0) / 2, (y1 - y0) / 2);
  const smoothing = shape.smooth === true && rr0 > 0
    ? Math.min(0.6, Math.max(0, Math.min(x1 - x0, y1 - y0) / (2 * rr0) - 1)) : 0;
  const squircle = smoothing > 0 ? squircleCorner(smoothing, rr0) : null;
  const reach = (1 + smoothing) * rr0;
  // 'path' renders through the shared subpath kernel — `points` is the
  // single-subpath shorthand, combined as the (implicit) first subpath;
  // empty geometry paints nothing (loader forbids it; stay tolerant)
  const isPath = kind === 'path';
  const pathCov = isPath
    ? rasterizeSubpathsCoverage(
      shape.subpaths ?? (shape.points ? [{ op: 'combine' as const, points: shape.points }] : []),
      W, H)
    : null;
  // the shape stroke (PS 图层 › 描边): a distance band around every
  // subpath's flattened boundary, dash phase restarting per subpath (PS
  // restarts each path component); the fill/stroke combine runs per align
  const strokeSpec = isPath ? shape.stroke : undefined;
  let strokeCov: Uint8Array | null = null;
  if (strokeSpec && isPath) {
    strokeCov = new Uint8Array(W * H);
    for (const sub of shapeSubpaths(shape)) {
      const cov = strokeCoverage(flattenPathAnchors(sub.points), W, H, strokeSpec);
      for (let i = 0; i < cov.length; i++) if (cov[i]) strokeCov[i] = 1;
    }
  }
  const [sr, sg, sb] = strokeSpec ? strokeSpec.color : [0, 0, 0];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5;
      const dy = y + 0.5;
      let inside = false;
      let strokePx = false;
      if (isPath) {
        const fill = pathCov !== null && pathCov[y * W + x] > 0;
        const stk = strokeCov !== null && strokeCov[y * W + x] > 0;
        if (!strokeCov) {
          inside = fill;
        } else {
          const align = strokeSpec!.align ?? 'center';
          // inside: the band only recolours (it is clipped to the fill);
          // outside/center: the band extends coverage past the boundary
          inside = align === 'inside' ? fill : fill || stk;
          strokePx = align === 'outside' ? stk && !fill : stk && (align !== 'inside' || fill);
        }
      } else if (kind === 'rect') {
        inside = dx >= x0 && dx <= x1 && dy >= y0 && dy <= y1;
      } else if (kind === 'roundrect') {
        const rr = rr0;
        const cx = Math.min(Math.max(dx, x0 + rr), x1 - rr);
        const cy = Math.min(Math.max(dy, y0 + rr), y1 - rr);
        // rect containment first: the band clauses alone would paint past
        // the shape when the raster is larger than the shape's own box
        const circular = dx >= x0 && dx <= x1 && dy >= y0 && dy <= y1
          && ((dx - cx) ** 2 + (dy - cy) ** 2 <= rr * rr || (dx >= x0 + rr && dx <= x1 - rr) || (dy >= y0 + rr && dy <= y1 - rr));
        if (!squircle) {
          inside = circular;
        } else {
          inside = dx >= x0 && dx <= x1 && dy >= y0 && dy <= y1;
          if (inside) {
            const mx = Math.min(dx - x0, x1 - dx), my = Math.min(dy - y0, y1 - dy);
            if (mx < reach && my < reach) {
              // corner square: inside iff the pixel sits deeper than the
              // smoothed boundary (its frame runs x from −reach at the edge
              // tangent point to 0 at the corner)
              inside = my >= polylineYAt(squircle, -mx);
            }
          }
        }
      } else if (kind === 'ellipse') {
        const nx = (dx - (x0 + x1) / 2) / ((x1 - x0) / 2 || 1);
        const ny = (dy - (y0 + y1) / 2) / ((y1 - y0) / 2 || 1);
        inside = nx * nx + ny * ny <= 1;
      } else {
        // line: stroke of `lineWidth` around the segment; dashed/dotted gate
        // by arc length, caps extend past the endpoints (PS line shapes —
        // dotted forces round caps or the dots vanish)
        const style = shape.lineStyle ?? 'solid';
        const cap = style === 'dotted' ? 'round' : (shape.lineCap ?? 'butt');
        const lw = shape.lineWidth ?? 2;
        const half = lw / 2;
        const vx = x1 - x0;
        const vy = y1 - y0;
        const l2 = vx * vx + vy * vy || 1;
        const len = Math.sqrt(l2);
        const tRaw = ((dx - x0) * vx + (dy - y0) * vy) / l2; // unclamped param
        const cx2 = x0 + vx * tRaw;
        const cy2 = y0 + vy * tRaw;
        const dist2 = (dx - cx2) ** 2 + (dy - cy2) ** 2;
        if (dist2 <= half * half) {
          const s = tRaw * len; // arc length along the line
          // cap window in t: butt clips at the ends, square extends by
          // half the width, round also admits the endpoint discs
          const over = cap === 'square' ? half / len : 0;
          const inCap = cap === 'round'
            ? (tRaw >= 0 && tRaw <= 1) || (dx - x0) ** 2 + (dy - y0) ** 2 <= half * half || (dx - x1) ** 2 + (dy - y1) ** 2 <= half * half
            : tRaw >= -over && tRaw <= 1 + over;
          if (inCap) {
            if (style === 'solid') {
              inside = true;
            } else {
              // dashes: on 3w off 2w; dots: a short on-span whose round
              // caps close into a disc (a sliver would miss pixel centers)
              const on = style === 'dashed' ? Math.max(4, lw * 3) : Math.max(1, lw * 0.5);
              const off = style === 'dashed' ? Math.max(3, lw * 2) : Math.max(3, lw * 2);
              const seg = on + off;
              const phase = ((s % seg) + seg) % seg;
              if (phase <= on) inside = true;
            }
          }
        }
      }
      if (!inside) continue;
      const i = (y * W + x) * 4;
      if (strokePx) {
        data[i] = sr; data[i + 1] = sg; data[i + 2] = sb;
      } else {
        data[i] = r; data[i + 1] = g; data[i + 2] = b;
      }
      data[i + 3] = 255;
    }
  }
}

/** Uniform geometric scale of a shape spec (the V5b viewport crisp pass
 *  re-rasterizes at k× so vectors stay sharp past 100% zoom). Every
 *  coordinate and width scales — the raster lands exactly k× bigger, so
 *  drawing it through the layer's unchanged transform is pixel-exact. */
export function scaledShape(shape: LayerShape, k: number): LayerShape {
  const pt = (p: PathAnchor): PathAnchor => ({
    x: p.x * k, y: p.y * k,
    ...(p.h1 ? { h1: { x: p.h1.x * k, y: p.h1.y * k } } : {}),
    ...(p.h2 ? { h2: { x: p.h2.x * k, y: p.h2.y * k } } : {}),
  });
  const base: LayerShape = { ...shape, x1: shape.x1 * k, y1: shape.y1 * k };
  if (shape.kind === 'roundrect' && shape.radius !== undefined) base.radius = shape.radius * k;
  if (shape.kind === 'line') {
    base.x0 = shape.x0 * k;
    base.y0 = shape.y0 * k;
    if (shape.lineWidth !== undefined) base.lineWidth = shape.lineWidth * k;
  }
  if (shape.kind === 'path') {
    if (shape.points) base.points = shape.points.map(pt);
    if (shape.subpaths) base.subpaths = shape.subpaths.map((sub) => ({ op: sub.op, points: sub.points.map(pt) }));
    if (shape.stroke) base.stroke = { ...shape.stroke, width: shape.stroke.width * k };
  }
  return base;
}
