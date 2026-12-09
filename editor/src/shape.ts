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
 *  field, `bandWidth` wide and centred on the boundary (round caps per
 *  segment → round joins), dash phase carried along the boundary arc (dashed
 *  3w/2w, dotted 0.5w disc/2w — the line shape's pattern, by the stroke's
 *  own width). Binary, same contract as the fill kernel. */
function strokeCoverage(boundary: Array<{ x: number; y: number }>, W: number, H: number, spec: ShapeStrokeSpec, bandWidth = spec.width): Uint8Array {
  const cov = new Uint8Array(W * H);
  const lw = Math.min(500, Math.max(1, spec.width));
  // the band is the stroke's own width unless the caller widens it (an inside
  // stroke: twice the width, its outer half clipped away); the dashes keep the stroke's lengths
  const half = bandWidth / 2;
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

/** The material one sub-sample of a pixel sits on. */
const NONE = 0;
const FILL = 1;
const STROKE = 2;

type Pt = { x: number; y: number };

/** Points along a circular arc from angle `a0` to `a1` (screen space, y
 *  down), dense enough that no chord leaves the circle by 0.02 px. */
function arcPoints(cx: number, cy: number, r: number, a0: number, a1: number): Pt[] {
  const n = Math.max(2, Math.min(512, Math.ceil(2.5 * Math.abs(a1 - a0) * Math.sqrt(Math.max(r, 0)))));
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return out;
}

/** The outlines a rect, roundrect or ellipse paints — clockwise from the top
 *  edge — for its stroke's distance band. It is the boundary the fill
 *  samples: the squircle's own polyline, the circles and the ellipse to
 *  within 0.02 px. */
function shapeOutlines(shape: LayerShape): Pt[][] {
  const { kind, x0, y0, x1, y1 } = shape;
  if (kind === 'rect') return [[{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]];
  if (kind === 'ellipse') {
    const a = (x1 - x0) / 2;
    const b = (y1 - y0) / 2;
    const n = Math.max(16, Math.min(4096, Math.ceil(5 * Math.PI * Math.sqrt(Math.max(a, b, 0)))));
    const out: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const t = (2 * Math.PI * i) / n;
      out.push({ x: x0 + a + a * Math.cos(t), y: y0 + b + b * Math.sin(t) });
    }
    return [out];
  }
  const rr = Math.min(shape.radius ?? 12, (x1 - x0) / 2, (y1 - y0) / 2);
  if (rr <= 0) return [[{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]];
  const smoothing = shape.smooth === true
    ? Math.min(0.6, Math.max(0, Math.min(x1 - x0, y1 - y0) / (2 * rr) - 1)) : 0;
  if (smoothing <= 0) {
    // each corner's arc without its last point — the next arc starts there
    const arc = (cx: number, cy: number, a0: number, a1: number): Pt[] => arcPoints(cx, cy, rr, a0, a1).slice(0, -1);
    return [[
      ...arc(x1 - rr, y0 + rr, -Math.PI / 2, 0),
      ...arc(x1 - rr, y1 - rr, 0, Math.PI / 2),
      ...arc(x0 + rr, y1 - rr, Math.PI / 2, Math.PI),
      ...arc(x0 + rr, y0 + rr, Math.PI, 1.5 * Math.PI),
    ]];
  }
  // the squircle's corner polyline runs from the horizontal edge to the
  // vertical one; a clockwise walk takes two corners forwards and two back
  const poly = squircleCorner(smoothing, rr);
  const corner = (cx: number, cy: number, sx: 1 | -1, sy: 1 | -1, back: boolean): Pt[] => {
    const out: Pt[] = [];
    for (let i = 0; i < poly.length; i += 2) out.push({ x: cx - sx * poly[i], y: cy + sy * poly[i + 1] });
    if (back) out.reverse();
    return out;
  };
  return [[
    ...corner(x1, y0, -1, 1, false),
    ...corner(x1, y1, -1, -1, true),
    ...corner(x0, y1, 1, -1, false),
    ...corner(x0, y0, 1, 1, true),
  ]];
}

/** What each pixel centre of a W × H raster sits on: nothing, the fill, or
 *  the stroke. The single place a shape's geometry is sampled — the
 *  anti-aliased rasterizer runs it on a finer grid. */
function materialRaster(mat: Uint8Array, W: number, H: number, shape: LayerShape): void {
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
  // The shape stroke (PS 图层 › 描边): on a path, a distance band round each
  // subpath's flattened boundary, dash phase restarting per subpath (PS
  // restarts each path component). On a rect, roundrect or ellipse it is an
  // inside stroke, as Compositor's fillShape draws it: the band round the
  // outline is twice the width, and its inner half is the stroke, clipped to
  // the fill — the box never grows and the rim is the stroke alone. The width
  // is capped at half the shorter side, so it meets in the middle and no
  // further. A line ignores the stroke: it is one already.
  const strokeSpec = kind === 'line' ? undefined : shape.stroke;
  let strokeCov: Uint8Array | null = null;
  if (strokeSpec) {
    strokeCov = new Uint8Array(W * H);
    const bands = isPath
      ? shapeSubpaths(shape).map((sub) => ({ line: flattenPathAnchors(sub.points), width: strokeSpec.width }))
      : shapeOutlines(shape).map((line) => ({ line, width: 2 * Math.min(strokeSpec.width, Math.min(x1 - x0, y1 - y0) / 2) }));
    for (const { line, width } of bands) {
      if (width <= 0) continue;
      const cov = strokeCoverage(line, W, H, strokeSpec, width);
      for (let i = 0; i < cov.length; i++) if (cov[i]) strokeCov[i] = 1;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5;
      const dy = y + 0.5;
      let fill = false;
      let strokePx = false;
      if (isPath) {
        fill = pathCov !== null && pathCov[y * W + x] > 0;
        if (strokeCov) {
          const stk = strokeCov[y * W + x] > 0;
          const align = strokeSpec!.align ?? 'center';
          // inside: the band only recolours (it is clipped to the fill);
          // outside/center: the band extends coverage past the boundary
          fill = align === 'inside' ? fill : fill || stk;
          strokePx = align === 'outside' ? stk && !fill : stk && (align !== 'inside' || fill);
        }
      } else if (kind === 'rect') {
        fill = dx >= x0 && dx <= x1 && dy >= y0 && dy <= y1;
      } else if (kind === 'roundrect') {
        const rr = rr0;
        const cx = Math.min(Math.max(dx, x0 + rr), x1 - rr);
        const cy = Math.min(Math.max(dy, y0 + rr), y1 - rr);
        // rect containment first: the band clauses alone would paint past
        // the shape when the raster is larger than the shape's own box
        const circular = dx >= x0 && dx <= x1 && dy >= y0 && dy <= y1
          && ((dx - cx) ** 2 + (dy - cy) ** 2 <= rr * rr || (dx >= x0 + rr && dx <= x1 - rr) || (dy >= y0 + rr && dy <= y1 - rr));
        if (!squircle) {
          fill = circular;
        } else {
          fill = dx >= x0 && dx <= x1 && dy >= y0 && dy <= y1;
          if (fill) {
            const mx = Math.min(dx - x0, x1 - dx), my = Math.min(dy - y0, y1 - dy);
            if (mx < reach && my < reach) {
              // corner square: inside iff the pixel sits deeper than the
              // smoothed boundary (its frame runs x from −reach at the edge
              // tangent point to 0 at the corner)
              fill = my >= polylineYAt(squircle, -mx);
            }
          }
        }
      } else if (kind === 'ellipse') {
        const nx = (dx - (x0 + x1) / 2) / ((x1 - x0) / 2 || 1);
        const ny = (dy - (y0 + y1) / 2) / ((y1 - y0) / 2 || 1);
        fill = nx * nx + ny * ny <= 1;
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
              fill = true;
            } else {
              // dashes: on 3w off 2w; dots: a short on-span whose round
              // caps close into a disc (a sliver would miss pixel centers)
              const on = style === 'dashed' ? Math.max(4, lw * 3) : Math.max(1, lw * 0.5);
              const off = style === 'dashed' ? Math.max(3, lw * 2) : Math.max(3, lw * 2);
              const seg = on + off;
              const phase = ((s % seg) + seg) % seg;
              if (phase <= on) fill = true;
            }
          }
        }
      }
      if (!fill) continue;
      mat[y * W + x] = strokeCov && strokeCov[y * W + x] > 0 ? STROKE : FILL;
    }
  }
}

