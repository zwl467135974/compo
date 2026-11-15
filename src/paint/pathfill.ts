/**
 * The shared pen-path fill kernel — Photoshop's path semantics as one
 * dual-target pure function: subpaths flatten adaptively (de Casteljau)
 * and combine at fill time by their per-subpath operation, exactly like
 * the PSD vector-mask rasterizer in vectormask.ts (combine = union,
 * subtract = punch out, intersect = keep overlap, exclude = xor; the
 * first subpath always combines — a lone "intersect" shape still draws,
 * Photoshop's own rule, mirrored from photocraft's Path::effective_op).
 * Consumers: shape-layer rasterization, the paths panel's 载入选区 and
 * the ops layer — parity by construction. No DOM, no Node APIs.
 */
import type { PathAnchor, PathOp } from '../types.js';

/** One cubic segment, subdivided until flat enough (de Casteljau). */
function flattenCubic(
  p0: { x: number; y: number }, p1: { x: number; y: number },
  p2: { x: number; y: number }, p3: { x: number; y: number },
  tol: number, out: Array<{ x: number; y: number }>, depth = 0,
): void {
  // flatness: distance of both control points from the chord
  const chord = Math.hypot(p3.x - p0.x, p3.y - p0.y) || 1;
  const d1 = Math.abs((p1.x - p0.x) * (p3.y - p0.y) - (p1.y - p0.y) * (p3.x - p0.x)) / chord;
  const d2 = Math.abs((p2.x - p0.x) * (p3.y - p0.y) - (p2.y - p0.y) * (p3.x - p0.x)) / chord;
  if (depth >= 16 || (d1 <= tol && d2 <= tol)) {
    out.push({ x: p3.x, y: p3.y });
    return;
  }
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const m01 = mid(p0, p1), m12 = mid(p1, p2), m23 = mid(p2, p3);
  const m012 = mid(m01, m12), m123 = mid(m12, m23);
  const m = mid(m012, m123);
  flattenCubic(p0, m01, m012, m, tol, out, depth + 1);
  flattenCubic(m, m123, m23, p3, tol, out, depth + 1);
}

/** Flattens pen-path anchors (with optional cubic handles) into a closed
 *  polygon — straight segments pass through unchanged, handled ones subdivide
 *  to ≤`tol` local px flatness. The even–odd fill runs on the result. */
export function flattenPathAnchors(anchors: PathAnchor[], tol = 0.25): Array<{ x: number; y: number }> {
  if (anchors.length < 2) return anchors.map((a) => ({ x: a.x, y: a.y }));
  const out: Array<{ x: number; y: number }> = [{ x: anchors[0].x, y: anchors[0].y }];
  for (let i = 1; i <= anchors.length; i++) {
    const a = anchors[i - 1];
    const b = anchors[i % anchors.length];
    const c1 = a.h2 ?? a;
    const c2 = b.h1 ?? b;
    if (c1 === a && c2 === b) {
      out.push({ x: b.x, y: b.y });
    } else {
      flattenCubic(a, c1, c2, b, tol, out);
    }
  }
  return out;
}

/** Even–odd scanline coverage of one closed polygon on the W×H grid
 *  (samples pixel centers; half-open [lo,hi) span convention, PNPOLY's). */
function fillPoly(poly: Array<{ x: number; y: number }>, W: number, H: number, cov: Float32Array): void {
  if (poly.length < 3) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  minX = Math.max(0, Math.floor(minX));
  maxX = Math.min(W - 1, Math.ceil(maxX));
  minY = Math.max(0, Math.floor(minY));
  maxY = Math.min(H - 1, Math.ceil(maxY));
  const xs: number[] = [];
  for (let y = minY; y <= maxY; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const lo = Math.min(a.y, b.y);
      const hi = Math.max(a.y, b.y);
      if (sy < lo || sy >= hi) continue;
      const t = (sy - a.y) / (b.y - a.y);
      xs.push(a.x + t * (b.x - a.x));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(minX, Math.ceil(xs[k] - 0.5));
      const to = Math.min(maxX, Math.floor(xs[k + 1] - 0.5));
      for (let x = from; x <= to; x++) cov[y * W + x] = 1;
    }
  }
}

