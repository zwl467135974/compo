/**
 * PowerStroke 逐节点宽度 (T16, self-built — the spec has no vector width):
 * the ribbon rasterizer's geometry (uniform band width, taper, single-point
 * disc, degenerate inputs) and the paintPowerStroke op on a real project
 * with pixel probes — wide at the start, thin at the end.
 * Run: npx tsx test/powerstroke.test.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';
import { powerStrokeCoverage } from '../src/paint/pathfill.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const TMP = mkdtempSync(join(tmpdir(), 'compo-ps-'));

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

const coverage = (cov: Float32Array, x: number, y: number): number => cov[y * 40 + x] ?? 0;

await test('uniform widths give a solid band of the expected width', () => {
  // horizontal stroke y=20, diameter 8 → full coverage rows 17..22ish
  const cov = powerStrokeCoverage(
    [{ x: 2, y: 20, width: 8 }, { x: 38, y: 20, width: 8 }],
    40, 40, 8,
  )!;
  const rowsAt = (x: number): number => {
    let n = 0;
    for (let y = 0; y < 40; y++) if (coverage(cov, x, y) >= 0.99) n++;
    return n;
  };
  const mid = rowsAt(20);
  assert(mid >= 6 && mid <= 10, `mid-stroke solid band ≈8px, got ${mid}`);
  assert(coverage(cov, 20, 20) >= 0.99, 'centre covered');
  assert(coverage(cov, 20, 30) === 0, 'far outside empty');
});

await test('width tapers along the stroke', () => {
  // 40→4 diameter: the band at the start is much wider than at the end
  const cov = powerStrokeCoverage(
    [{ x: 2, y: 20, width: 40 }, { x: 38, y: 20, width: 4 }],
    40, 40, 40,
  )!;
  const rowsAt = (x: number): number => {
    let n = 0;
    for (let y = 0; y < 40; y++) if (coverage(cov, x, y) >= 0.5) n++;
    return n;
  };
  const start = rowsAt(4);
  const end = rowsAt(36);
  assert(start > end * 3, `start band ${start} px must exceed 3× the end band ${end}`);
});

await test('single point stamps a disc; degenerate inputs return null', () => {
  const cov = powerStrokeCoverage([{ x: 20, y: 20, width: 10 }], 40, 40, 10)!;
  assert(coverage(cov, 20, 20) >= 0.99, 'disc centre covered');
  assert(coverage(cov, 20, 26) === 0, 'disc edge empty');
  assert(powerStrokeCoverage([], 40, 40, 8) === null, 'no anchors = null');
  assert(powerStrokeCoverage([{ x: 5, y: 5, width: 4 }], 0, 40, 8) === null, 'empty grid = null');
});

const PROJ = join(TMP, 'proj');
async function makeProject(): Promise<void> {
  mkdirSync(join(PROJ, 'images'), { recursive: true });
  const cv = createCanvas(64, 64);
  const c = cv.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, 64, 64);
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 64, height: 64 }, layers: [{ id: 'bg', kind: 'image', imageFile: 'images/bg.png' }] }) + '\n');
  writeFileSync(join(PROJ, 'images', 'bg.png'), cv.toBuffer('image/png'));
}

await test('paintPowerStroke op paints a tapered ribbon (inline points)', async () => {
  await makeProject();
  await applyOps(PROJ, [{
    op: 'paintPowerStroke', id: 'bg',
    points: [{ x: 6, y: 32, width: 36 }, { x: 58, y: 32, width: 4 }],
    color: [255, 0, 0],
  }]);
  const { points } = await probeProject(PROJ, { points: [{ x: 8, y: 32 }, { x: 56, y: 32 }, { x: 32, y: 50 }] });
  assert(points[0].r === 255 && points[0].g === 0, 'wide start painted red');
  assert(points[1].r === 255, 'thin end still painted');
  assert(points[2].g === 255, 'off the ribbon untouched (white)');
});

await test('paintPowerStroke reads a stored path with anchor widths', async () => {
  await makeProject();
  // a stored doc path whose anchors carry widths (the editor's 存入路径 writes these)
  const m = JSON.parse(await import('node:fs').then((m) => m.readFileSync(join(PROJ, 'manifest.json'), 'utf8')));
  // fills need ≥3 anchors (the loader's rule); the mid anchor carries a
  // width too (the editor's 存入路径 writes one per anchor)
  m.paths = [{
    id: 'path-1', name: '锥形',
    subpaths: [{ op: 'combine', points: [{ x: 6, y: 32, width: 36 }, { x: 32, y: 32, width: 18 }, { x: 58, y: 32, width: 4 }] }],
  }];
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify(m) + '\n');
  await applyOps(PROJ, [{ op: 'paintPowerStroke', id: 'bg', pathId: 'path-1', size: 2, color: [0, 0, 255] }]);
  const { points } = await probeProject(PROJ, { points: [{ x: 8, y: 32 }, { x: 32, y: 32 }] });
  assert(points[0].b === 255, 'path anchors with widths stroke blue');
  assert(points[1].b === 255, 'mid-ribbon covered');
  let threw = false;
  try {
    await applyOps(PROJ, [{ op: 'paintPowerStroke', id: 'bg', pathId: 'nope' }]);
  } catch (e) {
    threw = (e as Error).message.includes('no path');
  }
  assert(threw, 'unknown pathId refused');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`powerstroke: ${results}`);
if (failed > 0) process.exit(1);
rmSync(TMP, { recursive: true, force: true });