/** Sub-samples along a pixel edge, by the raster's size: an 8 × 8 grid where
 *  the raster is small enough to afford it, 4 × 4 to `fine` pixels, 2 × 2 to
 *  `coarse`, then the one centre sample (hard edges, as before
 *  anti-aliasing). The stored raster takes the finer of each; the viewport's
 *  zoom-time raster the coarser ones. */
export function sampleStep(pixels: number, tiny: number, fine: number, coarse: number): number {
  if (pixels <= tiny) return 8;
  if (pixels <= fine) return 4;
  return pixels <= coarse ? 2 : 1;
}

/** What a shape paints, in its own pixels. */
export type PaintedBox = { minX: number; minY: number; maxX: number; maxY: number };

/** The box a shape paints, in its own pixels: the fill's, or the stroke's
 *  outer edge when the stroke leaves the fill (a centred stroke reaches half
 *  its width past the boundary, an outside stroke its whole width). */
export function paintedBox(shape: LayerShape): PaintedBox | null {
  let reach = 0;
  if (shape.stroke && shape.kind !== 'line') {
    const align = shape.stroke.align ?? (shape.kind === 'path' ? 'center' : 'inside');
    reach = align === 'outside' ? shape.stroke.width : align === 'center' ? shape.stroke.width / 2 : 0;
  }
  if (shape.kind === 'path') {
    let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const sub of shapeSubpaths(shape)) {
      if (sub.points.length < 2) continue;
      for (const p of flattenPathAnchors(sub.points, 0.02)) {
        box = box
          ? { minX: Math.min(box.minX, p.x), minY: Math.min(box.minY, p.y), maxX: Math.max(box.maxX, p.x), maxY: Math.max(box.maxY, p.y) }
          : { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
      }
    }
    if (!box) return null;
    return { minX: box.minX - reach, minY: box.minY - reach, maxX: box.maxX + reach, maxY: box.maxY + reach };
  }
  const minX = Math.min(shape.x0, shape.x1) - reach;
  const minY = Math.min(shape.y0, shape.y1) - reach;
  const maxX = Math.max(shape.x0, shape.x1) + reach;
  const maxY = Math.max(shape.y0, shape.y1) + reach;
  // a line paints its thickness round its ends
  if (shape.kind === 'line') {
    const half = (shape.lineWidth ?? 2) / 2;
    return { minX: minX - half, minY: minY - half, maxX: maxX + half, maxY: maxY + half };
  }
  return { minX, minY, maxX, maxY };
}

