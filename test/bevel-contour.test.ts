/**
 * Bevel Contour element — the Range semantics (input window on the height:
 * input = (h − (1−range))/range; 0.5 is the classic 2h−1, 1.0 reads h).
 * Locked here because both public references had it open and two plausible
 * wrong answers (v/range output stretch, raw-height input) were measured
 * against the corpus. Run: npx tsx test/bevel-contour.test.ts
 */
import { applyEffectsSplit } from '../src/effects.js';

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

const W = 96, H = 96;
// a solid square on a transparent doc; neutral fill so hi/sh drive every channel
const base = new Uint8ClampedArray(W * H * 4);
for (let y = 30; y < 66; y++) for (let x = 30; x < 66; x++) {
  const i = (y * W + x) * 4;
  base[i] = 128; base[i + 1] = 128; base[i + 2] = 128; base[i + 3] = 255;
}
const bevel = (contourRange?: number) => ({
  bevelEmboss: {
    style: 'inner' as const,
    size: 10,
    depth: 100,
    angle: 120,
    altitude: 30,
    technique: 'smooth' as const,
    contour: [{ x: 0, y: 0 }, { x: 128, y: 255 }, { x: 255, y: 0 }] as Array<{ x: number; y: number }>,
    highlightColor: [255, 255, 255] as [number, number, number],
    shadowColor: [0, 0, 0] as [number, number, number],
    opacity: 0.75,
    ...(contourRange !== undefined ? { contourRange } : {}),
  },
});
const flat = (spec: ReturnType<typeof bevel>): Uint8ClampedArray => applyEffectsSplit(base, W, H, spec).base;

await test('contour: absent range === explicit 0.5 (the default is the classic 2h−1)', () => {
  const a = flat(bevel());
  const b = flat(bevel(0.5));
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) throw new Error(`byte ${i}: ${a[i]} vs ${b[i]} — default must equal 0.5`);
  }
});

await test('contour: the window moves the double band (0.3 vs 0.7 differ materially)', () => {
  const a = flat(bevel(0.3));
  const b = flat(bevel(0.7));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
  if (diff < 2000) throw new Error(`ranges too close (Σ|Δ|=${diff})`);
  const c = flat(bevel(1));
  let d2 = 0;
  for (let i = 0; i < a.length; i++) d2 += Math.abs(b[i] - c[i]);
  if (d2 < 500) throw new Error(`0.7 vs 1.0 too close (Σ|Δ|=${d2})`);
});

await test('contour: a wider window is alive at the very edge (narrow dead-zones it)', () => {
  // the tent height at the first inside pixel is 0.25: a narrow window
  // clamps (0.25−0.65)/0.35 < 0 → no shading; the full window feeds 0.25
  // into ramp_peak → contoured 0.5 with a live gradient
  const shade = (img: Uint8ClampedArray, x: number): number => Math.abs(img[(48 * W + x) * 4] - 128);
  const narrow = shade(flat(bevel(0.35)), 31);
  const wide = shade(flat(bevel(1)), 31);
  if (wide <= narrow + 2) throw new Error(`edge shading wide ${wide} must exceed narrow ${narrow}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
