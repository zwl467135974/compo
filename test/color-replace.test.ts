/**
 * Color Replacement op (strokePath tool 'color-replace') — every case runs
 * through applyOps on a real project and probes pixels. The behavioral spec
 * mirrors a clean-room reference: Chebyshev RGB matching with a soft
 * tolerance tail, sampling modes, contiguity, and the W3C non-separable
 * blends (hue/saturation/color/luminosity).
 * Run: npx tsx test/color-replace.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-creplace-'));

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

const GREEN: [number, number, number] = [51, 153, 51]; // 0.2,0.6,0.2
const BLUE: [number, number, number] = [25, 25, 127]; // 0.1,0.1,0.5

/** green|blue split at `splitX`, plus an optional blue wall + green island. */
function fixture(name: string, w: number, h: number, splitX: number, wall?: [number, number]): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: w, height: h }, layers: [] }) + '\n');
  const cv = createCanvas(w, h);
  const c = cv.getContext('2d');
  c.fillStyle = `rgb(${GREEN.join(',')})`;
  c.fillRect(0, 0, splitX, h);
  c.fillStyle = `rgb(${BLUE.join(',')})`;
  c.fillRect(splitX, 0, w - splitX, h);
  if (wall) {
    c.fillRect(wall[0], 0, wall[1] - wall[0], h);
  }
  const src = join(TMP, `${name}.png`);
  writeFileSync(src, cv.toBuffer('image/png'));
  return proj;
}
async function addLayer(proj: string, name: string, w: number, h: number): Promise<void> {
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: w, height: h } },
    imageSource: join(TMP, `${name}.png`),
  }]);
}
const lum = (p: { r: number; g: number; b: number }): number => 0.3 * p.r + 0.59 * p.g + 0.11 * p.b;

await test('hue/sat/color/luminosity follow the non-separable definitions; sampling once leaves the far side untouched', async () => {
  for (const mode of ['hue', 'saturation', 'color', 'luminosity'] as const) {
    const proj = fixture(`modes-${mode}`, 80, 40, 40);
    await addLayer(proj, `modes-${mode}`, 80, 40);
    await applyOps(proj, [{
      op: 'strokePath', id: 'l', tool: 'color-replace', mode, size: 30, hardness: 1,
      color: [255, 0, 0], sampling: 'once', tolerance: 0.1,
      points: [{ x: 20, y: 20 }, { x: 60, y: 20 }],
    }]);
    const p = await probeProject(proj, { points: [{ x: 20, y: 20 }, { x: 60, y: 20 }] });
    const c = p.points[0];
    if (mode === 'luminosity') {
      // lum from the replacement (red); hue/sat of the original kept
      assert(Math.abs(lum(c) - lum({ r: 255, g: 0, b: 0 })) < 4, `${mode}: lum→red's (${lum(c)})`);
      assert(c.g > c.r, `${mode}: still greenish (${c.r},${c.g},${c.b})`);
    } else {
      // hue/color/saturation keep the ORIGINAL's luminosity
      assert(Math.abs(lum(c) - lum({ r: GREEN[0], g: GREEN[1], b: GREEN[2] })) < 4, `${mode}: lum kept (${lum(c)})`);
      if (mode === 'saturation') {
        assert(c.g > c.r, `${mode}: green hue kept, sat of red (${c.r},${c.g},${c.b})`);
      } else {
        assert(c.r > c.g, `${mode}: turned red-ish (${c.r},${c.g},${c.b})`);
      }
    }
    // sampling once on green: the blue half is outside the tolerance
    const b = p.points[1];
    assert(Math.abs(b.b - BLUE[2]) < 4 && Math.abs(b.r - BLUE[0]) < 4, `${mode}: far side untouched (${b.r},${b.g},${b.b})`);
  }
});

await test('continuous sampling follows the cursor — both halves recolour', async () => {
  const proj = fixture('cont', 80, 40, 40);
  await addLayer(proj, 'cont', 80, 40);
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'color-replace', size: 30, hardness: 1,
    color: [255, 0, 0], sampling: 'continuous', tolerance: 0.1,
    points: [{ x: 20, y: 20 }, { x: 60, y: 20 }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 20, y: 20 }, { x: 70, y: 20 }] });
  for (const q of p.points) {
    assert(q.r > q.b && q.r > 60, `recoloured (${q.r},${q.g},${q.b})`);
  }
});

await test('contiguous stops at a disconnected match; discontiguous takes it', async () => {
  for (const [limits, islandChanged] of [['contiguous', false], ['discontiguous', true]] as const) {
    // green field, blue wall x 30..34, green island x 34..60
    const proj = fixture(`island-${limits}`, 60, 40, 40, [30, 34]);
    await addLayer(proj, `island-${limits}`, 60, 40);
    await applyOps(proj, [{
      op: 'strokePath', id: 'l', tool: 'color-replace', size: 30, hardness: 1,
      color: [255, 0, 0], sampling: 'once', tolerance: 0.05, limits,
      points: [{ x: 20, y: 20 }],
    }]);
    const p = await probeProject(proj, { points: [{ x: 34, y: 20 }, { x: 20, y: 20 }] });
    const island = p.points[0];
    const changed = Math.abs(island.r - GREEN[0]) > 20;
    assert(changed === islandChanged, `${limits}: island changed=${changed} (want ${islandChanged}; ${island.r},${island.g},${island.b})`);
    assert(p.points[1].r > 60, `${limits}: centre recoloured`);
  }
});

await test('background-swatch sampling matches nothing against white', async () => {
  const proj = fixture('swatch', 80, 40, 40);
  await addLayer(proj, 'swatch', 80, 40);
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'color-replace', size: 30, hardness: 1,
    color: [255, 0, 0], sampling: 'background', background: [255, 255, 255], tolerance: 0.1,
    points: [{ x: 20, y: 20 }, { x: 60, y: 20 }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 20, y: 20 }, { x: 60, y: 20 }] });
  for (const q of p.points) {
    assert(Math.abs(q.r - GREEN[0]) < 4 || Math.abs(q.r - BLUE[0]) < 4, `untouched (${q.r},${q.g},${q.b})`);
  }
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