/** The room, on each side, that a path's stroke still needs outside its
 *  geometry — whole pixels, to add to a raster of `w × h`. The rasterizer
 *  paints a band of the stroke's width centred on the boundary and, for an
 *  outside stroke, keeps its outer half: either way half the width reaches
 *  past the geometry. What the raster already leaves on a side counts, so a
 *  raster that has the room is given none: re-rasterizing at the same size
 *  leaves the box where it is. */
export function strokeRoom(shape: LayerShape, w: number, h: number): { left: number; top: number; right: number; bottom: number } {
  const need = Math.ceil(shape.stroke!.width / 2);
  const add = (have: number): number => (have >= need ? 0 : Math.ceil(need - have));
  const box = paintedBox({ ...shape, stroke: undefined });
  if (!box) return { left: need, top: need, right: need, bottom: need };
  return {
    left: add(box.minX),
    top: add(box.minY),
    right: add(w - box.maxX),
    bottom: add(h - box.maxY),
  };
}

/** Align Edges (`alignEdges`, PhotoCraft's rule): the box the shape paints
 *  fitted to whole pixels — left and top to the nearer one, a half up; the
 *  width and height likewise — by translating and scaling the whole shape
 *  into it, the stroke keeping its width. The stored shape is never changed:
 *  the flag off, the same geometry renders where it is. A side under half a
 *  pixel keeps its size (rounding would make it vanish). */
