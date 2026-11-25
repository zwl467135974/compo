/**
 * Selection-mask refinement (PS Select-and-Mask's core transforms, the
 * engine side of the 精修工作区): smooth (morphological open+close),
 * contrast (an S-curve sharpen of the ramp), shift-edge (grow/shrink),
 * feather (soften). Pure functions over the 0..255 mask — Node-testable,
 * the dialog is display around these. The box extremes are selection-mods'
 * (O(n) at any radius); the feather here is ONE box pass, the 选择并遮住
 * dialog's own — Select › 羽化 is the three-pass `featherMask`.
 */
import { boxMinMax } from './selection-mods.js';

const boxMin = (mask: Uint8Array, W: number, H: number, r: number): Uint8Array => boxMinMax(mask, W, H, r, false);
const boxMax = (mask: Uint8Array, W: number, H: number, r: number): Uint8Array => boxMinMax(mask, W, H, r, true);

/** box mean (feather) — 3 passes ≈ one gaussian; separable with a running
 *  sum so big radii stay O(1) per pixel */
function boxMean(mask: Uint8Array, W: number, H: number, r: number): void {
  const tmp = new Float32Array(mask.length);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let sum = 0;
    for (let x = 0; x <= Math.min(r, W - 1); x++) sum += mask[row + x];
    let n1 = Math.min(r, W - 1) + 1;
    for (let x = 0; x < W; x++) {
      tmp[row + x] = sum / n1;
      const addX = Math.min(W - 1, x + r + 1);
      const dropX = x - r;
      sum += mask[row + addX] - (dropX >= 0 ? mask[row + dropX] : 0);
      if (x + r + 1 <= W - 1) n1++;
      if (dropX >= 0) n1--;
    }
  }
  for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(r, H - 1); y++) sum += tmp[y * W + x];
    let n1 = Math.min(r, H - 1) + 1;
    for (let y = 0; y < H; y++) {
      mask[y * W + x] = Math.round(sum / n1);
      const addY = Math.min(H - 1, y + r + 1);
      const dropY = y - r;
      sum += tmp[addY * W + x] - (dropY >= 0 ? tmp[dropY * W + x] : 0);
      if (y + r + 1 <= H - 1) n1++;
      if (dropY >= 0) n1--;
    }
  }
}

export interface RefineParams {
  /** morphological open+close radius, px — speckles die, holes close */
  smooth?: number;
  /** the ramp's S-curve gain around 128 (1 = untouched, >1 sharpens) */
  contrast?: number;
  /** grow (+) / shrink (−) the edge by n px */
  shiftEdge?: number;
  /** soften the edge, px */
  feather?: number;
}

/** Applies the refinement chain in PS's order: smooth → shift-edge →
 *  contrast → feather. Returns a NEW mask (the input is untouched). */
export function refineSelectionMask(mask: Uint8Array, W: number, H: number, params: RefineParams): Uint8Array {
  const out = new Uint8Array(mask);
  const smooth = Math.max(0, Math.round(params.smooth ?? 0));
  if (smooth >= 1) {
    // open (erode, dilate) then close (dilate, erode)
    out.set(boxMin(boxMax(boxMax(boxMin(out, W, H, smooth), W, H, smooth), W, H, smooth), W, H, smooth));
  }
  const shift = Math.round(params.shiftEdge ?? 0);
  if (shift > 0) out.set(boxMax(out, W, H, shift));
  else if (shift < 0) out.set(boxMin(out, W, H, -shift));
  const contrast = params.contrast ?? 1;
  if (contrast > 1) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.max(0, Math.min(255, Math.round((out[i] - 128) * contrast + 128)));
    }
  }
  const feather = Math.max(0, Math.round(params.feather ?? 0));
  if (feather >= 1) boxMean(out, W, H, feather);
  return out;
}
