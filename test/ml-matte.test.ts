/**
 * ML subject matte — bundled u2net (full, fp16; u2netp fallback) through
 * onnxruntime-node. Asserts the pipeline mechanics: model table resolution,
 * per-model pre/post spec behavior, matte size matches the layer, inference
 * deterministic, and the setMask op flow leaves a valid masked project whose
 * render changed. Matte QUALITY on real photographs is the model's own
 * property; on synthetic fixtures we only assert sane dynamic range after
 * normalization.
 * Run: npx tsx test/ml-matte.test.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mlModelAvailable, mlResolveModel, mlSubjectMatte, layerPngBytes } from '../src/ml-matte.js';
import { mlPreprocess, mlPostprocess, ML_MODELS, ML_MODEL_ORDER } from '../src/ml-matte-core.js';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { tmpdir } from 'node:os';

const MODELS = resolve('models');

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}

await test('ml: bundled model is present', () => {
  if (!mlModelAvailable(MODELS)) throw new Error(`models/u2net.onnx / u2netp.onnx missing at ${MODELS}`);
});

await test('ml: model table resolution prefers u2net, explicit ids win, unknown fails', () => {
  const def = mlResolveModel(MODELS);
  if (def !== 'u2net' && def !== 'u2netp') throw new Error(`default resolution got ${def}`);
  if (mlResolveModel(MODELS, 'u2netp') !== 'u2netp') throw new Error('explicit u2netp must win');
  if (mlResolveModel(MODELS, 'bogus') !== null) throw new Error('unknown id must fail');
  // v0.4.0: the fp16 birefnet_lite is an explicit tier — with the file on
  // disk an explicit id resolves. Since 2026-12-11 it is not in git (109 MB
  // is over GitHub's file limit; the release pack unpacks into models/), so
  // a checkout without it must answer null, never another tier. The
  // GPU-class tier still never auto-picks.
  if (mlResolveModel(join(MODELS, 'no-such-dir'), 'birefnet_lite') !== null) throw new Error('an explicit id whose file is absent must resolve to null');
  const birefnetOnDisk = existsSync(join(MODELS, 'birefnet_lite.onnx'));
  if (mlResolveModel(MODELS, 'birefnet_lite') !== (birefnetOnDisk ? 'birefnet_lite' : null)) throw new Error(`explicit birefnet_lite resolved to ${mlResolveModel(MODELS, 'birefnet_lite')} with the file ${birefnetOnDisk ? 'present' : 'absent'}`);
  if ((ML_MODEL_ORDER as readonly string[]).includes('birefnet_lite')) throw new Error('GPU-class tier must not be in the auto order');
});

await test('ml: preprocess honors spec (input size + normalization)', () => {
  const W = 16, H = 16;
  const rgba = new Uint8ClampedArray(W * H * 4).fill(128);
  const unit = mlPreprocess(rgba, W, H, ML_MODELS.u2netp);
  if (unit.length !== 3 * 320 * 320) throw new Error(`u2netp chw length ${unit.length}`);
  if (Math.abs(unit[0] - 128 / 255) > 1e-6) throw new Error(`unit norm value ${unit[0]}`);
  const imgnet = mlPreprocess(rgba, W, H, ML_MODELS.birefnet_lite);
  if (imgnet.length !== 3 * 1024 * 1024) throw new Error(`birefnet chw length ${imgnet.length}`);
  const expect = (128 / 255 - 0.485) / 0.229;
  if (Math.abs(imgnet[0] - expect) > 1e-4) throw new Error(`imagenet norm value ${imgnet[0]} vs ${expect}`);
});

await test('ml: postprocess minmax stretches, direct keeps the map', () => {
  const W = 32, H = 32;
  const guide = { data: new Uint8ClampedArray(W * H * 4).fill(128), width: W, height: H };
  const raw = new Float32Array(320 * 320);
  for (let y = 0; y < 320; y++) for (let x = 0; x < 320; x++) raw[y * 320 + x] = x < 160 ? 0.2 : 0.8;
  let hi = 0, lo = 0;
  for (const v of mlPostprocess(raw, guide, ML_MODELS.u2netp)) { if (v > hi) hi = v; if (v < lo) lo = v; }
  if (hi < 240 || lo > 15) throw new Error(`minmax must span 0..255, got ${lo}..${hi}`);
  let hiD = 0;
  for (const v of mlPostprocess(raw, guide, ML_MODELS.birefnet_lite)) { if (v > hiD) hiD = v; }
  // direct (0.2..0.8, never stretched) must top out well below the minmax one
  if (hiD >= hi - 30) throw new Error(`direct peak ${hiD} must sit below minmax peak ${hi}`);
});

await test('ml: matte matches layer size, deterministic, normalized', async () => {
  const cv = createCanvas(128, 96);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 128, 96);
  ctx.fillStyle = '#e03030';
  ctx.beginPath();
  ctx.arc(64, 48, 28, 0, Math.PI * 2);
  ctx.fill();
  const png = await cv.encode('png');
  const a = await mlSubjectMatte(png, MODELS);
  const b = await mlSubjectMatte(png, MODELS);
  if (!a || !b) throw new Error('matte returned null');
  if (a.model !== b.model) throw new Error('same input must resolve the same model');
  if (Buffer.from(a.matte).equals(Buffer.from(b.matte)) !== true) throw new Error('two runs must be byte-identical');
  const img = await loadImage(a.matte);
  if (img.width !== 128 || img.height !== 96) throw new Error(`matte size ${img.width}x${img.height}`);
  const d = cv.getContext('2d');
  void d;
  const mctx = createCanvas(img.width, img.height).getContext('2d');
  mctx.drawImage(img, 0, 0);
  const px = mctx.getImageData(0, 0, img.width, img.height).data;
  let hi = 0, lo = 0;
  for (let i = 0; i < img.width * img.height; i++) {
    if (px[i * 4] > 200) hi++;
    if (px[i * 4] < 55) lo++;
  }
  // min-max normalization guarantees both ends are reached
  if (hi === 0 || lo === 0) throw new Error(`normalized matte must span 0..255 (hi=${hi}, lo=${lo})`);
});

await test('ml: cut-subject flow masks a project through the ops pipeline', async () => {
  const dir = join(tmpdir(), 'compo-ml-test.compo');
  rmSync(dir, { recursive: true, force: true });
  cpSync(resolve('demo/sunset.compo'), dir, { recursive: true });
  const before = await renderProjectPng(loadProject(dir));
  const p = loadProject(dir);
  const layer = [...p.manifest.layers].reverse().find((l) => l.kind === 'image' && !l.isGroup && l.imageFile)!;
  const res = await mlSubjectMatte(layerPngBytes(dir, layer.imageFile!), MODELS);
  if (!res) throw new Error('matte null');
  if (res.model !== 'u2net' && res.model !== 'u2netp') throw new Error(`unexpected model ${res.model}`);
  const tmp = join(tmpdir(), `compo-ml-test-${layer.id}.png`);
  writeFileSync(tmp, res.matte);
  // as the tool does when asked for: the demo layer has no record of who made
  // it, and a mask replaces the layer's mask whole
  await applyOps(dir, [{ op: 'setMask', id: layer.id, source: tmp, force: true }]);
  rmSync(tmp, { force: true });
  const after = loadProject(dir);
  const maskFile = after.manifest.layers.find((l) => l.id === layer.id)?.mask?.file;
  if (!maskFile || !existsSync(join(dir, maskFile))) throw new Error('mask not materialized in images/');
  const rendered = await renderProjectPng(after);
  if (Buffer.from(rendered).equals(Buffer.from(before))) throw new Error('render must change under the mask');
  mkdirSync(join(dir, '.keep'), { recursive: true }); // validate touches nothing on disk
  rmSync(join(dir, '.keep'), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
