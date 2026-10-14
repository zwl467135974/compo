/**
 * Spot healing's Create Texture and Proximity Match modes (editor/src/
 * heal.ts) — behavior ported from the reference's SpotHealingTests: gray
 * stripes with a red blemish heal into the gray surface with nothing
 * moving outside the brush; on a curved hilltop edge, Proximity Match
 * copies one nearby patch while Content-Aware (patchfill.ts) rebuilds the
 * curve pixel by pixel.
 * Run: npx tsx test/heal.test.ts
 */
import { patchFill } from '../editor/src/patchfill.js';
import { spotHeal } from '../editor/src/heal.js';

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

interface Surface {
  w: number;
  h: number;
  rgba: Uint8ClampedArray; // opaque straight RGBA
}

/** Vertical gray stripes 2 px wide with a red blemish, as in the reference test. */
function blemished(): Surface {
  const w = 120, h = 80;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const red = x >= 55 && x < 65 && y >= 35 && y < 45;
      const gray = x % 4 < 2 ? 100 : 112;
      const i = (y * w + x) * 4;
      rgba[i] = red ? 230 : gray;
      rgba[i + 1] = red ? 20 : gray;
      rgba[i + 2] = red ? 20 : gray;
      rgba[i + 3] = 255;
    }
  }
  return { w, h, rgba };
}

/** A sky over a curved hilltop; `disc` adds the red spot to heal. */
function ridge(disc: boolean): Surface {
  const w = 320, h = 200;
  const rgba = new Uint8ClampedArray(w * h * 4);
  let seed = 7;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = ((seed >>> 28) - 8) * 2;
      const sky = y < 110 + 28 * Math.sin(x / 37);
      const dx = x - 160, dy = y - (110 + 28 * Math.sin(160 / 37));
      const red = disc && dx * dx + dy * dy < 22 * 22;
      const c0 = red ? 220 : sky ? 120 + y * 0.5 : 60 + grain;
      const c1 = red ? 30 : sky ? 160 + y * 0.3 : 110 + grain;
      const c2 = red ? 30 : sky ? 230 : 50 + grain;
      const i = (y * w + x) * 4;
      rgba[i] = c0; rgba[i + 1] = c1; rgba[i + 2] = c2; rgba[i + 3] = 255;
    }
  }
  return { w, h, rgba };
}

/** heal.ts works on premultiplied; opaque pixels premultiply to themselves. */
function premultiplied(s: Surface): Uint8ClampedArray {
  const out = new Uint8ClampedArray(s.rgba);
  for (let i = 0, n = s.w * s.h; i < n; i++) {
    const a = out[i * 4 + 3] / 255;
    out[i * 4] *= a; out[i * 4 + 1] *= a; out[i * 4 + 2] *= a;
  }
  return out;
}

/** Heal a solid disc of `diameter` at (cx, cy) with `mode` (heal.ts 1|2, or 0 = PatchMatch). */
function healSpot(s: Surface, cx: number, cy: number, diameter: number, mode: number, seed = 1234): Uint8ClampedArray {
  const { w, h } = s;
  const coverage = new Uint8Array(w * h);
  const hole = new Uint8Array(w * h);
  const r = diameter / 2;
  for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(h, Math.ceil(cy + r)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(w, Math.ceil(cx + r)); x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      if (dx * dx + dy * dy < r * r) { coverage[y * w + x] = 255; hole[y * w + x] = 255; }
    }
  }
  if (mode === 0) {
    const filled = new Uint8ClampedArray(s.rgba);
    if (!patchFill(filled, w, h, hole)) throw new Error('patchFill failed');
    return filled;
  }
  const rgba = premultiplied(s);
  if (!spotHeal(rgba, coverage, w, h, 1, mode, seed)) throw new Error('spotHeal found no ring');
  return rgba; // opaque pixels: premultiplied == straight
}

const px = (s: Surface | { rgba: Uint8ClampedArray }, x: number, y: number): number[] => {
  const i = (y * (s as Surface).w + x) * 4;
  return [s.rgba[i], s.rgba[i + 1], s.rgba[i + 2], s.rgba[i + 3]];
};

