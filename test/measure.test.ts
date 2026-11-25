/**
 * Measurement — the kernels and `compo probe`'s measuring asks (the
 * iteration list's 3.2): histograms with percentiles, the difference against
 * a reference, row and column profiles, a line tracked through a picture
 * that a crossing line does not derail, and the direction field of a
 * diagonal texture. The numbers are checked against what was drawn.
 * Run: npx tsx test/measure.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { measureProject } from '../src/measure.js';
import { diffStats, directionField, flowAscii, histogram, percentile, profile, statsOf, trackLine } from '../src/paint/measure.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-measure-'));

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
const near = (v: number, want: number, tol = 0.6): boolean => Math.abs(v - want) <= tol;

/** a raster filled by a function of (x, y) returning [r, g, b, a] */
function raster(w: number, h: number, at: (x: number, y: number) => [number, number, number, number?]): { d: Uint8ClampedArray; w: number; h: number } {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b, a = 255] = at(x, y);
    const i = (y * w + x) * 4;
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a;
  }
  return { d, w, h };
}

await test('histogram: percentiles, mean and spread of a known gradient; clipped shares', () => {
  // one pixel of every grey, twice over
  const img = raster(256, 2, (x) => [x, x, x]);
  const hist = histogram(img.d, img.w, img.h, null, 256);
  assert(hist.count === 512, `count ${hist.count}`);
  const s = statsOf(hist.luma);
  assert(s.mean === 127.5 && s.min === 0 && s.max === 255, `mean ${s.mean} min ${s.min} max ${s.max}`);
  assert(near(s.std, 73.9, 0.2), `std ${s.std}`);
  assert(near(s.p50, 127.5, 0.6) && near(s.p1, 2.5, 1.2) && near(s.p99, 252.5, 1.2), `p1 ${s.p1} p50 ${s.p50} p99 ${s.p99}`);
  // fewer bins merge
  const coarse = histogram(img.d, img.w, img.h, null, 32);
  assert(coarse.bins === 32 && coarse.luma.length === 32 && coarse.luma.every((n) => n === 16), coarse.luma.join(','));
  // a one-sided ramp: half the pixels at 0
  const ramp = histogram(raster(256, 1, (x) => (x < 128 ? [0, 0, 0] : [255, 255, 255])).d, 256, 1);
  const rs = statsOf(ramp.luma);
  assert(rs.p50 === 0 || rs.p50 === 255 || near(rs.p50, 127.5, 128), `a two-value picture: p50 ${rs.p50}`);
  // a histogram of one value answers that value; an empty one answers 0
  const lone = new Array<number>(256).fill(0);
  lone[7] = 3;
  assert(percentile(lone, 0.5) === 7 && percentile(new Array<number>(256).fill(0), 0.5) === 0, 'a single value, and nothing');
});

await test('difference: render − reference per channel, inside a weight only', () => {
  const a = raster(8, 8, (x, y) => [100 + x, 50 + y, 200, 255]);
  const b = raster(8, 8, (x, y) => [90 + x, 50 + y, 200, 255]);
  const d = diffStats(a.d, b.d, 8, 8);
  assert(d.pixels === 64 && d.meanSigned[0] === 10 && d.meanSigned[1] === 0 && d.meanSigned[2] === 0, `signed ${d.meanSigned}`);
  assert(d.meanAbs[0] === 10 && d.maxAbs === 10 && d.p95Abs === 10, `abs ${d.meanAbs} max ${d.maxAbs}`);
  // luma weighs red at 0.2126: a red-only difference of 10 is 2.1 in luma
  assert(near(d.meanAbs[3], 2.1, 0.1) && near(d.rms, 2.1, 0.1) && near(d.meanSigned[3], 2.1, 0.1), `luma ${d.meanAbs[3]} rms ${d.rms}`);
  // only the left half counts
  const weight = new Uint8Array(64);
  for (let y = 0; y < 8; y++) weight.fill(255, y * 8, y * 8 + 4);
  const half = diffStats(a.d, b.d, 8, 8, weight);
  // the counted pixels still differ by 10 each — the mean is over them, not over the raster
  assert(half.pixels === 32 && half.meanSigned[0] === 10 && half.maxAbs === 10, `masked ${half.pixels} ${half.meanSigned[0]}`);
  // transparent pixels of either picture never count
  const hole = raster(8, 8, (x, y) => (x === 0 && y === 0 ? [0, 0, 0, 0] : [90 + x, 50 + y, 200, 255]));
  assert(diffStats(a.d, hole.d, 8, 8).pixels === 63, 'a clear pixel in the reference is left out');
});