/** The whole-pixel box a painted box is fitted to — where its left and top
 *  go, how wide and tall it is made — and the scale that takes it there. */
export function fittedBox(box: PaintedBox): { x: number; y: number; width: number; height: number; sx: number; sy: number } {
  // per axis: where the painted side starts and how it is scaled
  const fit = (min: number, max: number): [number, number, number] => {
    const start = Math.floor(min + 0.5);
    const size = max - min;
    if (size < 0.5) return [start, size, 1];
    const whole = Math.max(1, Math.floor(size + 0.5));
    return [start, whole, whole / size];
  };
  const [x, width, sx] = fit(box.minX, box.maxX);
  const [y, height, sy] = fit(box.minY, box.maxY);
  return { x, y, width, height, sx, sy };
}

export function alignedShape(shape: LayerShape): LayerShape {
  if (shape.alignEdges !== true) return shape;
  const box = paintedBox(shape);
  if (!box) return shape;
  const { x: bx, y: by, sx, sy } = fittedBox(box);
  if (sx === 1 && sy === 1 && bx === box.minX && by === box.minY) return shape;
  const px = (x: number): number => bx + (x - box.minX) * sx;
  const py = (y: number): number => by + (y - box.minY) * sy;
  const pt = (p: PathAnchor): PathAnchor => ({
    x: px(p.x), y: py(p.y),
    ...(p.h1 ? { h1: { x: px(p.h1.x), y: py(p.h1.y) } } : {}),
    ...(p.h2 ? { h2: { x: px(p.h2.x), y: py(p.h2.y) } } : {}),
  });
  const out: LayerShape = { ...shape, x0: px(shape.x0), y0: py(shape.y0), x1: px(shape.x1), y1: py(shape.y1) };
  if (shape.kind === 'roundrect' && shape.radius !== undefined) {
    // the corner follows the smaller of the two scales: a circle only stays one on a square layer
    out.radius = shape.radius * Math.min(sx, sy);
  }
  if (shape.points) out.points = shape.points.map(pt);
  if (shape.subpaths) out.subpaths = shape.subpaths.map((sub) => ({ op: sub.op, points: sub.points.map(pt) }));
  return out;
}

/** Fills `data` (RGBA) from one sample per pixel: a covered pixel is its
 *  material's colour at full opacity. */
function writeCovered(data: Uint8ClampedArray, mat: Uint8Array, shape: LayerShape): void {
  const [fr, fg, fb] = shape.color;
  const sc = shape.stroke?.color ?? [0, 0, 0];
  for (let i = 0; i < mat.length; i++) {
    const m = mat[i];
    if (!m) continue;
    const o = i * 4;
    if (m === STROKE) { data[o] = sc[0]; data[o + 1] = sc[1]; data[o + 2] = sc[2]; }
    else { data[o] = fr; data[o + 1] = fg; data[o + 2] = fb; }
    data[o + 3] = 255;
  }
}

/** Renders `shape` into `data` (W × H RGBA, straight alpha). Edges are
 *  anti-aliased: each pixel is sampled on an S × S grid (`samples`, or by the
 *  raster's size — `sampleStep`) and gets the share of its samples the shape
 * covers; a pixel the fill and the stroke share takes their colours in that
 * proportion, so a stroked shape's rim is the stroke alone and no fringe of
 * the fill shows through it. `samples` 1 is one centre sample a pixel. */
