/**
 * The selection-mask refinement transforms (PS Select-and-Mask's core, the
 * 精修工作区's engine side): smooth kills speckles and closes holes,
 * shift-edge grows/shrinks, contrast sharpens the ramp, feather widens it —
 * and the chain composes in PS's order.
 * Run: npx tsx test/refine-mask.test.ts
 */
import assert from 'node:assert/strict';
import { refineSelectionMask } from '../src/paint/refine-mask.js';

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

const W = 120, H = 100;
/** a solid disc with two speckles outside and a pinhole inside */
function fixture(): Uint8Array {
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (Math.hypot(x - 60, y - 50) <= 30) m[y * W + x] = 255;
    }
  }
  m[10 * W + 10] = 255; m[10 * W + 11] = 255; // a 2px speckle outside
  m[50 * W + 60] = 0; m[50 * W + 61] = 0; // a pinhole inside
  return m;
}
const countFull = (m: Uint8Array): number => {
  let n = 0;
  for (let i = 0; i < m.length; i++) if (m[i] > 200) n++;
  return n;
};

await test('smooth: speckles die, the pinhole closes, the body holds', () => {
  const f = fixture();
  const out = refineSelectionMask(f, W, H, { smooth: 3 });
  assert.equal(f[10 * W + 10], 255, 'sanity: the speckle exists in the input');
  assert.equal(out[10 * W + 10], 0, 'the speckle dies');
  assert.equal(out[10 * W + 11], 0, 'the speckle dies (2nd px)');
  assert.equal(out[50 * W + 60], 255, 'the pinhole closes');
  assert.ok(out[50 * W + 38] > 200, `the body holds (${out[50 * W + 38]})`);
});

await test('shift-edge: + grows, − shrinks', () => {
  const f = fixture();
  const grown = refineSelectionMask(f, W, H, { shiftEdge: 6 });
  const shrunk = refineSelectionMask(f, W, H, { shiftEdge: -6 });
  const g = countFull(grown), s = countFull(shrunk);
  const base = countFull(refineSelectionMask(f, W, H, {}));
  assert.ok(g > base + 200, `grow adds area (${g} vs ${base})`);
  assert.ok(s < base - 200, `shrink removes area (${s} vs ${base})`);
});

await test('contrast: the ramp sharpens toward binary', () => {
  // a linear ramp mask
  const m = new Uint8Array(W * H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) m[y * W + x] = Math.max(0, Math.min(255, (x / (W - 1)) * 255));
  }
  const out = refineSelectionMask(m, W, H, { contrast: 4 });
  // count the mid-tones (40..215): sharpening pushes them to the ends
  const y0 = Math.floor(H / 2) * W;
  let midBefore = 0, midAfter = 0;
  for (let x = 0; x < W; x++) {
    const v0 = Math.round((x / (W - 1)) * 255);
    if (v0 > 40 && v0 < 215) midBefore++;
    const v1 = out[y0 + x];
    if (v1 > 40 && v1 < 215) midAfter++;
  }
  assert.ok(midAfter < midBefore, `mid-tones shrink (${midAfter} vs ${midBefore})`);
});

await test('feather: a hard edge grows a soft ramp', () => {
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) m[y * W + x] = x >= 60 ? 255 : 0;
  const out = refineSelectionMask(m, W, H, { feather: 6 });
  // sample the ramp at x 58..62: values spread across the middle
  const vals = [58, 59, 60, 61, 62].map((x) => out[Math.floor(H / 2) * W + x]);
  const spread = Math.max(...vals) - Math.min(...vals);
  assert.ok(spread > 20 && spread < 255, `the edge ramps (${vals.join(',')})`);
});

await test('the chain composes and the input is untouched', () => {
  const f = fixture();
  const snapshot = Uint8Array.from(f);
  const out = refineSelectionMask(f, W, H, { smooth: 2, shiftEdge: 3, contrast: 1.5, feather: 2 });
  assert.deepEqual(Array.from(f), Array.from(snapshot), 'the input untouched');
  assert.ok(out.some((v) => v !== 0), 'the output carries content');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
