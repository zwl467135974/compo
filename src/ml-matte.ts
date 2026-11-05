/**
 * Bundled subject-matte inference — node side (CLI + MCP). Default tier is
 * u2net full (fp16, 88 MB, Apache-2.0): ~180 ms CPU inference at 320², a
 * visible quality step over u2netp, still small enough to ship inside the
 * installer (the settled priorities: capability first, but everyone's
 * machine must run it — u2netp stays bundled as the fallback tier and the
 * editor's wasm default). GPU-class models (birefnet_lite) are opt-in by
 * explicit id. Pre/post-processing lives in the dual-target ml-matte-core
 * (shared verbatim with the editor's onnxruntime-web wrapper, so both
 * surfaces produce identical mattes for the same model).
 */
import { existsSync, readFileSync } from 'node:fs';
import { throwIfCancelled } from './cancel.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as ort from 'onnxruntime-node';
import { mlPreprocess, mlPostprocess, ML_MODELS, ML_MODEL_ORDER, type MlModelId } from './ml-matte-core.js';

const sessions = new Map<string, ort.InferenceSession>();

/** Resolve the model to run: an explicit id (unknown or missing → null), else
 *  the first bundled tier present on disk. */
export function mlResolveModel(modelRoot: string, requested?: string): MlModelId | null {
  if (requested) {
    if (!(requested in ML_MODELS) || !existsSync(`${modelRoot}/${requested}.onnx`)) return null;
    return requested as MlModelId;
  }
  for (const id of ML_MODEL_ORDER) {
    if (existsSync(`${modelRoot}/${id}.onnx`)) return id;
  }
  return null;
}

export function mlModelAvailable(modelRoot: string): boolean {
  return mlResolveModel(modelRoot) !== null;
}

export interface MlMatteResult {
  matte: Uint8Array;
  model: MlModelId;
}

/** Matte (white = subject) as a PNG for the given layer PNG bytes, or null
 *  when no usable model is present or the image degenerate. */
export async function mlSubjectMatte(pngBytes: Uint8Array, modelRoot: string, requested?: string): Promise<MlMatteResult | null> {
  const img = await loadImage(pngBytes);
  const W = img.width;
  const H = img.height;
  if (W < 8 || H < 8) return null;
  const id = mlResolveModel(modelRoot, requested);
  if (!id) return null;
  const spec = ML_MODELS[id];
  let session = sessions.get(id);
  if (!session) {
    session = await ort.InferenceSession.create(`${modelRoot}/${id}.onnx`);
    sessions.set(id, session);
  }

  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const rgba = ctx.getImageData(0, 0, W, H).data;

  const chw = mlPreprocess(rgba, W, H, spec);
  // model exports disagree on the input name (u2netp "input", u2net-full
  // "input.1", birefnet "input_image") — always introspect
  const feeds: Record<string, ort.Tensor> = {};
  feeds[session.inputNames[0]] = new ort.Tensor('float32', chw, [1, 3, spec.input, spec.input]);
  throwIfCancelled();
  const out = await session.run(feeds); // opaque ONNX — the budget applies between stages
  const raw = out[session.outputNames[0]].data as Float32Array; // d0: final sigmoid
  const refined = mlPostprocess(raw, { data: rgba, width: W, height: H }, spec);

  // white × mask, luma = reveal strength
  const outCv = createCanvas(W, H);
  const octx = outCv.getContext('2d');
  const oput = octx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    oput.data[i * 4] = refined[i];
    oput.data[i * 4 + 1] = refined[i];
    oput.data[i * 4 + 2] = refined[i];
    oput.data[i * 4 + 3] = 255;
  }
  octx.putImageData(oput, 0, 0);
  return { matte: await outCv.encode('png'), model: id };
}

/** Convenience for callers that already hold a project: PNG bytes of a
 *  layer's image file. */
export function layerPngBytes(projectDir: string, imageFile: string): Uint8Array {
  const abs = `${projectDir.replace(/[\\/]+$/, '')}/${imageFile.replace(/\\/g, '/')}`;
  return readFileSync(abs);
}