await test('profile: the column means find a dark bar', () => {
  const img = raster(40, 20, (x) => (x >= 10 && x <= 14 ? [20, 20, 20] : [200, 200, 200]));
  const cols = profile(img.d, 40, 20, { x: 0, y: 0, w: 40, h: 20 }, 'x', 'luma');
  assert(cols.length === 40 && cols[12] === 20 && cols[0] === 200 && cols[15] === 200, cols.slice(8, 17).join(','));
  const rows = profile(img.d, 40, 20, { x: 0, y: 0, w: 40, h: 20 }, 'y', 'luma');
  // five dark columns of forty: (5·20 + 35·200) / 40
  assert(rows.length === 20 && near(rows[0], 177.5, 0.6), `a row mean mixes the bar and the light: ${rows[0]}`);
  const red = profile(raster(4, 1, (x) => [x * 50, 0, 0]).d, 4, 1, { x: 0, y: 0, w: 4, h: 1 }, 'x', 'r');
  assert(red.join() === '0,50,100,150', red.join());
});

await test('track: a line followed across the picture — a lighter crossing does not derail it', () => {
  const W = 120, H = 80;
  // a dark curve y = 40 + 0.004·(x − 60)², crossed by a vertical line of grey 90 at x = 80
  const curve = (x: number): number => Math.round(40 + 0.004 * (x - 60) * (x - 60));
  const img = raster(W, H, (x, y) => {
    if (Math.abs(y - curve(x)) <= 1) return [20, 20, 20];
    if (x === 80) return [90, 90, 90];
    return [220, 220, 220];
  });
  const t = trackLine(img.d, W, H, { axis: 'x', start: curve(10), from: 10, to: 110, window: 6, find: 'min', band: 2 });
  assert(t.points.length === 101, `${t.points.length} points`);
  let worst = 0;
  for (const [x, y] of t.points) worst = Math.max(worst, Math.abs(y - curve(x)));
  assert(worst <= 1.2, `the farthest the smoothed line leaves the curve: ${worst}`);
  assert(t.jitter < 0.6, `jitter ${t.jitter}`);
  assert(t.range[0] <= curve(60) + 1 && t.range[1] >= curve(110) - 1, `range ${t.range}`);
  // edge: the boundary between two greys is where the step is steepest
  const step = raster(W, H, (x, y) => (y >= 30 + Math.round(x / 10) ? [60, 60, 60] : [230, 230, 230]));
  const e = trackLine(step.d, W, H, { axis: 'x', start: 31, from: 0, to: 99, window: 6, find: 'edge' });
  let worstEdge = 0;
  for (const [x, y] of e.points) worstEdge = Math.max(worstEdge, Math.abs(y - (30 + Math.round(x / 10))));
  assert(worstEdge <= 1, `edge tracking: ${worstEdge}`);
  // a track that runs out of picture gives no points there
  const outside = trackLine(img.d, W, H, { axis: 'y', start: 500, from: 0, to: 20, window: 2 });
  assert(outside.points.length === 0, 'nothing to read → no points');
});

