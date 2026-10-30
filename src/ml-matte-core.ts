/**
 * ML subject-matte core — pure and dual-target (shared by the node
 * onnxruntime-node wrapper and the editor's onnxruntime-web wrapper, so the
 * same image yields the same matte on every surface). Per-model behavior is
 * driven by ML_MODELS: bilinear stretch to the model's square input with its
 * normalization, then raw-map normalization (min-max for u2net-family
 * sigmoids, direct for models that already emit 0..1), bilinear upscale to
 * the guide resolution, GuidedMatte refinement.
 */
import { guidedRefine, type RgbaSource } from '../editor/src/smart.js';

export interface MlModelSpec {
  /** square inference resolution */
  input: number;
  /** preprocessing normalization: plain 0..1 or ImageNet mean/std */
  norm: 'unit' | 'imagenet';
  /** raw-map normalization: min-max stretch (u2net sigmoids) or as-is (0..1) */
  post: 'minmax' | 'direct';
}

/** Bundled defaults ship in descending quality order; anything else (the
 *  GPU-class tier) must be requested explicitly by id after the user drops
 *  the onnx file into models/. */
export const ML_MODELS = {
  u2net: { input: 320, norm: 'unit', post: 'minmax' },
  u2netp: { input: 320, norm: 'unit', post: 'minmax' },
  birefnet_lite: { input: 1024, norm: 'imagenet', post: 'direct' },
} as const satisfies Record<string, MlModelSpec>;

export type MlModelId = keyof typeof ML_MODELS;

/** Preference order for the bundled default (first file present wins). */
export const ML_MODEL_ORDER: readonly MlModelId[] = ['u2net', 'u2netp'];

const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

/** Stretch RGBA (any size) into CHW float at the model's input², normalized
 *  per the model spec. */
export function mlPreprocess(
  rgba: Uint8ClampedArray,
  W: number,
  H: number,
  spec: MlModelSpec = ML_MODELS.u2net,
): Float32Array {
  const N = spec.input;
  const px = N * N;
  const chw = new Float32Array(3 * px);
  for (let y = 0; y < N; y++) {
    // source center in stretched coordinates
    const sy = ((y + 0.5) * H) / N - 0.5;
    const y0 = Math.max(0, Math.min(H - 1, Math.floor(sy)));
    const y1 = Math.min(H - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < N; x++) {
      const sx = ((x + 0.5) * W) / N - 0.5;
      const x0 = Math.max(0, Math.min(W - 1, Math.floor(sx)));
      const x1 = Math.min(W - 1, x0 + 1);
      const fx = sx - x0;
      const i = y * N + x;
      for (let c = 0; c < 3; c++) {
        const a = rgba[(y0 * W + x0) * 4 + c];
        const b = rgba[(y0 * W + x1) * 4 + c];
        const d = rgba[(y1 * W + x0) * 4 + c];
        const e = rgba[(y1 * W + x1) * 4 + c];
        const v = ((a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy) / 255;
        chw[c * px + i] = spec.norm === 'unit' ? v : (v - IMAGENET_MEAN[c]) / IMAGENET_STD[c];
      }
    }
  }
  return chw;
}

/** Raw model map → matte at the guide's resolution: spec'd normalization,
 *  bilinear upscale, guided refinement against the guide's own pixels. */
export function mlPostprocess(raw: Float32Array, guide: RgbaSource, spec: MlModelSpec = ML_MODELS.u2net): Uint8Array {
  const N = spec.input;
  const { data, width: W, height: H } = guide;
  let ma = -Infinity;
  let mi = Infinity;
  if (spec.post === 'minmax') {
    // rembg's u2net post-process: stretch the sigmoid so both ends are hit
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] > ma) ma = raw[i];
      if (raw[i] < mi) mi = raw[i];
    }
  } else {
    mi = 0;
    ma = 1;
  }
  const span = Math.max(1e-6, ma - mi);
  // bilinear upscale of the normalized map onto the guide grid
  const coarse = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = ((y + 0.5) * N) / H - 0.5;
    const y0 = Math.max(0, Math.min(N - 1, Math.floor(sy)));
    const y1 = Math.min(N - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = ((x + 0.5) * N) / W - 0.5;
      const x0 = Math.max(0, Math.min(N - 1, Math.floor(sx)));
      const x1 = Math.min(N - 1, x0 + 1);
      const fx = sx - x0;
      const v00 = (raw[y0 * N + x0] - mi) / span;
      const v10 = (raw[y0 * N + x1] - mi) / span;
      const v01 = (raw[y1 * N + x0] - mi) / span;
      const v11 = (raw[y1 * N + x1] - mi) / span;
      const v = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
      coarse[y * W + x] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
  }
  const radius = Math.max(2, Math.min(8, Math.round(Math.min(W, H) / 128)));
  return guidedRefine(coarse, guide, radius);
}
