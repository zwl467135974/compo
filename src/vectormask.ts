/**
 * PSD vector-mask and vector-fill rasterization — pure, dual-target (no DOM,
 * no node imports). Compositor's PSDVector.swift is the interpretation
 * reference; ag-psd already hands us parsed bezier knots in canvas pixels,
 * so this module is the fill and combination math:
 *
 * - each subpath's cubics are flattened (16 steps) and scanline-filled with
 *   the path's own rule (even-odd crossings / non-zero winding), then the
 *   subpaths combine by their Photoshop boolean op (combine / subtract /
 *   intersect / exclude)
 * - linear gradients rasterize along their angle; patterns tile nearest-
 *   neighbor at their scale
 *
 * Output is straight-alpha RGBA. Masks come out white × coverage — the
 * loader treats mask luminance as reveal strength.
 */

export interface MaskKnot {
  points: number[]; // [inX, inY, anchorX, anchorY, outX, outY] in canvas px
}

export interface MaskPath {
  open?: boolean;
  operation?: string; // 'combine' | 'subtract' | 'intersect' | 'exclude'
  knots: MaskKnot[];
  fillRule?: string; // 'even-odd' | 'non-zero'
}

type Poly = number[][]; // flattened [x, y] pairs

function flattenPath(path: MaskPath): Poly {
  const knots = path.knots;
  const poly: Poly = [];
  if (knots.length === 0) return poly;
  const anchor = (k: MaskKnot): [number, number] => [k.points[2], k.points[3]];
  const last = path.open ? knots.length - 1 : knots.length;
  poly.push(anchor(knots[0]));
  const steps = 16;
  for (let i = 0; i < last; i++) {
    const a = knots[i];
    const b = knots[(i + 1) % knots.length];
    const [x0, y0] = anchor(a);
    const x1 = a.points[4], y1 = a.points[5]; // outgoing control
    const x2 = b.points[0], y2 = b.points[1]; // incoming control
    const [x3, y3] = anchor(b);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      poly.push([
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
      ]);
    }
  }
  return poly;
}

/** Coverage of one polygon on a scanline grid, by even-odd or winding rule. */
function fillPoly(poly: Poly, W: number, H: number, evenOdd: boolean, cov: Float32Array): void {
  if (poly.length < 3) return;
  const minX = Math.max(0, Math.floor(Math.min(...poly.map((p) => p[0]))));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(...poly.map((p) => p[0]))));
  const ys = poly.map((p) => p[1]);
  const minY = Math.max(0, Math.floor(Math.min(...ys)));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(...ys)));
  const xs: number[] = [];
  const ws: number[] = [];
  for (let y = minY; y <= maxY; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    ws.length = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (a[1] === b[1]) continue;
      const lo = Math.min(a[1], b[1]);
      const hi = Math.max(a[1], b[1]);
      if (sy < lo || sy >= hi) continue;
      const t = (sy - a[1]) / (b[1] - a[1]);
      xs.push(a[0] + t * (b[0] - a[0]));
      ws.push(b[1] > a[1] ? 1 : -1);
    }
    if (xs.length < 2) continue;
    const order = xs.map((x, i) => i).sort((i, j) => xs[i] - xs[j]);
    if (evenOdd) {
      for (let k = 0; k + 1 < order.length; k += 2) {
        const from = Math.max(minX, Math.ceil(xs[order[k]] - 0.5));
        const to = Math.min(maxX, Math.floor(xs[order[k + 1]] - 0.5));
        for (let x = from; x <= to; x++) cov[y * W + x] = 1;
      }
    } else {
      let winding = 0;
      for (let k = 0; k < order.length; k++) {
        const idx = order[k];
        const nextX = k + 1 < order.length ? xs[order[k + 1]] : Infinity;
        if (winding !== 0) {
          const from = Math.max(minX, Math.ceil(xs[idx] - 0.5));
          const to = Math.min(maxX, Math.floor(nextX - 0.5));
          for (let x = from; x <= to; x++) cov[y * W + x] = 1;
        }
        winding += ws[idx];
      }
    }
  }
}

/** Rasterize PSD vector-mask bezier paths to a GRAYSCALE RGBA buffer
 *  (coverage in every channel, alpha 255) — the mask contract's luma plane;
 *  null when there is nothing to draw. */
