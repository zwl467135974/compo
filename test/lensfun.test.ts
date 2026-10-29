/**
 * Per-lens profile correction — the bundled lensfun database, focal
 * interpolation and the correction kernels, plus the op.
 * Run: npx tsx test/lensfun.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { LENS_DB } from '../src/lens-data.js';
import { findLens, profileAt, applyLensProfileRGBA } from '../src/lensfun.js';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-lensfun-'));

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

await test('database: bundled lenses carry calibration and fuzzy lookup works', () => {
  assert(LENS_DB.lenses.length > 1000, `database size (${LENS_DB.lenses.length})`);
  const hits = findLens('EF-M 18-55');
  assert(hits.length >= 1, 'fuzzy model lookup');
  assert(hits.some((l) => l.n.includes('Canon')), `maker inferred (${hits[0]?.n})`);
  const p = profileAt(hits[0].n, 30);
  assert(!!p?.distortion && p.distortion.length === 4, `distortion interpolated at 30mm (${JSON.stringify(p?.distortion)})`);
  // interpolation is bounded by its neighbours
  const d18 = profileAt(hits[0].n, 18)!.distortion!;
  const d55 = profileAt(hits[0].n, 55)!.distortion!;
  const mid = p.distortion!;
  assert(mid[1] >= Math.min(d18[1], d55[1]) - 1e-9 && mid[1] <= Math.max(d18[1], d55[1]) + 1e-9, 'interp bounded');
});

await test('kernel: ptlens barrel correction straightens a bowed edge', () => {
  // black canvas with a white vertical line at x=40; barrel distortion bows
  // lines outward — correcting pulls the edge line back toward straight
  const W = 80, H = 60;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    // line follows a barrel bow: x = 40 + curve·((y-mid)/mid)²
    const t = (y - H / 2) / (H / 2);
    const x = Math.round(40 - 6 * t * t); // bowed toward centre at top/bottom
    for (const xx of [x, x + 1]) {
      const i = (y * W + xx) * 4;
      data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255;
    }
  }
  const before = data.slice();
  applyLensProfileRGBA(before, W, H, {
    entry: LENS_DB.lenses[0],
    // ptlens with a+b+c chosen to pull the sample outward (correct barrel)
    distortion: [0, -0.02, 0.04, -0.02],
  }, { distortion: true, tca: false, vignette: false });
  // sample the line's x at top vs middle: correction moves the top x
  const lineXAt = (d: Uint8ClampedArray, y: number): number => {
    for (let x = 30; x < 50; x++) if (d[(y * W + x) * 4] > 120) return x;
    return -1;
  };
  const topIn = lineXAt(data, 5);
  const topOut = lineXAt(before, 5);
  assert(topIn >= 0 && topOut >= 0, `line found (${topIn}, ${topOut})`);
  assert(topOut !== topIn, `correction moved the bowed line (${topIn} → ${topOut})`);
});

await test('op: applyLensProfile bakes a calibration into the layer', async () => {
  const proj = join(TMP, 'p1');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 80, height: 60 }, layers: [] }) + '\n');
  const cv = createCanvas(80, 60);
  const c = cv.getContext('2d');
  c.fillStyle = '#404040'; c.fillRect(0, 0, 80, 60);
  const src = join(TMP, 'flat.png');
  writeFileSync(src, cv.toBuffer('image/png'));
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 80, height: 60 } },
    imageSource: src,
  }]);
  // vignette correction on a known lens brightens the corners
  const hit = findLens('EF-M 18-55')[0];
  await applyOps(proj, [{
    op: 'applyLensProfile', id: 'l', model: hit.n, focal: 18,
    parts: { distortion: false, tca: false, vignette: true },
  }]);
  const p = await probeProject(proj, { points: [{ x: 2, y: 2 }, { x: 40, y: 30 }] });
  assert(p.points[0].r > p.points[1].r, `corner brightened vs centre (${p.points[0].r} vs ${p.points[1].r})`);
  // unknown lens refuses
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'applyLensProfile', id: 'l', model: 'zzz-no-such-lens' }]);
  } catch (e) {
    threw = /no calibrated lens/.test(String(e));
  }
  assert(threw, 'unknown lens refused');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
