/**
 * Deep-color core — the float-domain primitives shared by the deep compositor
 * (Node + editor), ports of Compositor's DeepPixels.c / DitherPixels.c:
 *
 *  - DeepPlane: RGBA Float32, PREMULTIPLIED, sRGB-encoded, nominal 0..1
 *    with HDR highlights above 1 (extended sRGB). One representation covers
 *    both 16-bit and HDR layers; persistence picks the container (PNG-16 /
 *    EXR half) by dynamic range.
 *  - ditherQuantize: deep → 8-bit output with deterministic triangular
 *    noise (two hash draws centered half a step) — plain rounding maps a
 *    band of deep values onto one 8-bit value and shows as banding.
 *  - run8: the probe trick — any 8-bit adjustment kernel runs on deep data
 *    at full precision by evaluating it on shifted 8-bit probes (steps
 *    0,1,2,4 above a dithered base) and reconstructing by line fit, with a
 *    bend fallback where the op is not straight (steep curves clip).
 *  - HDR: exposure is exact through the mirrored extended-sRGB curve;
 *    other tonal ops run normalize → probe → restore (per-pixel brightest-
 *    channel scale keeps >1 ratios through 0..1-bound math).
 *
 * Probe math runs in the STRAIGHT 0..255 domain to match how adjustments.ts
 * treats ImageData (color-only, alpha untouched); the plane itself stays
 * premultiplied like the reference.
 */
import type { Adjustment } from './types.js';
import { applyAdjustment } from './adjustments.js';

/** Straight-alpha float (DeepAsset layout) → premultiplied plane. */
export function premultiply(rgba: Float32Array): Float32Array {
  const out = new Float32Array(rgba.length);
  for (let p = 0; p < rgba.length; p += 4) {
    const a = rgba[p + 3];
    out[p] = rgba[p] * a;
    out[p + 1] = rgba[p + 1] * a;
    out[p + 2] = rgba[p + 2] * a;
    out[p + 3] = a;
  }
  return out;
}

/** Premultiplied plane → straight-alpha float. */
export function unpremultiply(plane: Float32Array): Float32Array {
  const out = new Float32Array(plane.length);
  for (let p = 0; p < plane.length; p += 4) {
    const a = plane[p + 3];
    if (a <= 0) continue;
    out[p] = plane[p] / a;
    out[p + 1] = plane[p + 1] / a;
    out[p + 2] = plane[p + 2] / a;
    out[p + 3] = a;
  }
  return out;
}

/** Deterministic pixel/channel hash, 0..1 (deep_noise in DeepPixels.c). */
export function hashNoise(x: number, y: number, channel: number): number {
  let h = (Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(channel + 1, 0xc2b2ae3d)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 8) / 16777216;
}

/** Deep plane (premultiplied, sRGB-encoded) → straight-alpha 8-bit ImageData
 *  bytes. Triangular noise (sum of two uniforms − 1, centered on the half
 *  step) breaks the steps a deep band would quantize onto; the same input
 *  always dithers identically on every target. */
export function ditherQuantize(plane: Float32Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const o = p;
      const alpha = Math.min(255, Math.round(plane[p + 3] * 255));
      out[o + 3] = alpha;
      if (alpha <= 0) continue;
      for (let c = 0; c < 3; c++) {
        const premult = plane[p + c] * 255;
        // a tone already on an 8-bit level (8-bit content promoted into a deep
        // document) is left exactly as it is — noise can never move it (the
        // reference caps its noise under half a level for the same guarantee)
        const exact = Math.round(premult);
        let rounded: number;
        if (Math.abs(premult - exact) <= 1 / 1024) {
          rounded = exact;
        } else {
          const value = premult + hashNoise(x, y, c) + hashNoise(x, y, c + 3) - 1;
          rounded = Math.round(value);
        }
        if (rounded < 0) rounded = 0;
        if (rounded > alpha) rounded = alpha;
        // back to straight color, clamped like a PNG would
        out[o + c] = Math.min(255, Math.round((rounded * 255) / alpha));
      }
    }
  }
  return out;
}

/** A channel's probe base: one step below its dither-rounded 8-bit value
 *  (so probes sit 0..2 steps above it), in the STRAIGHT 0..255 domain. */
function probeLow(straight8: number, x: number, y: number, channel: number): number {
  const low = Math.floor(straight8 + hashNoise(x, y, channel)) - 1;
  return low < 0 ? 0 : low > 255 ? 255 : low;
}

