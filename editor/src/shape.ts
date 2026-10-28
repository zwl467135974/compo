/**
 * Pure shape rasterizer — the single source of shape geometry: the shape
 * tool's first draw, the shape-edit dialog's re-rasterization and the
 * document's post-transform re-raster all go through here, so they can't
 * drift apart. No DOM imports: this module is safe for workers and Node
 * tests too (the text rasterizer in text-tool.ts follows the same split).
 */
import type { LayerShape, PathAnchor } from '../../src/types.js';

export type { PathAnchor } from '../../src/types.js';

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

/** Even–odd point-in-polygon (PNPOLY) over closed polygon vertices — the
 *  fill rule PS uses for pen paths. */
function pointInPolygon(px: number, py: number, pts: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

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
  // 'path' without points paints nothing (loader forbids it; stay tolerant)
  const poly = kind === 'path' ? (shape.points ? flattenPathAnchors(shape.points) : []) : null;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5;
      const dy = y + 0.5;
      let inside = false;
      if (poly) {
        inside = pointInPolygon(dx, dy, poly);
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
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
}
