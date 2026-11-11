/**
 * The row-ranged deep decode (D-perf items 1+2): a 16-bit PNG layer's
 * sparse region probe decodes only the region's rows (the streaming
 * inflate aborts past rowEnd; DeepAsset carries rowStart/rowEnd and the
 * deep walk samples through the virtual height) — and every probe value
 * matches the full-decode probe bit-for-bit.
 * Run: npx tsx test/deep-row-range.test.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { probeProject } from '../src/probe.js';
import { encodePng16, decodePng16 } from '../src/png16.js';
import { planeToUint16 } from '../src/deepcompose.js';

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

const W = 240, H = 1600; // tall: the region's rows sit deep in the stream

/** the deep layer: vertical gradient + per-row noise, HDR tail at the top */
function deepPlane(): Float32Array {
  const plane = new Float32Array(W * H * 4);
  let seed = 777;
  const rb = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 24) & 0xff; };
  for (let y = 0; y < H; y++) {
    const rowLum = 0.25 + (y / (H - 1)) * 1.2; // grows downward, HDR at the bottom
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const n = (rb() / 255 - 0.5) * 0.05;
      plane[i] = rowLum + n;
      plane[i + 1] = rowLum * 0.9 + n;
      plane[i + 2] = rowLum * 0.8 + n;
      plane[i + 3] = 1;
    }
  }
  return plane;
}

async function makeProject(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'compo-rowrng-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'deep.png'), await encodePng16(planeToUint16(deepPlane()), W, H));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 5,
    canvas: { width: W, height: H },
    layers: [{ id: 'deep', name: 'Deep', kind: 'image', imageFile: 'images/deep.png', transform: { x: 0, y: 0, width: W, height: H } }],
  }) + '\n');
  return dir;
}

await test('row-range decode: a mid-image range matches the full decode exactly', async () => {
  const dir = await makeProject();
  const png = await import('node:fs').then((fs) => fs.readFileSync(join(dir, 'images', 'deep.png')));
  const full = await decodePng16(png);
  const part = await decodePng16(png, { rowStart: 700, rowEnd: 760 });
  assert.equal(part.rowStart, 700);
  assert.equal(part.virtualHeight, H);
  assert.equal(part.height, 60);
  let bad = 0;
  for (let y = 0; y < 60; y++) {
    for (let x = 0; x < W; x += 13) {
      if (part.rgba16[(y * W + x) * 4] !== full.rgba16[((700 + y) * W + x) * 4]) bad++;
    }
  }
  assert.equal(bad, 0, "the range's rows equal the full decode's");
});

await test('deep sparse probe (rowStart mid-stream) equals the full decode probe', async () => {
  // TWO identical projects: the memo is keyed on the manifest bytes, so the
  // comparison needs fresh roots — A takes the sparse path (a small point
  // cluster → rowStart lands mid-stream), B forces the FULL decode (points
  // spanning corner to corner exceed the sparse fraction)
  const dirA = await makeProject();
  const dirB = await makeProject();
  const pts = [[10, 900], [120, 1000], [230, 1150], [60, 1500], [200, 1590]] as Array<[number, number]>;
  const sparse = await probeProject(dirA, { deep: true, points: pts.map(([x, y]) => ({ x, y })) });
  const full = await probeProject(dirB, { deep: true, points: [{ x: 0, y: 0 }, { x: W - 1, y: H - 1 }, ...pts.map(([x, y]) => ({ x, y }))] });
  for (let i = 0; i < pts.length; i++) {
    const a = sparse.points[i];
    const b = full.points[i + 2]; // skip the two corner points
    assert.ok(a && b, `probe returned point ${i}`);
    const d = Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) + Math.abs(a.a - b.a);
    assert.equal(d, 0, `point ${i} (${pts[i]}): sparse vs full delta ${d}`);
  }
});

await test('row-range decode: the range clamps and never overruns', async () => {
  const dir = await makeProject();
  const png = await import('node:fs').then((fs) => fs.readFileSync(join(dir, 'images', 'deep.png')));
  const part = await decodePng16(png, { rowStart: 1550, rowEnd: 99999 });
  assert.equal(part.height, H - 1550, 'clamped to the image');
  assert.equal(part.virtualHeight, H);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
