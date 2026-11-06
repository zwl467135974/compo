/**
 * Content-Aware Scale — seam carving (Avidan–Shamir, the clean-room
 * standard): vertical seams (8-connected least-energy paths top→bottom)
 * removed to shrink or duplicated to grow, then horizontal seams for the
 * other axis. The energy is the dual-gradient of luma PLUS alpha, so
 * alpha edges (cut-out subjects) are as protected as luma edges. DP ties
 * resolve leftmost (strict <) — deterministic and mirrored in the Rust
 * engine. All arithmetic f64 over integer samples; pixel moves are exact,
 * so both engines agree bit-for-bit.
 *
 * Insertion duplicates the seam's pixels as the average of the neighbors
 * that become adjacent (smoother than plain duplication, still content-aware).
 */
import { throwIfCancelled } from './cancel.js';

export interface CasResult { data: Uint8ClampedArray; width: number; height: number }

const LUMA_R = 0.299, LUMA_G = 0.587, LUMA_B = 0.114;

/** Energy per pixel: dual-gradient of luma + alpha (clamped neighbors). */
function energyMap(data: Uint8ClampedArray, W: number, H: number): Float64Array {
  const e = new Float64Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const xl = (x > 0 ? x - 1 : 0) * 4 + y * W * 4;
      const xr = (x < W - 1 ? x + 1 : W - 1) * 4 + y * W * 4;
      const yu = (y > 0 ? y - 1 : 0) * W * 4 + x * 4;
      const yd = (y < H - 1 ? y + 1 : H - 1) * W * 4 + x * 4;
      const lum = (p: number): number => LUMA_R * data[p] + LUMA_G * data[p + 1] + LUMA_B * data[p + 2];
      e[y * W + x] =
        Math.abs(lum(xr) - lum(xl)) + Math.abs(lum(yd) - lum(yu)) +
        Math.abs(data[xr + 3] - data[xl + 3]) + Math.abs(data[yd + 3] - data[yu + 3]);
    }
  }
  return e;
}

/** One vertical seam of least total energy; ties prefer the leftmost path. */
function lowestSeam(data: Uint8ClampedArray, W: number, H: number): number[] {
  const e = energyMap(data, W, H);
  const cost = new Float64Array(W * H);
  cost.set(e.subarray(0, W));
  for (let y = 1; y < H; y++) {
    throwIfCancelled();
    for (let x = 0; x < W; x++) {
      let best = cost[(y - 1) * W + x];
      if (x > 0 && cost[(y - 1) * W + x - 1] < best) best = cost[(y - 1) * W + x - 1];
      if (x < W - 1 && cost[(y - 1) * W + x + 1] < best) best = cost[(y - 1) * W + x + 1];
      cost[y * W + x] = e[y * W + x] + best;
    }
  }
  // the bottom row's minimum (leftmost on ties)
  let bx = 0;
  for (let x = 1; x < W; x++) {
    if (cost[(H - 1) * W + x] < cost[(H - 1) * W + bx]) bx = x;
  }
  const seam: number[] = new Array(H);
  seam[H - 1] = bx;
  for (let y = H - 2; y >= 0; y--) {
    let x = seam[y + 1];
    let best = cost[y * W + x];
    let bxPrev = x;
    if (x > 0 && cost[y * W + x - 1] < best) { best = cost[y * W + x - 1]; bxPrev = x - 1; }
    if (x < W - 1 && cost[y * W + x + 1] < best) { bxPrev = x + 1; }
    seam[y] = bxPrev;
  }
  return seam;
}

function removeSeam(data: Uint8ClampedArray, W: number, H: number, seam: number[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray((W - 1) * H * 4);
  for (let y = 0; y < H; y++) {
    const sx = seam[y];
    let o = y * (W - 1) * 4;
    for (let x = 0; x < W; x++) {
      if (x === sx) continue;
      const i = (y * W + x) * 4;
      out[o] = data[i]; out[o + 1] = data[i + 1]; out[o + 2] = data[i + 2]; out[o + 3] = data[i + 3];
      o += 4;
    }
  }
  return out;
}

function insertSeam(data: Uint8ClampedArray, W: number, H: number, seam: number[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray((W + 1) * H * 4);
  for (let y = 0; y < H; y++) {
    const sx = seam[y];
    let o = y * (W + 1) * 4;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      out[o] = data[i]; out[o + 1] = data[i + 1]; out[o + 2] = data[i + 2]; out[o + 3] = data[i + 3];
      o += 4;
      if (x === sx) {
        // the inserted pixel: the average of the neighbors that become adjacent
        const lx = sx - 1 >= 0 ? (y * W + sx - 1) * 4 : i;
        const rx = sx + 1 < W ? (y * W + sx + 1) * 4 : i;
        out[o] = (data[lx] + data[rx]) >> 1;
        out[o + 1] = (data[lx + 1] + data[rx + 1]) >> 1;
        out[o + 2] = (data[lx + 2] + data[rx + 2]) >> 1;
        out[o + 3] = (data[lx + 3] + data[rx + 3]) >> 1;
        o += 4;
      }
    }
  }
  return out;
}

function transpose(data: Uint8ClampedArray, W: number, H: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const o = (x * H + y) * 4;
      out[o] = data[i]; out[o + 1] = data[i + 1]; out[o + 2] = data[i + 2]; out[o + 3] = data[i + 3];
    }
  }
  return out;
}

function carveVertical(data: Uint8ClampedArray, W: number, H: number, count: number): { data: Uint8ClampedArray; W: number } {
  let cur = data;
  let cw = W;
  const steps = Math.abs(count);
  for (let s = 0; s < steps; s++) {
    throwIfCancelled();
    const seam = lowestSeam(cur, cw, H);
    cur = count > 0 ? removeSeam(cur, cw, H, seam) : insertSeam(cur, cw, H, seam);
    cw += count > 0 ? -1 : 1;
  }
  return { data: cur, W: cw };
}

/** Content-aware scale to `outW`×`outH`: vertical seams carry the width
 *  change first, horizontal seams the height. */
export function contentAwareScaleRGBA(data: Uint8ClampedArray, W: number, H: number, outW: number, outH: number): CasResult {
  if (outW === W && outH === H) return { data, width: W, height: H };
  let cur = data;
  let cw = W, chh = H;
  const dw = W - outW; // positive = remove that many seams
  if (dw !== 0) {
    const r = carveVertical(cur, cw, chh, dw);
    cur = r.data;
    cw = r.W;
  }
  const dh = H - outH;
  if (dh !== 0) {
    // horizontal seams = the same carve on the transpose
    const t = transpose(cur, cw, chh);
    const r = carveVertical(t, chh, cw, dh);
    cur = transpose(r.data, chh, r.W);
    chh = r.W;
  }
  return { data: cur, width: cw, height: chh };
}