/** How an input channel moves an output one — the LSQ line through the
 *  low/+1/+2/+4 probe results, evaluated `past` steps above low; bends (any
 *  run >1 off the line) fall back to piecewise interpolation between the
 *  steps the value lies between. Port of deep_change; `offset` reports where
 *  low's own result lies against its run. */
interface Change { change: number; offset: number; fitted: boolean }
function deepChange(l: number, s1: number, s2: number, s4: number, past: number, room: number): Change {
  if (room <= 0) return { change: 0, offset: 0, fitted: false };
  const steps: Change = {
    change: room === 1 || past < 1 ? (s1 - l) * Math.min(past, 1) : s1 - l + (s2 - s1) * (past - 1),
    offset: 0,
    fitted: false,
  };
  // too near the top for the far probes to exist
  if (room < 4) return steps;
  // least squares through (0,l),(1,s1),(2,s2),(4,s4): mean 1.75, spread 8.75
  const mean = (l + s1 + s2 + s4) / 4;
  const slope = (-1.75 * l - 0.75 * s1 + 0.25 * s2 + 2.25 * s4) / 8.75;
  const start = mean - slope * 1.75;
  const off = Math.max(
    Math.max(Math.abs(l - start), Math.abs(s1 - start - slope)),
    Math.max(Math.abs(s2 - start - 2 * slope), Math.abs(s4 - start - 4 * slope)),
  );
  if (off > 1) return steps;
  return { change: slope * past, offset: start - l, fitted: true };
}

/** Adjustments whose output channels mix input channels — they probe each
 *  input channel separately (10 runs instead of 4). */
const MIXING = new Set(['black-white', 'gradient-map', 'color-balance', 'hue-saturation', 'calibration', 'defringe', 'tonal-contrast', 'dither', 'scanlines']);

/** Builds one straight-alpha 8-bit probe image: every channel at
 *  low(+step for `channel`, or all when −1). */
function buildProbe(plane: Float32Array, width: number, height: number, straight: Float32Array, lows: Int32Array, step: number, channel: number): Uint8ClampedArray {
  const probe = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < width * height * 4; p += 4) {
    const i = p / 4;
    const x = i % width, y = (i / width) | 0;
    for (let c = 0; c < 3; c++) {
      let v = lows[i * 3 + c] + (channel < 0 || channel === c ? step : 0);
      if (v > 255) v = 255;
      probe[p + c] = v;
    }
    probe[p + 3] = Math.min(255, Math.round(plane[p + 3] * 255));
  }
  return probe;
}

/** Runs an 8-bit adjustment over a deep plane in place. Non-mixing ops: four
 *  probes (all channels stepped together); mixing ops: a base probe plus
 *  three stepped runs per input channel, contributions summed. `linear`
 *  mirrors the document's canvas.linear (the mirror of engine-rs run8):
 *  the kernels evaluate in their linear-samples mode. */
export function run8(plane: Float32Array, width: number, height: number, adj: Adjustment, linear = false): void {
  const n = width * height;
  // probe domain is STRAIGHT color (how adjustments.ts treats ImageData) —
  // unpremultiply first, re-premultiply when writing back
  const straight = new Float32Array(n * 3);
  const lows = new Int32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const x = i % width, y = (i / width) | 0;
    const alpha = plane[p + 3];
    for (let c = 0; c < 3; c++) {
      const s8 = alpha > 0 ? (plane[p + c] / alpha) * 255 : 0;
      straight[i * 3 + c] = s8;
      lows[i * 3 + c] = probeLow(s8, x, y, c);
    }
  }
  const runOp = (probe: Uint8ClampedArray): Uint8ClampedArray => {
    const copy = new Uint8ClampedArray(probe);
    applyAdjustment(copy, adj, 1, width, height, linear);
    return copy;
  };
  const mixing = MIXING.has(adj.type);
  const base = runOp(buildProbe(plane, width, height, straight, lows, 0, -1));
  const near: Uint8ClampedArray[] = [], mid: Uint8ClampedArray[] = [], far: Uint8ClampedArray[] = [];
  if (mixing) {
    for (let k = 0; k < 3; k++) {
      near.push(runOp(buildProbe(plane, width, height, straight, lows, 1, k)));
      mid.push(runOp(buildProbe(plane, width, height, straight, lows, 2, k)));
      far.push(runOp(buildProbe(plane, width, height, straight, lows, 4, k)));
    }
  } else {
    near.push(runOp(buildProbe(plane, width, height, straight, lows, 1, -1)));
    mid.push(runOp(buildProbe(plane, width, height, straight, lows, 2, -1)));
    far.push(runOp(buildProbe(plane, width, height, straight, lows, 4, -1)));
  }
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const x = i % width, y = (i / width) | 0;
    for (let c = 0; c < 3; c++) {
      const l = base[p + c];
      let value = l, offset = 0, fits = 0;
      const firstK = mixing ? 0 : c, lastK = mixing ? 3 : c + 1;
      for (let k = firstK; k < lastK; k++) {
        const r = mixing ? k : 0;
        const past = Math.min(2, Math.max(0, straight[i * 3 + k] - lows[i * 3 + k]));
        const room = 255 - lows[i * 3 + k];
        const change = deepChange(l, near[r][p + c], mid[r][p + c], far[r][p + c], past, room);
        value += change.change;
        if (change.fitted) {
          offset += change.offset;
          fits += 1;
        }
      }
      if (fits) value += offset / fits;
      plane[p + c] = Math.min(1, Math.max(0, value / 255)) * plane[p + 3];
    }
  }
}

