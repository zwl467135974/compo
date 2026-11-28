/** face parsing (CelebAMask-HQ 19-class BiSeNet-R18) — the semantic regions
 *  the Genesis face line's hand-rolled walks approximate: skin/face, hair,
 *  per-side ears, brows, eyes, nose, lips, neck, cloth as one label map.
 *  Runs ONCE per faceFit (CPU onnxruntime, ~120ms at 512²); every render
 *  after that is model-free. Model: models/face-parse-r18.onnx (tracked in
 *  the repo and bundled in the installer; CelebAMask-HQ-trained — its
 *  licence term is in NOTICE.md).
 *  Node-side module (onnxruntime-node): the editor keeps its own tier. */
import { existsSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as ort from 'onnxruntime-node';
import { throwIfCancelled } from './cancel.js';
import { FACE_PARSE_CLASSES as FACE_PARSE, type FaceParseData } from './paint/face-parse-core.js';

export { FACE_PARSE };
export type { FaceParseData };

export const FACE_PARSE_MODEL = 'face-parse-r18.onnx';

const sessionCache = new Map<string, Promise<ort.InferenceSession>>();

export function faceParseAvailable(modelRoot: string): boolean {
  return existsSync(`${modelRoot}/${FACE_PARSE_MODEL}`);
}

/** parse the HEAD-BOX pixels into a per-pixel label map at box resolution.
 *  Returns null when the model is not installed (the callers keep their
 *  hand-rolled walks as the fallback tier). */
export async function parseFaceLabels(
  pix: { W: number; H: number; data: Uint8ClampedArray },
  modelRoot: string,
): Promise<FaceParseData | null> {
  const path = `${modelRoot}/${FACE_PARSE_MODEL}`;
  if (!existsSync(path)) return null;
  let load = sessionCache.get(path);
  if (!load) {
    load = ort.InferenceSession.create(path);
    sessionCache.set(path, load);
  }
  const session = await load;

  // the head box stretches to the model's 512² (the segmentation is
  // semantic — the mild stretch measured clean on the genesis photo) and
  // the labels map straight back by scale
  const S = 512;
  const tex = new Float32Array(3 * S * S);
  for (let y = 0; y < S; y++) {
    const sy = Math.min(pix.H - 1, Math.round((y / S) * pix.H));
    for (let x = 0; x < S; x++) {
      const sx = Math.min(pix.W - 1, Math.round((x / S) * pix.W));
      const p = (sy * pix.W + sx) * 4;
      const i = y * S + x;
      tex[i] = pix.data[p] / 255;
      tex[S * S + i] = pix.data[p + 1] / 255;
      tex[2 * S * S + i] = pix.data[p + 2] / 255;
    }
  }

  throwIfCancelled?.();
  const out = await session.run({ input: new ort.Tensor('float32', tex, [1, 3, S, S]) });
  const t = out[session.outputNames[0]];
  const [, C, OH, OW] = t.dims;
  const data = t.data as Float32Array;
  const labels = new Uint8Array(pix.W * pix.H);
  for (let y = 0; y < pix.H; y++) {
    const sy = Math.min(OH - 1, Math.round((y / pix.H) * OH));
    for (let x = 0; x < pix.W; x++) {
      const sx = Math.min(OW - 1, Math.round((x / pix.W) * OW));
      const si = sy * OW + sx;
      let best = 0, bv = -Infinity;
      for (let c = 0; c < C; c++) { const v = data[c * OH * OW + si]; if (v > bv) { bv = v; best = c; } }
      labels[y * pix.W + x] = best;
    }
  }
  return { W: pix.W, H: pix.H, labels };
}

export async function parseFaceFromPng(pngBytes: Uint8Array, modelRoot: string): Promise<FaceParseData | null> {
  const img = await loadImage(pngBytes);
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  return parseFaceLabels({ W: img.width, H: img.height, data: cv.getContext('2d').getImageData(0, 0, img.width, img.height).data }, modelRoot);
}
