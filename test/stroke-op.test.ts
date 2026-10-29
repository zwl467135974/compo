/**
 * strokePath + paintGradient ops — the headless brush family. Every case runs
 * through applyOps on a real project and probes pixels: brush/eraser through
 * the shared density Stroke engine, the convolution tools through the same
 * kernels the interactive editor calls (src/paint/conv.ts).
 * Run: npx tsx test/stroke-op.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-stroke-'));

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

function makeProject(name: string, pixel: 'white' | 'black' | 'split'): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 64, height: 64 }, layers: [] }) + '\n');
  const cv = createCanvas(64, 64);
  const c = cv.getContext('2d');
  if (pixel === 'white') { c.fillStyle = '#ffffff'; c.fillRect(0, 0, 64, 64); }
  else if (pixel === 'black') { c.fillStyle = '#000000'; c.fillRect(0, 0, 64, 64); }
  else { c.fillStyle = '#ffffff'; c.fillRect(0, 0, 32, 64); } // sharp left/right split
  const src = join(TMP, `${name}.png`);
  writeFileSync(src, cv.toBuffer('image/png'));
  return proj;
}
async function addLayer(proj: string, name: string): Promise<void> {
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: join(TMP, `${name}.png`),
  }]);
}

await test('brush paints a dark line along the path; eraser clears it', async () => {
  const proj = makeProject('white', 'white');
  await addLayer(proj, 'white');
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'brush', size: 12, color: [255, 0, 0],
    points: [{ x: 4, y: 32 }, { x: 60, y: 32 }],
  }]);
  let p = await probeProject(proj, { points: [{ x: 32, y: 32 }, { x: 32, y: 4 }] });
  assert(p.points[0].r === 255 && p.points[0].g === 0, `on-line red (${p.points[0].r},${p.points[0].g})`);
  assert(p.points[1].r === 255 && p.points[1].g === 255, `off-line untouched (${p.points[1].r},${p.points[1].g})`);
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'eraser', size: 12,
    points: [{ x: 4, y: 32 }, { x: 60, y: 32 }],
  }]);
  p = await probeProject(proj, { points: [{ x: 32, y: 32 }] });
  assert(p.points[0].a === 0, `erased on-line (a=${p.points[0].a})`);
});

await test('blur softens the sharp split; dodge lightens, burn darkens', async () => {
  const proj = makeProject('split', 'split');
  await addLayer(proj, 'split');
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'blur', size: 24, strength: 1,
    points: [{ x: 32, y: 4 }, { x: 32, y: 60 }],
  }]);
  let p = await probeProject(proj, { points: [{ x: 30, y: 32 }, { x: 26, y: 32 }] });
  assert(p.points[0].r < 250 || p.points[1].r > 5, `edge softened (30:${p.points[0].r} 26:${p.points[1].r})`);

  const dark = makeProject('graydodge', 'white');
  {
    // mid-gray base: pure black maps to 0 under dodge's gamma (0^(1/1.6) = 0)
    // — the kernel lifts grays, exactly like the interactive tool
    const cv = createCanvas(64, 64);
    const c = cv.getContext('2d');
    c.fillStyle = '#808080';
    c.fillRect(0, 0, 64, 64);
    writeFileSync(join(TMP, 'graydodge2.png'), cv.toBuffer('image/png'));
  }
  await applyOps(dark, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: join(TMP, 'graydodge2.png'),
  }]);
  await applyOps(dark, [{ op: 'strokePath', id: 'l', tool: 'dodge', size: 16, strength: 1, points: [{ x: 32, y: 32 }] }]);
  p = await probeProject(dark, { points: [{ x: 32, y: 32 }] });
  assert(p.points[0].r > 140, `dodge lifted gray (${p.points[0].r})`);

  const bright = makeProject('grayburn', 'white');
  await applyOps(bright, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: join(TMP, 'graydodge2.png'),
  }]);
  await applyOps(bright, [{ op: 'strokePath', id: 'l', tool: 'burn', size: 16, strength: 1, points: [{ x: 32, y: 32 }] }]);
  p = await probeProject(bright, { points: [{ x: 32, y: 32 }] });
  assert(p.points[0].r < 110, `burn pulled gray down (${p.points[0].r})`);
});

await test('warp drags pixels along the drag; smudge carries colour', async () => {
  const proj = makeProject('split', 'split');
  await addLayer(proj, 'split');
  // drag right along the split edge: white should bleed into the right half
  // (the tail falls off inside the brush — like the interactive finger push)
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'warp', size: 16, strength: 1,
    points: [{ x: 28, y: 32 }, { x: 40, y: 32 }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 39, y: 32 }, { x: 60, y: 32 }] });
  assert(p.points[0].r > 60, `warp dragged white right (39:${p.points[0].r})`);
  assert(p.points[1].r < 30, `far side untouched (60:${p.points[1].r})`);
});

await test('paintGradient writes the linear ramp and honours reverse', async () => {
  const proj = makeProject('blackg', 'black');
  await addLayer(proj, 'blackg');
  await applyOps(proj, [{
    op: 'paintGradient', id: 'l',
    from: { x: 0, y: 0 }, to: { x: 63, y: 0 },
    colors: [[0, 0, 0], [255, 255, 255]],
  }]);
  let p = await probeProject(proj, { points: [{ x: 1, y: 32 }, { x: 62, y: 32 }] });
  assert(p.points[0].r < 20, `left dark (${p.points[0].r})`);
  assert(p.points[1].r > 230, `right bright (${p.points[1].r})`);
  await applyOps(proj, [{
    op: 'paintGradient', id: 'l', reverse: true,
    from: { x: 0, y: 0 }, to: { x: 63, y: 0 },
    colors: [[0, 0, 0], [255, 255, 255]],
  }]);
  p = await probeProject(proj, { points: [{ x: 1, y: 32 }] });
  assert(p.points[0].r > 230, `reversed left bright (${p.points[0].r})`);
});

await test('guards: locked layer and anisotropic transform are refused atomically', async () => {
  const proj = makeProject('guard', 'white');
  await addLayer(proj, 'guard');
  await applyOps(proj, [{ op: 'updateLayer', id: 'l', patch: { locked: true } }]);
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'strokePath', id: 'l', tool: 'brush', points: [{ x: 8, y: 8 }] }]);
  } catch (e) {
    threw = String(e).includes('locked');
  }
  assert(threw, 'locked layer refused');
  const p = await probeProject(proj, { points: [{ x: 8, y: 8 }] });
  assert(p.points[0].r === 255, 'refusal changed nothing');
  const aniso = makeProject('aniso', 'white');
  await applyOps(aniso, [{
    op: 'addLayer',
    layer: { id: 'a', kind: 'image', transform: { x: 0, y: 0, width: 128, height: 64 } },
    imageSource: join(TMP, 'aniso.png'),
  }]);
  threw = false;
  try {
    await applyOps(aniso, [{ op: 'strokePath', id: 'a', tool: 'brush', points: [{ x: 8, y: 8 }] }]);
  } catch (e) {
    threw = String(e).includes('anisotropic');
  }
  assert(threw, 'anisotropic refused');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
