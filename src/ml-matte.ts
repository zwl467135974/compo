/**
 * Bundled subject-matte inference — node side (CLI + MCP). The model is
 * u2netp (4.6 MB, Apache-2.0): CPU-fast and small enough to ship inside the
 * installer (the settled priorities: capability first, but everyone's
 * machine must run it). 320² letterbox-free inference → bilinear upscale to
 * the layer's own resolution → guided-filter refinement against the layer
 * luma (the GuidedMatte port) → luma-encoded PNG.
 *
 * The pipeline is model-agnostic: a BiRefNet-class ONNX swaps in as a file
 * plus MODEL/INPUT change. Editor-side inference lands with the Tauri Rust
 * bridge (ROADMAP); in the browser the heuristic subject-select stays.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as ort from 'onnxruntime-node';
import { guidedRefine } from '../editor/src/smart.js';

const MODEL = 'u2netp';
const INPUT = 320;

let session: ort.InferenceSession | null = null;

export function mlModelAvailable(modelRoot: string): boolean {
  return existsSync(`${modelRoot}/${MODEL}.onnx`);
}

/** Matte (white = subject) as a PNG for the given layer PNG bytes, or null
 *  when the model is missing or the image degenerate. */
export async function mlSubjectMatte(pngBytes: Uint8Array, modelRoot: string): Promise<Uint8Array | null> {
  const img = await loadImage(pngBytes);
  const W = img.width;
  const H = img.height;
  if (W < 8 || H < 8) return null;
  if (!existsSync(`${modelRoot}/${MODEL}.onnx`)) return null;
  if (!session) session = await ort.InferenceSession.create(`${modelRoot}/${MODEL}.onnx`);

  // letterbox-free 320² stretch (u2net convention), CHW float 0..1 RGB
  const small = createCanvas(INPUT, INPUT);
  const sctx = small.getContext('2d');
  sctx.drawImage(img, 0, 0, INPUT, INPUT);
  const sp = sctx.getImageData(0, 0, INPUT, INPUT).data;
  const chw = new Float32Array(3 * INPUT * INPUT);
  for (let i = 0; i < INPUT * INPUT; i++) {
    chw[i] = sp[i * 4] / 255;
    chw[INPUT * INPUT + i] = sp[i * 4 + 1] / 255;
    chw[2 * INPUT * INPUT + i] = sp[i * 4 + 2] / 255;
  }
  const out = await session.run({ input: new ort.Tensor('float32', chw, [1, 3, INPUT, INPUT]) });
  const raw = out[session.outputNames[0]].data as Float32Array; // d0: final sigmoid
  // min-max stretch per inference, as rembg does with u2net — soft images
  // would otherwise stay dark and the matte would read as "nothing salient"
  let ma = -Infinity;
  let mi = Infinity;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] > ma) ma = raw[i];
    if (raw[i] < mi) mi = raw[i];
  }
  const span = Math.max(1e-6, ma - mi);
  const map = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) map[i] = (raw[i] - mi) / span;

  // coarse mask upscaled to the layer's own resolution
  const mc = createCanvas(INPUT, INPUT);
  const mctx = mc.getContext('2d');
  const mput = mctx.createImageData(INPUT, INPUT);
  for (let i = 0; i < INPUT * INPUT; i++) {
    const v = Math.max(0, Math.min(255, Math.round(map[i] * 255)));
    mput.data[i * 4] = v;
    mput.data[i * 4 + 1] = v;
    mput.data[i * 4 + 2] = v;
    mput.data[i * 4 + 3] = 255;
  }
  mctx.putImageData(mput, 0, 0);
  const full = createCanvas(W, H);
  const fctx = full.getContext('2d');
  fctx.imageSmoothingEnabled = true;
  fctx.drawImage(mc, 0, 0, W, H);
  const coarse = new Uint8Array(W * H);
  const scaled = fctx.getImageData(0, 0, W, H).data;
  for (let i = 0; i < W * H; i++) coarse[i] = scaled[i * 4];

  // guided refinement against the full-resolution layer pixels
  const guide = createCanvas(W, H);
  guide.getContext('2d')!.drawImage(img, 0, 0);
  const rgba = guide.getContext('2d')!.getImageData(0, 0, W, H).data;
  const radius = Math.max(2, Math.min(8, Math.round(Math.min(W, H) / 128)));
  const refined = guidedRefine(coarse, { data: rgba, width: W, height: H }, radius);

  // white × mask, luma = reveal strength
  const outCv = createCanvas(W, H);
  const octx = outCv.getContext('2d');
  const oput = octx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    oput.data[i * 4] = 255;
    oput.data[i * 4 + 1] = 255;
    oput.data[i * 4 + 2] = 255;
    oput.data[i * 4 + 3] = 255;
    oput.data[i * 4] = oput.data[i * 4 + 1] = oput.data[i * 4 + 2] = refined[i];
  }
  octx.putImageData(oput, 0, 0);
  return outCv.encode('png');
}

/** Convenience for callers that already hold a project: PNG bytes of a
 *  layer's image file. */
export function layerPngBytes(projectDir: string, imageFile: string): Uint8Array {
  // resolve() with a relative path stays inside the project; the path jail
  // in the loader already validated imageFile at load time
  const sep = imageFile.includes('/') || imageFile.includes('\\');
  void sep;
  const abs = `${projectDir.replace(/[\\/]+$/, '')}/${imageFile.replace(/\\/g, '/')}`;
  return readFileSync(abs);
}
