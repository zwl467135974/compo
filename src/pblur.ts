/**
 * Variable-radius blurs. ONE blur kernel whose per-pixel window width comes
 * from a radius map (px): three box passes (H+V each) at radius/√3 ≈ one
 * Gaussian, with the window gathered from per-row/col prefix sums because
 * the width varies per pixel. Windows clamp at the buffer's edges. Operates
 * on a premultiplied RGBA float plane, any scale, so the 8-bit path
 * (255-scale premultiplied scratch) and the deep pipeline (0..1
 * premultiplied) share one implementation.
 *
 * The radius-map builders on top: the progressive ramp (a line or a radial
 * circle — a live adjustment kind), the Field Blur pins (inverse-distance
 * weighting over the pin amounts) and Tilt-Shift's piecewise sharp band
 * (both adjustment kinds too).
 */
import { throwIfCancelled } from './cancel.js';

export interface ProgressiveBlurSpec {
  /** Blur radius at the line's start, px (0..250). */
  from: number;
  /** Blur radius at the line's end and past it, px (0..250). */
  to: number;
  /** The line, canvas px; omitted → sharp at 35% down, blurred at the foot. */
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  /** Ramp outwards from the start to the circle through the end, not along the line. */
  radial?: boolean;
  /** From and To the other way round. */
  inverted?: boolean;
}

/** Field Blur pins: blur amount (px) at each anchor; the map is the
 *  inverse-distance-squared weighting over them (one pin = uniform). */
export interface FieldBlurPin { x: number; y: number; blur: number }

/** Tilt-Shift: a fully sharp band across the axis, blur ramping linearly
 *  from the band's edges out to `falloff` away, where it reaches `blur`. */
export interface TiltShiftSpec {
  blur: number; // px, 0..250
  /** band orientation, degrees; 0 = horizontal band (blur above/below) */
  angle?: number;
  /** band center along the axis, 0..1 (default 0.5) */
  center?: number;
  /** fully sharp band width, 0..1 of the axis length (default 0.2) */
  band?: number;
  /** distance from the band edge to full blur, 0..1 of the axis (default 0.3) */
  falloff?: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** The shared core: blurs `plane` (premultiplied RGBA, alpha included) in
 *  place through the per-pixel radius map `rad`. */
export function variableBlurPlane(plane: Float32Array, W: number, H: number, rad: Float32Array): void {
  // three box passes (H then V) at radius/√3 each ≈ one Gaussian
  const n = plane.length;
  const tmp = new Float32Array(n);
  const inv = 1 / Math.sqrt(3);
  const pref = new Float64Array((Math.max(W, H) + 1) * 4);
  for (let pass = 0; pass < 3; pass++) {
    // horizontal: plane → tmp
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      const row = y * W;
      pref[0] = pref[1] = pref[2] = pref[3] = 0;
      for (let x = 0; x < W; x++) {
        const p = (row + x) * 4;
        pref[(x + 1) * 4] = pref[x * 4] + plane[p];
        pref[(x + 1) * 4 + 1] = pref[x * 4 + 1] + plane[p + 1];
        pref[(x + 1) * 4 + 2] = pref[x * 4 + 2] + plane[p + 2];
        pref[(x + 1) * 4 + 3] = pref[x * 4 + 3] + plane[p + 3];
      }
      for (let x = 0; x < W; x++) {
        const rr = rad[row + x] * inv;
        const a = Math.max(0, Math.round(x - rr));
        const b = Math.min(W - 1, Math.round(x + rr));
        const k = 1 / (b - a + 1);
        const o = (row + x) * 4;
        tmp[o] = (pref[(b + 1) * 4] - pref[a * 4]) * k;
        tmp[o + 1] = (pref[(b + 1) * 4 + 1] - pref[a * 4 + 1]) * k;
        tmp[o + 2] = (pref[(b + 1) * 4 + 2] - pref[a * 4 + 2]) * k;
        tmp[o + 3] = (pref[(b + 1) * 4 + 3] - pref[a * 4 + 3]) * k;
      }
    }
    // vertical: tmp → plane
    for (let x = 0; x < W; x++) {
      throwIfCancelled();
      pref[0] = pref[1] = pref[2] = pref[3] = 0;
      for (let y = 0; y < H; y++) {
        const p = (y * W + x) * 4;
        pref[(y + 1) * 4] = pref[y * 4] + tmp[p];
        pref[(y + 1) * 4 + 1] = pref[y * 4 + 1] + tmp[p + 1];
        pref[(y + 1) * 4 + 2] = pref[y * 4 + 2] + tmp[p + 2];
        pref[(y + 1) * 4 + 3] = pref[y * 4 + 3] + tmp[p + 3];
      }
      for (let y = 0; y < H; y++) {
        const rr = rad[y * W + x] * inv;
        const a = Math.max(0, Math.round(y - rr));
        const b = Math.min(H - 1, Math.round(y + rr));
        const k = 1 / (b - a + 1);
        const o = (y * W + x) * 4;
        plane[o] = (pref[(b + 1) * 4] - pref[a * 4]) * k;
        plane[o + 1] = (pref[(b + 1) * 4 + 1] - pref[a * 4 + 1]) * k;
        plane[o + 2] = (pref[(b + 1) * 4 + 2] - pref[a * 4 + 2]) * k;
        plane[o + 3] = (pref[(b + 1) * 4 + 3] - pref[a * 4 + 3]) * k;
      }
    }
  }
}

