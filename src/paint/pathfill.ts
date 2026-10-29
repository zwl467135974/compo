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
