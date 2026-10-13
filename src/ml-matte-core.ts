/**
 * ML subject-matte core — pure and dual-target (shared by the node
 * onnxruntime-node wrapper and the editor's onnxruntime-web wrapper, so the
 * same image yields the same matte on every surface): letterbox-free 320²
 * bilinear stretch to CHW float, min-max normalization of the raw sigmoid,
 * bilinear upscale to the guide resolution, GuidedMatte refinement.
 */
import { guidedRefine, type RgbaSource } from '../editor/src/smart.js';

export const ML_INPUT = 320;
export const ML_MODEL = 'u2netp';

/** Stretch RGBA (any size) into CHW float 0..1 at ML_INPUT². */
export function mlPreprocess(rgba: Uint8ClampedArray, W: number, H: number): Float32Array {
  const N = ML_INPUT * ML_INPUT;
  const chw = new Float32Array(3 * N);
  for (let y = 0; y < ML_INPUT; y++) {
    // source center in stretched coordinates
    const sy = ((y + 0.5) * H) / ML_INPUT - 0.5;
    const y0 = Math.max(0, Math.min(H - 1, Math.floor(sy)));
    const y1 = Math.min(H - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < ML_INPUT; x++) {
      const sx = ((x + 0.5) * W) / ML_INPUT - 0.5;
      const x0 = Math.max(0, Math.min(W - 1, Math.floor(sx)));
      const x1 = Math.min(W - 1, x0 + 1);
      const fx = sx - x0;
      const i = y * ML_INPUT + x;
      for (let c = 0; c < 3; c++) {
        const a = rgba[(y0 * W + x0) * 4 + c];
        const b = rgba[(y0 * W + x1) * 4 + c];
        const d = rgba[(y1 * W + x0) * 4 + c];
        const e = rgba[(y1 * W + x1) * 4 + c];
        chw[c * N + i] = ((a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy) / 255;
      }
    }
  }
  return chw;
}

/** Raw sigmoid → matte at the guide's resolution: min-max stretch (rembg's
 *  u2net post-process), bilinear upscale, guided refinement against the
 *  guide's own pixels. */
export function mlPostprocess(raw: Float32Array, guide: RgbaSource): Uint8Array {
  const { data, width: W, height: H } = guide;
  let ma = -Infinity;
  let mi = Infinity;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] > ma) ma = raw[i];
    if (raw[i] < mi) mi = raw[i];
  }
  const span = Math.max(1e-6, ma - mi);
  // bilinear upscale of the normalized map onto the guide grid
  const coarse = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = ((y + 0.5) * ML_INPUT) / H - 0.5;
    const y0 = Math.max(0, Math.min(ML_INPUT - 1, Math.floor(sy)));
    const y1 = Math.min(ML_INPUT - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = ((x + 0.5) * ML_INPUT) / W - 0.5;
      const x0 = Math.max(0, Math.min(ML_INPUT - 1, Math.floor(sx)));
      const x1 = Math.min(ML_INPUT - 1, x0 + 1);
      const fx = sx - x0;
      const v00 = (raw[y0 * ML_INPUT + x0] - mi) / span;
      const v10 = (raw[y0 * ML_INPUT + x1] - mi) / span;
      const v01 = (raw[y1 * ML_INPUT + x0] - mi) / span;
      const v11 = (raw[y1 * ML_INPUT + x1] - mi) / span;
      const v = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
      coarse[y * W + x] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
  }
  const radius = Math.max(2, Math.min(8, Math.round(Math.min(W, H) / 128)));
  return guidedRefine(coarse, guide, radius);
}
