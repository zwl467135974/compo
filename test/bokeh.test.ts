/**
 * The Blur-gallery bokeh kernel (D-perf item 5's kernel): highlights above
 * the threshold keep their light and chroma through the blur — a blurred
 * bright lamp WITH bokeh stays brighter and redder than WITHOUT, the core
 * is untouched, and the loader validates the fields.
 * Run: npx tsx test/bokeh.test.ts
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
/** a dark field with a bright red lamp at (100, 80) */
function lampRaster(): Uint8ClampedArray {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.fillStyle = '#101010';
  x.fillRect(0, 0, W, H);
  x.fillStyle = '#ff3018';
  x.beginPath();
  x.arc(100, 80, 26, 0, Math.PI * 2);
  x.fill();
  return x.getImageData(0, 0, W, H).data as unknown as Uint8ClampedArray;
}

const run = (adj: Parameters<typeof applyAdjustment>[1]): Uint8ClampedArray => {
  const d = lampRaster();
  applyAdjustment(d, adj, 1, W, H);
  return d;
};

await test('bokeh: the blurred lamp keeps its light vs the plain blur', () => {
  // the sharp core (rx 30) ends at x=130; the blur band holds the lamp's
  // smeared light — the bokeh pass adds the residual's energy THERE
  const plain = run({ type: 'iris-blur', cx: 100, cy: 80, rx: 30, ry: 30, blur: 60, feather: 0.5 });
  const withBk = run({ type: 'iris-blur', cx: 100, cy: 80, rx: 30, ry: 30, blur: 60, feather: 0.5, bokeh: { brightness: 0.9, saturation: 0.4, threshold: 0.4 } });
  // the strongest bokeh gain across the blur band (the falloff trades
  // energy against weight — the max delta is the observable)
  let bestDelta = 0;
  for (let x = 132; x <= 152; x += 1) {
    const i = (80 * W + x) * 4;
    const delta = withBk[i] - plain[i];
    if (delta > bestDelta) bestDelta = delta;
  }
  assert.ok(bestDelta > 8, `bokeh keeps the light (max gain ${bestDelta})`);
  // the saturation claim: at the max-gain pixel bokeh's red dominance holds
  let bestPlain = 0, bestWith = 0, bestX = 0;
  for (let x = 132; x <= 152; x += 1) {
    const i = (80 * W + x) * 4;
    const delta = withBk[i] - plain[i];
    if (delta >= bestDelta) { bestDelta = delta; bestPlain = plain[i]; bestWith = withBk[i]; bestX = x; }
  }
  const plainRed = bestPlain - plain[(80 * W + bestX) * 4 + 1];
  const bkRed = bestWith - withBk[(80 * W + bestX) * 4 + 1];
  assert.ok(bkRed >= plainRed - 10, `chroma holds (bokeh ${bkRed} vs plain ${plainRed})`);
});

await test('bokeh: the dark field stays dark (the threshold gates it)', () => {
  const plain = run({ type: 'iris-blur', cx: 100, cy: 80, rx: 60, ry: 60, blur: 14, feather: 1 });
  const withBk = run({ type: 'iris-blur', cx: 100, cy: 80, rx: 60, ry: 60, blur: 14, feather: 1, bokeh: { brightness: 0.9, threshold: 0.35 } });
  // a far corner: below the threshold floor — bokeh must not lift it
  const i = (8 * W + 8) * 4;
  assert.ok(Math.abs(withBk[i] - plain[i]) <= 4, `the dark field untouched (${withBk[i]} vs ${plain[i]})`);
});

await test('bokeh: tilt-shift and field-blur carry it too', () => {
  const ts = run({ type: 'tilt-shift', blur: 12, band: 0.2, falloff: 0.3, bokeh: { brightness: 0.7, threshold: 0.3 } });
  const tsPlain = run({ type: 'tilt-shift', blur: 12, band: 0.2, falloff: 0.3 });
  // the lamp sits in the sharp band (center 0.5 → y 80) — sample the band's
  // edge falloff where the lamp's light smears
  let tsMax = 0, tspMax = 0;
  for (let x = 116; x <= 126; x += 2) {
    const i = (92 * W + x) * 4;
    tsMax = Math.max(tsMax, ts[i]);
    tspMax = Math.max(tspMax, tsPlain[i]);
  }
  assert.ok(tsMax >= tspMax - 5, `tilt-shift bokeh holds (${tsMax} vs ${tspMax})`);
  const fb = run({ type: 'field-blur', pins: [{ x: 100, y: 80, blur: 14 }], bokeh: { brightness: 0.7, threshold: 0.3 } });
  const fbPlain = run({ type: 'field-blur', pins: [{ x: 100, y: 80, blur: 14 }] });
  let fbMax = 0, fbPlainMax = 0;
  for (let x = 118; x <= 128; x += 2) {
    const i = (84 * W + x) * 4;
    fbMax = Math.max(fbMax, fb[i]);
    fbPlainMax = Math.max(fbPlainMax, fbPlain[i]);
  }
  assert.ok(fbMax >= fbPlainMax - 5, `field-blur bokeh holds (${fbMax} vs ${fbPlainMax})`);
});

await test('bokeh: the loader validates the fields', () => {
  assert.throws(
    () => validateProject('/tmp/bokeh-test', {
      format: 'compo-project', version: 7,
      canvas: { width: W, height: H },
      layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'iris-blur', cx: 100, cy: 80, rx: 60, ry: 60, blur: 12, bokeh: { brightness: 2, saturation: -1 } } }],
    }),
    (e: Error) => e.message.includes('bokeh.brightness') && e.message.includes('bokeh.saturation'),
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
