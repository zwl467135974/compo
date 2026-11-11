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

export interface IrisBlurSpec { cx: number; cy: number; rx: number; ry: number; blur: number; angle?: number; feather?: number }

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
export function fieldBlurPlane(plane: Float32Array, W: number, H: number, pins: FieldBlurPin[], bokeh?: BokehSpec): void {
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
  finishGalleryBlur(plane, W, H, rad, bokeh);
}

/** Iris Blur (PS 光圈模糊): an elliptical sharp core (semi-axes rx/ry
 *  around cx/cy, rotated by angle) ringed by a feather ramp — the radius
 *  stays 0 inside the ellipse, ramps to `blur` across a feather ring
 *  (feather × the smaller semi-axis, in px) outside it, and holds the full
 *  blur beyond. The whole-canvas radius map rides the shared
 *  variable-radius sampler. */
export function irisBlurPlane(plane: Float32Array, W: number, H: number, spec: IrisBlurSpec, bokeh?: BokehSpec): void {
  const blur = Math.max(0, spec.blur);
  if (blur <= 0) return;
  const rx = Math.max(1, spec.rx);
  const ry = Math.max(1, spec.ry);
  const ang = ((spec.angle ?? 0) * Math.PI) / 180;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const small = Math.min(rx, ry);
  const ring = Math.max(1e-6, Math.max(0, Math.min(1, spec.feather ?? 0.5)) * small);
  const rad = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - spec.cx, dy = y - spec.cy;
      const ux = (dx * ca + dy * sa) / rx;
      const uy = (-dx * sa + dy * ca) / ry;
      const d = Math.sqrt(ux * ux + uy * uy);
      rad[y * W + x] = d <= 1 ? 0 : blur * Math.min(1, ((d - 1) * small) / ring);
    }
  }
  finishGalleryBlur(plane, W, H, rad, bokeh);
}

/** Tilt-Shift: a fully sharp band across the rotated axis; the radius ramps
 *  linearly from the band's edges out to the falloff distance, where it
 *  reaches `blur`. */
export function tiltShiftPlane(plane: Float32Array, W: number, H: number, spec: TiltShiftSpec, bokeh?: BokehSpec): void {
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
  finishGalleryBlur(plane, W, H, rad, bokeh);
}

/** PS Blur-gallery Bokeh (散景): highlights above the threshold keep their
 *  light and chroma through the blur. The residual = the ORIGINAL plane's
 *  per-channel overflow over the threshold floor (a red lamp keeps red —
 *  it never had green to lose), chroma boosted away from the residual's
 *  own luma by `saturation`, weighted by the pixel's highlight share, then
 *  blurred through the SAME radius map as the base plane and screened back
 *  over the dulled plane scaled by `brightness`. `orig` is the pre-blur
 *  plane (the sampler mutates in place). */
export interface BokehSpec { brightness?: number; saturation?: number; threshold?: number }

export function applyBokehPlane(
  orig: Float32Array,
  blurred: Float32Array,
  W: number,
  H: number,
  rad: Float32Array,
  spec: BokehSpec,
): void {
  const brightness = Math.max(0, Math.min(1, spec.brightness ?? 0));
  if (brightness <= 0) return;
  const chroma = 1 + Math.max(0, Math.min(1, spec.saturation ?? 0));
  const floor = Math.max(0, Math.min(1, spec.threshold ?? 0.5)) * 255;
  let radMax = 0;
  for (let i = 0; i < rad.length; i++) if (rad[i] > radMax) radMax = rad[i];
  if (radMax <= 0) return;
  // the highlight residual
  const residual = new Float32Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    const r = orig[p], g = orig[p + 1], b = orig[p + 2];
    // a light is bright in SOME channel — saturated lamps (a red stop light's
    // luma is only ~90) select on the peak channel, not REC709 luma
    const peak = Math.max(r, g, b);
    if (peak <= floor) continue;
    const share = (peak - floor) / Math.max(1, 255 - floor);
    const rc = Math.max(0, r - floor), gc = Math.max(0, g - floor), bc = Math.max(0, b - floor);
    const rl = 0.2126 * rc + 0.7152 * gc + 0.0722 * bc;
    residual[p] = (rl + (rc - rl) * chroma) * share;
    residual[p + 1] = (rl + (gc - rl) * chroma) * share;
    residual[p + 2] = (rl + (bc - rl) * chroma) * share;
    residual[p + 3] = 255;
  }
  // the light spreads by the effect's FULL blur (a variable-radius map has
  // radius 0 where the residual lives — sampling locally would never move
  // the light out of the sharp core), then lands weighted by the local blur
  // fraction: 0 in the sharp core, full deep in the blur
  const constMap = new Float32Array(W * H).fill(radMax);
  variableBlurPlane(residual, W, H, constMap);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    const w = (rad[i] / radMax) * brightness;
    blurred[p] += residual[p] * w;
    blurred[p + 1] += residual[p + 1] * w;
    blurred[p + 2] += residual[p + 2] * w;
  }
}

/** The gallery's shared tail: bokeh needs the ORIGINAL pixels (the sampler
 *  mutates), so with a bokeh spec the original is kept, the base plane
 *  blurs, and the highlight pass screens back over it. Without one this
 *  is just the sampler. */
