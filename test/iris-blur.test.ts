/**
 * iris-blur (PS 光圈模糊, the third Blur-gallery shape): an elliptical
 * sharp core (semi-axes rx/ry, rotated) ringed by a feather ramp out to
 * the full blur. Asserts the three zones — sharp inside the ellipse,
 * feathered across the ring, fully blurred beyond — plus the loader's
 * validation and the editor kind table.
 * Run: npx tsx test/iris-blur.test.ts
 */
import { createCanvas } from '@napi-rs/canvas';
import assert from 'node:assert/strict';
import { applyAdjustment } from '../src/adjustments.js';
import { validateProject } from '../src/loader.js';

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

const W = 200, H = 160;
/** a 2px stripe comb — blur smears the stripes; contrast measures the smear */
function combRaster(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const v = x % 4 < 2 ? 40 : 220;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
  }
  return d;
}
/** local stripe contrast: a blurred region's neighbours converge */
const contrastAt = (d: Uint8ClampedArray, x: number, y: number): number =>
  Math.abs(d[(y * W + x - 1) * 4] - d[(y * W + x + 1) * 4]);

await test('iris-blur: the elliptical core stays sharp, the outside smears', () => {
  const d = combRaster();
  // the ellipse covers the centre; the far corners are fully blurred
  applyAdjustment(d, { type: 'iris-blur', cx: W / 2, cy: H / 2, rx: 50, ry: 40, blur: 20, feather: 0.4 }, 1, W, H);
  const core = contrastAt(d, W / 2, H / 2);
  const corner = contrastAt(d, 6, 6);
  assert.ok(core > 120, `the core keeps the comb (contrast ${core})`);
  assert.ok(corner < 40, `the outside smears it (contrast ${corner})`);
});

await test('iris-blur: the feather ring is a graded ramp', () => {
  const d = combRaster();
  applyAdjustment(d, { type: 'iris-blur', cx: W / 2, cy: H / 2, rx: 50, ry: 40, blur: 30, feather: 0.5 }, 1, W, H);
  // probe along +x from the core edge: inside sharp, the EARLY ring mildly
  // smeared, the LATE ring nearly full — the grading is the assertion
  const inside = contrastAt(d, W / 2 - 20, H / 2);
  const early = contrastAt(d, W / 2 + 52, H / 2); // 2px past rx → radius ≈ 2.4
  const late = contrastAt(d, W / 2 + 72, H / 2); // 22px past rx → radius ≈ 26
  const outside = contrastAt(d, W - 8, H / 2);
  assert.ok(inside > 120, `inside sharp (${inside})`);
  assert.ok(outside < 40, `outside blurred (${outside})`);
  assert.ok(early > 4, `the early ring still reads some structure (${early})`);
  assert.ok(inside > early, `the early ring is softer than the core (${inside} vs ${early})`);
  assert.ok(early > late, `the ring grades monotonically (${early} vs ${late})`);
  assert.ok(late < 20, `the late ring is nearly full blur (${late})`);
});

await test('iris-blur: the angle rotates the ellipse', () => {
  // a vertical ellipse rotated 90° becomes horizontal: sharpness flips axes
  const a = combRaster();
  applyAdjustment(a, { type: 'iris-blur', cx: W / 2, cy: H / 2, rx: 80, ry: 20, blur: 24, feather: 0.3 }, 1, W, H);
  const b = combRaster();
  applyAdjustment(b, { type: 'iris-blur', cx: W / 2, cy: H / 2, rx: 80, ry: 20, blur: 24, angle: 90, feather: 0.3 }, 1, W, H);
  // with the wide axis on x (a): sharp far along x, smeared far along y;
  // rotated 90° (b): the reverse
  const aX = contrastAt(a, W / 2 + 60, H / 2);
  const aY = contrastAt(a, W / 2, H / 2 + 24);
  const bX = contrastAt(b, W / 2 + 24, H / 2);
  const bY = contrastAt(b, W / 2, H / 2 + 60);
  assert.ok(aX > aY, `unrotated keeps x sharper (${aX} vs ${aY})`);
  assert.ok(bY > bX, `rotated keeps y sharper (${bY} vs ${bX})`);
});

await test('iris-blur: the loader validates the fields', () => {
  const bad = {
    format: 'compo-project', version: 7,
    canvas: { width: W, height: H },
    layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'iris-blur', cx: -5, cy: 0, rx: 0, ry: 0, blur: 12, feather: 2 } }],
  };
  // validateProject asserts — the issue list rides the thrown message
  assert.throws(
    () => validateProject('/tmp/iris-test', bad),
    (e: Error) => e.message.includes('iris-blur.cx') && e.message.includes('iris-blur.feather'),
  );
});

await test('iris-blur: the editor kind table carries it', async () => {
  const { defaultAdjustment, adjustmentKindMenu } = await import('../editor/src/dialogs.js');
  const menu = adjustmentKindMenu();
  assert.ok(menu.some((m) => m.kind === 'iris-blur'), 'iris-blur in the kind menu');
  const dflt = defaultAdjustment('iris-blur');
  assert.equal(dflt.type, 'iris-blur');
  assert.ok((dflt as { rx: number }).rx > 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
