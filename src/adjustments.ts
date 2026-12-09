/**
 * Per-pixel adjustment math. Pure functions over RGBA8 pixel buffers
 * (straight alpha, sRGB working space). Point operations build a 256-entry
 * LUT; hue-saturation works per pixel in HSL space (luma-preserving desat).
 * Neighborhood operations (blur/motion blur) need buffer dimensions and run
 * a 3-pass box blur ≈ gaussian — deterministic and dependency-free.
 *
 * `strength` (0..1) mixes the adjusted result with the source:
 *   out = src + (adjusted - src) * strength
 */
import type { Adjustment } from './types.js';
import { throwIfCancelled } from './cancel.js';
import { progressiveBlurPlane, fieldBlurPlane, tiltShiftPlane, radialBlurPlane, irisBlurPlane } from './pblur.js';
import { wavePlane } from './paint/wave.js';
import { crtLutFor, crtLookup, crtStatistics, type CrtSettings, type CrtStats, crtLookupTo, CRT_OUT } from './crt.js';
import { crtShadowsApply8 } from './crt-shadows.js';
import { applyLensEffect } from './lens-effects.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/* ── Photoshop's gradient interpolation ─────────────────────────────────────
 * The 2023+ Gradient editor interpolates per *method*: Classic in sRGB,
 * Linear in linear light, Perceptual in Oklab; Smooth is Oklab with a measured
 * easing. Smoothness (0..1) blends the straight line with a Catmull-Rom spline
 * through the stops (end tangents at half the chord slope), and each segment's
 * midpoint remaps progress piecewise-linearly. All of it is corpus-verified —
 * ignoring smoothness alone costs 16/255 on a gradient map. */
export type GradientMethod = 'classic' | 'perceptual' | 'linear' | 'smooth';
export interface GradientOptions {
  midpoints?: number[]; // per segment, 0.5 = linear progress
  smoothness?: number; // 0..1
  method?: GradientMethod;
}
const srgbToLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linToSrgb = (c: number) => {
  const v = clamp(c, 0, 1);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
};
function rgbToOklab(rgb: number[]): number[] {
  const [r, g, b] = rgb.map(srgbToLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function oklabToRgb(p: number[]): number[] {
  const l = (p[0] + 0.3963377774 * p[1] + 0.2158037573 * p[2]) ** 3;
  const m = (p[0] - 0.1055613458 * p[1] - 0.0638541728 * p[2]) ** 3;
  const s = (p[0] - 0.0894841775 * p[1] - 1.291485548 * p[2]) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(linToSrgb);
}
/** Smooth's progress at u = 0, 1/16 … 1 (Photoshop 27.11, measured). */
const SMOOTH_EASE = [0, 0.0438, 0.099, 0.1644, 0.2303, 0.2988, 0.3667, 0.433, 0.4974, 0.5642, 0.6302, 0.6985, 0.7656, 0.8333, 0.8945, 0.9517, 1];
function smoothEase(u: number): number {
  const x = clamp(u, 0, 1) * 16;
  const i = Math.min(15, Math.floor(x));
  return SMOOTH_EASE[i] + (SMOOTH_EASE[i + 1] - SMOOTH_EASE[i]) * (x - i);
}

/** Colour at `t` (0..1) for sorted stops, in the method's space. */
export function sampleGradient(
  stops: Array<{ pos: number; color: [number, number, number] }>,
  t: number,
  opts: GradientOptions = {},
): [number, number, number] {
  const n = stops.length;
  if (n === 0) return [0, 0, 0];
  if (n === 1 || t <= stops[0].pos) return stops[0].color;
  if (t >= stops[n - 1].pos) return stops[n - 1].color;
  const method = opts.method ?? 'classic';
  const smooth = clamp(opts.smoothness ?? 0, 0, 1);
  const toSpace = (c: [number, number, number]): number[] => {
    const v = c.map((x) => x / 255);
    return method === 'classic' ? v : method === 'linear' ? v.map(srgbToLin) : rgbToOklab(v);
  };
  const fromSpace = (v: number[]): [number, number, number] =>
    (method === 'classic'
      ? v.map((x) => clamp(x, 0, 1))
      : method === 'linear'
        ? v.map(linToSrgb)
        : oklabToRgb(v)).map((x) => x * 255) as [number, number, number];
  let i = 0;
  while (i < n - 2 && t > stops[i + 1].pos) i++;
  const [t0, t1] = [stops[i].pos, stops[i + 1].pos];
  const p0 = toSpace(stops[i].color);
  const p1 = toSpace(stops[i + 1].color);
  let u = (t - t0) / Math.max(t1 - t0, 1e-6);
  const mid = clamp(opts.midpoints?.[i] ?? 0.5, 0.05, 0.95);
  u = u <= mid ? (0.5 * u) / mid : 0.5 + (0.5 * (u - mid)) / (1 - mid);
  if (method === 'smooth') {
    const e = smoothEase(u);
    return fromSpace(p0.map((v, c) => v + (p1[c] - v) * e));
  }
  // Catmull-Rom tangents per unit t; the ends use half the chord slope.
  const tangent = (k: number): number[] => {
    let a: number, b: number;
    if (k === 0) { a = 0; b = 1; } else if (k === n - 1) { a = n - 2; b = n - 1; } else { a = k - 1; b = k + 1; }
    const d = Math.max(1e-6, stops[b].pos - stops[a].pos);
    const half = k === 0 || k === n - 1 ? 0.5 : 1;
    return stops[b].color.map((_, c) => (toSpace(stops[b].color)[c] - toSpace(stops[a].color)[c]) / d * half);
  };
  const m0 = tangent(i), m1 = tangent(i + 1);
  const h = Math.max(1e-6, t1 - t0);
  const [u2, u3] = [u * u, u * u * u];
  const [h00, h10, h01, h11] = [2 * u3 - 3 * u2 + 1, u3 - 2 * u2 + u, -2 * u3 + 3 * u2, u3 - u2];
  return fromSpace(p0.map((v, c) => {
    const linear = v + (p1[c] - v) * u;
    const spline = h00 * v + h10 * h * m0[c] + h01 * p1[c] + h11 * h * m1[c];
    const value = linear + (spline - linear) * smooth;
    // the spline may overshoot the segment's own two colours — never invent them
    return clamp(value, Math.min(v, p1[c]), Math.max(v, p1[c]));
  }));
}


/* ── Photo Filter / Selective Color / Vibrance ──────────────────────────────
 * Ports of the clean-room, corpus-measured specs (PhotoCraft's adjust.rs). */
const D50_WHITE = [0.96422, 1, 0.82521];
const SRGB_TO_XYZ_D50 = [[0.436074, 0.385064, 0.14308], [0.222504, 0.716878, 0.060618], [0.013932, 0.097104, 0.714173]];
const XYZ_D50_TO_SRGB = [[3.133856, -1.616867, -0.490615], [-0.978768, 1.916142, 0.033454], [0.071945, -0.228991, 1.405243]];
const lum601 = (c: number[]): number => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
/** ClipColor: move toward the grey until every channel is in 0..top, keeping luminosity. */
function clipColor(c: number[], top: number): number[] {
  const l = lum601(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let out = [...c];
  if (n < 0) {
    const d = l - n;
    out = out.map((v) => (l > 0 && d > 0 ? l + ((v - l) * l) / d : l));
  }
  if (x > top) {
    const d = x - l;
    out = out.map((v) => (l < top && d > 0 ? l + ((v - l) * (top - l)) / d : l));
  }
  return out;
}
/** Luminosity blend's SetLum: give `c` the luminosity `l`. */
function setLum(c: number[], l: number): number[] {
  const d = l - lum601(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d], 1);
}
/** Photo Filter as one linear-light matrix: the pixel's D50 XYZ scaled by the
 *  filter colour's, mixed in by `density`. */
/** Exported for src/deep-color.ts (the 32-bit verdict normalizes Y —
 *  unlike the 8-bit path's false). */
export function photoFilterMatrix(color: number[], density: number, normalizeY: boolean): number[][] {
  const d = clamp(density, 0, 1);
  const lin = color.map((v) => srgbToLin(clamp(v, 0, 1)));
  const xyz = SRGB_TO_XYZ_D50.map((row) => row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2]);
  let s = [0, 1, 2].map((i) => 1 - d + (d * xyz[i]) / D50_WHITE[i]);
  if (normalizeY && s[1] > 1e-6) s = s.map((v) => v / s[1]);
  return [0, 1, 2].map((r) => [0, 1, 2].map((c) => [0, 1, 2].reduce((sum, k) => sum + XYZ_D50_TO_SRGB[r][k] * s[k] * SRGB_TO_XYZ_D50[k][c], 0)));
}
/** How much a colour belongs to each Selective Color range: reds, yellows,
 *  greens, cyans, blues, magentas, whites, neutrals, blacks. */
function selectiveWeights(c: number[]): number[] {
  const max = Math.max(c[0], c[1], c[2]);
  const min = Math.min(c[0], c[1], c[2]);
  const mid = c[0] + c[1] + c[2] - max - min;
  const top = (i: number) => (c[i] >= max ? max - mid : 0);
  const bottom = (i: number) => (c[i] <= min ? mid - min : 0);
  return [
    top(0), bottom(2), top(1), bottom(0), top(2), bottom(1),
    Math.max((min - 0.5) * 2, 0),
    clamp(1 - Math.abs(max - 0.5) - Math.abs(min - 0.5), 0, 1),
    Math.max((0.5 - max) * 2, 0),
  ];
}
/** Positive Vibrance's saturation boost, fitted to Photoshop measurements. */
const VIBRANCE_BOOST = [0.5001, 0.0887, 0.4374, 0.7573, -0.8113, 0.5154, 2.8026];
function vibranceLin(c: number[], v: number): number[] {
  const mx = Math.max(c[0], c[1], c[2]);
  const mn = Math.min(c[0], c[1], c[2]);
  if (mx <= 0 || mx - mn <= 1e-9) return c;
  const t = 1 - mn / mx;
  const shape = t * (1 - t) * (2 - t + t * t) * mx * Math.max(1 - mx, 0);
  let t2: number, v2: number;
  if (v < 0) {
    const a = -v;
    t2 = t * (1 - a / 4) * (1 - a + (a * t * (1 + t)) / 2);
    v2 = mx - a * shape;
  } else {
    const [c0, c1, p, q, r0, ra, rt] = VIBRANCE_BOOST;
    const d = mx - mn;
    const h = (mx === c[0] ? ((c[1] - c[2]) / d + 6) % 6 : mx === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4) * 60;
    const skin = h <= 30 ? 1 : h < 45 ? (45 - h) / 15 : h < 300 ? 0 : (h - 300) / 60;
    const a = v * (1 - skin) + 0.64 * v ** 1.6 * skin;
    const boost = (c0 * a + c1 * a * a) * t ** p * (1 - t) ** q * Math.exp((r0 + ra * a + rt * (1 - t)) * Math.max(1 - mx, 0));
    t2 = Math.min(t * (1 + boost), 1);
    v2 = mx + (v / 4) * shape;
  }
  const m2 = v2 * (1 - t2);
  const k = (v2 - m2) / (mx - mn);
  return c.map((x) => m2 + (x - mn) * k);
}

/** Seeded PRNG (mulberry32) — add-noise is stable between sessions. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** In-place 3-pass box blur on RGBA (straight alpha), radius r. O(n) slides. */
/** Radial lens distortion in place (port of Compositor's LensPixels.c):
 *  backward-mapped bilinear around the image center; at ±k the corner
 *  sample point moves k of its distance from the center (k > 0 pulls
 *  corners inward = removes barrel). Pixel centers; identical weights on
 *  all four channels keep straight alpha straight. */
function lensDistort(data: Uint8ClampedArray, W: number, H: number, k: number): void {
  if (k === 0 || W < 2 || H < 2) return;
  const src = new Uint8ClampedArray(data);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const halfDiagonal2 = cx * cx + cy * cy;
  for (let y = 0; y < H; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx;
      const scale = 1 - (k * (dx * dx + dy * dy)) / halfDiagonal2;
      // source position in pixel-center coordinates
      const sx = cx + dx * scale - 0.5;
      const sy = cy + dy * scale - 0.5;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const sums = [0, 0, 0, 0];
      for (let j = 0; j < 2; j++) {
        const row = y0 + j;
        if (row < 0 || row >= H) continue;
        const wy = j ? fy : 1 - fy;
        if (wy === 0) continue;
        for (let i = 0; i < 2; i++) {
          const column = x0 + i;
          if (column < 0 || column >= W) continue;
          const weight = wy * (i ? fx : 1 - fx);
          if (weight === 0) continue;
          const si = (row * W + column) * 4;
          for (let c = 0; c < 4; c++) sums[c] += weight * src[si + c];
        }
      }
      const di = (y * W + x) * 4;
      for (let c = 0; c < 4; c++) data[di + c] = Math.round(sums[c]);
    }
  }
}