/* ---- extended sRGB (sign-mirrored, unclamped past white) ---- */

export function srgbLinear(encoded: number): number {
  const magnitude = Math.abs(encoded);
  const linear = magnitude <= 0.04045 ? magnitude / 12.92 : Math.pow((magnitude + 0.055) / 1.055, 2.4);
  return encoded < 0 ? -linear : linear;
}

export function srgbEncoded(linear: number): number {
  const magnitude = Math.abs(linear);
  const encoded = magnitude <= 0.0031308 ? magnitude * 12.92 : 1.055 * Math.pow(magnitude, 1 / 2.4) - 0.055;
  return linear < 0 ? -encoded : encoded;
}

/** Exposure on a deep plane, exact through linear light (deep_hdr_exposure):
 *  linear·2^stops, re-encoded — highlights above white scale in proportion
 *  and are never clipped to it. */
export function applyExposureDeep(plane: Float32Array, stops: number): void {
  const k = Math.pow(2, stops);
  for (let p = 0; p < plane.length; p += 4) {
    const alpha = plane[p + 3];
    if (!(alpha > 0)) continue;
    for (let c = 0; c < 3; c++) {
      const linear = Math.max(0, srgbLinear(plane[p + c] / alpha) * k);
      plane[p + c] = srgbEncoded(linear) * alpha;
    }
  }
}

/** Per-pixel scale = brightest channel (≥1) of the unpremultiplied color.
 *  `scales` is returned for restore(); normalize writes colors ≤ 1 so 0..1
 *  bound kernels (the probe trick) can run, then restore multiplies back —
 *  a Levels pulling white down pulls HDR highlights down in proportion. */
export function hdrNormalize(plane: Float32Array, width: number, height: number): Float32Array {
  const scales = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const alpha = Math.min(1, Math.max(0, plane[p + 3]));
    let brightest = 0;
    for (let c = 0; c < 3; c++) {
      const v = alpha > 0 ? Math.max(0, plane[p + c]) / alpha : 0;
      if (v > brightest && Number.isFinite(v)) brightest = v;
    }
    const scale = brightest > 1 ? brightest : 1;
    scales[i] = scale;
    for (let c = 0; c < 3; c++) plane[p + c] = Math.min(1, Math.max(0, plane[p + c]) / scale);
    plane[p + 3] = alpha;
  }
  return scales;
}

export function hdrRestore(plane: Float32Array, width: number, height: number, scales: Float32Array): void {
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const scale = scales[i];
    if (scale === 1) continue;
    for (let c = 0; c < 3; c++) plane[p + c] = plane[p + c] * scale;
  }
}

/** Does this plane hold values above white (extended-sRGB HDR)? */
export function planeIsHdr(plane: Float32Array): boolean {
  for (let p = 0; p < plane.length; p += 4) {
    if (plane[p + 3] <= 0) continue;
    for (let c = 0; c < 3; c++) {
      const v = plane[p + c] / plane[p + 3];
      if (v > 1.001 && Number.isFinite(v)) return true;
    }
  }
  return false;
}

/** Merges painted 8-bit patches back into a deep plane: pixels where the
 *  dithered paint differs from the layer's own dithered base copy come from
 *  the paint (×1/255), everything else keeps deep precision
 *  (deep_take_painted). */
export function takePainted(plane: Float32Array, painted: Uint8ClampedArray, base: Uint8ClampedArray): void {
  for (let p = 0; p < plane.length; p += 4) {
    if (
      painted[p] === base[p] && painted[p + 1] === base[p + 1] &&
      painted[p + 2] === base[p + 2] && painted[p + 3] === base[p + 3]
    ) continue;
    for (let c = 0; c < 4; c++) plane[p + c] = painted[p + c] / 255;
  }
}