export function rasterizeVectorMask(paths: MaskPath[], W: number, H: number): Uint8ClampedArray | null {
  if (W < 1 || H < 1 || paths.length === 0) return null;
  const acc = new Float32Array(W * H);
  const cov = new Float32Array(W * H);
  let drew = false;
  for (const path of paths) {
    if (path.open) continue; // PSD vector masks clip with closed subpaths only
    cov.fill(0);
    fillPoly(flattenPath(path), W, H, path.fillRule !== 'non-zero', cov);
    let any = false;
    for (let i = 0; i < cov.length; i++) if (cov[i] > 0) { any = true; break; }
    if (!any) continue;
    drew = true;
    switch (path.operation) {
      case 'subtract':
        for (let i = 0; i < acc.length; i++) acc[i] *= 1 - cov[i];
        break;
      case 'intersect':
        for (let i = 0; i < acc.length; i++) acc[i] *= cov[i];
        break;
      case 'exclude':
        for (let i = 0; i < acc.length; i++) acc[i] = acc[i] * (1 - cov[i]) + cov[i] * (1 - acc[i]);
        break;
      default: // combine (and unspecified first paths)
        for (let i = 0; i < acc.length; i++) acc[i] = Math.max(acc[i], cov[i]);
    }
  }
  if (!drew) return null;
  // GRAYSCALE, not white-with-alpha: a compo mask is read as a luma plane
  // (white = reveal), so coverage has to land in the colour channels. Encoding
  // it as alpha made every vector mask a no-op.
  const out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < acc.length; i++) {
    const a = Math.round(acc[i] * 255);
    out[i * 4] = a;
    out[i * 4 + 1] = a;
    out[i * 4 + 2] = a;
    out[i * 4 + 3] = 255;
  }
  return out;
}

export interface GradientStopLike {
  color?: { r?: number; g?: number; b?: number };
  location?: number;
}

/** Linear gradient over the box, PS-style: angle 0 runs left→right, 90°
 *  top→bottom; stops at location 0..1 (PS percent locations normalized). */
export function rasterizeLinearGradient(
  stops: GradientStopLike[], angleDeg: number, reverse: boolean, W: number, H: number,
): Uint8ClampedArray | null {
  const norm = stops
    .map((s) => ({
      pos: s.location === undefined ? 0 : s.location <= 1 ? s.location : s.location / 100,
      color: [s.color?.r ?? 0, s.color?.g ?? 0, s.color?.b ?? 0] as [number, number, number],
    }))
    .sort((a, b) => a.pos - b.pos)
    .filter((s, i, arr) => i === 0 || s.pos !== arr[i - 1].pos);
  if (norm.length === 0) return null;
  if (norm.length === 1) norm.push({ ...norm[0], pos: 1 });
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  // projection length across the box along the gradient direction
  const corners: Array<[number, number]> = [[0, 0], [W, 0], [0, H], [W, H]];
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x, y] of corners) {
    const p = x * dx + y * dy;
    lo = Math.min(lo, p);
    hi = Math.max(hi, p);
  }
  const span = Math.max(1e-6, hi - lo);
  const sample = (t: number): [number, number, number] => {
    if (t <= norm[0].pos) return norm[0].color;
    const last = norm[norm.length - 1];
    if (t >= last.pos) return last.color;
    let j = 0;
    while (j < norm.length - 2 && norm[j + 1].pos < t) j++;
    const a = norm[j];
    const b = norm[j + 1];
    const f = (t - a.pos) / Math.max(1e-6, b.pos - a.pos);
    return [a.color[0] + (b.color[0] - a.color[0]) * f, a.color[1] + (b.color[1] - a.color[1]) * f, a.color[2] + (b.color[2] - a.color[2]) * f];
  };
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let t = (((x + 0.5) * dx + (y + 0.5) * dy) - lo) / span;
      if (reverse) t = 1 - t;
      const [r, g, b] = sample(t);
      const i = (y * W + x) * 4;
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Tile pattern RGBA (pw×ph straight-alpha) nearest-neighbor at `scale`
 *  (percent, 100 = native size) over a W×H box. */
export function rasterizePatternTiles(
  pattern: Uint8Array, pw: number, ph: number, scale: number, W: number, H: number,
): Uint8ClampedArray | null {
  if (pw < 1 || ph < 1 || pattern.length < pw * ph * 4) return null;
  const s = Math.max(0.05, scale > 0 ? scale / 100 : 1);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const py = Math.floor((y / s) % ph);
    for (let x = 0; x < W; x++) {
      const px = Math.floor((x / s) % pw);
      const si = (py * pw + px) * 4;
      const di = (y * W + x) * 4;
      out[di] = pattern[si];
      out[di + 1] = pattern[si + 1];
      out[di + 2] = pattern[si + 2];
      out[di + 3] = pattern[si + 3];
    }
  }
  return out;
}