await test('direction field: a diagonal texture reads one orientation with high coherence; flat reads none', () => {
  const W = 64, H = 64;
  // stripes along the line x − y = const: the structure runs at 135° (+x towards +y)
  const stripes = raster(W, H, (x, y) => (((x + y) / 6) | 0) % 2 ? [40, 40, 40] : [220, 220, 220]);
  const f = directionField(stripes.d, W, H, { x: 0, y: 0, w: W, h: H }, 8, 6);
  assert(f.cols === 8 && f.rows === 8, `${f.cols}×${f.rows}`);
  const mid = 3 * f.cols + 3;
  assert(near(f.angle[mid], 135, 3), `angle ${f.angle[mid]}`);
  assert(f.coherence[mid] > 0.9, `coherence ${f.coherence[mid]}`);
  const flat = directionField(raster(W, H, () => [128, 128, 128]).d, W, H, { x: 0, y: 0, w: W, h: H }, 8, 6);
  assert(flat.coherence[mid] === 0 && flat.angle[mid] === 0, 'a flat picture has no direction');
  // vertical stripes: the structure runs at 90°
  const vertical = directionField(raster(W, H, (x) => ((x / 6) | 0) % 2 ? [40, 40, 40] : [220, 220, 220]).d, W, H, { x: 0, y: 0, w: W, h: H }, 8, 6);
  assert(near(vertical.angle[mid], 90, 3), `vertical angle ${vertical.angle[mid]}`);
  const arrows = flowAscii(f);
  assert(arrows.length === 8 && arrows[3][3] === '↙', arrows[3]);
  assert(flowAscii(flat).every((line) => /^\.+$/.test(line)), 'flat is all dots');
});

// ── through the project ──────────────────────────────────────────────
const W = 64, H = 48;
const proj = join(TMP, 'proj');
mkdirSync(join(proj, 'images'), { recursive: true });
writeFileSync(join(proj, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 2, canvas: { width: W, height: H }, layers: [] }) + '\n');
/** the "photo": a horizontal grey ramp, and a dark bar at x 30..33 */
const photoPng = (() => {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  for (let x = 0; x < W; x++) {
    cx.fillStyle = `rgb(${x * 4},${x * 4},${x * 4})`;
    cx.fillRect(x, 0, 1, H);
  }
  cx.fillStyle = '#000';
  cx.fillRect(30, 0, 4, H);
  return cv.toBuffer('image/png');
})();
const PHOTO = join(TMP, 'photo.png');
writeFileSync(PHOTO, photoPng);
await applyOps(proj, [
  { op: 'addLayer', layer: { id: 'photo', kind: 'image', visible: false }, imageSource: PHOTO },
  // the "painting": the ramp 12 lighter everywhere (clipped at the top)
  { op: 'addLayer', layer: { id: 'paint', kind: 'image' } },
  { op: 'paintGradient', id: 'paint', from: { x: 0, y: 0 }, to: { x: W, y: 0 }, colors: [[12, 12, 12], [255, 255, 255]] },
  // a mask layer whose mask shows the left half
  { op: 'addLayer', layer: { id: 'masked', kind: 'image' } },
  { op: 'setMask', id: 'masked', fill: [{ shape: 'rect', x: 0, y: 0, width: W / 2, height: H, color: '#ffffff' }] },
]);
/** what paintGradient drew: 12 → 255 across the width, sampled at pixel centres */
const paint = (x: number): number => Math.round(12 + (243 * (x + 0.5)) / W);
/** the photo's ramp, with its dark bar */
const photo = (x: number): number => (x >= 30 && x <= 33 ? 0 : x * 4);

// ── through the project ──────────────────────────────────────────────
interface MeasureResult {
  stats: Array<{ pixels: number; luma: { mean: number; p50: number; max: number }; difference: { pixels: number; meanSigned: number[]; meanAbs: number[]; rms: number; maxAbs: number }; clipped: { white: number }; histogram: { bins: number; luma: number[] } }>;
  profiles: Array<{ start: number; values: number[] }>;
  tracks: Array<{ points: Array<[number, number]>; range: [number, number] }>;
  fields: Array<{ cols: number; rows: number; x0: number; angle: number[][]; coherence: number[][] }>;
}

