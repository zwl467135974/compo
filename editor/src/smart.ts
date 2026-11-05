/**
 * Smart selection & fill — pure-TS, deterministic.
 *
 * Object select: click-seeded region grow over an edge-stopped criterion
 * (color distance + Sobel gradient barrier) — a fast watershed-style
 * approximation of "trace whatever you click".
 * Subject select: same grow from the largest auto-seeded blob.
 * Content-aware fill: multi-scale PatchMatch (see patchfill.ts, a port of
 * Compositor's PatchPixels.c).
 */
import { Selection as SelectionCtor, type Selection } from './selection.js';
import { patchFill } from './patchfill.js';
import { throwIfCancelled } from '../../src/cancel.js';

export interface RgbaSource {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Box mean over a (2r+1)² square as two running-sum passes — cost doesn't
 *  grow with the radius (port of Compositor's GuidedMatte.box). */
function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const span = r * 2 + 1;
  const pass = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    throwIfCancelled();
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      pass[row + x] = sum / span;
      sum -= src[row + Math.min(w - 1, Math.max(0, x - r))];
      sum += src[row + Math.min(w - 1, Math.max(0, x + r + 1))];
    }
  }
  const out = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    throwIfCancelled();
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += pass[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / span;
      sum -= pass[Math.min(h - 1, Math.max(0, y - r)) * w + x];
      sum += pass[Math.min(h - 1, Math.max(0, y + r + 1)) * w + x];
    }
  }
  return out;
}

/**
 * Guided filter (He, Sun & Tang) — pulls a selection mask onto the edges of
 * the image it came from, the arithmetic Compositor's GuidedMatte.swift
 * applies to segmentation masks: what recovers hair and fur that a region
 * grow cuts straight through. Refines `mask` (0..255, doc size) against the
 * guide image's luma and returns a new mask.
 */
export function guidedRefine(
  mask: Uint8Array,
  src: RgbaSource,
  radius = 6,
  epsilon = 1e-4,
): Uint8Array {
  const { data: d, width: w, height: h } = src;
  const n = w * h;
  const guide = new Float32Array(n);
  const g = new Float32Array(n);
  throwIfCancelled();
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    guide[i] = (0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2]) / 255;
    g[i] = mask[i] / 255;
  }
  const meanGuide = boxMean(guide, w, h, radius);
  const meanG = boxMean(g, w, h, radius);
  const squares = new Float32Array(n);
  const products = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    squares[i] = guide[i] * guide[i];
    products[i] = guide[i] * g[i];
  }
  const meanSquares = boxMean(squares, w, h, radius);
  const meanProducts = boxMean(products, w, h, radius);
  const slope = new Float32Array(n);
  const offset = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const variance = meanSquares[i] - meanGuide[i] * meanGuide[i];
    const covariance = meanProducts[i] - meanGuide[i] * meanG[i];
    slope[i] = covariance / (variance + epsilon);
    offset[i] = meanG[i] - slope[i] * meanGuide[i];
  }
  const meanSlope = boxMean(slope, w, h, radius);
  const meanOffset = boxMean(offset, w, h, radius);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = meanSlope[i] * guide[i] + meanOffset[i];
    out[i] = Math.max(0, Math.min(1, v)) * 255;
  }
  return out;
}

function sobel(d: Uint8ClampedArray, W: number, H: number, x: number, y: number): number {
  const luma = (px: number, py: number): number => {
    const i = (Math.min(H - 1, Math.max(0, py)) * W + Math.min(W - 1, Math.max(0, px))) * 4;
    return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  };
  const gx = luma(x + 1, y - 1) + 2 * luma(x + 1, y) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x - 1, y) - luma(x - 1, y + 1);
  const gy = luma(x - 1, y + 1) + 2 * luma(x, y + 1) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x, y - 1) - luma(x + 1, y - 1);
  return Math.abs(gx) + Math.abs(gy);
}

/** Region grow from (sx, sy) stopped by color distance and gradient barriers,
 *  then a guided-filter pass pulling the grown edge onto the image's own
 *  edges (hair/foliage a grow cuts straight through). */
export function selectObject(
  src: RgbaSource,
  sel: Selection,
  sx: number,
  sy: number,
  tolerance: number,
  mode: number,
  refine = true,
): void {
  const { data: d, width: W, height: H } = src;
  sx = Math.max(0, Math.min(W - 1, Math.round(sx)));
  sy = Math.max(0, Math.min(H - 1, Math.round(sy)));
  const si = (sy * W + sx) * 4;
  const sr = d[si], sg = d[si + 1], sb = d[si + 2];
  const tol2 = (tolerance * tolerance) * 4;
  const next = new Uint8Array(W * H);
  const stack: number[] = [sy * W + sx];
  const seen = new Uint8Array(W * H);
  seen[sy * W + sx] = 1;
  const edgeLimit = 96; // sobel barrier
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    const y = (i / W) | 0;
    const j = i * 4;
    const dr = d[j] - sr, dg = d[j + 1] - sg, db = d[j + 2] - sb;
    if (dr * dr + dg * dg + db * db > tol2) continue;
    if (sobel(d, W, H, x, y) > edgeLimit) continue;
    next[i] = 255;
    const push = (ni: number): void => {
      if (!seen[ni]) {
        seen[ni] = 1;
        stack.push(ni);
      }
    };
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (y > 0) push(i - W);
    if (y < H - 1) push(i + W);
  }
  if (refine) {
    const radius = Math.max(2, Math.min(8, Math.round(Math.min(W, H) / 128)));
    next.set(guidedRefine(next, src, radius));
  }
  sel.combinePublic(next, mode); // private but same module family — typed as any
}

/** Subject select: grid-seed region grows, keep the largest blob, then one
 *  guided-filter pass on the winner (per-seed refining would be wasted work). */
export function selectSubject(src: RgbaSource, sel: Selection, tolerance: number): void {
  const { width: W, height: H } = src;
  // sample a 6×6 grid of seeds, grow each, score by size×edge-coherence
  let best: Uint8Array | null = null;
  let bestScore = -1;
  for (let gy = 1; gy <= 4; gy++) {
    for (let gx = 1; gx <= 4; gx++) {
      const sx = Math.round((gx / 5) * W);
      const sy = Math.round((gy / 5) * H);
      const tmp = new SelectionCtor(W, H);
      selectObject(src, tmp, sx, sy, Math.min(tolerance, 24), 0, false);
      if (!tmp.mask) continue;
      let n = 0;
      for (let i = 0; i < tmp.mask.length; i++) if (tmp.mask[i] > 127) n++;
      // favor mid-size blobs (backgrounds are huge, details tiny)
      const score = n > W * H * 0.9 || n < W * H * 0.01 ? -1 : n;
      if (score > bestScore) {
        bestScore = score;
        best = tmp.mask;
      }
    }
  }
  if (best) {
    const radius = Math.max(2, Math.min(8, Math.round(Math.min(W, H) / 128)));
    sel.combinePublic(guidedRefine(best, src, radius), 0);
  }
}

/** Content-aware fill: multi-scale PatchMatch synthesis from the surrounding image. */
export function contentAwareFill(
  pixels: Uint8ClampedArray, // layer RGBA to modify in place
  W: number,
  H: number,
  mask: Uint8Array, // 255 = fill here
): boolean {
  return patchFill(pixels, W, H, mask);
}
