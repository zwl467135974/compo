/**
 * Pure shape rasterizer — the single source of shape geometry: the shape
 * tool's first draw, the shape-edit dialog's re-rasterization and the
 * document's post-transform re-raster all go through here, so they can't
 * drift apart. No DOM imports: this module is safe for workers and Node
 * tests too (the text rasterizer in text-tool.ts follows the same split).
 */
import type { LayerShape } from '../../src/types.js';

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
  const poly = kind === 'path' ? shape.points ?? [] : null;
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
        // line: 2px thickness around the segment
        const vx = x1 - x0;
        const vy = y1 - y0;
        const l2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, ((dx - x0) * vx + (dy - y0) * vy) / l2));
        const cx2 = x0 + vx * t;
        const cy2 = y0 + vy * t;
        inside = (dx - cx2) ** 2 + (dy - cy2) ** 2 <= 4;
      }
      if (!inside) continue;
      const i = (y * W + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
}
