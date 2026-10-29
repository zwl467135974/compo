/**
 * Liquify — the dense displacement field (kernel) and its op. The kernel
 * cases are pure (identity/replay/twirl/pucker), the op cases run applyOps
 * on a real project and probe pixels.
 * Run: npx tsx test/liquify.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { LiquifyField, applyLiquifyToRGBA } from '../src/paint/liquify.js';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-liquify-'));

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

await test('kernel: forward warp drags pixels toward the drag; identity field is a no-op', () => {
  const f = new LiquifyField(0, 0, 64, 64, 2);
  assert(f.isIdentity(), 'fresh field is identity');
  const src = new Uint8ClampedArray(64 * 64 * 4);
  // left half white, right half black
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const i = (y * 64 + x) * 4;
    const v = x < 32 ? 255 : 0;
    src[i] = v; src[i + 1] = v; src[i + 2] = v; src[i + 3] = 255;
  }
  // assert identity returns the same reference
  assert(applyLiquifyToRGBA(src, 64, 64, f) === src, 'identity returns source');
  f.applyStroke({ tool: 'forward', size: 24, pressure: 100, points: [[20, 32], [40, 32]] });
  assert(!f.isIdentity(), 'stroke moved the field');
  const out = applyLiquifyToRGBA(src, 64, 64, f);
  const px = (x: number, y: number): number => out[(y * 64 + x) * 4];
  // dragging right at y=32 pulls white into the formerly black side
  assert(px(38, 32) > 60, `white dragged across the edge (${px(38, 32)})`);
  // far side untouched
  assert(px(60, 8) < 10, `far pixel untouched (${px(60, 8)})`);
});

await test('kernel: strokes replay bit-identically', () => {
  const run = (): Float32Array => {
    const f = new LiquifyField(0, 0, 64, 64, 2);
    f.applyStroke({ tool: 'forward', size: 20, pressure: 80, points: [[10, 10], [30, 14], [50, 10]] });
    f.applyStroke({ tool: 'twirl-cw', size: 24, pressure: 60, rate: 50, points: [[32, 32]] });
    f.applyStroke({ tool: 'reconstruct', size: 16, pressure: 40, points: [[32, 32], [34, 34]] });
    return Float32Array.from(f.dx);
  };
  const a = run();
  const b = run();
  for (let i = 0; i < a.length; i++) assert(a[i] === b[i], `replay diverged at ${i}`);
});

await test('kernel: twirl rotates around the brush centre; pucker contracts', () => {
  const f = new LiquifyField(0, 0, 64, 64, 2);
  f.applyStroke({ tool: 'twirl-cw', size: 24, pressure: 100, rate: 100, points: [[32, 32]] });
  // a point straight right of centre samples rotated: its displacement is perpendicular
  const gx = f.toGridX(44);
  const gy = f.toGridY(32);
  const [dx, dy] = f.sampleBilinear(gx, gy);
  assert(Math.abs(dy) > Math.abs(dx), `twirl displacement perpendicular (${dx.toFixed(2)},${dy.toFixed(2)})`);
  const f2 = new LiquifyField(0, 0, 64, 64, 2);
  f2.applyStroke({ tool: 'pucker', size: 24, pressure: 100, rate: 100, points: [[32, 32]] });
  // probe INSIDE the brush (12 px out sits exactly on the falloff boundary)
  const [dx2, dy2] = f2.sampleBilinear(f2.toGridX(38), f2.toGridY(32));
  // pucker samples outward → content pulls in → the field at the right side points right
  assert(dx2 > 0.1, `pucker pulls inward via outward sampling (${dx2.toFixed(2)})`);
});

await test('op: liquify bakes replayable strokes into the layer PNG', async () => {
  const proj = join(TMP, 'p1');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 64, height: 64 }, layers: [] }) + '\n');
  const cv = createCanvas(64, 64);
  const c = cv.getContext('2d');
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, 32, 64);
  const src = join(TMP, 'split.png');
  writeFileSync(src, cv.toBuffer('image/png'));
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: src,
  }]);
  await applyOps(proj, [{
    op: 'liquify', id: 'l',
    strokes: [{ tool: 'forward', size: 24, pressure: 100, points: [[20, 32], [40, 32]] }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 38, y: 32 }, { x: 60, y: 8 }] });
  assert(p.points[0].r > 60, `white dragged across (${p.points[0].r})`);
  assert(p.points[1].r < 10, `far side untouched (${p.points[1].r})`);
  // bad stroke refuses atomically
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'liquify', id: 'l', strokes: [{ tool: 'forward', size: -3, pressure: 100, points: [[1, 1]] }] }]);
  } catch (e) {
    threw = /size/.test(String(e));
  }
  assert(threw, 'bad size refused');
  const after = await probeProject(proj, { points: [{ x: 60, y: 8 }] });
  assert(after.points[0].r < 10, 'refusal changed nothing');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
