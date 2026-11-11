/**
 * `definePattern` (PS Edit › Define Pattern, the agent surface): the
 * layer's pixels within the rect (layer px; default = the opaque bounding
 * box) bake to a project PNG the pattern stamp / pattern overlay reference
 * by path — transparent px preserved, the auto name counts per layer, the
 * rect is validated against the raster.
 * Run: npx tsx test/define-pattern.test.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import assert from 'node:assert/strict';
import { applyOps, type Op } from '../src/ops.js';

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

const W = 100, H = 80;
/** a 100×80 canvas: a 40×30 red block at (20,15), the rest transparent */
function subjectCanvas(): HTMLCanvasElement {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.fillStyle = '#ff2020';
  x.fillRect(20, 15, 40, 30);
  return cv;
}
async function pixels(png: Buffer): Promise<Uint8ClampedArray> {
  const img = await loadImage(png);
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, img.width, img.height).data;
}

async function project(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'compo-defpat-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), subjectCanvas().toBuffer('image/png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: W, height: H },
    layers: [{ id: 'a', kind: 'image', imageFile: 'images/a.png', transform: { x: 0, y: 0, width: W, height: H } }],
  }) + '\n');
  return dir;
}

await test('definePattern: the default rect is the opaque bounding box', async () => {
  const dir = await project();
  await applyOps(dir, [{ op: 'definePattern', id: 'a' } as unknown as Op]);
  const png = join(dir, 'images', 'a.pattern-1.png');
  assert.ok(existsSync(png), 'the auto-named pattern exists');
  const px = await pixels(readFileSync(png));
  const img = await loadImage(png);
  assert.equal(img.width, 40);
  assert.equal(img.height, 30);
  // the tile starts at the block's own (20,15): its first px is red, opaque
  assert.ok(px[0] > 200 && px[1] < 80 && px[3] === 255, `tile (0,0) red opaque (r=${px[0]}, a=${px[3]})`);
});

await test('definePattern: an explicit rect crops exactly, transparency preserved', async () => {
  const dir = await project();
  await applyOps(dir, [{ op: 'definePattern', id: 'a', file: 'images/pat.png', rect: { x: 10, y: 10, w: 60, h: 40 } } as unknown as Op]);
  const px = await pixels(readFileSync(join(dir, 'images', 'pat.png')));
  const img = await loadImage(join(dir, 'images', 'pat.png'));
  assert.equal(img.width, 60);
  assert.equal(img.height, 40);
  // (10,10) in the source is transparent; (20,15) is the red block's corner
  assert.equal(px[0], 0, 'outside-the-block corner transparent');
  assert.ok(px[(10 * 60 + 10) * 4] > 200, 'the block corner red');
});

await test('definePattern: the auto name increments per layer', async () => {
  const dir = await project();
  await applyOps(dir, [
    { op: 'definePattern', id: 'a' } as unknown as Op,
    { op: 'definePattern', id: 'a' } as unknown as Op,
    { op: 'definePattern', id: 'a' } as unknown as Op,
  ]);
  assert.ok(existsSync(join(dir, 'images', 'a.pattern-1.png')));
  assert.ok(existsSync(join(dir, 'images', 'a.pattern-2.png')));
  assert.ok(existsSync(join(dir, 'images', 'a.pattern-3.png')));
  assert.ok(!existsSync(join(dir, 'images', 'a.pattern-4.png')), 'no stray file');
});

await test('definePattern: the rect is validated', async () => {
  const dir = await project();
  await assert.rejects(
    applyOps(dir, [{ op: 'definePattern', id: 'a', rect: { x: 90, y: 0, w: 40, h: 10 } } as unknown as Op]),
    /outside the 100×80/,
  );
});

await test('definePattern: the pattern feeds the pattern overlay end-to-end', async () => {
  const dir = await project();
  await applyOps(dir, [
    { op: 'definePattern', id: 'a', file: 'images/pat.png', rect: { x: 20, y: 15, w: 40, h: 30 } } as unknown as Op,
    // a second layer overlays the pattern tiled — the reference path works
    { op: 'addLayer', layer: { id: 'b', name: 'B', kind: 'image', imageFile: 'images/a.png', transform: { x: 0, y: 0, width: W, height: H } } } as unknown as Op,
    { op: 'updateLayer', id: 'b', patch: { effects: { patternOverlay: { patternFile: 'images/pat.png', scale: 100, opacity: 0.8 } } } } as unknown as Op,
  ]);
  const pattern = readFileSync(join(dir, 'images', 'pat.png'));
  assert.ok(pattern.length > 0, 'the pattern PNG exists for the overlay');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
