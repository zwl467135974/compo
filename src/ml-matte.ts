/**
 * Bundled subject-matte inference — node side (CLI + MCP). The model is
 * u2netp (4.6 MB, Apache-2.0): CPU-fast and small enough to ship inside the
 * installer (the settled priorities: capability first, but everyone's
 * machine must run it). Pre/post-processing lives in the dual-target
 * ml-matte-core (shared verbatim with the editor's onnxruntime-web wrapper,
 * so both surfaces produce identical mattes).
 */
import { existsSync, readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as ort from 'onnxruntime-node';
import { mlPreprocess, mlPostprocess, ML_INPUT, ML_MODEL } from './ml-matte-core.js';

let session: ort.InferenceSession | null = null;

export function mlModelAvailable(modelRoot: string): boolean {
  return existsSync(`${modelRoot}/${ML_MODEL}.onnx`);
}

/** Matte (white = subject) as a PNG for the given layer PNG bytes, or null
 *  when the model is missing or the image degenerate. */
export async function mlSubjectMatte(pngBytes: Uint8Array, modelRoot: string): Promise<Uint8Array | null> {
  const img = await loadImage(pngBytes);
  const W = img.width;
  const H = img.height;
  if (W < 8 || H < 8) return null;
  if (!existsSync(`${modelRoot}/${ML_MODEL}.onnx`)) return null;
  if (!session) session = await ort.InferenceSession.create(`${modelRoot}/${ML_MODEL}.onnx`);

  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const rgba = ctx.getImageData(0, 0, W, H).data;

  const chw = mlPreprocess(rgba, W, H);
  const out = await session.run({ input: new ort.Tensor('float32', chw, [1, 3, ML_INPUT, ML_INPUT]) });
  const raw = out[session.outputNames[0]].data as Float32Array; // d0: final sigmoid
  const refined = mlPostprocess(raw, { data: rgba, width: W, height: H });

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
  return outCv.encode('png');
}

/** Convenience for callers that already hold a project: PNG bytes of a
 *  layer's image file. */
export function layerPngBytes(projectDir: string, imageFile: string): Uint8Array {
  const abs = `${projectDir.replace(/[\\/]+$/, '')}/${imageFile.replace(/\\/g, '/')}`;
  return readFileSync(abs);
}
