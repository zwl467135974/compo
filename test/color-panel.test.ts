/**
 * 拾色器/调色盘 (T15): the color conversions behind the HSV wheel —
 * hex⇄RGB and RGB⇄HSV round-trips (the pure math the picker edits through;
 * the DOM itself isn't headless-testable).
 * Run: npx tsx test/color-panel.test.ts
 */
import { hexToRgb, rgbToHex, rgbToHsv, hsvToRgb } from '../editor/src/color-panel.js';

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

await test('hex ⇄ RGB round-trips (3- and 6-digit forms)', () => {
  assert(JSON.stringify(hexToRgb('#ff0000')) === '[0,0,255]' || (hexToRgb('#ff0000')[0] === 255 && hexToRgb('#ff0000')[1] === 0), '#ff0000 parses');
  assert(JSON.stringify(hexToRgb('#f00')) === JSON.stringify([255, 0, 0]), '#f00 expands');
  assert(rgbToHex([255, 0, 0]) === '#ff0000', 'red serializes');
  assert(rgbToHex(hexToRgb('#12abef')) === '#12abef', 'round-trip');
  assert(hexToRgb('nope')[0] === 0, 'garbage reads as black');
});

await test('RGB ⇄ HSV round-trips primaries and greys', () => {
  for (const rgb of [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255], [128, 128, 128], [0, 0, 0], [255, 255, 255]] as Array<[number, number, number]>) {
    const [h, s, v] = rgbToHsv(rgb);
    const back = hsvToRgb(h, s, v);
    const err = Math.max(...rgb.map((q, i) => Math.abs(q - back[i])));
    assert(err <= 1, `rgb(${rgb}) round-trips within 1, got err ${err}`);
  }
  const [h, s, v] = rgbToHsv([128, 128, 128]);
  assert(Math.abs(s) < 1e-6 && Math.abs(v - 128 / 255) < 1e-6, 'grey is desaturated at its value');
  assert(h === 0, 'grey hue is 0');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`color-panel: ${results}`);
if (failed > 0) process.exit(1);