await test('modes 1 and 2 heal the blemish into the gray surface', () => {
  for (const mode of [1, 2]) {
    const s = blemished();
    const before = s.rgba.slice();
    const out = healSpot(s, 60, 40, 24, mode);
    const after: Surface = { w: s.w, h: s.h, rgba: out };
    for (const [x, y] of [[60, 40], [56, 36], [64, 44]] as const) {
      const healed = px(after, x, y);
      assert(healed[0] - healed[1] < 30 && healed[1] >= 80 && healed[1] <= 130 && healed[3] === 255,
        `mode ${mode}: (${x}, ${y}) is ${healed}, not healed into the gray surface`);
    }
    for (const [x, y] of [[10, 10], [90, 40], [30, 40], [60, 10], [60, 70]] as const) {
      assert(px(after, x, y).join() === px({ w: s.w, h: s.h, rgba: before }, x, y).join(),
        `mode ${mode}: (${x}, ${y}) changed outside the brush`);
    }
  }
});

await test('Create Texture matches the stripes\' tone; Proximity Match carries their pattern', () => {
  const s = blemished();
  // Proximity Match copies a real patch of the stripes, so the healed spot keeps
  // alternating columns; Create Texture lays one smooth tone with grain.
  const proximity: Surface = { w: s.w, h: s.h, rgba: healSpot(s, 60, 40, 24, 2) };
  let stripeSpread = 0;
  for (let y = 36; y < 44; y++) {
    for (let x = 56; x < 64; x++) stripeSpread += Math.abs(px(proximity, x, y)[1] - px(proximity, x + 1, y)[1]);
  }
  assert(stripeSpread > 100, `proximity kept no stripe pattern (column spread ${stripeSpread})`);

  const texture: Surface = { w: s.w, h: s.h, rgba: healSpot(s, 60, 40, 24, 1, 7) };
  let grain = 0;
  for (let y = 36; y < 44; y++) {
    for (let x = 56; x < 64; x++) {
      const p = px(texture, x, y);
      if (p[1] < 80 || p[1] > 130) throw new Error(`create texture out of tone: ${p}`);
      grain += p[0] - p[1];
    }
  }
  assert(Math.abs(grain) < 300, `create texture is not neutral gray (r−g sum ${grain})`);
});

await test('a spot with no ring around it reports false and changes nothing', () => {
  const s = blemished();
  const coverage = new Uint8Array(s.w * s.h); // the whole image: no outside ring
  coverage.fill(255);
  const rgba = premultiplied(s);
  const before = rgba.slice();
  assert(spotHeal(rgba, coverage, s.w, s.h, 1, 1, 1) === false, 'whole-image spot should report no ring');
  assert(rgba.join() === before.join(), 'pixels changed');
});

await test('on a curved edge, Content-Aware rebuilds the curve; Proximity Match copies one patch', () => {
  const truth = ridge(false);
  const damaged = ridge(true);
  const cy = 110 + 28 * Math.sin(160 / 37);
  const errors = new Map<number, number>();
  for (const mode of [0, 2]) {
    const out = healSpot(damaged, 160, cy, 56, mode);
    let sum = 0, count = 0;
    for (let y = 0; y < damaged.h; y++) {
      for (let x = 0; x < damaged.w; x++) {
        const dx = x - 160, dy = y - cy;
        if (dx * dx + dy * dy >= 22 * 22) continue;
        const a = px({ w: damaged.w, h: damaged.h, rgba: out }, x, y);
        const t = px(truth, x, y);
        for (let c = 0; c < 3; c++) { sum += Math.abs(a[c] - t[c]); count++; }
      }
    }
    errors.set(mode, sum / count);
  }
  const contentAware = errors.get(0)!, proximity = errors.get(2)!;
  assert(contentAware < 12, `Content-Aware is close to what the disc hid: off by ${contentAware} levels`);
  assert(contentAware < proximity / 2,
    `Content-Aware far closer than one copied patch: ${contentAware} against ${proximity}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