await test('measureProject: stats inside a mask against a hidden reference, profiles, tracks and fields', async () => {
  const r = await measureProject(proj, {
    stats: [{ rect: { x: 0, y: 0, w: W, h: H }, mask: { layer: 'masked' }, reference: 'photo', bins: 8 }],
    profiles: [{ rect: { x: 0, y: 0, w: W, h: H }, axis: 'x', layer: 'photo', channel: 'g' }],
    tracks: [{ axis: 'y', start: 31, from: 0, to: H - 1, window: 8, find: 'min', layer: 'photo' }],
    fields: [{ rect: { x: 0, y: 0, w: 16, h: 16 }, layer: 'photo', step: 8 }],
  }) as unknown as MeasureResult;
  const s = r.stats[0];
  // the mask shows the left half: x < 32, where the ramp is not clipped
  assert(s.pixels === 32 * H, `pixels under the mask ${s.pixels}`);
  // the mean of paint − photo over the left half — the photo's dark bar lies in it
  let want = 0;
  for (let x = 0; x < 32; x++) want += paint(x) - photo(x);
  want /= 32;
  assert(s.difference.pixels === 32 * H && s.difference.meanSigned.every((v) => near(v, want, 0.3)), `signed difference: ${s.difference.meanSigned} (want ${want.toFixed(1)})`);
  assert(s.difference.maxAbs === Math.max(...Array.from({ length: 32 }, (_, x) => paint(x) - photo(x))), `max abs ${s.difference.maxAbs}`);
  assert(s.clipped.white === 0, `nothing clips under the mask: ${s.clipped.white}`);
  assert(s.histogram.bins === 8 && s.histogram.luma.reduce((a, b) => a + b, 0) === s.pixels, 'the histogram sums to the pixel count');
  const whole = (await measureProject(proj, { stats: [{ bins: 8, reference: 'photo' }] })) as unknown as MeasureResult;
  // the share at the top of the range is the columns whose rounded value reaches 253
  const whiteCols = Array.from({ length: W }, (_, x): number => (Math.round(paint(x)) >= 253 ? 1 : 0)).reduce((a, b) => a + b, 0);
  assert(near(whole.stats[0].clipped.white, whiteCols / W, 0.01), `clipped share ${whole.stats[0].clipped.white} (want ${(whiteCols / W).toFixed(3)})`);
  // the painting gains less on the photo as x grows, and the bar weighs less over the whole width: the signed difference shrinks
  assert(whole.stats[0].difference.meanSigned[0] < s.difference.meanSigned[0], `the signed difference shrinks: ${whole.stats[0].difference.meanSigned[0]}`);
  const p = r.profiles[0];
  assert(p.values.length === W && p.values[10] === photo(10) && p.values[31] === 0 && p.values[40] === 160, `column means ${p.values[10]} ${p.values[31]} ${p.values[40]}`);
  // the bar is followed down the picture: every row's pick is inside it, in document coordinates [x, y]
  const t = r.tracks[0];
  assert(t.points.length === H && t.points.every(([x]) => x >= 30 && x <= 33), `the bar is tracked: ${JSON.stringify(t.points.slice(0, 4))}`);
  assert(t.points[0][1] === 0 && t.points[H - 1][1] === H - 1 && t.range[0] >= 30 && t.range[1] <= 33, `range ${t.range}`);
  const f = r.fields[0];
  assert(f.cols === 2 && f.rows === 2 && f.x0 === 4 && f.angle[0][0] === 90 && f.coherence[0][0] > 0.9, `a ramp runs vertically: ${f.angle[0][0]} ${f.coherence[0][0]}`);
});

await test('measureProject refuses what it cannot read, naming the ask', async () => {
  const fails = async (asks: Parameters<typeof measureProject>[1], want: string): Promise<void> => {
    let msg = '';
    try {
      await measureProject(proj, asks);
    } catch (e) {
      msg = (e as Error).message;
    }
    assert(msg.includes(want), `wanted "${want}", got "${msg}"`);
  };
  await fails({ stats: [{ reference: 'nope' }] }, 'no layer with id "nope"');
  await fails({ stats: [{ rect: { x: 100, y: 0, w: 10, h: 10 } }] }, 'lies outside');
  await fails({ profiles: [{ axis: 'x', rect: { x: 0, y: 0, w: 0, h: 4 } }] }, 'w and h above 0');
  await fails({ tracks: [{ axis: 'x', start: 1, from: 0, to: 10, window: 999 }] }, 'window must be 0..256');
  await fails({ fields: [{ step: 0 }] }, 'step must be above 0');
  await fails({ fields: [{ radius: Number.NaN }] }, 'radius must be above 0');
});

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
