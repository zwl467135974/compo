/**
 * Selection→path tracing (src/paint/trace.ts, PS 选区转工作路径) and the
 * `pathFromImage` op: crack-lattice boundary following finds every loop
 * (holes wind opposite and become subtract subpaths), DP at the tolerance
 * simplifies staircases, corners stay corner anchors and smooth runs carry
 * Catmull–Rom handles — round-tripped through the shared fill kernel as an
 * IoU gate. Run: npx tsx test/trace.test.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { traceMaskToSubpaths } from '../src/paint/trace.js';
import { rasterizeSubpathsCoverage } from '../src/paint/pathfill.js';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';
import type { ShapeSubpath } from '../src/types.js';

let passed = 0, failed = 0;
const planned = 7;
let chain: Promise<void> = Promise.resolve(); // tests share a project — run serially
function test(name: string, fn: () => void | Promise<void>): void {
  chain = chain.then(async () => {
    try {
      await fn();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (e) {
      failed++;
      console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (passed + failed === planned) finish();
    }
  });
}
function finish(): void {
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}
function assert(cond: unknown, msg = 'assertion failed'): asserts cond {
  if (!cond) throw new Error(msg);
}

const W = 64, H = 64;
const iou = (mask: Uint8Array, subs: ShapeSubpath[]): number => {
  const cov = rasterizeSubpathsCoverage(subs, W, H)!;
  let inter = 0, union = 0;
  for (let p = 0; p < W * H; p++) {
    const a = mask[p] >= 128 ? 1 : 0;
    const b = cov[p] > 0 ? 1 : 0;
    inter += a && b;
    union += a || b;
  }
  return inter / union;
};

const circle = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if ((x - 32) ** 2 + (y - 32) ** 2 <= 24 * 24) circle[y * W + x] = 255;
}
const rect = new Uint8Array(W * H);
for (let y = 10; y < 40; y++) for (let x = 12; x < 50; x++) rect[y * W + x] = 255;
const donut = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const d = (x - 32) ** 2 + (y - 32) ** 2;
  if (d <= 26 * 26 && d >= 12 * 12) donut[y * W + x] = 255;
}

test('trace: circle → one smooth combine loop, IoU holds', () => {
  const subs = traceMaskToSubpaths(circle, W, H);
  assert(subs.length === 1 && subs[0].op === 'combine', 'one combine subpath');
  const anchors = subs[0].points;
  assert(anchors.length >= 6 && anchors.length <= 24, `anchor count sane (${anchors.length})`);
  assert(anchors.every((p) => p.h1 && p.h2), 'every anchor smooth (handles)');
  assert(iou(circle, subs) >= 0.93, `IoU ${iou(circle, subs).toFixed(3)} >= 0.93`);
});

test('trace: rect → exactly the four corners, no handles', () => {
  const subs = traceMaskToSubpaths(rect, W, H);
  assert(subs.length === 1, 'one subpath');
  const pts = subs[0].points;
  assert(pts.length === 4, `4 anchors (got ${pts.length})`);
  assert(pts.every((p) => !p.h1 && !p.h2), 'corners stay corners');
  const got = pts.map((p) => `${p.x},${p.y}`).sort();
  assert(JSON.stringify(got) === JSON.stringify(['12,10', '12,40', '50,10', '50,40']), `corner coords ${JSON.stringify(got)}`);
});

test('trace: donut → hole winds to subtract; blobs stay combine', () => {
  const subs = traceMaskToSubpaths(donut, W, H);
  assert(subs.length === 2, `two loops (got ${subs.length})`);
  assert(subs.some((s) => s.op === 'subtract'), 'hole became subtract');
  assert(iou(donut, subs) >= 0.9, `IoU ${iou(donut, subs).toFixed(3)} >= 0.9`);
  const blobs = new Uint8Array(W * H);
  for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) blobs[y * W + x] = 255;
  for (let y = 40; y < 55; y++) for (let x = 40; x < 60; x++) blobs[y * W + x] = 255;
  const bsubs = traceMaskToSubpaths(blobs, W, H);
  assert(bsubs.length === 2 && bsubs.every((s) => s.op === 'combine'), 'disjoint blobs all combine');
  assert(iou(blobs, bsubs) >= 0.95, `blobs IoU ${iou(blobs, bsubs).toFixed(3)}`);
});

test('trace: higher tolerance → fewer anchors (PS 容差 behavior)', () => {
  const fine = traceMaskToSubpaths(circle, W, H, 128, 1)[0].points.length;
  const coarse = traceMaskToSubpaths(circle, W, H, 128, 4)[0].points.length;
  assert(coarse < fine, `coarse ${coarse} < fine ${fine}`);
  const coarse8 = traceMaskToSubpaths(circle, W, H, 128, 8)[0].points.length;
  assert(coarse8 <= coarse, 'monotone in tolerance');
});

const root = mkdtempSync(join(tmpdir(), 'compo-trace-'));

test('op: pathFromImage traces an alpha PNG into a stored path', async () => {
  const proj = join(root, 'p.compo');
  mkdirSync(join(proj, 'images'), { recursive: true });
  const { createCanvas } = await import('@napi-rs/canvas');
  // canvas-sized donut alpha
  const cv = createCanvas(W, H);
  const c2 = cv.getContext('2d');
  c2.fillStyle = '#fff';
  c2.beginPath();
  c2.arc(32, 32, 26, 0, Math.PI * 2);
  c2.fill();
  c2.globalCompositeOperation = 'destination-out';
  c2.beginPath();
  c2.arc(32, 32, 12, 0, Math.PI * 2);
  c2.fill();
  writeFileSync(join(proj, 'images', 'ring.png'), cv.toBuffer('image/png'));
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: W, height: H },
    layers: [],
  }));
  await applyOps(proj, [{ op: 'pathFromImage', image: 'images/ring.png', name: '圆环描摹' }]);
  const m = loadProject(proj).manifest;
  assert(m.version === 10, `v10 (got ${String(m.version)})`);
  const p = m.paths?.[0];
  assert(p?.name === '圆环描摹' && p.subpaths.length === 2, `path stored with a hole (${p?.subpaths.length} subs)`);
  assert(p.subpaths.some((s) => s.op === 'subtract'), 'hole detected');
  // size mismatch refused
  const small = join(root, 'q.compo');
  mkdirSync(join(small, 'images'), { recursive: true });
  const cv2 = createCanvas(20, 20);
  cv2.getContext('2d').fillRect(0, 0, 20, 20);
  writeFileSync(join(small, 'images', 's.png'), cv2.toBuffer('image/png'));
  writeFileSync(join(small, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2, canvas: { width: W, height: H }, layers: [],
  }));
  let threw = false;
  try {
    await applyOps(small, [{ op: 'pathFromImage', image: 'images/s.png' }]);
  } catch { threw = true; }
  assert(threw, 'size mismatch rejected');
});

test('op: strokePath pathId — every subpath strokes, nothing connects', async () => {
  const proj = join(root, 's.compo');
  mkdirSync(join(proj, 'images'), { recursive: true });
  const { createCanvas } = await import('@napi-rs/canvas');
  const cv = createCanvas(W, H);
  const c2 = cv.getContext('2d');
  c2.fillStyle = '#ffffff';
  c2.fillRect(0, 0, W, H);
  writeFileSync(join(proj, 'images', 'w.png'), cv.toBuffer('image/png'));
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: W, height: H },
    layers: [{ id: 'l1', kind: 'image', imageFile: 'images/w.png' }],
  }));
  const sq = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  await applyOps(proj, [{ op: 'addPath', path: { id: 'ring', name: '环', subpaths: [
    { op: 'combine', points: sq(8, 8, 40, 40) },
    { op: 'subtract', points: sq(18, 18, 30, 30) },
  ] } }]);
  await applyOps(proj, [{
    op: 'strokePath', id: 'l1', tool: 'brush', pathId: 'ring',
    size: 5, hardness: 1, opacity: 1, color: [255, 0, 0],
  }]);
  const p = await probeProject(proj, { points: [{ x: 24, y: 8 }, { x: 24, y: 18 }, { x: 24, y: 24 }, { x: 24, y: 13 }, { x: 55, y: 50 }] });
  const [outerEdge, holeEdge, holeDeep, midGap, farOut] = p.points;
  // density-engine soft edge: a probe half a pixel off the path line blends
  // a few grays of white — "clearly red, not white" is the right bar
  assert(outerEdge.r === 255 && outerEdge.g < 80, `outer edge stroked red (${outerEdge.r},${outerEdge.g})`);
  assert(holeEdge.r === 255 && holeEdge.g < 80, `hole edge stroked too (${holeEdge.r},${holeEdge.g})`);
  assert(holeDeep.r === 255 && holeDeep.g === 255, `deep inside the hole stays white (${holeDeep.r},${holeDeep.g})`);
  assert(midGap.r === 255 && midGap.g === 255, `the gap between subpaths never connects (${midGap.r},${midGap.g})`);
  assert(farOut.g === 255, 'far outside untouched');
});

test('op: pathFromImage → pathToMask round-trip gates a layer', async () => {
  const proj = join(root, 'p.compo');
  const { createCanvas } = await import('@napi-rs/canvas');
  const photo = createCanvas(W, H);
  const pc = photo.getContext('2d');
  pc.fillStyle = '#00ff00';
  pc.fillRect(0, 0, W, H);
  writeFileSync(join(proj, 'images', 'photo.png'), photo.toBuffer('image/png'));
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'l1', kind: 'image', imageFile: 'images/photo.png' } },
    { op: 'pathToMask', pathId: 'trace-1', layerId: 'l1' },
  ]);
  const p = await probeProject(proj, { points: [{ x: 32, y: 8 }, { x: 32, y: 32 }] });
  assert(p.points[0].a === 255, `ring band visible (alpha ${p.points[0].a})`);
  assert(p.points[0].g === 255, 'layer color shows through');
  assert(p.points[1].a === 0, `hole hides (alpha ${p.points[1].a})`);
});

process.on('exit', () => { rmSync(root, { recursive: true, force: true }); });