// ---------------------------------------------------------------------------
// 按交点擦除 (T16 slice 2, self-built) + 直线角度吸附

/** Split an OPEN polyline at the crossings with the circle (`at`, `radius`):
 *  anchors inside the circle drop out, the surviving runs (each ≥ `minKeep`
 *  anchors) become separate polylines. Anchor widths ride on the survivors
 *  (a cut edge takes the nearest surviving anchor's width). null = nothing
 *  inside the circle (the erase is a no-op); [] = hit but every surviving
 *  run pruned (the subpath is fully erased — the caller drops it). */
export function splitSubpathAtRadius(
  points: Array<{ x: number; y: number; width?: number }>,
  at: { x: number; y: number },
  radius: number,
  minKeep = 2,
): Array<Array<{ x: number; y: number; width?: number }>> | null {
  if (points.length === 0) return null;
  const inside = points.map((p) => Math.hypot(p.x - at.x, p.y - at.y) <= radius);
  if (!inside.some(Boolean)) return null;
  const runs: Array<Array<{ x: number; y: number; width?: number }>> = [];
  let run: Array<{ x: number; y: number; width?: number }> = [];
  const flush = (): void => {
    if (run.length >= minKeep) runs.push(run);
    run = [];
  };
  for (let i = 0; i < points.length; i++) {
    if (inside[i]) flush();
    else run.push(points[i]);
  }
  flush();
  return runs;
}

/** 直线角度吸附 (T16 slice 2): `p` projected onto the ray from `start` at
 *  the nearest multiple of `stepDeg` (15° default — the shape-line Shift
 *  constraint), preserving the distance. */
export function snapAngle(start: { x: number; y: number }, p: { x: number; y: number }, stepDeg = 15): { x: number; y: number } {
  const dx = p.x - start.x;
  const dy = p.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { x: p.x, y: p.y };
  const angle = Math.atan2(dy, dx);
  const step = (stepDeg * Math.PI) / 180;
  const snapped = Math.round(angle / step) * step;
  return { x: start.x + Math.cos(snapped) * len, y: start.y + Math.sin(snapped) * len };
}

// ---------------------------------------------------------------------------
// PowerStroke (T16, self-built — the executable spec has no vector width)

/** Max stamped steps for one ribbon (the walker's budget discipline): a
 *  pathological polyline stops spacing out instead of allocating forever. */
const POWER_STROKE_MAX_STEPS = 2_000_000;

/** Rasterize an OPEN polyline with per-anchor widths (px DIAMETER) as a
 *  filled ribbon — CSP/Krita's PowerStroke, self-built for the owner's
 *  vector-width item. `anchors` flatten through the shared kernel (handles
 *  subdivide); each anchor's width lands at an evenly-indexed vertex of the
 *  flattened polyline — EXACT for straight segments (the common case), a
 *  documented approximation on subdivided curves. Coverage is
 *  max-accumulated discs with a 0.5 px soft edge. `fallbackWidth` fills in
 *  for anchors without one. null when nothing draws. */
