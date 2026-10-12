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

export interface RgbaSource {
  data: Uint8ClampedArray;
  width: number;
  height: number;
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

/** Region grow from (sx, sy) stopped by color distance and gradient barriers. */
export function selectObject(src: RgbaSource, sel: Selection, sx: number, sy: number, tolerance: number, mode: number): void {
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
  sel.combinePublic(next, mode); // private but same module family — typed as any
}

/** Subject select: grid-seed region grows, keep the largest blob. */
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
      selectObject(src, tmp, sx, sy, Math.min(tolerance, 24), 0);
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
  if (best) sel.combinePublic(best, 0);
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