/** Hue in degrees of an rgb triple normalized to 0..1 (port of Compositor's
 *  pixel_hue_deg); achromatic input yields 0. */
export function pixelHueDeg(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const chroma = max - min;
  if (chroma < 1e-6) return 0;
  let hue: number;
  if (max === r) hue = ((g - b) / chroma) % 6;
  else if (max === g) hue = (b - r) / chroma + 2;
  else hue = (r - g) / chroma + 4;
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

/** Inclusive hue range test; low > high wraps through red (e.g. 300..30). */
export function hueInRange(hue: number, low: number, high: number): boolean {
  return low <= high ? hue >= low && hue <= high : hue >= low || hue <= high;
}

/** CA removal in place (port of Compositor's optics_chromatic): red samples
 *  radially inward, blue outward, green untouched — the shift grows with the
 *  squared distance from the center, 0.45×2.5 px at the corners at 100.
 *  Straight alpha: only red/blue channels move, coverage never changes. */
/**
 * RGB Split's spectral dispersion (a CPU port of Compositor 1.5.5's
 * MetalDispersion, MIT): every pixel gathers the image from many places
 * along the split, each tinted by its place in the spectrum — blue at one
 * end, green in the middle, red at the other — so a hard edge fans into a
 * continuous rainbow, not three offset copies. Blur smears every sample
 * both ways along the split into streaks. Linear splits horizontally
 * everywhere; radial fans out from the center, more the farther from it,
 * the center staying sharp. Sampling is edge-extended (the image's sides
 * carry their edge pixels on), premultiplied throughout.
 */
function rgbSplit(data: Uint8ClampedArray, W: number, H: number, amount: number, radial: boolean, blur: number): void {
  if (amount <= 0 && blur <= 0) return;
  const src = new Uint8ClampedArray(data);
  const cx = W / 2;
  const cy = H / 2;
  const reach = Math.max(1, Math.min(W, H) / 2);
  const n = 14; // spectral samples
  const m = blur > 0 ? 9 : 1; // streak samples
  const tap = (x: number, y: number): number => {
    // edge-extend both axes
    const xi = x < 0 ? 0 : x >= W ? W - 1 : x | 0;
    const yi = y < 0 ? 0 : y >= H ? H - 1 : y | 0;
    return (yi * W + xi) * 4;
  };
  const smoothstep = (a: number, b: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const jitter = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1;
      let ax = 1;
      let ay = 0;
      if (radial) {
        ax = (x - cx) / reach;
        ay = (y - cy) / reach;
      }
      const sx = ax * amount;
      const sy = ay * amount;
      const kx = ax * blur;
      const ky = ay * blur;
      let cr = 0, cg = 0, cb = 0, ar = 0, ag = 0, ab = 0, tr = 0, tg = 0, tb = 0;
      for (let i = 0; i < n; i++) {
        // −1 is the blue end, 0 green, 1 red: red lands ahead along the
        // split, blue behind
        const t = ((i + jitter) / n) * 2 - 1;
        const wr = smoothstep(-0.3, 1, t);
        const wg = 1 - smoothstep(0, 1, Math.abs(t)) + 0.05;
        const wb = smoothstep(-0.3, 1, -t);
        for (let j = 0; j < m; j++) {
          const u = m === 1 ? 0 : (j + jitter) / m - 0.5;
          const p = tap(x - sx * t - kx * u, y - sy * t - ky * u);
          const a4 = src[p + 3] / 255;
          cr += wr * src[p] * a4; cg += wg * src[p + 1] * a4; cb += wb * src[p + 2] * a4;
          ar += wr * a4; ag += wg * a4; ab += wb * a4;
          tr += wr; tg += wg; tb += wb;
        }
      }
      cr /= tr; cg /= tg; cb /= tb; ar /= tr; ag /= tg; ab /= tb;
      const alpha = Math.max(ar, ag, ab);
      const o = (y * W + x) * 4;
      data[o] = Math.min(cr, alpha * 255);
      data[o + 1] = Math.min(cg, alpha * 255);
      data[o + 2] = Math.min(cb, alpha * 255);
      data[o + 3] = Math.round(alpha * 255);
    }
  }
}

function chromaticShift(data: Uint8ClampedArray, W: number, H: number, amount: number): void {
  const strength = (amount / 100) * 0.45;
  if (strength <= 0 || W < 2 || H < 2) return;
  const src = new Uint8ClampedArray(data);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const maxR = Math.hypot(cx, cy);
  for (let y = 0; y < H; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx;
      const radial = Math.hypot(dx, dy) / maxR;
      const shift = strength * radial * radial * 2.5;
      const i = (y * W + x) * 4;
      if (shift < 0.5) continue;
      const rx = clamp(Math.round(x - shift), 0, W - 1);
      const bx = clamp(Math.round(x + shift), 0, W - 1);
      data[i] = src[(y * W + rx) * 4];
      data[i + 2] = src[(y * W + bx) * 4 + 2];
    }
  }
}

export function boxBlur3(data: Uint8ClampedArray, W: number, H: number, r: number): void {
  if (r < 1) return;
  const n = W * H;
  const tmp = new Float32Array(n * 4);
  const passes = 3;
  const rr = Math.max(1, Math.round(r / Math.sqrt(passes)));
  const win = 2 * rr + 1;
  for (let pass = 0; pass < passes; pass++) {
    // horizontal: data -> tmp
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      const row = y * W;
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let x = -rr; x <= rr; x++) {
        const i = (row + clamp(x, 0, W - 1)) * 4;
        sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; sa += data[i + 3];
      }
      for (let x = 0; x < W; x++) {
        const o = (row + x) * 4;
        tmp[o] = sr / win; tmp[o + 1] = sg / win; tmp[o + 2] = sb / win; tmp[o + 3] = sa / win;
        const iAdd = (row + Math.min(W - 1, x + rr + 1)) * 4;
        const iSub = (row + Math.max(0, x - rr)) * 4;
        sr += data[iAdd] - data[iSub];
        sg += data[iAdd + 1] - data[iSub + 1];
        sb += data[iAdd + 2] - data[iSub + 2];
        sa += data[iAdd + 3] - data[iSub + 3];
      }
    }
    // vertical: tmp -> data
    for (let x = 0; x < W; x++) {
      throwIfCancelled();
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let y = -rr; y <= rr; y++) {
        const i = (clamp(y, 0, H - 1) * W + x) * 4;
        sr += tmp[i]; sg += tmp[i + 1]; sb += tmp[i + 2]; sa += tmp[i + 3];
      }
      for (let y = 0; y < H; y++) {
        const o = (y * W + x) * 4;
        data[o] = sr / win; data[o + 1] = sg / win; data[o + 2] = sb / win; data[o + 3] = sa / win;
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

/* ── Fast non-local means (denoise-nlm) ─────────────────────────────────────
 * Buades' NLM in the OpenCV integral-image formulation: every shift of a
 * 7×7 search window contributes exp(−P/h²)-weighted patch pixels, where P
 * is the 5×5 box-sum of squared diffs between the center and the shifted
 * patch — two integral images per shift make both box sums O(1). Luma
 * denoises on Rec.601 Y with the strength-derived h; chroma (Cb/Cr as
 * offsets from Y) denoises jointly with its own h — PS's Reduce Noise +
 * Reduce Color Noise. The planes carry integers (y·1, (b−y)·1000,
 * (r−y)·1000 scaled) so squared diffs are exact f64 integers and the
 * integral images stay exact; exp is the one transcendental step (both
 * engines agree, as with camera-raw). The mirror lives in
 * engine-rs/src/adjustments.rs — same expressions, same order, move
 * together. */
const NLM_SEARCH = 3; // 7×7 search window
const NLM_PATCH = 2; // 5×5 patch

export function nlmIntegral(plane: Float64Array, W: number, H: number, ii: Float64Array): void {
  // ii is (H+1)×(W+1); row 0 and col 0 stay zero
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    const o = y * W, io = (y + 1) * (W + 1), ip = y * (W + 1);
    let rowSum = 0;
    for (let x = 0; x < W; x++) {
      rowSum += plane[o + x];
      ii[io + x + 1] = ii[ip + x + 1] + rowSum;
    }
  }
}

export function nlmBoxSum(ii: Float64Array, W: number, H: number, x: number, y: number): number {
  // clamped box = only in-bounds patch pixels count (OpenCV's crop)
  const x0 = Math.max(0, x - NLM_PATCH), x1 = Math.min(W - 1, x + NLM_PATCH);
  const y0 = Math.max(0, y - NLM_PATCH), y1 = Math.min(H - 1, y + NLM_PATCH);
  const a = (y1 + 1) * (W + 1), b = y0 * (W + 1);
  return ii[a + x1 + 1] - ii[b + x1 + 1] - ii[a + x0] + ii[b + x0];
}

/** One NLM pass over `pl` (1 luma plane, or the 2 chroma planes whose joint
 *  distances share one weight flow); returns the smoothed planes. */
export function nlmPass(pl: Float64Array[], W: number, H: number, hSq: number): Float64Array[] {
  const n = W * H;
  const npl = pl.length;
  const accW = new Float64Array(n);
  const accV: Float64Array[] = [];
  for (let c = 0; c < npl; c++) accV.push(new Float64Array(n));
  const ii = new Float64Array((W + 1) * (H + 1)); // distances, then weights
  const iv: Float64Array[] = [];
  for (let c = 0; c < npl; c++) iv.push(new Float64Array((W + 1) * (H + 1)));
  const w = new Float64Array(n);
  const dP = new Float64Array(n);
  const wv = new Float64Array(n);
  for (let sy = -NLM_SEARCH; sy <= NLM_SEARCH; sy++) {
    for (let sx = -NLM_SEARCH; sx <= NLM_SEARCH; sx++) {
      // squared diff plane against the shifted sample (borders clamp)
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        const ty = clamp(y + sy, 0, H - 1) * W;
        for (let x = 0; x < W; x++) {
          const q = ty + clamp(x + sx, 0, W - 1);
          const p = y * W + x;
          const d0 = pl[0][p] - pl[0][q];
          let d = d0 * d0;
          if (npl === 2) {
            const d1 = pl[1][p] - pl[1][q];
            d += d1 * d1;
          }
          dP[p] = d;
        }
      }
      nlmIntegral(dP, W, H, ii);
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        for (let x = 0; x < W; x++) {
          w[y * W + x] = Math.exp(-nlmBoxSum(ii, W, H, x, y) / hSq);
        }
      }
      nlmIntegral(w, W, H, ii);
      for (let c = 0; c < npl; c++) {
        for (let p = 0; p < n; p++) wv[p] = w[p] * pl[c][p];
        nlmIntegral(wv, W, H, iv[c]);
      }
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        for (let x = 0; x < W; x++) {
          const p = y * W + x;
          accW[p] += nlmBoxSum(ii, W, H, x, y);
          for (let c = 0; c < npl; c++) accV[c][p] += nlmBoxSum(iv[c], W, H, x, y);
        }
      }
    }
  }
  return accV.map((a, c) => {
    const out = new Float64Array(n);
    for (let p = 0; p < n; p++) out[p] = a[p] / accW[p];
    return out;
  });
}

