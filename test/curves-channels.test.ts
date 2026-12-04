/**
 * Curves with per-channel curves — what the Curves editor's 红 / 绿 / 蓝
 * tabs write (`channels`): each colour's spline runs on its own channel
 * first, the composite curve on top of all three, a channel left out is the
 * identity, and one left straight changes nothing. The format and both
 * engines carried this from the PSD import on; the editor's dialog reached
 * it late (editor/src/dialogs.ts `buildCurves`).
 * Run: npx tsx test/curves-channels.test.ts
 */
import { applyAdjustment } from '../src/adjustments.js';
import type { Adjustment } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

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

type Curves = Extract<Adjustment, { type: 'curves' }>;
const straight = () => [{ x: 0, y: 0 }, { x: 255, y: 255 }];
const curves = (patch: Partial<Curves> = {}): Curves => ({ type: 'curves', points: straight(), ...patch });
/** `pixels` — [r, g, b] triples at alpha 200 — through the adjustment at full strength */
const run = (adj: Curves, ...pixels: Array<[number, number, number]>): Array<[number, number, number, number]> => {
  const data = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach(([r, g, b], i) => data.set([r, g, b, 200], i * 4));
  applyAdjustment(data, adj, 1);
  return pixels.map((_, i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]);
};
/** the diagonal halved: what comes out is half of what goes in */
const halve = [{ x: 0, y: 0 }, { x: 255, y: 128 }];

await test('a colour curve moves its own channel and no other', () => {
  // red's midtones lifted, as dragging the 红 tab's middle point up does
  const lift = [{ x: 0, y: 0 }, { x: 128, y: 200 }, { x: 255, y: 255 }];
  const [[r1, g1, b1, a], [raised], [top]] = run(curves({ channels: { red: lift } }), [100, 100, 100], [128, 128, 128], [255, 255, 255]);
  assert(r1 > 100 && raised > r1 && top === 255, `red lifts through its own curve: ${r1}, ${raised}, ${top}`);
  assert(raised === 200, 'the spline passes through its points: 128 goes to 200');
  assert(g1 === 100 && b1 === 100, 'green and blue are left alone');
  assert(a === 200, 'alpha is never touched');
  const [, g] = run(curves({ channels: { green: lift } }), [128, 128, 128])[0];
  const [, , b] = run(curves({ channels: { blue: lift } }), [128, 128, 128])[0];
  assert(g === 200 && b === 200, 'the same for the other two channels');
  const [r2, g2, b2] = run(curves({ channels: { red: lift, green: lift, blue: lift } }), [128, 128, 128])[0];
  assert(r2 === 200 && g2 === 200 && b2 === 200, 'all three together');
});

await test('the colour curves run first, the composite curve on top of them', () => {
  const lift = [{ x: 0, y: 0 }, { x: 128, y: 200 }, { x: 255, y: 255 }];
  // red lifted to 200, then everything halved: 200 → 100 and 128 → 64. The other order would halve first and then lift.
  const [[r, g, b]] = run(curves({ points: halve, channels: { red: lift } }), [128, 128, 128]);
  assert(r === 100 && g === 64 && b === 64, `red's lift is halved with the rest: ${r}, ${g}, ${b}`);
  const [[plain]] = run(curves({ points: halve }), [128, 128, 128]);
  assert(plain === 64, 'without the channel curve red halves like the others');
});

await test('a channel left out, or left straight, is the identity', () => {
  const base = run(curves(), [10, 128, 250], [0, 0, 0], [255, 255, 255]);
  const straight = run(curves({ channels: { red: [{ x: 0, y: 0 }, { x: 255, y: 255 }] } }), [10, 128, 250], [0, 0, 0], [255, 255, 255]);
  assert(JSON.stringify(base) === JSON.stringify(straight), 'a straight channel curve changes nothing — so the editor drops it');
  const composite = run(curves({ points: halve, channels: {} }), [128, 128, 128])[0];
  assert(composite[0] === 64 && composite[1] === 64, 'an empty channels object is no channel curves');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
