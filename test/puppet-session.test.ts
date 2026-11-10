/**
 * The Puppet Warp session (editor/src/puppet-session.ts) — the 操控变形
 * dialog's engine side: pins add/move/remove/hit, the mesh rebuilds on
 * density/expansion changes with pins preserved, and the render is
 * BIT-IDENTICAL to the puppetWarp op's output on the same raster + pins
 * (the editor path and the agent path are one pipeline).
 * Run: npx tsx test/puppet-session.test.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import assert from 'node:assert/strict';
import { PuppetSession } from '../editor/src/puppet-session.js';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';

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

const W = 120, H = 100;
function blockRaster(): Uint8ClampedArray {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#c04040');
  g.addColorStop(1, '#4060c0');
  x.fillStyle = g;
  x.fillRect(30, 20, 60, 60);
  return x.getImageData(0, 0, W, H).data as unknown as Uint8ClampedArray;
}
function coverageOf(raster: Uint8ClampedArray): Uint8Array {
  const cov = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) cov[i] = raster[i * 4 + 3] > 12 ? 255 : 0;
  return cov;
}

await test('session: pins add/move/hit/remove and the 64-pin cap', () => {
  const raster = blockRaster();
  const s = new PuppetSession(coverageOf(raster), W, H, { mode: 'normal', density: 'normal', expansion: 2 });
  assert.ok(!s.isEmpty);
  const i = s.addPin([60, 50]);
  assert.equal(i, 0);
  assert.equal(s.addPin([61, 50]), 1);
  assert.equal(s.hitPin([62, 50], 3), 1, 'nearest within radius');
  assert.equal(s.hitPin([110, 90], 3), -1, 'far point hits nothing');
  s.movePin(0, [80, 50]);
  assert.deepEqual(s.pins[0].dst, [80, 50]);
  s.removePin(1);
  assert.equal(s.pins.length, 1);
  // the cap
  for (let k = s.pins.length; k < 64; k++) s.addPin([40 + (k % 20), 30 + Math.floor(k / 20) * 2]);
  assert.equal(s.addPin([60, 50]), -1, 'capped at 64');
});

await test('session: render deforms and vacates like the op', () => {
  const raster = blockRaster();
  const s = new PuppetSession(coverageOf(raster), W, H, { mode: 'normal', density: 'normal', expansion: 2 });
  s.addPin([60, 50]);
  s.movePin(0, [80, 50]); // the shape moves 20 px right
  const out = s.render(raster);
  // the ORIGINAL left edge vacates (the shape spans x=30..89, moving 20
  // right uncovers x=30..49 and lands at 50..109)
  assert.equal(out[(50 * W + 30) * 4 + 3], 0, 'old left edge transparent');
  assert.ok(out[(50 * W + 105) * 4 + 3] > 0, 'the moved shape covers x≈105');
  assert.ok(out[(50 * W + 75) * 4 + 3] > 0, 'the interior still covered');
  // no pins → identity
  const s2 = new PuppetSession(coverageOf(raster), W, H, { mode: 'normal', density: 'normal', expansion: 2 });
  const id = s2.render(raster);
  assert.deepEqual(Array.from(id), Array.from(raster), 'no pins renders the source');
});

await test('session: rebuild keeps pins across density changes', () => {
  const raster = blockRaster();
  const s = new PuppetSession(coverageOf(raster), W, H, { mode: 'normal', density: 'normal', expansion: 2 });
  s.addPin([60, 50]);
  s.movePin(0, [70, 55]);
  const vertsBefore = s.mesh.verts.length;
  s.rebuild(coverageOf(raster), { mode: 'rigid', density: 'more', expansion: 4 });
  assert.ok(s.mesh.verts.length > vertsBefore, 'denser mesh');
  assert.equal(s.pins.length, 1, 'pins survive');
  assert.deepEqual(s.pins[0].dst, [70, 55]);
  assert.ok(s.render(raster).some((v) => v !== 0), 'render still deforms');
});

await test('session: the render is bit-identical to the puppetWarp op', async () => {
  const raster = blockRaster();
  const dir = mkdtempSync(join(tmpdir(), 'compo-ppsess-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d')!;
  const id = ctx.createImageData(W, H);
  id.data.set(raster);
  ctx.putImageData(id, 0, 0);
  writeFileSync(join(dir, 'images', 'a.png'), cv.toBuffer('image/png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: W, height: H },
    layers: [{ id: 'a', kind: 'image', imageFile: 'images/a.png', transform: { x: 0, y: 0, width: W, height: H } }],
  }) + '\n');
  const pins = [{ src: [60, 50], dst: [80, 55] }];
  await applyOps(dir, [{ op: 'puppetWarp', id: 'a', pins, mode: 'normal', density: 'normal', expansion: 2 } as unknown as Op]);
  const p = await loadProject(dir);
  const png = readFileSync(join(dir, p.manifest.layers[0].imageFile ?? 'images/a.png'));
  const img = await loadImage(png);
  const outCv = createCanvas(img.width, img.height);
  const octx = outCv.getContext('2d');
  octx.drawImage(img, 0, 0);
  const opOut = octx.getImageData(0, 0, W, H).data;
  const s = new PuppetSession(coverageOf(raster), W, H, { mode: 'normal', density: 'normal', expansion: 2 });
  s.addPin([60, 50]);
  s.movePin(0, [80, 55]);
  const sessOut = s.render(raster);
  assert.equal(sessOut.length, opOut.length);
  let diff = 0;
  for (let i = 0; i < opOut.length; i++) {
    if (Math.abs(sessOut[i] - opOut[i]) > 0) diff++;
  }
  assert.equal(diff, 0, `session render equals the op render bit-for-bit (${diff} differing samples)`);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