export function rasterizeShapePixels(data: Uint8ClampedArray, W: number, H: number, shape: LayerShape, samples?: number): void {
  const drawn = alignedShape(shape);
  const S = samples ?? sampleStep(W * H, 65_536, 4_194_304, 16_777_216);
  if (S <= 1) {
    const mat = new Uint8Array(W * H);
    materialRaster(mat, W, H, drawn);
    writeCovered(data, mat, drawn);
    return;
  }
  const [fr, fg, fb] = drawn.color;
  const [sr, sg, sb] = drawn.stroke?.color ?? [0, 0, 0];
  // the finer grid goes through row bands: a whole raster of it would be 64
  // times the pixels (and the path kernel's float arrays) in memory at once
  const scaled = scaledShape(drawn, S);
  const sw = W * S;
  const bandRows = Math.max(1, Math.floor(1_048_576 / (sw * S)));
  const mat = new Uint8Array(sw * bandRows * S);
  const total = S * S;
  for (let top = 0; top < H; top += bandRows) {
    const rows = Math.min(bandRows, H - top);
    materialRaster(mat, sw, rows * S, top === 0 ? scaled : offsetShapeY(scaled, -top * S));
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < W; x++) {
        let fill = 0;
        let stroke = 0;
        for (let j = 0; j < S; j++) {
          const at = (y * S + j) * sw + x * S;
          for (let i = 0; i < S; i++) {
            const m = mat[at + i];
            if (m === FILL) fill++;
            else if (m === STROKE) stroke++;
          }
        }
        const n = fill + stroke;
        if (!n) continue;
        const o = ((top + y) * W + x) * 4;
        if (!stroke) { data[o] = fr; data[o + 1] = fg; data[o + 2] = fb; }
        else if (!fill) { data[o] = sr; data[o + 1] = sg; data[o + 2] = sb; }
        else {
          data[o] = (fill * fr + stroke * sr) / n;
          data[o + 1] = (fill * fg + stroke * sg) / n;
          data[o + 2] = (fill * fb + stroke * sb) / n;
        }
        data[o + 3] = Math.round((255 * n) / total);
      }
    }
  }
}

/** The shape moved along y in its own pixels (a band of the finer grid starts at row 0). */
function offsetShapeY(shape: LayerShape, dy: number): LayerShape {
  const pt = (p: PathAnchor): PathAnchor => ({
    x: p.x, y: p.y + dy,
    ...(p.h1 ? { h1: { x: p.h1.x, y: p.h1.y + dy } } : {}),
    ...(p.h2 ? { h2: { x: p.h2.x, y: p.h2.y + dy } } : {}),
  });
  const out: LayerShape = { ...shape, y0: shape.y0 + dy, y1: shape.y1 + dy };
  if (shape.points) out.points = shape.points.map(pt);
  if (shape.subpaths) out.subpaths = shape.subpaths.map((sub) => ({ op: sub.op, points: sub.points.map(pt) }));
  return out;
}

/** Uniform geometric scale of a shape spec (the V5b viewport crisp pass
 *  re-rasterizes at k× so vectors stay sharp past 100% zoom, and the
 *  anti-aliased rasterizer samples at k×). Every coordinate and width
 *  scales — the raster lands exactly k× bigger, so drawing it through the
 *  layer's unchanged transform is pixel-exact. */
export function scaledShape(shape: LayerShape, k: number): LayerShape {
  const pt = (p: PathAnchor): PathAnchor => ({
    x: p.x * k, y: p.y * k,
    ...(p.h1 ? { h1: { x: p.h1.x * k, y: p.h1.y * k } } : {}),
    ...(p.h2 ? { h2: { x: p.h2.x * k, y: p.h2.y * k } } : {}),
  });
  const base: LayerShape = { ...shape, x0: shape.x0 * k, y0: shape.y0 * k, x1: shape.x1 * k, y1: shape.y1 * k };
  // the defaults scale too: left alone, an unset width or radius would
  // render a k-th of itself at k×
  if (shape.kind === 'roundrect') base.radius = (shape.radius ?? 12) * k;
  if (shape.kind === 'line') base.lineWidth = (shape.lineWidth ?? 2) * k;
  if (shape.stroke) base.stroke = { ...shape.stroke, width: shape.stroke.width * k };
  if (shape.kind === 'path') {
    if (shape.points) base.points = shape.points.map(pt);
    if (shape.subpaths) base.subpaths = shape.subpaths.map((sub) => ({ op: sub.op, points: sub.points.map(pt) }));
  }
  return base;
}