export function powerStrokeCoverage(
  anchors: Array<{ x: number; y: number; width?: number }>,
  W: number,
  H: number,
  fallbackWidth: number,
): Float32Array | null {
  const K = anchors.length;
  if (K === 0 || W < 1 || H < 1) return null;
  const flatAll = flattenPathAnchors(anchors as PathAnchor[]);
  // the flatten CLOSES the polygon (fills need it); a PowerStroke is an
  // OPEN stroke — drop the closing repeat
  const flat = flatAll.length > 1 && flatAll[0].x === flatAll[flatAll.length - 1].x && flatAll[0].y === flatAll[flatAll.length - 1].y
    ? flatAll.slice(0, -1)
    : flatAll;
  const V = flat.length;
  if (V === 0) return null;
  // vertex widths: anchor k sits at round(k·(V−1)/(K−1)); between anchors
  // the diameter lerps linearly by vertex index
  const vw = new Float64Array(V);
  if (K === 1) {
    // one anchor: a constant-width disc (the V===1 stamp below draws it)
    vw.fill(Math.max(1, anchors[0].width ?? fallbackWidth));
  } else {
    for (let j = 0; j < V; j++) {
    // which anchor interval does vertex j fall in
    let k = 0;
    while (k < K - 2 && Math.round((k + 1) * (V - 1) / (K - 1)) <= j) k++;
    const v0 = Math.round(k * (V - 1) / (K - 1));
    const v1 = Math.round((k + 1) * (V - 1) / (K - 1));
    const t = v1 === v0 ? 0 : (j - v0) / (v1 - v0);
    const w0 = anchors[k].width ?? fallbackWidth;
    const w1 = anchors[k + 1].width ?? fallbackWidth;
    vw[j] = Math.max(1, w0 + (w1 - w0) * t);
    }
  }
  const cov = new Float32Array(W * H);
  let steps = 0;
  const stamp = (cx: number, cy: number, diameter: number): void => {
    const r = diameter / 2;
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(W - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(H - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const c = Math.min(1, Math.max(0, r - d + 0.5));
        if (c > cov[y * W + x]) cov[y * W + x] = c;
      }
    }
  };
  // a single anchor stamps one disc
  if (V === 1) {
    stamp(flat[0].x, flat[0].y, vw[0]);
    return cov;
  }
  for (let i = 0; i + 1 < V; i++) {
    const a = flat[i];
    const b = flat[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    // spacing: a quarter of the smaller end diameter, clamped so a long
    // stroke can't blow the budget
    const spacing = Math.max(0.5, Math.min(vw[i], vw[i + 1]) / 4);
    const n = Math.max(1, Math.ceil(len / spacing));
    steps += n;
    if (steps > POWER_STROKE_MAX_STEPS) continue; // budget out: sparse stamps
    for (let s = 0; s <= n; s++) {
      if (i > 0 && s === 0) continue; // shared endpoint, stamp once
      const t = s / n;
      stamp(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, vw[i] + (vw[i + 1] - vw[i]) * t);
    }
  }
  return cov;
}

/** A subpath with its Photoshop path operation. */
export interface FillSubpath {
  op: PathOp;
  points: PathAnchor[];
}

/** Rasterize subpaths to a coverage plane (0..1 per pixel), composing each
 *  subpath by its op — the FIRST subpath always combines. null when nothing
 *  draws (empty grid or no subpath with area). */
export function rasterizeSubpathsCoverage(subs: FillSubpath[], W: number, H: number): Float32Array | null {
  if (W < 1 || H < 1 || subs.length === 0) return null;
  const acc = new Float32Array(W * H);
  const cov = new Float32Array(W * H);
  let drew = false;
  for (let s = 0; s < subs.length; s++) {
    const sub = subs[s];
    if (sub.points.length < 3) continue;
    cov.fill(0);
    fillPoly(flattenPathAnchors(sub.points), W, H, cov);
    let any = false;
    for (let i = 0; i < cov.length; i++) if (cov[i] > 0) { any = true; break; }
    if (!any) continue;
    drew = true;
    const op: PathOp = s === 0 ? 'combine' : sub.op;
    switch (op) {
      case 'subtract':
        for (let i = 0; i < acc.length; i++) acc[i] *= 1 - cov[i];
        break;
      case 'intersect':
        for (let i = 0; i < acc.length; i++) acc[i] *= cov[i];
        break;
      case 'exclude':
        for (let i = 0; i < acc.length; i++) acc[i] = acc[i] * (1 - cov[i]) + cov[i] * (1 - acc[i]);
        break;
      default: // combine
        for (let i = 0; i < acc.length; i++) acc[i] = Math.max(acc[i], cov[i]);
    }
  }
  return drew ? acc : null;
}