function finishGalleryBlur(plane: Float32Array, W: number, H: number, rad: Float32Array, bokeh?: BokehSpec): void {
  if (!bokeh || !(bokeh.brightness ?? 0)) {
    variableBlurPlane(plane, W, H, rad);
    return;
  }
  const orig = plane.slice();
  variableBlurPlane(plane, W, H, rad);
  applyBokehPlane(orig, plane, W, H, rad, bokeh);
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


// ---- fixed-radius kernels (the deep walk's runsAtSixteenBits class) -------
// Compositor's own classification: spatial maths whose kernels are naturally
// float, run directly on the premultiplied plane — no 8-bit probe round-trip
// (DeepLayer.run). Each is the 8-bit kernel's same expressions at float; the
// deep plane is premultiplied (the 8-bit path blurs straight ImageData —
// premultiplied is the physically right operation and this walk's convention
// since the variable blur landed). All three are linear, so HDR planes need
// no normalize/restore wrap.

const clampi = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** gaussian-blur: the same 3 box passes at round(radius/√3) with sliding
 *  window sums, clamp-to-edge (boxBlur3's schedule, float samples). */
export function boxBlur3Plane(plane: Float32Array, W: number, H: number, r: number): void {
  if (r < 1) return;
  const n = W * H;
  const tmp = new Float32Array(n * 4);
  const passes = 3;
  const rr = Math.max(1, Math.round(r / Math.sqrt(passes)));
  const win = 2 * rr + 1;
  for (let pass = 0; pass < passes; pass++) {
    // horizontal: plane -> tmp
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      const row = y * W;
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let x = -rr; x <= rr; x++) {
        const i = (row + clampi(x, 0, W - 1)) * 4;
        sr += plane[i]; sg += plane[i + 1]; sb += plane[i + 2]; sa += plane[i + 3];
      }
      for (let x = 0; x < W; x++) {
        const o = (row + x) * 4;
        tmp[o] = sr / win; tmp[o + 1] = sg / win; tmp[o + 2] = sb / win; tmp[o + 3] = sa / win;
        const iAdd = (row + Math.min(W - 1, x + rr + 1)) * 4;
        const iSub = (row + Math.max(0, x - rr)) * 4;
        sr += plane[iAdd] - plane[iSub];
        sg += plane[iAdd + 1] - plane[iSub + 1];
        sb += plane[iAdd + 2] - plane[iSub + 2];
        sa += plane[iAdd + 3] - plane[iSub + 3];
      }
    }
    // vertical: tmp -> plane
    for (let x = 0; x < W; x++) {
      throwIfCancelled();
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let y = -rr; y <= rr; y++) {
        const i = (clampi(y, 0, H - 1) * W + x) * 4;
        sr += tmp[i]; sg += tmp[i + 1]; sb += tmp[i + 2]; sa += tmp[i + 3];
      }
      for (let y = 0; y < H; y++) {
        const o = (y * W + x) * 4;
        plane[o] = sr / win; plane[o + 1] = sg / win; plane[o + 2] = sb / win; plane[o + 3] = sa / win;
        const iAdd = (Math.min(H - 1, y + rr + 1) * W + x) * 4;
        const iSub = (Math.max(0, y - rr) * W + x) * 4;
        sr += tmp[iAdd] - tmp[iSub];
        sg += tmp[iAdd + 1] - tmp[iSub + 1];
        sb += tmp[iAdd + 2] - tmp[iSub + 2];
        sa += tmp[iAdd + 3] - tmp[iSub + 3];
      }
    }
  }
}

/** motion-blur: the same shifted-copies sum (steps at 1px, edge clamp). */
export function motionBlurPlane(plane: Float32Array, W: number, H: number, angle: number, distance: number): void {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = -Math.sin(rad); // screen y grows downward
  const steps = Math.max(1, Math.round(distance));
  const acc = new Float32Array(W * H * 4);
  const w = 1 / steps;
  for (let s = 0; s < steps; s++) {
    const t = s - (steps - 1) / 2;
    const ox = Math.round(dx * t);
    const oy = Math.round(dy * t);
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      const sy = clampi(y + oy, 0, H - 1);
      for (let x = 0; x < W; x++) {
        const sx = clampi(x + ox, 0, W - 1);
        const si = (sy * W + sx) * 4;
        const o = (y * W + x) * 4;
        acc[o] += plane[si] * w;
        acc[o + 1] += plane[si + 1] * w;
        acc[o + 2] += plane[si + 2] * w;
        acc[o + 3] += plane[si + 3] * w;
      }
    }
  }
  plane.set(acc);
}

/** unsharp mask: orig + amount·(orig − blurred); RGB clamps to the pixel's
 *  alpha (the premultiplied invariant — the 8-bit path's 0..255 clamp), the
 *  overshoot keeps the pop. */
export function sharpenPlane(plane: Float32Array, W: number, H: number, radius: number, amount: number): void {
  const blurred = plane.slice();
  boxBlur3Plane(blurred, W, H, Math.max(1, Math.round(radius)));
  const k = amount / 100;
  const n = W * H;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const a = plane[i + 3];
    for (let c = 0; c < 3; c++) {
      const v = plane[i + c] + (plane[i + c] - blurred[i + c]) * k;
      plane[i + c] = v < 0 ? 0 : v > a ? a : v;
    }
  }
}