/** The shift (0,0) always contributes w=1, so accW never underflows. */
function nlmDenoise(
  data: Uint8ClampedArray, W: number, H: number,
  hY: number, hC: number, detail: number, k: number,
): void {
  if (W * H * 4 !== data.length) throw new Error('denoise-nlm needs the raster dimensions (W, H)');
  const n = W * H;
  const yP = new Float64Array(n), cbP = new Float64Array(n), crP = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    if ((p & 8191) === 0) throwIfCancelled();
    const i = p * 4;
    // integer planes: y = 299r+587g+114b (Rec.601 ×1000), cb = 1000b−y,
    // cr = 1000r−y — reconstruction inverts the same three coefficients
    const y = 299 * data[i] + 587 * data[i + 1] + 114 * data[i + 2];
    yP[p] = y;
    cbP[p] = 1000 * data[i + 2] - y;
    crP[p] = 1000 * data[i] - y;
  }
  // h arrives in the 0..255 luma scale; the planes are ×1000, so h² scales ×1e6
  const yO = nlmPass([yP], W, H, hY * hY * 1e6 * detail)[0];
  let cbO: Float64Array = cbP, crO: Float64Array = crP;
  if (hC > 0) {
    const co = nlmPass([cbP, crP], W, H, hC * hC * 1e6 * detail);
    cbO = co[0]; crO = co[1];
  }
  for (let p = 0; p < n; p++) {
    if ((p & 8191) === 0) throwIfCancelled();
    const i = p * 4;
    const y = yO[p], cb = cbO[p], cr = crO[p];
    const r = clamp((y + cr) / 1000, 0, 255);
    const b = clamp((y + cb) / 1000, 0, 255);
    const g = clamp((587 * y - 299 * cr - 114 * cb) / 587000, 0, 255);
    data[i] += (r - data[i]) * k;
    data[i + 1] += (g - data[i + 1]) * k;
    data[i + 2] += (b - data[i + 2]) * k;
  }
}

/**
 * Photoshop's curve is a NATURAL CUBIC SPLINE through the points (it may
 * overshoot between nodes, clamped 0..255), constant outside the first/last
 * node — not the piecewise-linear fit (clean-room spec).
 */
function curveLut(input: Array<{ x: number; y: number }>): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  const at = curveAt(input);
  for (let i = 0; i < 256; i++) lut[i] = at(i);
  return lut;
}

/** The natural cubic spline through `input` as a function of the 0..255
 *  sample (the LUT body, shared with the 32-bit linear-domain path). */
export function curveAt(input: Array<{ x: number; y: number }>): (i: number) => number {
  const pts = [...input].sort((a, b) => a.x - b.x);
  const n = pts.length;
  if (n < 2) return (i: number) => i;
  const m2 = new Float64Array(n);
  if (n > 2) {
    // second derivatives of the natural spline — tridiagonal solve
    const c = new Float64Array(n), d = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const h0 = pts[i].x - pts[i - 1].x, h1 = pts[i + 1].x - pts[i].x;
      const a = h0 / 6, b = (h0 + h1) / 3, cc = h1 / 6;
      const rhs = (pts[i + 1].y - pts[i].y) / h1 - (pts[i].y - pts[i - 1].y) / h0;
      const denom = b - (h0 / 6) * c[i - 1];
      c[i] = cc / denom;
      d[i] = (rhs - (h0 / 6) * d[i - 1]) / denom;
    }
    for (let i = n - 2; i >= 1; i--) m2[i] = d[i] - c[i] * m2[i + 1];
  }
  let j = 0, last = -1;
  return (i: number): number => {
    if (i < last) j = 0; // the segment cursor assumes a monotone scan
    last = i;
    if (i <= pts[0].x) return Math.max(0, Math.min(255, pts[0].y));
    if (i >= pts[n - 1].x) return Math.max(0, Math.min(255, pts[n - 1].y));
    while (j < n - 2 && pts[j + 1].x < i) j++;
    const x0 = pts[j].x, y0 = pts[j].y, x1 = pts[j + 1].x, y1 = pts[j + 1].y;
    const h = x1 - x0;
    const A = (x1 - i) / h, B = (i - x0) / h;
    const y = A * y0 + B * y1 + ((A * A * A - A) * m2[j] + (B * B * B - B) * m2[j + 1]) * h * h / 6;
    return Math.max(0, Math.min(255, y));
  };
}

function identityLut(): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = i;
  return lut;
}

/** The per-channel tone table an adjustment collapses to (levels / curves /
 *  brightness-contrast), or null for kinds that are not a pointwise curve.
 *  Exported for the PSD oracle's ink-space bakes: Photoshop applies those
 *  three to a CMYK document's STORED channel values (1 − ink), which is the
 *  same table read on the stored byte. */
/** Float-direct per-pixel evaluators for the point kinds the deep walk runs
 *  without the 8-bit probe round-trip (depth-preserving edits): the same
 *  closed forms the 8-bit LUTs sample at integers, evaluated at float
 *  straight 0..255 values. Returns null for kinds without one. */
export function pointFloatFn(adj: Adjustment): ((r: number, g: number, b: number) => [number, number, number]) | null {
  switch (adj.type) {
    case 'levels': {
      const { inBlack, inWhite, gamma, outBlack, outWhite } = adj;
      const range = inWhite - inBlack;
      const outRange = outWhite - outBlack;
      const one = (v: number): number => {
        const t = clamp((v - inBlack) / range, 0, 1);
        return outBlack + Math.pow(t, 1 / gamma) * outRange;
      };
      return (r, g, b) => [one(r), one(g), one(b)];
    }
    case 'curves': {
      const comp = curveAt(adj.points ?? []);
      const channels = adj.channels
        ? {
            r: adj.channels.red ? curveAt(adj.channels.red) : null,
            g: adj.channels.green ? curveAt(adj.channels.green) : null,
            b: adj.channels.blue ? curveAt(adj.channels.blue) : null,
          }
        : null;
      if (channels) {
        return (r, g, b) => {
          const x = [channels.r ? channels.r(r) : r, channels.g ? channels.g(g) : g, channels.b ? channels.b(b) : b];
          return [comp(x[0]), comp(x[1]), comp(x[2])];
        };
      }
      return (r, g, b) => [comp(r), comp(g), comp(b)];
    }
    case 'brightness-contrast': {
      const at = bcAt(adj.brightness, adj.contrast, adj.legacy === true);
      return (r, g, b) => [at(r), at(g), at(b)];
    }
    case 'threshold': {
      const cut = 100 * adj.level - 50;
      return (r, g, b) => (30 * r + 59 * g + 11 * b > cut ? [255, 255, 255] : [0, 0, 0]);
    }
    case 'posterize': {
      const levels = Math.max(2, adj.levels);
      const one = (v: number): number => Math.round(Math.floor((Math.min(255, Math.max(0, v)) * levels) / 256) * (255 / (levels - 1)));
      return (r, g, b) => [one(r), one(g), one(b)];
    }
    default:
      return null;
  }
}

export function toneLut(adj: Adjustment): Uint8ClampedArray | null {
  return buildLut(adj);
}

/** Brightness/Contrast as one 256-entry tone table (both modes are pointwise
 *  curves). Shared by the RGB path and the CMYK ink-space bake. */
function bcLut(b: number, c: number, legacy: boolean): Uint8ClampedArray {
  const at = bcAt(b, c, legacy);
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(at(i) * 255);
  return lut;
}

/** Brightness/contrast as a function of the 0..255 sample (the LUT body). */
function bcAt(b: number, c: number, legacy: boolean): (i: number) => number {
  const at = (i: number): number => {
    const v = i / 255;
    if (legacy) {
      // legacy (Photoshop-measured, port of the clean-room spec): contrast
      // scales around 128/255; brightness applies BEFORE contrast when
      // contrast >= 0 and AFTER when < 0
      const bv = b / 255;
      const cc = Math.max(-100, Math.min(99, c));
      const k = cc >= 0 ? 1 / (1 - cc / 100) : 1 + cc / 100;
      const [pre, post] = cc >= 0 ? [bv, 0] : [0, bv];
      const PIVOT = 128 / 255;
      return Math.max(0, Math.min(1, (v + pre - PIVOT) * k + PIVOT + post));
    }
    // modern (CS3+): brightness curve (knee at 126/255, power s, roll-off
    // to 1 with slope e; negative brightness = the inverse), then a
    // mirrored cubic-Hermite contrast around 0.5
    let x = v;
    if (b !== 0) {
      const ab = Math.abs(b);
      const s = Math.pow(1.375, ab / 50);
      const e = 1 / (1 + 0.084 * ab);
      const knee = 126 / 255;
      const x0 = Math.min(knee / s, 1);
      const raised = (t: number): number => {
        if (t <= x0) return Math.min(knee, s * t);
        const h = Math.max(1 - x0, 1e-6);
        const tt = Math.max(0, Math.min(1, (t - x0) / h));
        const t2 = tt * tt, t3 = t2 * tt;
        return (2 * t3 - 3 * t2 + 1) * knee + (t3 - 2 * t2 + tt) * h * s + (-2 * t3 + 3 * t2) + (t3 - t2) * h * e;
      };
      if (b > 0) {
        x = raised(v);
      } else {
        // inverse by bisection (the curve is monotone on [0,1])
        let lo = 0, hi = 1;
        for (let it = 0; it < 32; it++) {
          const mid = (lo + hi) / 2;
          if (raised(mid) < v) lo = mid; else hi = mid;
        }
        x = (lo + hi) / 2;
      }
    }
    if (c !== 0) {
      const k = c / 128;
      const end = 1 - k, mid = 1 + k;
      const half = (t: number): number => {
        const t2 = t * t, t3 = t2 * t;
        return end * 0.5 * (t3 - 2 * t2 + t) + (-2 * t3 + 3 * t2) * 0.5 + mid * 0.5 * (t3 - t2);
      };
      const y = x <= 0.5 ? half(x / 0.5) : 1 - half((1 - x) / 0.5);
      x = Math.max(0, Math.min(1, y));
    }
    return x;
  };
  return at;
}

/** Byte LUT for a kernel that lives on LINEAR samples (32-bit documents):
 *  entry i is the encoded byte, so the decode/encode happens per entry at
 *  full precision. Indexing a linear 0..255 table instead would quantize the
 *  shadows to 1/255 linear steps — up to 5 codes of error after re-encoding. */
function lutForLinearKernel(g: (lin: number) => number): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(clamp(linToView(g(viewToLin(i / 255))) * 255, 0, 255));
  return lut;
}

