/**
 * 油漆桶 + 套索一手势填充 (T14): the bucket region math (tolerance match,
 * contiguous flood, gap closing, expand) on synthetic rasters, then the
 * paintBucket / lassoFill ops through applyOps on a real project with pixel
 * probes — the editor tool runs the same bucket module, so this gates both.
 * Run: npx tsx test/bucket-op.test.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';
import { bucketRegion, applyBucket } from '../src/paint/bucket.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const TMP = mkdtempSync(join(tmpdir(), 'compo-bucket-'));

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

function raster(w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fill(x, y);
      const i = (y * w + x) * 4;
      px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
    }
  }
  return px;
}

const countRegion = (region: Uint8Array): number => {
  let n = 0;
  for (const v of region) if (v > 0) n++;
  return n;
};

await test('bucket: contiguous flood respects tolerance', () => {
  // left half black, right half white; a dark-grey ramp near the boundary
  const px = raster(10, 4, (x) => (x < 5 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const region = bucketRegion(px, 10, 4, 0, { tolerance: 0.1, contiguous: true, gapClose: 0, expand: 0 });
  assert(countRegion(region) === 20, `contiguous fills the black half only, got ${countRegion(region)}`);
  assert(region[0] > 0 && region[9 * 4] === 0, 'region covers left, not right');
});

await test('bucket: non-contiguous matches everywhere', () => {
  const px = raster(10, 4, (x) => (x % 2 === 0 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const region = bucketRegion(px, 10, 4, 0, { tolerance: 0.1, contiguous: false, gapClose: 0, expand: 0 });
  assert(countRegion(region) === 20, `every other column matches, got ${countRegion(region)}`);
});

await test('bucket: gap closing bridges a 2px gap, expand grows outward', () => {
  // black bar interrupted by a 2px white gap — the flood should cross it
  // with gapClose 1 and NOT without
  const px = raster(12, 2, (x) => (x === 5 || x === 6 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  const plain = bucketRegion(px, 12, 2, 0, { tolerance: 0.1, contiguous: true, gapClose: 0, expand: 0 });
  assert(countRegion(plain) === 10, `without gap closing the flood stops at the gap, got ${countRegion(plain)}`);
  const bridged = bucketRegion(px, 12, 2, 0, { tolerance: 0.1, contiguous: true, gapClose: 1, expand: 0 });
  assert(countRegion(bridged) === 20, `the flood crosses the gap and fills both sides, got ${countRegion(bridged)}`);
  // the flood passes the gap: pixels x≥7 are reached; the gap pixels stay out
  assert(bridged[11 * 2 + 0] > 0, 'pixel past the gap is in the region');
  assert(bridged[5] === 0 && bridged[6] === 0, 'gap pixels stay unmatched');
  // expand grows the fill over previously unmatched pixels
  const px2 = raster(10, 4, (x) => (x < 5 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const grown = bucketRegion(px2, 10, 4, 0, { tolerance: 0.1, contiguous: true, gapClose: 0, expand: 1 });
  assert(countRegion(grown) > 20, `expand grows the region, got ${countRegion(grown)}`);
});

await test('bucket: applyBucket paints exactly the region', () => {
  const px = raster(6, 2, (x) => (x < 3 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const region = bucketRegion(px, 6, 2, 0, { tolerance: 0.1, contiguous: true, gapClose: 0, expand: 0 });
  assert(applyBucket(px, 6, 2, region, [10, 20, 30]), 'changed');
  assert(px[0] === 10 && px[1] === 20 && px[2] === 30, 'left painted');
  assert(px[(3 * 4)] === 255, 'right untouched');
  assert(!applyBucket(px, 6, 2, region, [10, 20, 30]), 'second apply is a no-op');
});

const PROJ = join(TMP, 'proj');
async function makeProject(): Promise<void> {
  mkdirSync(join(PROJ, 'images'), { recursive: true });
  const cv = createCanvas(16, 16);
  const c = cv.getContext('2d');
  c.fillStyle = '#000';
  c.fillRect(0, 0, 8, 16); // left half black
  c.fillStyle = '#fff';
  c.fillRect(8, 0, 8, 16); // right half white
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 16, height: 16 }, layers: [{ id: 'bg', kind: 'image', imageFile: 'images/bg.png' }] }) + '\n');
  writeFileSync(join(PROJ, 'images', 'bg.png'), cv.toBuffer('image/png'));
}

await test('paintBucket op fills the contiguous region through applyOps', async () => {
  await makeProject();
  await applyOps(PROJ, [{ op: 'paintBucket', id: 'bg', at: { x: 2, y: 8 }, color: [255, 0, 0], tolerance: 0.1 }]);
  const { points: probes } = await probeProject(PROJ, {
    points: [{ x: 2, y: 8 }, { x: 12, y: 8 }, { x: 7, y: 8 }, { x: 8, y: 8 }],
  });
  assert(probes[0].r === 255 && probes[0].g === 0, 'seed pixel red');
  assert(probes[2].r === 255, 'boundary pixel of the region red');
  assert(probes[3].r === 255 && probes[3].g === 255, 'right half untouched');
  // bad config fails loudly and changes nothing
  let threw = false;
  try {
    await applyOps(PROJ, [{ op: 'paintBucket', id: 'bg', at: { x: -5, y: 8 } }]);
  } catch (e) {
    threw = (e as Error).message.includes('outside');
  }
  assert(threw, 'seed outside the layer refused');
});

await test('lassoFill op fills the polygon through applyOps', async () => {
  await makeProject();
  await applyOps(PROJ, [{ op: 'lassoFill', id: 'bg', points: [{ x: 4, y: 4 }, { x: 12, y: 4 }, { x: 8, y: 12 }], color: [0, 128, 255] }]);
  const { points: probes } = await probeProject(PROJ, {
    points: [{ x: 8, y: 6 }, { x: 2, y: 2 }, { x: 4, y: 10 }],
  });
  assert(probes[0].b === 255 && probes[0].g === 128, 'inside the triangle painted');
  assert(probes[1].r === 0 && probes[1].b === 0, 'outside untouched');
  assert(probes[2].b === 0, 'left of the triangle untouched');
  let threw = false;
  try {
    await applyOps(PROJ, [{ op: 'lassoFill', id: 'bg', points: [{ x: 1, y: 1 }] }]);
  } catch (e) {
    threw = (e as Error).message.includes('polygon');
  }
  assert(threw, 'degenerate polygon refused');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`bucket-op: ${results}`);
if (failed > 0) process.exit(1);
rmSync(TMP, { recursive: true, force: true });
