/**
 * strokePath tool 'stamp' — the headless history brush: brush an aligned
 * project image back onto a layer through coverage, 'normal' or a
 * non-separable mode. Every case runs applyOps on a real project and probes
 * pixels.
 * Run: npx tsx test/stamp-op.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-stamp-'));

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
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function png(name: string, color: string, w = 64, h = 64): string {
  const cv = createCanvas(w, h);
  const c = cv.getContext('2d');
  c.fillStyle = color;
  c.fillRect(0, 0, w, h);
  const p = join(TMP, `${name}.png`);
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

await test('stamp restores the source image along the path (normal mode)', async () => {
  const proj = join(TMP, 'p1');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 64, height: 64 }, layers: [] }) + '\n');
  // layer = black; the source image = white; stamping white over a line
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: png('black1', '#000000'),
  }]);
  await applyOps(proj, [{ op: 'importImage', as: 'orig', source: png('white1', '#ffffff') }]);
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'stamp', image: 'images/orig.png',
    size: 12, hardness: 1,
    points: [{ x: 4, y: 32 }, { x: 60, y: 32 }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 32, y: 32 }, { x: 32, y: 4 }] });
  assert(p.points[0].r > 240, `on-line restored to source (${p.points[0].r})`);
  assert(p.points[1].r < 15, `off-line untouched (${p.points[1].r})`);
});

await test('stamp luminosity keeps the destination luminance (non-separable mode)', async () => {
  const proj = join(TMP, 'p2');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 64, height: 64 }, layers: [] }) + '\n');
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: png('green', 'rgb(51,153,51)'),
  }]);
  await applyOps(proj, [{ op: 'importImage', as: 'red', source: png('red', '#ff0000') }]);
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'stamp', image: 'images/red.png',
    stampMode: 'luminosity', size: 12, hardness: 1,
    points: [{ x: 4, y: 32 }, { x: 60, y: 32 }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 32, y: 32 }] });
  const c = p.points[0];
  const lum = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
  const redLum = 0.3 * 255; // luminosity comes FROM the source (red)
  assert(Math.abs(lum - redLum) < 4, `source luminance taken (${lum} vs ${redLum})`);
  assert(c.g > c.r, `hue/sat of the layer kept (${c.r},${c.g},${c.b})`);
});

await test('guards: missing image / outside-the-project paths refuse', async () => {
  const proj = join(TMP, 'p3');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 64, height: 64 }, layers: [] }) + '\n');
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: png('black3', '#000000'),
  }]);
  let threw = /image/;
  let ok = false;
  try {
    await applyOps(proj, [{ op: 'strokePath', id: 'l', tool: 'stamp', points: [{ x: 8, y: 8 }] }]);
  } catch (e) {
    ok = threw.test(String(e));
  }
  assert(ok, 'missing image refused');
  ok = false;
  try {
    await applyOps(proj, [{ op: 'strokePath', id: 'l', tool: 'stamp', image: '../outside.png', points: [{ x: 8, y: 8 }] }]);
  } catch (e) {
    ok = /project/.test(String(e));
  }
  assert(ok, 'outside-the-project path refused');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