function buildLut(adj: Adjustment, linear = false, gray = false): Uint8ClampedArray | null {
  const lut = new Uint8ClampedArray(256);
  switch (adj.type) {    case 'exposure': {
      // PS's Exposure linearizes through a pure 2.2 power (not the sRGB
      // piecewise — corpus-verified), applies stops/offset/gamma in linear,
      // re-encodes. No offset/gamma = the plain multiplicative LUT.
      const off = (adj as { offset?: number }).offset;
      const gam = (adj as { gamma?: number }).gamma;
      if (off === undefined && gam === undefined) {
        const k = Math.pow(2, adj.exposure);
        for (let i = 0; i < 256; i++) lut[i] = i * k;
        return lut;
      }
      const m = Math.pow(2, adj.exposure);
      const o = off ?? 0;
      const g = gam && gam !== 1 ? 1 / gam : 1;
      if (linear) {
        // 32-bit: stops/offset/gamma evaluate on the linear sample directly
        // (corpus-exact: mean 0.57 on exposure.psd)
        return lutForLinearKernel((lin) => Math.pow(Math.max(0, lin * m + o), g));
      }
      // the document's own tone curve: 2.2 for RGB, ~1.73 for a grayscale
      // working space (Dot Gain 20%) — corpus-fitted on gray8/gray16 exposure
      const trc = gray ? 1.73 : 2.2;
      for (let i = 0; i < 256; i++) {
        const lin = Math.pow(i / 255, trc) * m + o;
        lut[i] = Math.max(0, Math.min(255, Math.pow(Math.max(0, lin), g * (1 / trc)) * 255));
      }
      return lut;
    }
    case 'levels': {
      const { inBlack, inWhite, gamma, outBlack, outWhite } = adj;
      const range = inWhite - inBlack;
      const outRange = outWhite - outBlack;
      if (linear) {
        // 32-bit: the black/white points are linear coordinates and progress
        // is NOT clamped — the power keeps the sign, so a sample below the
        // black point lands NEGATIVE (Photoshop stores -0.0796 for input 0
        // under inBlack 15; the canvas clips it to 0)
        return lutForLinearKernel((lin) => {
          const t = (lin * 255 - inBlack) / range;
          const p = Math.sign(t) * Math.pow(Math.abs(t), 1 / gamma);
          return clamp(outBlack + p * outRange, 0, 255) / 255;
        });
      }
      for (let i = 0; i < 256; i++) {
        const t = clamp((i - inBlack) / range, 0, 1);
        lut[i] = outBlack + Math.pow(t, 1 / gamma) * outRange;
      }
      return lut;
    }
    case 'curves': {
      // per-channel curves need three LUTs — handled below in the per-pixel path
      if (adj.channels) return null;
      if (!linear) return curveLut(adj.points);
      // 32-bit: the spline is evaluated on the linear sample
      const at = curveAt(adj.points ?? []);
      return lutForLinearKernel((lin) => at(lin * 255) / 255);
    }
    case 'brightness-contrast':
      if (linear) {
        const at = bcAt(adj.brightness, adj.contrast, adj.legacy ?? false);
        return lutForLinearKernel((lin) => at(lin * 255));
      }
      return bcLut(adj.brightness, adj.contrast, adj.legacy ?? false);
    case 'invert':
      for (let i = 0; i < 256; i++) lut[i] = 255 - i;
      return lut;
    default:
      return null; // hue-saturation, gradient-map, black-white, blur family, noise: per-pixel paths
  }
}

/** r,g,b in 0..255 → h in [0,360), s,l in [0,1] */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  if (s === 0) { const v = l * 255; return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2 = (t: number) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [hue2(h / 360 + 1 / 3) * 255, hue2(h / 360) * 255, hue2(h / 360 - 1 / 3) * 255];
}

// Scalar scratch for the per-pixel HSL/weight round-trips below — the
// kernels are single-threaded, and a shared slot beats the two tuple
// allocations per pixel that made the colour kinds 300× slower than the
// LUT kinds. Every *To function is the same expressions in the same order
// as its tuple twin — bits don't move, allocations do.
const HSL_OUT = new Float64Array(3);
const RGB_OUT = new Float64Array(3);
const SELW_OUT = new Float64Array(9);
/** Scratch the deep walk's float vibrance reads back (single-threaded). */
export const VIB_OUT = new Float64Array(3);

function rgbToHslTo(r: number, g: number, b: number): void {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) { HSL_OUT[0] = 0; HSL_OUT[1] = 0; HSL_OUT[2] = l; return; }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  HSL_OUT[0] = h * 60; HSL_OUT[1] = s; HSL_OUT[2] = l;
}

function hue2t(t: number, p: number, q: number): number {
  t = ((t % 1) + 1) % 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgbTo(h: number, s: number, l: number): void {
  h = ((h % 360) + 360) % 360;
  if (s === 0) { RGB_OUT[0] = RGB_OUT[1] = RGB_OUT[2] = l * 255; return; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  RGB_OUT[0] = hue2t(h / 360 + 1 / 3, p, q) * 255;
  RGB_OUT[1] = hue2t(h / 360, p, q) * 255;
  RGB_OUT[2] = hue2t(h / 360 - 1 / 3, p, q) * 255;
}

/** selectiveWeights into SELW_OUT — same expressions, same order. */
function selectiveWeightsTo(c0: number, c1: number, c2: number): void {
  const max = Math.max(c0, c1, c2);
  const min = Math.min(c0, c1, c2);
  const mid = c0 + c1 + c2 - max - min;
  SELW_OUT[0] = c0 >= max ? max - mid : 0;
  SELW_OUT[1] = c2 <= min ? mid - min : 0;
  SELW_OUT[2] = c1 >= max ? max - mid : 0;
  SELW_OUT[3] = c0 <= min ? mid - min : 0;
  SELW_OUT[4] = c2 >= max ? max - mid : 0;
  SELW_OUT[5] = c1 <= min ? mid - min : 0;
  SELW_OUT[6] = Math.max((min - 0.5) * 2, 0);
  SELW_OUT[7] = clamp(1 - Math.abs(max - 0.5) - Math.abs(min - 0.5), 0, 1);
  SELW_OUT[8] = Math.max((0.5 - max) * 2, 0);
}

/** The colour-balance fold's gamma curve — PS starts at slope 2^gamma and
 *  joins the power curve in a cubic Hermite at twice the input where they
 *  meet (gamma > 1 would start with infinite slope). Module-level so the
 *  8-bit arm and the deep walk's float kernel share one implementation. */
export function balanceGammaAt(u: number, gamma: number): number {
  const e = 1 / Math.max(gamma, 0.01);
  const power = u ** e;
  if (gamma <= 1) return power;
  const s0 = 2 ** gamma;
  const u0 = Math.min(2 * s0 ** (1 / (e - 1)), 1);
  if (!(u0 > 0) || Number.isNaN(u0) || u >= u0) return power;
  const p = u0 ** e, d = e * u0 ** (e - 1), t = u / u0;
  const t2 = t * t, t3 = t2 * t;
  return clamp((t3 - 2 * t2 + t) * u0 * s0 + (3 * t2 - 2 * t3) * p + (t3 - t2) * u0 * d, 0, 1);
}

/** vibranceLin into VIB_OUT — the same expressions in the same order. */
export function vibranceLinTo(c0: number, c1: number, c2: number, v: number): void {
  const mx = Math.max(c0, c1, c2);
  const mn = Math.min(c0, c1, c2);
  if (mx <= 0 || mx - mn <= 1e-9) { VIB_OUT[0] = c0; VIB_OUT[1] = c1; VIB_OUT[2] = c2; return; }
  const t = 1 - mn / mx;
  const shape = t * (1 - t) * (2 - t + t * t) * mx * Math.max(1 - mx, 0);
  let t2: number, v2: number;
  if (v < 0) {
    const a = -v;
    t2 = t * (1 - a / 4) * (1 - a + (a * t * (1 + t)) / 2);
    v2 = mx - a * shape;
  } else {
    const [c0b, c1b, p, q, r0, ra, rt] = VIBRANCE_BOOST;
    const d = mx - mn;
    const h = (mx === c0 ? ((c1 - c2) / d + 6) % 6 : mx === c1 ? (c2 - c0) / d + 2 : (c0 - c1) / d + 4) * 60;
    const skin = h <= 30 ? 1 : h < 45 ? (45 - h) / 15 : h < 300 ? 0 : (h - 300) / 60;
    const a = v * (1 - skin) + 0.64 * v ** 1.6 * skin;
    const boost = (c0b * a + c1b * a * a) * t ** p * (1 - t) ** q * Math.exp((r0 + ra * a + rt * (1 - t)) * Math.max(1 - mx, 0));
    t2 = Math.min(t * (1 + boost), 1);
    v2 = mx + (v / 4) * shape;
  }
  const m2 = v2 * (1 - t2);
  const k = (v2 - m2) / (mx - mn);
  VIB_OUT[0] = m2 + (c0 - mn) * k;
  VIB_OUT[1] = m2 + (c1 - mn) * k;
  VIB_OUT[2] = m2 + (c2 - mn) * k;
}

/** Neighborhood kernels read pixels around each target, so a partial canvas
 *  needs a padded source; they keep the full-canvas path. */
export type SpatialAdjustment = Extract<Adjustment, {
  type: 'gaussian-blur' | 'motion-blur' | 'lens-correction' | 'chromatic-aberration'
    | 'progressive-blur' | 'rgb-split' | 'field-blur' | 'tilt-shift' | 'radial-blur'
    | 'iris-blur' | 'wave' | 'lens-effects';
}>;
export const SPATIAL_ADJUSTMENT_TYPES = new Set<Adjustment['type']>([
  'gaussian-blur', 'motion-blur', 'lens-correction', 'chromatic-aberration',
  'progressive-blur', 'rgb-split', 'field-blur', 'tilt-shift', 'radial-blur',
  'iris-blur', 'wave', 'lens-effects',
]);
export const isSpatialAdjustment = (adj: Adjustment): adj is SpatialAdjustment =>
  SPATIAL_ADJUSTMENT_TYPES.has(adj.type);

/** Where a buffer sits in the plane an adjustment is defined over: the buffer's
 *  top-left corner in the plane, and the plane's size. The kernels that count
 *  from the plane's origin and size — the vignettes, dither, scanlines, grain —
 *  read absolute coordinates through it, so a rect of the plane answers as the
 *  same pixels do inside a full render. Absent: the buffer is the whole plane. */
export interface PlanePlace {
  x: number;
  y: number;
  W: number;
  H: number;
  /** grain's cell plane for the whole plane (grainCellPlane): the kernel reads
   *  it instead of running the seeded sequence out again */
  grainCells?: Float32Array | null;
}

/** grain's cell plane: one value per `size`×`size` cell of a W×H plane, in the
 *  order the kernel takes them — the seeded sequence in raster order. The
 *  sequence has no way to resume at a corner, so a rect reads a plane built
 *  once (the compositor keeps one per grain layer). */
export function grainCellPlane(adj: Extract<Adjustment, { type: 'grain' }>, W: number, H: number): Float32Array {
  const rand = prng(adj.seed ?? 1);
  const size = Math.max(1, Math.round(adj.size));
  const amt = (adj.amount / 100) * 128;
  const cells = new Float32Array(Math.ceil(W / size) * Math.ceil(H / size));
  for (let c = 0; c < cells.length; c++) cells[c] = (rand() * 2 - 1) * amt;
  return cells;
}

/**
 * Applies `adj` to an RGBA8 buffer in place. Alpha is always preserved —
 * adjustments only remap color, never coverage — except the blur family,
 * which redistributes existing coverage within the buffer's bounds.
 * W/H are required for neighborhood adjustments, ignored otherwise.
 */
export function applyAdjustment(
  data: Uint8ClampedArray,
  adj: Adjustment,
  strength: number,
  W = 0,
  H = 0,
  /** the document's samples are LINEAR (32-bit PSDs): decode to linear,
   *  run the kernel there, encode back — Photoshop evaluates a 32-bit
   *  document's adjustments on its linear samples, unclipped */
  linear = false,
  /** a GRAYSCALE document: its samples live in the gray working space
   *  (Dot Gain 20%), whose tone curve is a ~1.73 power, not 2.2 */
  gray = false,
  /** the buffer's place in the plane (PlanePlace): a rect of a larger plane
   *  gives the kernels that count from the origin and size their true place */
  place: PlanePlace | null = null,
): void {
  if (strength <= 0) return;
  if (linear) {
    // point ops that are pure LUTs keep the samples ENCODED — their LUT is
    // built per entry (decode → kernel → encode), which is exact; decoding
    // the whole buffer to 8-bit linear first would lose the shadows
    const encodedLut = adj.type === 'exposure' || adj.type === 'levels'
      || adj.type === 'brightness-contrast' || (adj.type === 'curves' && !adj.channels)
      || adj.type === 'hue-saturation' || adj.type === 'photo-filter' || adj.type === 'black-white';
    if (encodedLut) {
      applyKernel(data, adj, strength, W, H, true, gray, place);
      return;
    }
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(viewToLin(data[i + c] / 255) * 255);
    }
    applyKernel(data, adj, strength, W, H, true, gray, place);
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(linToView(data[i + c] / 255) * 255);
    }
    return;
  }
  applyKernel(data, adj, strength, W, H, false, gray, place);
}