/** Progressive Blur: the radius map is the ramp value (From at the line's
 *  start, To at its end and past it; before the start it stays at From —
 *  the gradient mask clamps), scaled so the strongest radius is exactly
 *  max(From, To). A degenerate line (<1 px) becomes a 1 px line pointing
 *  down, as there. */
export function progressiveBlurPlane(plane: Float32Array, W: number, H: number, spec: ProgressiveBlurSpec): void {
  let from = spec.from;
  let to = spec.to;
  if (spec.inverted) {
    const swap = from;
    from = to;
    to = swap;
  }
  const strongest = Math.max(from, to);
  if (strongest <= 0) return;
  const sx = spec.startX ?? W / 2;
  const sy = spec.startY ?? H * 0.35;
  let ex = spec.endX ?? W / 2;
  let ey = spec.endY ?? H;
  if (Math.hypot(ex - sx, ey - sy) < 1) {
    ex = sx;
    ey = sy + 1;
  }
  const dx = ex - sx, dy = ey - sy;

  const rad = new Float32Array(W * H);
  const len2 = dx * dx + dy * dy;
  const span = Math.sqrt(len2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = spec.radial
        ? clamp01(Math.hypot(x - sx, y - sy) / span)
        : clamp01(((x - sx) * dx + (y - sy) * dy) / len2);
      rad[y * W + x] = from + (to - from) * t;
    }
  }
  variableBlurPlane(plane, W, H, rad);
}

/** Field Blur: the radius map is the inverse-distance-squared weighting over
 *  the pins' amounts — one pin blurs uniformly, as in the gallery. */
export function fieldBlurPlane(plane: Float32Array, W: number, H: number, pins: FieldBlurPin[]): void {
  if (!pins.length) return;
  const strongest = Math.max(...pins.map((p) => p.blur));
  if (strongest <= 0) return;
  const rad = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let wsum = 0, vsum = 0;
      for (const p of pins) {
        const d2 = (x - p.x) * (x - p.x) + (y - p.y) * (y - p.y);
        if (d2 < 1) {
          // at the pin itself the amount is exact; the IDW sum would too
          wsum = 1;
          vsum = p.blur;
          continue;
        }
        const w = 1 / d2;
        wsum += w;
        vsum += w * p.blur;
      }
      rad[y * W + x] = vsum / wsum;
    }
  }
  variableBlurPlane(plane, W, H, rad);
}

