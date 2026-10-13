/**
 * ML subject matte — bundled u2netp through onnxruntime-node. Asserts the
 * pipeline mechanics: model present, matte size matches the layer, inference
 * deterministic, and the setMask op flow leaves a valid masked project whose
 * render changed. Matte QUALITY on real photographs is the model's own
 * property (u2netp's public benchmarks); on synthetic fixtures we only
 * assert sane dynamic range after normalization.
 * Run: npx tsx test/ml-matte.test.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mlModelAvailable, mlSubjectMatte, layerPngBytes } from '../src/ml-matte.js';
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
  if (!mlModelAvailable(MODELS)) throw new Error(`models/u2netp.onnx missing at ${MODELS}`);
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
  if (Buffer.from(a).equals(Buffer.from(b)) !== true) throw new Error('two runs must be byte-identical');
  const img = await loadImage(a);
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
  const matte = await mlSubjectMatte(layerPngBytes(dir, layer.imageFile!), MODELS);
  if (!matte) throw new Error('matte null');
  const tmp = join(tmpdir(), `compo-ml-test-${layer.id}.png`);
  writeFileSync(tmp, matte);
  await applyOps(dir, [{ op: 'setMask', id: layer.id, source: tmp }]);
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