/** 32-bit documents: ag-psd turns the linear float channels into our 8-bit
 *  view with a plain 1/2.2 power (helpers.imageDataToCanvas — NOT the sRGB
 *  piecewise), and the stored composite we are measured against went through
 *  the same power. Decoding with that same power keeps the round trip exact;
 *  using the sRGB curve instead leaves a systematic 1-3/255 bias. */
/** Exported for the deep walk's float colour kernels (src/deep-color.ts,
 *  the mirror of engine-rs deep_color_op). */
export const viewToLin = (v: number): number => (v <= 0 ? 0 : Math.pow(v, 2.2));
export const linToView = (c: number): number => (c <= 0 ? 0 : Math.pow(c, 1 / 2.2));

function applyKernel(
  data: Uint8ClampedArray,
  adj: Adjustment,
  strength: number,
  W: number,
  H: number,
  linear: boolean,
  gray: boolean,
  place: PlanePlace | null = null,
): void {
  // the buffer's place in the plane: absolute coordinates for the kernels
  // that count from the plane's origin and size (PlanePlace)
  const px = place ? place.x : 0, py = place ? place.y : 0;
  const PW = place ? place.W : W, PH = place ? place.H : H;
  // neighborhood ops cannot mix with a strength < 1 pixel-wise without
  // double-blurring; they mix via a temp buffer
  if (isSpatialAdjustment(adj)) {
    const n = data.length;
    const adjusted = new Uint8ClampedArray(data);
    // the radius-field blurs run on the shared premultiplied float core —
    // the same code the deep pipeline runs, so 8-bit and deep documents
    // blur identically
    const toPlane = (): Float32Array => {
      const plane = new Float32Array(n);
      for (let p = 0; p < n; p += 4) {
        const a = adjusted[p + 3] / 255;
        plane[p] = adjusted[p] * a;
        plane[p + 1] = adjusted[p + 1] * a;
        plane[p + 2] = adjusted[p + 2] * a;
        plane[p + 3] = adjusted[p + 3];
      }
      return plane;
    };
    const fromPlane = (plane: Float32Array): void => {
      for (let p = 0; p < n; p += 4) {
        const a = plane[p + 3];
        if (a <= 0) {
          adjusted[p] = adjusted[p + 1] = adjusted[p + 2] = adjusted[p + 3] = 0;
        } else {
          adjusted[p] = (plane[p] * 255) / a;
          adjusted[p + 1] = (plane[p + 1] * 255) / a;
          adjusted[p + 2] = (plane[p + 2] * 255) / a;
          adjusted[p + 3] = a;
        }
      }
    };
    if (adj.type === 'rgb-split') {
      rgbSplit(adjusted, W, H, adj.amount, adj.radial, adj.blur);
    } else if (adj.type === 'lens-effects') {
      applyLensEffect(adjusted, W, H, adj);
    } else if (adj.type === 'lens-correction') {
      lensDistort(adjusted, W, H, (adj.distortion / 100) * 0.35);
    } else if (adj.type === 'chromatic-aberration') {
      chromaticShift(adjusted, W, H, adj.amount);
    } else if (adj.type === 'gaussian-blur') {
      boxBlur3(adjusted, W, H, adj.radius);
    } else if (adj.type === 'field-blur' || adj.type === 'tilt-shift' || adj.type === 'progressive-blur') {
      const plane = toPlane();
      if (adj.type === 'field-blur') fieldBlurPlane(plane, W, H, adj.pins, adj.bokeh);
      else if (adj.type === 'tilt-shift') tiltShiftPlane(plane, W, H, adj, adj.bokeh);
      else progressiveBlurPlane(plane, W, H, adj);
      fromPlane(plane);
    } else if (adj.type === 'iris-blur') {
      // the third gallery shape: an elliptical sharp core + feather ring
      const plane = toPlane();
      irisBlurPlane(plane, W, H, adj, adj.bokeh);
      fromPlane(plane);
    } else if (adj.type === 'wave') {
      const plane = toPlane();
      wavePlane(plane, W, H, adj);
      fromPlane(plane);
    } else if (adj.type === 'radial-blur') {
      const plane = toPlane();
      radialBlurPlane(plane, W, H, adj);
      fromPlane(plane);
    } else {
      const rad = (adj.angle * Math.PI) / 180;
      const dx = Math.cos(rad);
      const dy = -Math.sin(rad); // screen y grows downward
      const steps = Math.max(1, Math.round(adj.distance));
      const acc = new Float32Array(n);
      const w = 1 / steps;
      for (let s = 0; s < steps; s++) {
        const t = s - (steps - 1) / 2;
        const ox = Math.round(dx * t);
        const oy = Math.round(dy * t);
        for (let y = 0; y < H; y++) {
          throwIfCancelled();
          const sy = clamp(y + oy, 0, H - 1);
          for (let x = 0; x < W; x++) {
            const sx = clamp(x + ox, 0, W - 1);
            const si = (sy * W + sx) * 4;
            const o = (y * W + x) * 4;
            acc[o] += adjusted[si] * w;
            acc[o + 1] += adjusted[si + 1] * w;
            acc[o + 2] += adjusted[si + 2] * w;
            acc[o + 3] += adjusted[si + 3] * w;
          }
        }
      }
      for (let i = 0; i < n; i++) adjusted[i] = acc[i];
    }
    if (strength >= 1) {
      data.set(adjusted);
    } else {
      for (let i = 0; i < n; i++) data[i] += (adjusted[i] - data[i]) * strength;
    }
    return;
  }

  if (adj.type === 'camera-raw') {
    // Photoshop's own Camera Raw colors: composed 33³ LUTs from the measured
    // tables, evaluated trilinearly per pixel. Shadows adapts region by
    // region, so when it is set the stages split around its own pass:
    // before-LUT → crt-shadows → after-LUT (Compositor 1.5.3's model)
    const stats: CrtStats = crtStatistics(data);
    const s = adj as CrtSettings;
    const amount = s.shadows ?? 0;
    if (amount !== 0 && W * H * 4 !== data.length) {
      throw new Error('camera-raw shadows needs the raster dimensions (W, H)');
    }
    let original: Uint8ClampedArray | null = null;
    if (strength < 1) original = new Uint8ClampedArray(data);
    const before = crtLutFor(s, stats, amount !== 0 ? 'beforeShadows' : undefined);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      crtLookupTo(before, data[i], data[i + 1], data[i + 2]);
      data[i] = CRT_OUT[0]; data[i + 1] = CRT_OUT[1]; data[i + 2] = CRT_OUT[2];
    }
    if (amount !== 0) {
      crtShadowsApply8(amount, data, W, H);
      const after = crtLutFor(s, stats, 'afterShadows');
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        crtLookupTo(after, data[i], data[i + 1], data[i + 2]);
        data[i] = CRT_OUT[0]; data[i + 1] = CRT_OUT[1]; data[i + 2] = CRT_OUT[2];
      }
    }
    if (original) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] += (original[i] - data[i]) * (1 - strength);
        data[i + 1] += (original[i + 1] - data[i + 1]) * (1 - strength);
        data[i + 2] += (original[i + 2] - data[i + 2]) * (1 - strength);
      }
    }
    return;
  }

  const lut = buildLut(adj, linear, gray);
  if (lut) {
    if (strength >= 1) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = lut[data[i]];
        data[i + 1] = lut[data[i + 1]];
        data[i + 2] = lut[data[i + 2]];
      }
    } else {
      for (let i = 0; i < data.length; i += 4) {
        data[i] += (lut[data[i]] - data[i]) * strength;
        data[i + 1] += (lut[data[i + 1]] - data[i + 1]) * strength;
        data[i + 2] += (lut[data[i + 2]] - data[i + 2]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'curves' && adj.channels) {
    // per-channel curves run FIRST, then the composite curve on top (PS order).
    // A missing channel curve is identity, so an absent entry is skipped.
    const chLuts: Array<Uint8ClampedArray | null> = [adj.channels.red, adj.channels.green, adj.channels.blue]
      .map(p => (p && p.length >= 2 ? curveLut(p) : null));
    const master = adj.points && adj.points.length >= 2 ? curveLut(adj.points) : null;
    if (chLuts.some(l => l) || master) {
      const luts = chLuts.map((l, i) => l ?? identityLut());
      for (let i = 0; i < data.length; i += 4) {
        for (let ch = 0; ch < 3; ch++) {
          let v: number = luts[ch][data[i + ch]];
          if (master) v = master[v];
          data[i + ch] += (v - data[i + ch]) * strength;
        }
      }
      return;
    }
  }
  if (adj.type === 'hue-saturation') {
    const { hue, saturation, lightness, colorize } = adj;
    const ds = clamp(saturation / 100, -1, 1), dl = clamp(lightness / 100, -1, 1);
    if (linear) {
      // 32-bit float PSDs are stored gamma-2.2 encoded in the 8-bit buffer:
      // decode to linear light, apply Photoshop's unclipped 32-bit HDR
      // Hue/Saturation (chroma scaled by hdrSaturationFactor; Colorize scales
      // saturation by 1 − |lightness|), and re-encode gamma-2.2.
      const toLin22 = (v: number): number => Math.pow(Math.max(0, v), 2.2);
      const fromLin22 = (v: number): number => Math.pow(clamp(v, 0, 1), 1 / 2.2) * 255;
      const hdrSatFactor = (s: number): number => {
        if (s <= 0) return 1 - Math.floor(-s * 256 + 1e-4) / 256;
        const steps = Math.floor(s * 254 + 1e-4);
        return Math.min(32767, Math.floor(65280 / Math.max(1, 255 - steps))) / 256;
      };
      const hueRgb = (hh: number, lo: number, hi: number): [number, number, number] => {
        const h6 = (((hh % 1) + 1) % 1) * 6;
        const c = hi - lo;
        const x = c * (1 - Math.abs((h6 % 2) - 1));
        if (h6 < 1) return [hi, lo + x, lo];
        if (h6 < 2) return [lo + x, hi, lo];
        if (h6 < 3) return [lo, hi, lo + x];
        if (h6 < 4) return [lo, lo + x, hi];
        if (h6 < 5) return [lo + x, lo, hi];
        return [hi, lo, lo + x];
      };
      const lightenLin = (v: number): number => (dl > 0 ? v + (1 - v) * dl : v * (1 + dl));
      if (colorize) {
        const sat = Math.abs(ds) * (1 - Math.abs(dl));
        const hh = (((hue % 360) + 360) % 360) / 360;
        for (let i = 0; i < data.length; i += 4) {
          const lr = toLin22(data[i] / 255), lg = toLin22(data[i + 1] / 255), lb = toLin22(data[i + 2] / 255);
          const ll0 = (Math.max(lr, lg, lb) + Math.min(lr, lg, lb)) * 0.5;
          const ll = lightenLin(ll0);
          const ch = (1 - Math.abs(2 * ll - 1)) * sat;
          const [r2, g2, b2] = hueRgb(hh, ll - ch * 0.5, ll + ch * 0.5);
          data[i] += (fromLin22(r2) - data[i]) * strength;
          data[i + 1] += (fromLin22(g2) - data[i + 1]) * strength;
          data[i + 2] += (fromLin22(b2) - data[i + 2]) * strength;
        }
        return;
      }
      const sf = hdrSatFactor(ds);
      const dh = hue / 360;
      for (let i = 0; i < data.length; i += 4) {
        const r = lightenLin(toLin22(data[i] / 255));
        const g = lightenLin(toLin22(data[i + 1] / 255));
        const b = lightenLin(toLin22(data[i + 2] / 255));
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const ll = (mx + mn) * 0.5;
        const delta = mx - mn;
        let hh = 0;
        if (delta > 0) {
          hh = (mx === r ? (g - b) / delta + (g < b ? 6 : 0) : mx === g ? (b - r) / delta + 2 : (r - g) / delta + 4) / 6;
        }
        const d2 = delta * sf;
        const [r2, g2, b2] = hueRgb(hh + dh, ll - d2 * 0.5, ll + d2 * 0.5);
        data[i] += (fromLin22(r2) - data[i]) * strength;
        data[i + 1] += (fromLin22(g2) - data[i + 1]) * strength;
        data[i + 2] += (fromLin22(b2) - data[i + 2]) * strength;
      }
      return;
    }
    // Photoshop's Hue/Saturation (clean-room spec, corpus-verified):
    //  1. Lightness moves each channel toward white (+) / black (−) FIRST.
    //  2. Then the hue rotates and saturation SCALES (s/(1−s) up, s·(1+s) down),
    //     so +50 % doubles saturation and +100 % fully saturates.
    //  Colorize sets hue/saturation absolutely at the lightened lightness.
    const lighten = (v: number): number => (dl > 0 ? v + (255 - v) * dl : v * (1 + dl));
    if (colorize) {
      for (let i = 0; i < data.length; i += 4) {
        rgbToHslTo(data[i], data[i + 1], data[i + 2]);
        const h = HSL_OUT[0], l = HSL_OUT[2];
        const h2 = hue < 0 ? hue + 360 : hue;
        const l2 = l + (dl > 0 ? (1 - l) * dl : l * dl);
        hslToRgbTo(h2, clamp(Math.abs(ds), 0, 1), clamp(l2, 0, 1));
        data[i] += (RGB_OUT[0] - data[i]) * strength;
        data[i + 1] += (RGB_OUT[1] - data[i + 1]) * strength;
        data[i + 2] += (RGB_OUT[2] - data[i + 2]) * strength;
      }
      return;
    }
    for (let i = 0; i < data.length; i += 4) {
      rgbToHslTo(lighten(data[i]), lighten(data[i + 1]), lighten(data[i + 2]));
      const h = HSL_OUT[0], s = HSL_OUT[1], l = HSL_OUT[2];
      const s2 = clamp(ds > 0 ? s / Math.max(1 - ds, 1 / 512) : s * (1 + ds), 0, 1);
      hslToRgbTo(h + hue, s2, l);
      data[i] += (RGB_OUT[0] - data[i]) * strength;
      data[i + 1] += (RGB_OUT[1] - data[i + 1]) * strength;
      data[i + 2] += (RGB_OUT[2] - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'threshold') {
    // PS's Threshold converts to its grayscale then binary-cuts. The cut is
    // the integer rule 30R+59G+11B > 100·level−50 (clean-room measured on the
    // corpus: float luma puts the boundary half a level off)
    const cut = 100 * adj.level - 50;
    for (let i = 0; i < data.length; i += 4) {
      const white = 30 * data[i] + 59 * data[i + 1] + 11 * data[i + 2] > cut;
      const v = white ? 255 : 0;
      data[i] += (v - data[i]) * strength;
      data[i + 1] += (v - data[i + 1]) * strength;
      data[i + 2] += (v - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'posterize') {
    // Photoshop splits the 0..255 range into `levels` EQUAL bands and sends
    // each band to an evenly spaced output: band = ⌊v·levels/256⌋, out =
    // band·255/(levels−1) (corpus-exact: thresholds at 64/128/192 for 4 levels,
    // not at the round-half points)
    const levels = Math.max(2, adj.levels);
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) lut[v] = Math.round(Math.floor((v * levels) / 256) * (255 / (levels - 1)));
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        const v = data[i + ch];
        data[i + ch] += (lut[v] - v) * strength;
      }
    }
    return;
  }
  if (adj.type === 'channel-mixer') {
    // absent rows are identity (an untouched output channel passes through)
    const idRow = (n: 'red' | 'green' | 'blue') => ({ red: n === 'red' ? 100 : 0, green: n === 'green' ? 100 : 0, blue: n === 'blue' ? 100 : 0, const: 0 });
    const rr = adj.red ?? idRow('red');
    const gg = adj.green ?? idRow('green');
    const bb = adj.blue ?? idRow('blue');
    const gy = adj.gray ?? { red: 0, green: 0, blue: 0, const: 0 };
    const touched = (m: { red: number; green: number; blue: number; const: number }) => m.red !== 0 || m.green !== 0 || m.blue !== 0 || m.const !== 0;
    if (linear) {
      // 32-bit: rows are percent of the linear sample (÷100) and the constant
      // is percent of half the linear range (×255/200) — corpus-fitted on
      // channel-mixer.psd (mean 114 → 0.75)
      const m2 = (m: { red: number; green: number; blue: number; const: number }) =>
        ({ red: m.red / 100, green: m.green / 100, blue: m.blue / 100, const: (m.const * 255) / 200 });
      const rr2 = m2(touched(rr) ? rr : idRow('red'));
      const gg2 = m2(touched(gg) ? gg : idRow('green'));
      const bb2 = m2(touched(bb) ? bb : idRow('blue'));
      const gy2 = m2(touched(gy) ? gy : { red: 100, green: 0, blue: 0, const: 0 });
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const mr = adj.monochrome ? gy2 : rr2;
        const r2 = r * mr.red + g * mr.green + b * mr.blue + mr.const;
        const g2 = adj.monochrome ? r2 : r * gg2.red + g * gg2.green + b * gg2.blue + gg2.const;
        const b2 = adj.monochrome ? r2 : r * bb2.red + g * bb2.green + b * bb2.blue + bb2.const;
        data[i] += (r2 - r) * strength;
        data[i + 1] += (g2 - g) * strength;
        data[i + 2] += (b2 - b) * strength;
      }
      return;
    }
    // rows resolve once per call — the old loop rebuilt them per pixel
    const rrE = touched(rr) ? rr : idRow('red');
    const ggE = touched(gg) ? gg : idRow('green');
    const bbE = touched(bb) ? bb : idRow('blue');
    const gyE = touched(gy) ? gy : { red: 100, green: 0, blue: 0, const: 0 };
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      let r2: number, g2: number, b2: number;
      if (adj.monochrome) {
        r2 = g2 = b2 = (r * gyE.red + g * gyE.green + b * gyE.blue) / 100 + gyE.const * 255 / 100;
      } else {
        r2 = (r * rrE.red + g * rrE.green + b * rrE.blue) / 100 + rrE.const * 255 / 100;
        g2 = (r * ggE.red + g * ggE.green + b * ggE.blue) / 100 + ggE.const * 255 / 100;
        b2 = (r * bbE.red + g * bbE.green + b * bbE.blue) / 100 + bbE.const * 255 / 100;
      }
      data[i] += (clamp(r2, 0, 255) - r) * strength;
      data[i + 1] += (clamp(g2, 0, 255) - g) * strength;
      data[i + 2] += (clamp(b2, 0, 255) - b) * strength;
    }
    return;
  }
  if (adj.type === 'selective-color') {
    // Photoshop shifts the cyan/magenta/yellow ink (1 − R, G, B) per range,
    // weighted by how much the colour belongs to it. Relative scales the
    // shift by the ink already present (so pure white can't be tinted);
    // absolute scales by the room the ink has (clean-room spec, corpus-exact).
    const order = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas', 'whites', 'neutrals', 'blacks'] as const;
    // the range table flattens once per call (36 doubles) — the old loop
    // re-indexed nested arrays per pixel
    const table = new Float64Array(36);
    for (let r = 0; r < 9; r++) {
      const row = adj.ranges[order[r]] ?? [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) table[r * 4 + c] = clamp(row[c], -100, 100) / 100;
    }
    for (let i = 0; i < data.length; i += 4) {
      const c0 = data[i] / 255, c1 = data[i + 1] / 255, c2 = data[i + 2] / 255;
      selectiveWeightsTo(c0, c1, c2);
      let d0 = 0, d1 = 0, d2 = 0;
      for (let r = 0; r < 9; r++) {
        const wr = SELW_OUT[r];
        if (wr <= 0) continue;
        const a0 = table[r * 4], a1 = table[r * 4 + 1], a2 = table[r * 4 + 2], a3 = table[r * 4 + 3];
        {
          const ink = 1 - c0;
          let d: number;
          if (adj.relative) {
            const ink1 = clamp(ink + a0 * ink, 0, 1);
            const ink2 = clamp(ink1 + a3 * ink1, 0, 1);
            d = ink2 - ink;
          } else {
            const raw = a0 + a3;
            d = raw > 0 ? raw * Math.min(1, 2 * (1 - ink)) : raw * Math.min(1, 2 * ink);
          }
          d0 += d * wr;
        }
        {
          const ink = 1 - c1;
          let d: number;
          if (adj.relative) {
            const ink1 = clamp(ink + a1 * ink, 0, 1);
            const ink2 = clamp(ink1 + a3 * ink1, 0, 1);
            d = ink2 - ink;
          } else {
            const raw = a1 + a3;
            d = raw > 0 ? raw * Math.min(1, 2 * (1 - ink)) : raw * Math.min(1, 2 * ink);
          }
          d1 += d * wr;
        }
        {
          const ink = 1 - c2;
          let d: number;
          if (adj.relative) {
            const ink1 = clamp(ink + a2 * ink, 0, 1);
            const ink2 = clamp(ink1 + a3 * ink1, 0, 1);
            d = ink2 - ink;
          } else {
            const raw = a2 + a3;
            d = raw > 0 ? raw * Math.min(1, 2 * (1 - ink)) : raw * Math.min(1, 2 * ink);
          }
          d2 += d * wr;
        }
      }
      data[i] += (clamp(c0 - d0, 0, 1) * 255 - data[i]) * strength;
      data[i + 1] += (clamp(c1 - d1, 0, 1) * 255 - data[i + 1]) * strength;
      data[i + 2] += (clamp(c2 - d2, 0, 1) * 255 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'photo-filter' && linear) {
    // 32-bit: decode gamma-2.2 view samples to linear float (avoiding 8-bit
    // linear quantization), apply the Y-normalized linear matrix, and encode
    // back to gamma-2.2.
    const m = photoFilterMatrix(adj.color.map((v) => v / 255), adj.density / 100, adj.preserveLuminosity !== false);
    const linLut = new Float64Array(256);
    for (let v = 0; v < 256; v++) linLut[v] = viewToLin(v / 255);
    for (let i = 0; i < data.length; i += 4) {
      const c0 = linLut[data[i]], c1 = linLut[data[i + 1]], c2 = linLut[data[i + 2]];
      for (let r = 0; r < 3; r++) {
        const v = linToView(clamp(m[r][0] * c0 + m[r][1] * c1 + m[r][2] * c2, 0, 1)) * 255;
        data[i + r] += (v - data[i + r]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'photo-filter') {
    // one linear-light matrix (see photoFilterMatrix); preserve-luminosity
    // restores the encoded luminosity like the Luminosity blend mode
    const m = photoFilterMatrix(adj.color.map((v) => v / 255), adj.density / 100, false);
    const pl = adj.preserveLuminosity !== false;
    // the decode is per-channel on integer samples — a 256-entry LUT, the
    // point kinds' pattern (the same srgbToLin at the same inputs); the
    // matrix and SetLum/ClipColor run as scalars, the old loop's per-pixel
    // tuple/closure allocations gone
    const linLut = new Float64Array(256);
    for (let v = 0; v < 256; v++) linLut[v] = srgbToLin(v / 255);
    const m00 = m[0][0], m01 = m[0][1], m02 = m[0][2];
    const m10 = m[1][0], m11 = m[1][1], m12 = m[1][2];
    const m20 = m[2][0], m21 = m[2][1], m22 = m[2][2];
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lr = linLut[r], lg = linLut[g], lb = linLut[b];
      let o0 = linToSrgb(m00 * lr + m01 * lg + m02 * lb);
      let o1 = linToSrgb(m10 * lr + m11 * lg + m12 * lb);
      let o2 = linToSrgb(m20 * lr + m21 * lg + m22 * lb);
      if (pl) {
        // setLum(out, lum601(c)) then clipColor(·, 1) — scalar, same order
        const tl = 0.3 * (r / 255) + 0.59 * (g / 255) + 0.11 * (b / 255);
        const d = tl - (0.3 * o0 + 0.59 * o1 + 0.11 * o2);
        let u0 = o0 + d, u1 = o1 + d, u2 = o2 + d;
        const l = 0.3 * u0 + 0.59 * u1 + 0.11 * u2;
        const n = Math.min(u0, u1, u2);
        const x = Math.max(u0, u1, u2);
        if (n < 0) {
          const dd = l - n;
          u0 = l > 0 && dd > 0 ? l + ((u0 - l) * l) / dd : l;
          u1 = l > 0 && dd > 0 ? l + ((u1 - l) * l) / dd : l;
          u2 = l > 0 && dd > 0 ? l + ((u2 - l) * l) / dd : l;
        } else if (x > 1) {
          const dx = x - l;
          u0 = l < 1 && dx > 0 ? l + ((u0 - l) * (1 - l)) / dx : l;
          u1 = l < 1 && dx > 0 ? l + ((u1 - l) * (1 - l)) / dx : l;
          u2 = l < 1 && dx > 0 ? l + ((u2 - l) * (1 - l)) / dx : l;
        }
        o0 = u0; o1 = u1; o2 = u2;
      }
      data[i] += (clamp(o0, 0, 1) * 255 - data[i]) * strength;
      data[i + 1] += (clamp(o1, 0, 1) * 255 - data[i + 1]) * strength;
      data[i + 2] += (clamp(o2, 0, 1) * 255 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'vibrance') {
    // both sliders work in linear light; Vibrance first, then Saturation
    // (which moves away from the grey 0.288 R + 0.712 G — blue has no weight)
    const v = clamp(adj.vibrance / 100, -1, 1);
    const s = clamp((adj.saturation ?? 0) / 100, -1, 1);
    const linLut = new Float64Array(256);
    for (let vi = 0; vi < 256; vi++) linLut[vi] = srgbToLin(vi / 255);
    for (let i = 0; i < data.length; i += 4) {
      let l0 = linLut[data[i]], l1 = linLut[data[i + 1]], l2v = linLut[data[i + 2]];
      if (v !== 0) {
        vibranceLinTo(l0, l1, l2v, v);
        l0 = VIB_OUT[0]; l1 = VIB_OUT[1]; l2v = VIB_OUT[2];
      }
      if (s !== 0) {
        const g = 0.288 * l0 + 0.712 * l1;
        l0 = clamp(g + (1 + s) * (l0 - g), 0, 1);
        l1 = clamp(g + (1 + s) * (l1 - g), 0, 1);
        l2v = clamp(g + (1 + s) * (l2v - g), 0, 1);
      }
      data[i] += (linToSrgb(l0) * 255 - data[i]) * strength;
      data[i + 1] += (linToSrgb(l1) * 255 - data[i + 1]) * strength;
      data[i + 2] += (linToSrgb(l2v) * 255 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'brightness-contrast') {
    const lut = bcLut(adj.brightness, adj.contrast, adj.legacy ?? false);
    for (let i = 0; i < data.length; i += 4) {
      const r = lut[data[i]], g = lut[data[i + 1]], b2 = lut[data[i + 2]];
      data[i] += (r - data[i]) * strength;
      data[i + 1] += (g - data[i + 1]) * strength;
      data[i + 2] += (b2 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'gradient-map') {
    const stops = [...adj.stops].sort((a, b) => a.pos - b.pos);
    const opts: GradientOptions = { midpoints: adj.midpoints, smoothness: adj.smoothness, method: adj.method };
    // 256-entry LUT on the driver (Photoshop maps the 8-bit gray channel)
    const lut = new Float32Array(256 * 3);
    for (let v = 0; v < 256; v++) {
      const [r2, g2, b2] = sampleGradient(stops, adj.reversed ? (255 - v) / 255 : v / 255, opts);
      lut[v * 3] = r2; lut[v * 3 + 1] = g2; lut[v * 3 + 2] = b2;
    }
    for (let i = 0; i < data.length; i += 4) {
      // Photoshop's gradient map runs on the document's GRAY channel, whose
      // conversion is Rec.601 luma (corpus-fit: rmse 0.7 vs 21 for Rec.709)
      const luma = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      const k = clamp(luma, 0, 255) * 3;
      data[i] += (lut[k] - data[i]) * strength;
      data[i + 1] += (lut[k + 1] - data[i + 1]) * strength;
      data[i + 2] += (lut[k + 2] - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'black-white') {
    const tint = (adj as { tintColor?: [number, number, number] }).tintColor;
    const six = (adj as { reds?: number }).reds !== undefined
      ? (['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const).map(k => ((adj as unknown as Record<string, number>)[k] ?? 0) / 100)
      : null;
    if (linear) {
      // 32-bit: evaluate in linear float (gamma-2.2 view decode/encode); tint
      // sets luminosity without clipping highlights at 1.0 (matches PS 27.11)
      const linLut = new Float64Array(256);
      for (let v = 0; v < 256; v++) linLut[v] = viewToLin(v / 255);
      const t0 = tint ? tint[0] / 255 : 0;
      const t1 = tint ? tint[1] / 255 : 0;
      const t2 = tint ? tint[2] / 255 : 0;
      const tl = 0.3 * t0 + 0.59 * t1 + 0.11 * t2;
      for (let i = 0; i < data.length; i += 4) {
        const r = linLut[data[i]], g = linLut[data[i + 1]], b = linLut[data[i + 2]];
        let gray: number;
        if (six) {
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b), md = r + g + b - mx - mn;
          const primary = r >= g && r >= b ? 0 : g >= b ? 2 : 4;
          const secondary = b <= r && b <= g ? 1 : r <= g ? 3 : 5;
          gray = clamp(mn + (md - mn) * six[secondary] + (mx - md) * six[primary], 0, 16);
        } else {
          gray = clamp(r * adj.red + g * adj.green + b * adj.blue, 0, 16);
        }
        let u0 = gray, u1 = gray, u2 = gray;
        if (tint) {
          const d = gray - tl;
          u0 = t0 + d; u1 = t1 + d; u2 = t2 + d;
          const mn = Math.min(u0, u1, u2);
          if (mn < 0) {
            const ll = 0.3 * u0 + 0.59 * u1 + 0.11 * u2;
            const dd = ll - mn;
            if (ll > 0 && dd > 0) {
              u0 = ll + ((u0 - ll) * ll) / dd;
              u1 = ll + ((u1 - ll) * ll) / dd;
              u2 = ll + ((u2 - ll) * ll) / dd;
            } else {
              u0 = u1 = u2 = ll;
            }
          }
        }
        data[i] += (linToView(clamp(u0, 0, 1)) * 255 - data[i]) * strength;
        data[i + 1] += (linToView(clamp(u1, 0, 1)) * 255 - data[i + 1]) * strength;
        data[i + 2] += (linToView(clamp(u2, 0, 1)) * 255 - data[i + 2]) * strength;
      }
      return;
    }
    for (let i = 0; i < data.length; i += 4) {
      let gray: number;
      if (six) {
        // PS's 6-band kernel (clean-room port): primary band = the largest
        // channel's, secondary = between the two largest; gray interpolates
        // by the band weights
        const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const mid = r + g + b - max - min;
        const primary = r >= g && r >= b ? 0 : g >= b ? 2 : 4;
        const secondary = b <= r && b <= g ? 1 : r <= g ? 3 : 5;
        gray = clamp((min + (mid - min) * six[secondary] + (max - mid) * six[primary]) * 255, 0, 255);
      } else {
        gray = clamp(data[i] * adj.red + data[i + 1] * adj.green + data[i + 2] * adj.blue, 0, 255);
      }
      let r2 = gray, g2 = gray, b2 = gray;
      if (tint) {
        // PS tints like the COLOR blend mode: the tint's hue/saturation at the
        // grey's luminosity (SetLum + ClipColor), NOT an additive shift —
        // corpus-verified against the clean-room measurement table
        const [tr, tg, tb] = setLum([tint[0] / 255, tint[1] / 255, tint[2] / 255], gray / 255);
        r2 = clamp(tr * 255, 0, 255);
        g2 = clamp(tg * 255, 0, 255);
        b2 = clamp(tb * 255, 0, 255);
      }
      data[i] += (r2 - data[i]) * strength;
      data[i + 1] += (g2 - data[i + 1]) * strength;
      data[i + 2] += (b2 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'color-balance') {
    // Photoshop's Color Balance folds its three tone sliders into ONE per-channel
    // Levels: a black point, a white point and a midtone gamma (clean-room spec
    // measured over every tone at ±10..±100, pairs, and all nine sliders). The
    // fold matters — a lowered shadows and a raised highlights cancel gamma.
    const tones = [adj.shadow, adj.mid, adj.highlight].map((t) => t.map((v) => clamp(v, -100, 100))) as [number[], number[], number[]];
    const own = (t: number[], ch: number) => t[ch] ?? 0;
    const maxOf = (t: number[]) => Math.max(t[0], t[1], t[2]);
    const minOf = (t: number[]) => Math.min(t[0], t[1], t[2]);
    const pl = adj.preserveLuminosity ?? false;
    // balanceGammaAt: the module-level curve (its comment lives there)
    for (let ch = 0; ch < 3; ch++) {
      const [sh, md, hl] = tones;
      const black = pl ? maxOf(sh) - own(sh, ch) : Math.max(-own(sh, ch), 0);
      const white = pl ? own(hl, ch) - minOf(hl) : Math.max(own(hl, ch), 0);
      const m = pl ? own(md, ch) - (maxOf(md) + minOf(md)) / 2 : own(md, ch) + (own(sh, ch) + own(hl, ch)) / 2;
      const b = black / 255, w = 1 - white / 255;
      const gamma = 2 ** (m / 100);
      // the per-pixel map is a function of the INTEGER sample — a 256-entry
      // LUT, the point kinds' pattern (the same balanceGamma at the same
      // inputs; 12M pow calls become 768)
      const lut = new Float64Array(256);
      for (let vi = 0; vi < 256; vi++) {
        const v = vi / 255;
        lut[vi] = v >= w ? 1 : v <= b ? 0 : balanceGammaAt((v - b) / Math.max(w - b, 1e-6), gamma);
      }
      for (let i = ch; i < data.length; i += 4) {
        const out = lut[data[i]];
        data[i] += (clamp(out * 255, 0, 255) - data[i]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'defringe') {
    // port of Compositor's optics_defringe: purple/green-range pixels get
    // pulled toward their luma, weighted by amount × saturation
    const pAmt = adj.purpleAmount / 100, gAmt = adj.greenAmount / 100;
    if (pAmt <= 0 && gAmt <= 0) return;
    for (let i = 0; i < data.length; i += 4) {
      const rn = data[i] / 255, gn = data[i + 1] / 255, bn = data[i + 2] / 255;
      const max = Math.max(rn, gn, bn);
      const chroma = max - Math.min(rn, gn, bn);
      if (chroma < 1e-6) continue;
      const hue = pixelHueDeg(rn, gn, bn);
      let reduce = 0;
      if (pAmt > 0 && hueInRange(hue, adj.purpleHueLow, adj.purpleHueHigh)) reduce = Math.max(reduce, pAmt);
      if (gAmt > 0 && hueInRange(hue, adj.greenHueLow, adj.greenHueHigh)) reduce = Math.max(reduce, gAmt);
      if (reduce <= 0) continue;
      const lum = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
      const factor = 1 - reduce * (chroma / max);
      for (let ch = 0; ch < 3; ch++) {
        const v = data[i + ch] / 255;
        const out = clamp(lum + (v - lum) * factor, 0, 1) * 255;
        data[i + ch] += (out - data[i + ch]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'lens-vignette') {
    // port of Compositor's optics_vignette_correct, exposure through this
    // engine's own curve (the reference looks up PS-measured tables): stops
    // grow with distance⁴·³ — ±1.98 stops at the corners at ±100, and the
    // falloff reaches further in as midpoint drops below 50
    if (adj.amount === 0 || PW < 1 || PH < 1) return;
    const hw = PW / 2, hh = PH / 2;
    const halfDiag = Math.hypot(hw, hh);
    const reach = 1 + (50 - adj.midpoint) / 100;
    const mag = Math.pow(Math.abs(adj.amount) / 100, 1.15) * 1.98;
    const sign = adj.amount > 0 ? 1 : -1;
    for (let y = 0; y < H; y++) {
      const dy = py + y + 0.5 - hh;
      for (let x = 0; x < W; x++) {
        const dx = px + x + 0.5 - hw;
        const distance = Math.hypot(dx, dy) / halfDiag * reach;
        const stops = sign * mag * Math.pow(distance, 4.3);
        const k = Math.pow(2, stops);
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) data[i + ch] += (clamp(data[i + ch] * k, 0, 255) - data[i + ch]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'calibration') {
    // port of Compositor's adjust_camera_raw_calibration (current process
    // version): shadows tint on the hue wheel, then hue/saturation nudges on
    // whichever primary dominates the pixel
    const tint = adj.shadowTint / 100;
    const prim: Array<[number, number]> = [
      [adj.redHue / 100 * 15, adj.redSaturation / 100 * 0.45],
      [adj.greenHue / 100 * 15, adj.greenSaturation / 100 * 0.45],
      [adj.blueHue / 100 * 15, adj.blueSaturation / 100 * 0.45],
    ];
    for (let i = 0; i < data.length; i += 4) {
      rgbToHslTo(data[i], data[i + 1], data[i + 2]);
      let hue = HSL_OUT[0];
      let sat = HSL_OUT[1];
      const l = HSL_OUT[2];
      if (l < 0.35 && tint !== 0 && sat > 0) hue = ((hue + tint * 21.6) % 360 + 360) % 360;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 0.00255) {
        const p = r >= g && r >= b ? prim[0] : g >= r && g >= b ? prim[1] : prim[2];
        hue = ((hue + p[0]) % 360 + 360) % 360;
        sat = clamp(sat * (1 + p[1]), 0, 1);
      }
      hslToRgbTo(hue, sat, l);
      data[i] += (RGB_OUT[0] - data[i]) * strength;
      data[i + 1] += (RGB_OUT[1] - data[i + 1]) * strength;
      data[i + 2] += (RGB_OUT[2] - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'vignette') {
    // radial falloff darkening toward the corners, alpha untouched
    const cx = PW / 2;
    const cy = PH / 2;
    const maxR = Math.sqrt(cx * cx + cy * cy);
    const inner = (1 - adj.feather) * maxR;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const r = Math.sqrt((px + x + 0.5 - cx) ** 2 + (py + y + 0.5 - cy) ** 2);
        const t = r <= inner ? 0 : Math.min(1, (r - inner) / Math.max(1, maxR - inner));
        const k = 1 - t * t * adj.amount * strength;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] * k, 0, 255);
      }
    }
    return;
  }
  if (adj.type === 'bloom') {
    // bright-pass (threshold) → blur → screen-add back
    const bright = new Uint8ClampedArray(data.length);
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (luma >= adj.threshold) {
        bright[i] = data[i]; bright[i + 1] = data[i + 1]; bright[i + 2] = data[i + 2]; bright[i + 3] = data[i + 3];
      }
    }
    boxBlur3(bright, W, H, adj.size);
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        const screen = 255 - ((255 - data[i + ch]) * (255 - bright[i + ch])) / 255;
        data[i + ch] += (screen - data[i + ch]) * adj.intensity * strength;
      }
    }
    return;
  }
  if (adj.type === 'dither') {
    const n = adj.matrix === 'bayer2' ? 2 : adj.matrix === 'bayer4' ? 4 : 8;
    // canonical Bayer threshold matrix via bit-interleaving
    const at = (x: number, y: number): number => {
      let v = 0;
      for (let bit = 0; bit < 3; bit++) {
        const xb = (x >> (2 - bit)) & 1;
        const yb = (y >> (2 - bit)) & 1;
        v = (v << 2) | ((yb << 1) | xb);
      }
      return v / (n * n);
    };
    void at;
    // simpler: recursive Bayer generation for n
    const bayer = (size: number): number[] => {
      if (size === 1) return [0];
      const sub = bayer(size / 2);
      const out: number[] = [];
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const q = sub[y % (size / 2) * (size / 2) + x % (size / 2)] * 4;
          const ox = x < size / 2 ? 0 : 1;
          const oy = y < size / 2 ? 0 : 1;
          out.push(q + (oy * 2 + ox === 0 ? 0 : oy * 2 + ox === 3 ? 3 : oy * 2 + ox === 1 ? 2 : 1));
        }
      }
      return out;
    };
    const mat = bayer(n);
    for (let y = 0; y < H; y++) {
      const my = ((py + y) % n) * n;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const t = (mat[my + ((px + x) % n)] + 0.5) / (n * n) - 0.5;
        for (let ch = 0; ch < 3; ch++) {
          data[i + ch] = clamp(data[i + ch] + t * 255 * adj.strength * strength, 0, 255);
        }
      }
    }
    return;
  }
  if (adj.type === 'scanlines') {
    for (let y = 0; y < H; y++) {
      const inBand = ((py + y) % adj.spacing) < adj.thickness;
      if (!inBand) continue;
      const k = 1 - adj.opacity * strength;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] * k, 0, 255);
      }
    }
    return;
  }
  if (adj.type === 'tonal-contrast') {
    // three luma bands, each pushed toward more contrast
    const bands = (luma: number): [number, number, number] => [
      luma < 85 ? (85 - luma) / 85 : 0,
      1 - Math.abs(luma - 128) / 85 > 0 ? 1 - Math.abs(luma - 128) / 85 : 0,
      luma > 170 ? (luma - 170) / 85 : 0,
    ];
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      const [wh, wm, ws] = bands(luma);
      const gain = 1 + (adj.highlight / 100) * wh * strength + (adj.mid / 100) * wm * strength + (adj.shadow / 100) * ws * strength;
      for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] * gain, 0, 255);
    }
    return;
  }
  if (adj.type === 'sharpen') {
    // unsharp mask: orig + amount·(orig − blurred); neighborhood op, so it
    // mixes through a temp buffer exactly like the blur family
    const blurred = new Uint8ClampedArray(data);
    boxBlur3(blurred, W, H, Math.max(1, Math.round(adj.radius)));
    const k = (adj.amount / 100) * strength;
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] + (data[i + ch] - blurred[i + ch]) * k, 0, 255);
    }
    return;
  }
  if (adj.type === 'denoise') {
    // 3×3 per-channel median — removes impulse noise, keeps edges far better
    // than a mean filter; strength mixes toward the median result
    const src = new Uint8ClampedArray(data);
    const med = new Uint8ClampedArray(data.length);
    const win = new Uint8Array(9);
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          let n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const sy = clamp(y + dy, 0, H - 1);
            for (let dx = -1; dx <= 1; dx++) {
              const sx = clamp(x + dx, 0, W - 1);
              win[n++] = src[(sy * W + sx) * 4 + ch];
            }
          }
          // insertion-sort the 9 values — median at index 4
          for (let a = 1; a < 9; a++) {
            const v = win[a];
            let b = a - 1;
            while (b >= 0 && win[b] > v) {
              win[b + 1] = win[b];
              b--;
            }
            win[b + 1] = v;
          }
          med[i + ch] = win[4];
        }
        med[i + 3] = src[i + 3];
      }
    }
    const k = (adj.strength / 100) * strength;
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) data[i + ch] += (med[i + ch] - data[i + ch]) * k;
    }
    return;
  }
  if (adj.type === 'halftone') {
    // the classic Halftone Pattern generator: a cell grid over the image,
    // each cell's mark sized by its own mean luminance (contrast reshapes
    // around mid) — circle / dot / line marks in `color` over `background`.
    // Alpha is untouched. PS generates from the foreground/background pair;
    // compo's agent surface passes them explicitly.
    const size = Math.max(1, Math.round(adj.size));
    const contrast = 1 + clamp(adj.contrast ?? 0, -100, 100) / 100;
    const color = adj.color ?? ([0, 0, 0] as [number, number, number]);
    const background = adj.background ?? ([255, 255, 255] as [number, number, number]);
    const cols = Math.ceil(W / size);
    const rows = Math.ceil(H / size);
    const luma = new Float32Array(cols * rows);
    const src = new Uint8ClampedArray(data);
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        let sum = 0, n = 0;
        for (let y = cy * size; y < Math.min((cy + 1) * size, H); y++) {
          for (let x = cx * size; x < Math.min((cx + 1) * size, W); x++) {
            const i = (y * W + x) * 4;
            sum += 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
            n++;
          }
        }
        const l = n ? sum / (n * 255) : 1;
        luma[cy * cols + cx] = clamp((l - 0.5) * contrast + 0.5, 0, 1);
      }
    }
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      const cy = Math.floor(y / size);
      for (let x = 0; x < W; x++) {
        const cx = Math.floor(x / size);
        const l = luma[cy * cols + cx];
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          let v: number;
          if (adj.shape === 'line') {
            // horizontal line thickness by luma, centered in the cell
            const t = l * size;
            const dy = y - cy * size - size / 2;
            v = Math.abs(dy) * 2 <= t ? 1 : 0;
          } else if (adj.shape === 'dot') {
            // square dot, side by luma
            const side = l * size;
            const dx = x - cx * size - size / 2;
            const dy = y - cy * size - size / 2;
            v = Math.abs(dx) * 2 <= side && Math.abs(dy) * 2 <= side ? 1 : 0;
          } else {
            // circle: round mark, diameter by luma
            const r = (l * size) / 2;
            const dx = x - cx * size - (size - 1) / 2;
            const dy = y - cy * size - (size - 1) / 2;
            v = dx * dx + dy * dy <= r * r ? 1 : 0;
          }
          data[i + ch] = v ? color[ch] : background[ch];
        }
      }
    }
    return;
  }
  if (adj.type === 'denoise-nlm') {
    // strength sets the filter size (h) — the mix is the layer opacity, per
    // the standing rule; preserveDetails damps h on structure, colorNoise
    // scales the chroma pass (0 leaves chroma untouched)
    const s = adj.strength;
    if (s > 0) {
      const pd = clamp(adj.preserveDetails ?? 50, 0, 100);
      const cn = clamp(adj.colorNoise ?? 50, 0, 100);
      const h = 2 + s;
      nlmDenoise(
        data, W, H,
        h, cn > 0 ? h * (0.4 + 2.6 * (cn / 100)) : 0,
        1 - 0.9 * (pd / 100),
        strength,
      );
    }
    return;
  }
  if (adj.type === 'grain') {
    const size = Math.max(1, Math.round(adj.size));
    const cols = Math.ceil(PW / size);
    // a rect reads the plane's cells, built once by the caller; the whole
    // plane builds them here, as it always did
    const cells = place?.grainCells?.length === Math.ceil(PW / size) * Math.ceil(PH / size)
      ? place.grainCells
      : grainCellPlane(adj, PW, PH);
    for (let y = 0; y < H; y++) {
      const cy = Math.floor((py + y) / size) * cols;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const n = cells[cy + Math.floor((px + x) / size)] * strength;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] + n, 0, 255);
      }
    }
    return;
  }
  if (adj.type === 'add-noise') {
    const rand = prng(adj.seed ?? 1);
    const amt = adj.amount; // 0.1..400 — percent-ish of 255/2 swing
    for (let i = 0; i < data.length; i += 4) {
      if (adj.monochromatic) {
        const nz = (rand() * 2 - 1) * (amt / 100) * 128;
        const n = nz * strength;
        data[i] = clamp(data[i] + n, 0, 255);
        data[i + 1] = clamp(data[i + 1] + n, 0, 255);
        data[i + 2] = clamp(data[i + 2] + n, 0, 255);
      } else {
        for (let ch = 0; ch < 3; ch++) {
          const n = (rand() * 2 - 1) * (amt / 100) * 128 * strength;
          data[i + ch] = clamp(data[i + ch] + n, 0, 255);
        }
      }
    }
    return;
  }
}
