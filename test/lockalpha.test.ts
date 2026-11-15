/**
 * 锁定透明像素 (T14): the layer flag gates every paint write — transparent
 * pixels stay transparent. Gates the fill/brush op family in TS (the legacy
 * stroke case + paintBucket) on a real project; the native v2 engine rides
 * its own atop composite (render.rs, gated there).
 * Run: npx tsx test/lockalpha.test.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const TMP = mkdtempSync(join(tmpdir(), 'compo-lock-'));
const PROJ = join(TMP, 'proj');

async function makeProject(): Promise<void> {
  mkdirSync(join(PROJ, 'images'), { recursive: true });
  // left half BLACK OPAQUE, right half fully TRANSPARENT
  const cv = createCanvas(16, 16);
  const c = cv.getContext('2d');
  c.clearRect(0, 0, 16, 16);
  c.fillStyle = '#000';
  c.fillRect(0, 0, 8, 16);
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 16, height: 16 }, layers: [{ id: 'bg', kind: 'image', imageFile: 'images/bg.png' }] }) + '\n');
  writeFileSync(join(PROJ, 'images', 'bg.png'), cv.toBuffer('image/png'));
}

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

await test('paintBucket on a lockAlpha layer skips transparent pixels', async () => {
  await makeProject();
  await applyOps(PROJ, [
    { op: 'updateLayer', id: 'bg', patch: { lockAlpha: true } },
    { op: 'paintBucket', id: 'bg', at: { x: 2, y: 8 }, color: [255, 0, 0], tolerance: 0.1 },
  ]);
  const { points } = await probeProject(PROJ, { points: [{ x: 2, y: 8 }, { x: 12, y: 8 }] });
  assert(points[0].r === 255 && points[0].a === 255, 'opaque area painted');
  assert(points[1].a === 0, 'transparent area stays untouched');
});

await test('legacy brush stroke respects lockAlpha', async () => {
  await makeProject();
  await applyOps(PROJ, [
    { op: 'updateLayer', id: 'bg', patch: { lockAlpha: true } },
    // a big soft stroke crossing both halves
    { op: 'strokePath', id: 'bg', tool: 'brush', points: [{ x: 2, y: 2 }, { x: 14, y: 14 }], size: 8, hardness: 1, color: [0, 255, 0], opacity: 1 },
  ]);
  const { points } = await probeProject(PROJ, { points: [{ x: 2, y: 2 }, { x: 13, y: 13 }] });
  assert(points[0].g > 200 && points[0].a === 255, 'opaque side painted green');
  assert(points[1].a === 0, 'transparent side stays empty');
});

await test('clearing the flag lets paint land everywhere', async () => {
  await makeProject();
  await applyOps(PROJ, [
    { op: 'updateLayer', id: 'bg', patch: { lockAlpha: true } },
    { op: 'updateLayer', id: 'bg', patch: { lockAlpha: false } },
    { op: 'paintBucket', id: 'bg', at: { x: 12, y: 8 }, color: [0, 0, 255], tolerance: 0.1 },
  ]);
  const { points } = await probeProject(PROJ, { points: [{ x: 12, y: 8 }] });
  assert(points[0].b === 255 && points[0].a === 255, 'unlocked: transparent area now paints');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`lockalpha: ${results}`);
if (failed > 0) process.exit(1);
rmSync(TMP, { recursive: true, force: true });
