/**
 * The brush family's new tools — pattern stamp (doc-anchored tiling, PS's
 * Aligned), art-history gating (stamp + tolerance), and the background
 * eraser (edge-aware erase with contiguity + foreground protection). Every
 * case runs applyOps on a real project and probes pixels.
 * Run: npx tsx test/brush-family.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-brush-'));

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

function pngFile(name: string, w: number, h: number, draw: (c: ReturnType<createCanvas>['getContext']) => void): string {
  const cv = createCanvas(w, h);
  draw(cv.getContext('2d'));
  const p = join(TMP, `${name}.png`);
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

interface NewProj { dir: string; }
async function newProj(name: string): Promise<NewProj> {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 64, height: 64 }, layers: [] }) + '\n');
  return { dir };
}

async function addLayer(proj: string, id: string, src: string): Promise<void> {
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id, kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: src,
  }]);
}

const HLINE = (y: number, x0 = 2, x1 = 62): Array<{ x: number; y: number }> =>
  [{ x: x0, y }, { x: x1, y }];

// ---- pattern stamp ---------------------------------------------------------

// the 4-column tile: col 0 red, 1 green, 2 blue, 3 white — every column a
// different colour, so any tiling-phase assertion pins the grid exactly
const tile = pngFile('tile4', 4, 4, (c) => {
  c.fillStyle = '#ff0000'; c.fillRect(0, 0, 4, 4);
  c.fillStyle = '#00ff00'; c.fillRect(1, 0, 1, 4);
  c.fillStyle = '#0000ff'; c.fillRect(2, 0, 1, 4);
  c.fillStyle = '#ffffff'; c.fillRect(3, 0, 1, 4);
});

await test('pattern stamp aligned: the tile repeats on the doc grid', async () => {
  const { dir } = await newProj('pat-aligned');
  await addLayer(dir, 'l', pngFile('grey-a', 64, 64, (c) => {
    c.fillStyle = '#202020'; c.fillRect(0, 0, 64, 64);
  }));
  await applyOps(dir, [{ op: 'importImage', as: 'tile', source: tile }]);
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', tool: 'stamp', pattern: 'images/tile.png',
    size: 16, hardness: 1, points: HLINE(32),
  }]);
  // the doc-anchored grid: local px centre x+0.5 samples nearest doc px
  // (Math.round half-up) → tile col (x+1) % 4 — x=7 red, 8 green, 9 blue, 10 white
  const p = await probeProject(dir, { points: [
    { x: 7, y: 32 }, { x: 8, y: 32 }, { x: 9, y: 32 }, { x: 10, y: 32 },
  ] });
  assert(p.points[0].r > 240 && p.points[0].g < 15, `col 0 paints red (${p.points[0].r},${p.points[0].g},${p.points[0].b})`);
  assert(p.points[1].g > 240 && p.points[1].r < 15, `col 1 paints green (${p.points[1].r},${p.points[1].g},${p.points[1].b})`);
  assert(p.points[2].b > 240 && p.points[2].r < 15, `col 2 paints blue (${p.points[2].r},${p.points[2].g},${p.points[2].b})`);
  assert(p.points[3].r > 240 && p.points[3].g > 240, `col 3 paints white (${p.points[3].r},${p.points[3].g},${p.points[3].b})`);
});

await test('pattern stamp unaligned: each stroke re-anchors at its first point', async () => {
  const { dir } = await newProj('pat-unaligned');
  await addLayer(dir, 'l', pngFile('grey-u', 64, 64, (c) => {
    c.fillStyle = '#202020'; c.fillRect(0, 0, 64, 64);
  }));
  await applyOps(dir, [{ op: 'importImage', as: 'tile', source: tile }]);
  // stroke 1 starts at x=22 → anchor col 0 lands on doc px 22 (the aligned
  // grid would paint col 23 % 4 = 3 = white there)
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', tool: 'stamp', pattern: 'images/tile.png',
    aligned: false, size: 16, hardness: 1, points: HLINE(24, 22, 60),
  }]);
  // stroke 2 starts at x=40 → re-anchors: col 0 again at doc px 40
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', tool: 'stamp', pattern: 'images/tile.png',
    aligned: false, size: 16, hardness: 1, points: HLINE(40, 40, 60),
  }]);
  const p = await probeProject(dir, { points: [
    { x: 22, y: 24 }, { x: 23, y: 24 }, { x: 40, y: 40 },
  ] });
  assert(p.points[0].r > 240 && p.points[0].g < 15, `stroke 1 anchor paints red (aligned would be white) (${p.points[0].r},${p.points[0].g},${p.points[0].b})`);
  assert(p.points[1].g > 240 && p.points[1].r < 15, `stroke 1 col 1 paints green (${p.points[1].r},${p.points[1].g},${p.points[1].b})`);
  assert(p.points[2].r > 240 && p.points[2].g < 15, `stroke 2 re-anchors at col 0 (aligned would be green) (${p.points[2].r},${p.points[2].g},${p.points[2].b})`);
});

// ---- art history (stamp + tolerance) ---------------------------------------

await test('stamp tolerance: paints only where the current pixel differs enough', async () => {
  const { dir } = await newProj('art-history');
  // layer: three patches against the RED source —
  //   near-red  rgb(255,60,60): Chebyshev 0.235 < 0.75·0.4 → gate closed
  //   far-red   rgb(255,150,150): 0.588 > 0.4 → gate open, painted red
  //   the source itself rgb(255,0,0) → gate closed (identical)
  await addLayer(dir, 'l', pngFile('patches', 64, 64, (c) => {
    c.fillStyle = '#ff0000'; c.fillRect(0, 0, 64, 64);
    c.fillStyle = 'rgb(255,60,60)'; c.fillRect(0, 20, 64, 8);
    c.fillStyle = 'rgb(255,150,150)'; c.fillRect(0, 40, 64, 8);
  }));
  await applyOps(dir, [{ op: 'importImage', as: 'src', source: pngFile('redsrc', 64, 64, (c) => {
    c.fillStyle = '#ff0000'; c.fillRect(0, 0, 64, 64);
  }) }]);
  await applyOps(dir, [
    { op: 'strokePath', id: 'l', tool: 'stamp', image: 'images/src.png', tolerance: 0.4, size: 6, hardness: 1, points: HLINE(24) },
    { op: 'strokePath', id: 'l', tool: 'stamp', image: 'images/src.png', tolerance: 0.4, size: 6, hardness: 1, points: HLINE(44) },
  ]);
  const p = await probeProject(dir, { points: [
    { x: 32, y: 24 }, { x: 32, y: 44 }, { x: 8, y: 8 },
  ] });
  assert(p.points[0].g > 40, `near-red keeps its tint — gate closed (${p.points[0].r},${p.points[0].g},${p.points[0].b})`);
  assert(p.points[1].g < 20 && p.points[1].r > 240, `far-red painted back to the source red (${p.points[1].r},${p.points[1].g},${p.points[1].b})`);
  assert(p.points[2].g < 10, `plain red away from both strokes untouched (${p.points[2].g})`);
});

// ---- background eraser -----------------------------------------------------

await test('background eraser: erases the sampled colour, keeps the rest', async () => {
  const { dir } = await newProj('bg-erase');
  // left red / right blue, wall at x=32
  await addLayer(dir, 'l', pngFile('rw', 64, 64, (c) => {
    c.fillStyle = '#ff0000'; c.fillRect(0, 0, 64, 64);
    c.fillStyle = '#0000ff'; c.fillRect(32, 0, 32, 64);
  }));
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', tool: 'background-eraser',
    sampling: 'background', background: [255, 0, 0],
    tolerance: 0.05, size: 24, hardness: 1, points: [{ x: 20, y: 32 }, { x: 26, y: 32 }],
  }]);
  const p = await probeProject(dir, { points: [
    { x: 22, y: 32 }, { x: 34, y: 32 }, { x: 44, y: 32 },
  ] });
  assert(p.points[0].a < 8, `red under the brush erased (${p.points[0].a})`);
  assert(p.points[1].a > 200, `the blue wall keeps its alpha — contiguity stops (${p.points[1].a})`);
  assert(p.points[2].a > 200, `blue beyond the brush untouched (${p.points[2].a})`);
});

await test('background eraser protectForeground: the swatch-matching pixels survive', async () => {
  const { dir } = await newProj('bg-protect');
  // red field with an rgb(255,64,0) block: the block matches the red sample
  // (Chebyshev 0.251 < tol 0.3 — it would erase), but it sits within
  // tolerance of the PROTECT swatch rgb(255,128,0) (0.251 ≤ 0.3) — protected;
  // the pure-red field is 0.502 from the protect swatch — outside, erased
  await addLayer(dir, 'l', pngFile('field', 64, 64, (c) => {
    c.fillStyle = '#ff0000'; c.fillRect(0, 0, 64, 64);
    c.fillStyle = 'rgb(255,64,0)'; c.fillRect(28, 28, 8, 8);
  }));
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', tool: 'background-eraser',
    sampling: 'background', background: [255, 0, 0],
    protectForeground: true, color: [255, 128, 0],
    // discontiguous: the dab centre sits INSIDE the protected block (its
    // flood would erase nothing there) — protection must stand on its own
    limits: 'discontiguous',
    tolerance: 0.3, size: 28, hardness: 1, points: [{ x: 32, y: 32 }],
  }]);
  const p = await probeProject(dir, { points: [
    { x: 32, y: 32 }, { x: 20, y: 32 },
  ] });
  assert(p.points[0].a > 200, `the protected block keeps its alpha (${p.points[0].a})`);
  assert(p.points[1].a < 8, `the field erased around it (${p.points[1].a})`);
});

// ---- guards ----------------------------------------------------------------

await test('guards: image+pattern together, missing pattern, find-edges refuse', async () => {
  const { dir } = await newProj('guards');
  await addLayer(dir, 'l', pngFile('black-g', 64, 64, (c) => {
    c.fillStyle = '#000000'; c.fillRect(0, 0, 64, 64);
  }));
  await applyOps(dir, [{ op: 'importImage', as: 'tile', source: tile }]);
  const cases: Array<[unknown, RegExp]> = [
    [{ op: 'strokePath', id: 'l', tool: 'stamp', image: 'images/tile.png', pattern: 'images/tile.png', points: [{ x: 8, y: 8 }] }, /not both/],
    [{ op: 'strokePath', id: 'l', tool: 'stamp', pattern: 'images/missing.png', points: [{ x: 8, y: 8 }] }, /no such image/],
    [{ op: 'strokePath', id: 'l', tool: 'background-eraser', limits: 'find-edges', points: [{ x: 8, y: 8 }] }, /find-edges/],
    [{ op: 'strokePath', id: 'l', tool: 'stamp', points: [{ x: 8, y: 8 }] }, /needs image/],
  ];
  for (const [op, re] of cases) {
    let ok = false;
    try {
      await applyOps(dir, [op as never]);
    } catch (e) {
      ok = re.test(String(e));
    }
    assert(ok, `guard ${re} refused`);
  }
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