/** Tilt-Shift: a fully sharp band across the rotated axis; the radius ramps
 *  linearly from the band's edges out to the falloff distance, where it
 *  reaches `blur`. */
export function tiltShiftPlane(plane: Float32Array, W: number, H: number, spec: TiltShiftSpec): void {
  const blur = Math.max(0, spec.blur);
  if (blur <= 0) return;
  const angle = ((spec.angle ?? 0) * Math.PI) / 180;
  const center = clamp01(spec.center ?? 0.5);
  const band = clamp01(spec.band ?? 0.2);
  const falloff = clamp01(spec.falloff ?? 0.3);
  // project each pixel onto the falloff direction through the canvas center:
  // angle 0 = a horizontal band (the falloff runs vertically, as PS's default)
  const cx = W / 2, cy = H / 2;
  const ax = Math.sin(angle), ay = Math.cos(angle);
  // the axis's full length: project the canvas rect's corners onto the axis
  let lo = Infinity, hi = -Infinity;
  for (const [px, py] of [[0, 0], [W, 0], [0, H], [W, H]] as const) {
    const t = (px - cx) * ax + (py - cy) * ay;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  const span = Math.max(1, hi - lo);
  const mid = lo + span * center;
  const half = Math.max(0, band) * span / 2;
  const fall = Math.max(1, falloff * span);
  const rad = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = (x - cx) * ax + (y - cy) * ay;
      const dist = Math.abs(t - mid);
      const d = dist <= half ? 0 : dist - half;
      rad[y * W + x] = blur * clamp01(d / fall);
    }
  }
  variableBlurPlane(plane, W, H, rad);
}

/** Tilt-Shift/Radial shared: nothing — Radial is its own sampler. */

export interface RadialBlurSpec {
  /** Spin: the arc, degrees (0..360); Zoom: the radial spread, percent (0..200). */
  amount: number;
  mode: 'spin' | 'zoom';
  centerX?: number;
  centerY?: number;
}

/** The classic Radial Blur: N samples averaged — Spin samples rotations
 *  across the arc, Zoom samples radial scales across the spread. The coarse
 *  N-sample average IS the filter's look (PS's own radial blur smears the
 *  same way); N = 16, deterministic. Nearest sampling: the streaking is the
 *  point. The exact center stays sharp under Spin (all samples agree). */
export function radialBlurPlane(plane: Float32Array, W: number, H: number, spec: RadialBlurSpec): void {
  const N = 16;
  const amount = Math.max(0, spec.amount);
  if (amount <= 0) return;
  const cx = spec.centerX ?? W / 2;
  const cy = spec.centerY ?? H / 2;
  const acc = new Float64Array(plane.length);
  for (let k = 0; k < N; k++) {
    throwIfCancelled();
    const t = k / (N - 1) - 0.5;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4;
        let sx = x, sy = y;
        if (spec.mode === 'spin') {
          const a = (t * amount * Math.PI) / 180;
          const dx = x - cx, dy = y - cy;
          sx = cx + dx * Math.cos(a) - dy * Math.sin(a);
          sy = cy + dx * Math.sin(a) + dy * Math.cos(a);
        } else {
          const sc = 1 + t * (amount / 100);
          sx = cx + (x - cx) / sc;
          sy = cy + (y - cy) / sc;
        }
        const xi = Math.max(0, Math.min(W - 1, Math.round(sx)));
        const yi = Math.max(0, Math.min(H - 1, Math.round(sy)));
        const si = (yi * W + xi) * 4;
        acc[o] += plane[si];
        acc[o + 1] += plane[si + 1];
        acc[o + 2] += plane[si + 2];
        acc[o + 3] += plane[si + 3];
      }
    }
  }
  for (let i = 0; i < acc.length; i++) plane[i] = acc[i] / N;
}
