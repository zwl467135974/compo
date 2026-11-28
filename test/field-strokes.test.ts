/**
 * Strokes from a direction field (the iteration list's 3.9): the structure
 * tensor measured on a region's own pixels, the plan seeded along it, and the
 * `fieldStrokes` op in both of its modes — strokes-as-data through the native
 * engine, and the bake through the shared brush engine with the recipe kept.
 * Run: npx tsx test/field-strokes.test.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { lumaField } from '../src/paint/tone-bands.js';
import {
  FIELD_STROKE_DEFAULTS, fieldStrokeParams, fieldStrokeRecords, flowField, measurePalette, paletteOf,
  planFieldStrokes, rasterizeFieldStrokes, replayFieldStrokes, runFieldStrokes,
} from '../src/paint/field-strokes.js';
import { loadPaintEngineFromBytes } from '../editor/src/paint-engine.js';
import { loadProject, validateProject } from '../src/loader.js';
import type { Manifest } from '../src/types.js';
import type { FieldStrokeParams } from '../src/paint/field-strokes.js';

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

// ---- fixtures -----------------------------------------------------------------
const S = 96;
const deg = (rad: number): number => (rad * 180) / Math.PI;
/** how far two orientations are apart, in degrees (a line has no front: 0..90) */
const orientDiff = (a: number, b: number): number => Math.abs(((((a - b) % 180) + 270) % 180) - 90);
type RGB = [number, number, number];
const rgba = (f: (x: number, y: number) => number, w = S, h = S, opaque: (x: number, y: number) => boolean = () => true): Uint8ClampedArray => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = Math.round(Math.max(0, Math.min(255, f(x, y))));
    const o = (y * w + x) * 4;
    d[o] = d[o + 1] = d[o + 2] = v;
    d[o + 3] = opaque(x, y) ? 255 : 0;
  }
  return d;
};
/** stripes RUNNING ALONG `angle`°: the luma only changes across them */
const stripes = (angle: number, period = 12, w = S, h = S): Uint8ClampedArray => {
  const t = (angle * Math.PI) / 180;
  return rgba((x, y) => 128 + 60 * Math.sin((2 * Math.PI * (-(x + 0.5) * Math.sin(t) + (y + 0.5) * Math.cos(t))) / period), w, h);
};
/** concentric rings: the structures run round the centre */
const rings = (period = 14): Uint8ClampedArray => rgba((x, y) => 128 + 60 * Math.sin((2 * Math.PI * Math.hypot(x - S / 2, y - S / 2)) / period));
const R = 34;
const inDisc = (x: number, y: number): boolean => Math.hypot(x - S / 2, y - S / 2) < R;
const disc = (): Float32Array => Float32Array.from({ length: S * S }, (_, i) => (inDisc(i % S, Math.floor(i / S)) ? 1 : 0));
const luma = (d: Uint8ClampedArray): Float32Array => lumaField(d, S, S, 0);
const angleAt = (f: { cx: Float32Array; sy: Float32Array }, i: number): number => deg(0.5 * Math.atan2(f.sy[i], f.cx[i]));
const DARK: RGB = [20, 20, 20];
const LIGHT: RGB = [235, 235, 235];

await test('the flow runs along the structures: stripes, and rings', () => {
  for (const angle of [0, 30, 75, 120]) {
    const f = flowField(luma(stripes(angle)), S, S, 6, null);
    let worst = 0;
    let lowest = 1;
    for (let y = 12; y < S - 12; y += 3) for (let x = 12; x < S - 12; x += 3) {
      const i = y * S + x;
      worst = Math.max(worst, orientDiff(angleAt(f, i), angle));
      lowest = Math.min(lowest, f.rel[i]);
    }
    assert(worst < 4, `stripes at ${angle}°: every sample within 4° (worst ${worst.toFixed(2)}°)`);
    assert(lowest > 0.7, `stripes at ${angle}°: the direction is trusted (lowest ${lowest.toFixed(3)})`);
  }
  const f = flowField(luma(rings()), S, S, 5, null);
  let worst = 0;
  let lowest = 1;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const r = Math.hypot(x - S / 2, y - S / 2);
    if (r < 16 || r > 40) continue;
    const i = y * S + x;
    worst = Math.max(worst, orientDiff(angleAt(f, i), deg(Math.atan2(y - S / 2, x - S / 2)) + 90));
    lowest = Math.min(lowest, f.rel[i]);
  }
  assert(worst < 5 && lowest > 0.6, `rings: the flow is tangential (worst ${worst.toFixed(2)}°, lowest trust ${lowest.toFixed(3)})`);
});

await test('a flat picture has no direction to follow', () => {
  const f = flowField(luma(rgba(() => 128)), S, S, 6, null);
  assert(f.rel.every((v) => v === 0), 'nothing trusted on a flat luma');
});

await test("only the region's own pixels are measured: what lies outside it does not steer the strokes", () => {
  const region = disc();
  // inside the disc: stripes at 30°. Outside it: a hard vertical step — then something else entirely
  const inner = stripes(30);
  const inside = (x: number, y: number): number => inner[(y * S + x) * 4];
  const withStep = rgba((x, y) => (inDisc(x, y) ? inside(x, y) : x < S / 2 ? 0 : 255));
  const withFlat = rgba((x, y) => (inDisc(x, y) ? inside(x, y) : 180));
  const a = flowField(luma(withStep), S, S, 6, region);
  const b = flowField(luma(withFlat), S, S, 6, region);
  for (const key of ['cx', 'sy', 'rel'] as const) assert(a[key].every((v, i) => v === b[key][i]), `${key}: the same field whichever picture lies outside`);
  for (let i = 0; i < S * S; i++) if (!region[i]) assert(a.rel[i] === 0, 'off the region nothing is trusted');
  // the rule is what makes it so: measured without it, the step bends the flow inside the disc
  const naive = flowField(luma(withStep), S, S, 6, null);
  let bent = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    if (!inDisc(x, y) || Math.hypot(x - S / 2, y - S / 2) < R - 14) continue;
    const i = y * S + x;
    if (orientDiff(angleAt(naive, i), angleAt(a, i)) > 25) bent++;
  }
  assert(bent > 20, `the step outside the disc turns the flow near its edge when it is allowed to count (${bent} samples)`);
});

await test('parameters: the defaults, ranges either way round, and what is refused', () => {
  const d = fieldStrokeParams();
  assert(JSON.stringify({ ...d, erode: 0 }) === JSON.stringify(FIELD_STROKE_DEFAULTS), 'nothing given = the defaults (with the erosion worked out)');
  const p = fieldStrokeParams({ length: [30, 12], opacity: 0.5, erode: 3, seed: 4.9 });
  assert(p.length[0] === 12 && p.length[1] === 30 && p.opacity[0] === 0.5 && p.opacity[1] === 0.5, 'a pair is ascending; one number is a pair of it');
  assert(p.seed === 4, 'the seed is a whole number');
  assert(fieldStrokeParams({ width: [1, 2] }).erode === 2, 'the erosion keeps a seed clear of the widest brush');
  assert(fieldStrokeParams({ width: [1, 9] }).erode === 6, 'half the widest brush + 1');
  // a tone floor: nothing starts in the dark of a crease — a dark stroke there is a smear
  {
    const S = 120, n = S * S;
    const stripes = new Float32Array(n);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) stripes[y * S + x] = 120 + 60 * Math.sin((x / S) * Math.PI * 8);
    const flow = flowField(stripes, S, S, 4, null);
    const dark = new Float32Array(n).fill(100), stops = [{ level: 100, color: [90, 70, 60] as [number, number, number] }];
    const base: FieldStrokeParams = { radius: 4, spacing: 4, length: [12, 20], width: [1, 2], opacity: [0.5, 0.5], hardness: 1, step: 2, minCoherence: 0, erode: 0, taper: 0, jitter: 0, shift: 0, seed: 3, toneBelow: 0 };
    const anywhere = planFieldStrokes(flow, S, S, dark, null, stops, { ...base, toneBelow: 0 });
    const none = planFieldStrokes(flow, S, S, dark, null, stops, { ...base, toneBelow: 150 });
    assert(anywhere.strokes.length > 20, `without a floor the dark field is stroked (${anywhere.strokes.length} strokes)`);
    assert(none.strokes.length === 0, 'a floor above the field tones leaves no stroke — and the same seeds were drawn');
  }
  const bad: Array<[Record<string, unknown>, string]> = [
    [{ spacing: 0 }, 'spacing'], [{ width: [2, 400] }, 'width'], [{ radius: -1 }, 'radius'],
    [{ minCoherence: 2 }, 'minCoherence'], [{ jitter: 999 }, 'jitter'], [{ length: [4, 2, 9] }, 'length'], [{ toneBelow: 256 }, 'toneBelow'],
  ];
  for (const [ask, what] of bad) {
    let refused = false;
    try { fieldStrokeParams(ask); } catch (e) { refused = e instanceof Error && e.message.includes(what); }
    assert(refused, `${what} out of range is refused by name`);
  }
});

await test('the plan is the plan: same seed, same strokes; another seed, another plan', () => {
  const flow = flowField(luma(stripes(30)), S, S, 6, null);
  const tone = luma(stripes(30));
  const stops = paletteOf([DARK, LIGHT]);
  const p = fieldStrokeParams({ seed: 11 });
  const a = planFieldStrokes(flow, S, S, tone, null, stops, p);
  const b = planFieldStrokes(flow, S, S, tone, null, stops, p);
  const c = planFieldStrokes(flow, S, S, tone, null, stops, { ...p, seed: 12 });
  assert(a.strokes.length > 200, `plenty of strokes (${a.strokes.length})`);
  assert(JSON.stringify(a) === JSON.stringify(b), 'the same seed replays bit for bit');
  assert(JSON.stringify(a) !== JSON.stringify(c), 'another seed plans something else');
});

await test('a palette asked for wrongly is a message, not a crash: no band, an empty or non-numeric level list', () => {
  const d = stripes(30);
  const refuse = (ask: { bands?: number; levels?: number[] }, words: string) => {
    let said = '';
    try { measurePalette(d, S, S, null, ask); } catch (e) { said = e instanceof Error ? e.message : String(e); }
    assert(said === words, `said "${said}"`);
  };
  // the Rust mirror says the same words (scripts/rust-field-strokes-parity.mjs)
  refuse({ bands: 0 }, 'fieldStrokes: palette.bands is 1 or more (or palette.levels has an entry)');
  refuse({ bands: -3 }, 'fieldStrokes: palette.bands is 1 or more (or palette.levels has an entry)');
  refuse({ levels: [] }, 'fieldStrokes: palette.levels is a non-empty list of luminances (0..255)');
  refuse({ levels: [1, Number.NaN] }, 'fieldStrokes: palette.levels is a non-empty list of luminances (0..255)');
  assert(measurePalette(d, S, S, null, { bands: 4.7 }).stops.length >= 1, 'a fractional band count measures a palette');
});

await test('strokes follow the flow, stay in the picture, and are about as many as the density asks', () => {
  const flow = flowField(luma(stripes(30)), S, S, 6, null);
  const plan = planFieldStrokes(flow, S, S, luma(stripes(30)), null, paletteOf([DARK, LIGHT]),
    fieldStrokeParams({ spacing: 4, length: [16, 24], width: 1.5, opacity: 0.6, jitter: 0, shift: 0, taper: 0 }));
  let worst = 0;
  let off = 0;
  let lengthWorst = 0;
  let measured = 0;
  for (const s of plan.strokes) {
    const n = s.press.length;
    const x0 = s.pts[0], y0 = s.pts[1], x1 = s.pts[2 * n - 2], y1 = s.pts[2 * n - 1];
    for (let k = 0; k < n; k++) if (s.pts[2 * k] < 0 || s.pts[2 * k + 1] < 0 || s.pts[2 * k] > S - 1 || s.pts[2 * k + 1] > S - 1) off++;
    worst = Math.max(worst, orientDiff(deg(Math.atan2(y1 - y0, x1 - x0)), 30));
    // a stroke that ran into the picture's edge is cut short by design: measure the rest
    const edge = Math.min(x0, y0, S - 1 - x0, S - 1 - y0, x1, y1, S - 1 - x1, S - 1 - y1);
    if (edge < 14) continue;
    measured++;
    // the length asked is 16..24: the chord lands inside it, give or take a step
    lengthWorst = Math.max(lengthWorst, 15 - Math.hypot(x1 - x0, y1 - y0), Math.hypot(x1 - x0, y1 - y0) - 25);
  }
  assert(off === 0, 'no point outside the picture');
  assert(worst < 8, `every stroke runs along the stripes (worst ${worst.toFixed(2)}°)`);
  assert(measured > 100 && lengthWorst <= 1, `${measured} strokes clear of the edge are the length asked (worst ${lengthWorst.toFixed(1)} px outside 16..24)`);
  // a jittered half-offset grid of spacing 4 covers the picture in (S/4)² seeds
  const expected = (S / 4) ** 2;
  assert(Math.abs(plan.strokes.length - expected) / expected < 0.12, `about ${expected} strokes, got ${plan.strokes.length}`);
});

await test('a stroke takes the colour of the level it lies in', () => {
  const tone = luma(stripes(30));
  const plan = planFieldStrokes(flowField(tone, S, S, 6, null), S, S, tone, null, paletteOf([DARK, LIGHT]), fieldStrokeParams({ jitter: 0, shift: 0 }));
  let d = 0;
  let l = 0;
  let wrong = 0;
  for (const s of plan.strokes) {
    if (s.color.join() === '20,20,20') d++;
    else if (s.color.join() === '235,235,235') l++;
    else throw new Error(`a colour from nowhere: ${s.color}`);
    // the stroke's own tone decides: nearest stop by level (20 or 235), which is what the plan asks
    let mean = 0;
    for (let k = 0; k < s.press.length; k++) mean += tone[Math.round(s.pts[2 * k + 1]) * S + Math.round(s.pts[2 * k])];
    mean /= s.press.length;
    if ((s.color[0] === 20) !== (Math.abs(mean - 20) < Math.abs(mean - 235))) wrong++;
  }
  assert(d > 0 && l > 0, `the dark stripes and the light ones each take their own colour (${d} dark, ${l} light)`);
  assert(wrong === 0, `every stroke is the colour of the tone it lies on (${wrong} are not)`);
});

await test("strokes stay inside the region, clear of its edge", () => {
  const region = disc();
  const flow = flowField(luma(stripes(30)), S, S, 6, region);
  const plan = planFieldStrokes(flow, S, S, luma(stripes(30)), region, paletteOf([DARK, LIGHT]), fieldStrokeParams({ width: 2 }));
  assert(plan.strokes.length > 100, `strokes in the disc (${plan.strokes.length})`);
  let far = 0;
  for (const s of plan.strokes) for (let k = 0; k < s.press.length; k++) if (!inDisc(s.pts[2 * k], s.pts[2 * k + 1])) far++;
  assert(far === 0, `${far} points outside the region`);
});

await test('records and the bake: what each mode writes', () => {
  const tone = luma(stripes(30));
  const plan = planFieldStrokes(flowField(tone, S, S, 6, null), S, S, tone, null, paletteOf([DARK, LIGHT]), fieldStrokeParams({ spacing: 6 }));
  const records = fieldStrokeRecords(plan);
  assert(records.length === plan.strokes.length, 'one record per stroke');
  const brush = records[0].brush as Record<string, unknown>;
  const points = records[0].points as Array<{ x: number; y: number; pressure: number }>;
  assert(typeof brush.size === 'number' && Array.isArray(brush.color) && (brush.color as number[]).length === 4 && (brush.color as number[]).every((v) => v >= 0 && v <= 1), 'the v2 brush record: size, colour in 0..1 floats');
  assert(points.length === plan.strokes[0].press.length && points.every((q) => q.pressure > 0 && q.pressure <= 1), 'one point per point, pressure 0..1');
  const a = rasterizeFieldStrokes(plan, S, S);
  const b = rasterizeFieldStrokes(plan, S, S);
  assert(a.every((v, i) => v === b[i]), 'the bake is deterministic');
  let touched = 0;
  for (let i = 3; i < a.length; i += 4) if (a[i] > 0) touched++;
  assert(touched > S * S * 0.1, `the bake paints (${touched} px)`);
  // one stroke on its own never grows more opaque than its own cap
  const lone = planFieldStrokes(flowField(tone, S, S, 6, null), S, S, tone, null, paletteOf([DARK]), fieldStrokeParams({ spacing: 60, length: 30, width: 6, opacity: 0.6, jitter: 0, shift: 0, taper: 0 }));
  assert(lone.strokes.length >= 1, `at least one stroke (${lone.strokes.length})`);
  const px = rasterizeFieldStrokes({ ...lone, strokes: [lone.strokes[0]] }, S, S);
  let maxA = 0;
  for (let i = 3; i < px.length; i += 4) maxA = Math.max(maxA, px[i]);
  assert(maxA > 100 && maxA <= 153, `a stroke caps at its opacity: 0.6 → at most 153 (max ${maxA})`);
});

await test('a run end to end: a cut-out measures on its own pixels', () => {
  const inner = stripes(30);
  const picture = rgba((x, y) => inner[(y * S + x) * 4], S, S, inDisc);
  const { plan, region } = runFieldStrokes({ source: picture, w: S, h: S, params: { spacing: 5 } });
  assert(region !== null, "the transparent surround became the region's outside");
  assert(plan.strokes.length > 50 && plan.stops.length >= 1, `${plan.strokes.length} strokes, ${plan.stops.length} palette stops measured`);
  for (const s of plan.strokes) for (let k = 0; k < s.press.length; k++) assert(inDisc(s.pts[2 * k], s.pts[2 * k + 1]), 'every point on the cut-out');
});

// ---- the op ---------------------------------------------------------------------
const TMP = mkdtempSync(join(tmpdir(), 'compo-field-'));
const pngOf = (d: Uint8ClampedArray, w = S, h = S): Buffer => {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  const im = x.createImageData(w, h);
  im.data.set(d);
  x.putImageData(im, 0, 0);
  return cv.toBuffer('image/png');
};
const newProject = (name: string, w: number, h: number, layers: Array<[string, string, Uint8ClampedArray]>): string => {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  const made: Manifest['layers'] = [];
  for (const [id, file, d] of layers) {
    writeFileSync(join(dir, 'images', file), pngOf(d, w, h));
    made.push({ id, kind: 'image', name: id, imageFile: `images/${file}`, madeBy: 'agent' });
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 2, canvas: { width: w, height: h }, layers: made } satisfies Manifest));
  return dir;
};
const PROJ = newProject('proj', S, S, [['photo', 'photo.png', stripes(30)], ['rings', 'rings.png', rings()]]);
const manifestOf = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
/** what a layer's file holds: painted pixels, and the colours they are */
const painted = async (dir: string, rel: string): Promise<{ touched: number; outside: number; maxR: number; minR: number }> => {
  const img = await loadImage(join(dir, rel));
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  const out = { touched: 0, outside: 0, maxR: 0, minR: 255 };
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    out.touched++;
    if (!inDisc(i / 4 % S, Math.floor(i / 4 / S))) out.outside++;
    out.maxR = Math.max(out.maxR, d[i]);
    out.minR = Math.min(out.minR, d[i]);
  }
  return out;
};

await test('the op, baked: a new layer above the source, rasterized, with the recipe', async () => {
  const r = await applyOps(PROJ, [{ op: 'fieldStrokes', source: 'photo', id: 'strands', bake: true, spacing: 6, palette: { colors: [DARK, LIGHT] }, jitter: 0, shift: 0, seed: 3 }]);
  assert(r.layerIds.includes('strands'), 'the layer was made');
  const m = manifestOf(PROJ);
  const layer = m.layers.find((l) => l.id === 'strands')!;
  assert(m.layers.indexOf(layer) === m.layers.indexOf(m.layers.find((l) => l.id === 'photo')!) + 1, 'right above its source');
  assert(layer.name === 'photo·笔触' && layer.madeBy === 'agent' && layer.strokes === undefined, 'named after the source, no records on a bake');
  const recipe = layer.recipe!;
  assert(recipe.op === 'fieldStrokes' && recipe.seed === 3 && recipe.by === 'agent', 'the recipe names the op and the seed');
  const params = recipe.params as Record<string, unknown>;
  const palette = params.palette as { colors?: unknown[]; stops: unknown[] };
  assert(params.source === 'photo' && params.spacing === 6 && params.seed === undefined && palette.colors?.length === 2 && palette.stops.length === 2, 'the parameters as resolved; how the palette was asked and what it measured');
  const px = await painted(PROJ, layer.imageFile!);
  assert(px.touched > 200, `pixels were painted (${px.touched})`);
  // the two stops exactly; where strokes of different stops overlap, the 8-bit
  // store rounds on every layer of them — a few levels out at most
  assert(px.minR >= 14 && px.maxR <= 241, `greys between the two stops (${px.minR}..${px.maxR})`);
  validateProject(PROJ, m);
  loadProject(PROJ);
});

await test('the op: a region, a palette measured off another layer, a place of its own, a dry run', async () => {
  writeFileSync(join(PROJ, 'images/region.png'), pngOf(rgba(() => 0, S, S, inDisc)));
  await applyOps(PROJ, [{ op: 'addLayer', layer: { id: 'region', kind: 'image', name: '区域', imageFile: 'images/region.png', visible: false } }]);
  await applyOps(PROJ, [
    { op: 'fieldStrokes', source: 'photo', id: 'in-disc', name: '圆内的笔触', above: 'rings', mask: { layer: 'region', channel: 'alpha' }, bake: true, spacing: 5, palette: { from: 'rings', bands: 3 }, seed: 5 },
  ]);
  const m = manifestOf(PROJ);
  const layer = m.layers.find((l) => l.id === 'in-disc')!;
  assert(m.layers.indexOf(layer) === m.layers.indexOf(m.layers.find((l) => l.id === 'rings')!) + 1, 'above the layer it was asked to sit above');
  const px = await painted(PROJ, layer.imageFile!);
  assert(px.outside === 0 && px.touched > 50, `painted inside the disc only (${px.touched} px, ${px.outside} outside)`);
  const recipe = layer.recipe!;
  assert(JSON.stringify((recipe.params as Record<string, unknown>).mask) === JSON.stringify({ layer: 'region', channel: 'alpha' }), 'the recipe remembers the region');
  const palette = (recipe.params as { palette: { from?: string; bands?: number; stops: Array<{ level: number; color: RGB }> } }).palette;
  assert(palette.from === 'rings' && palette.bands === 3 && palette.stops.length >= 1 && palette.stops.length <= 3 && palette.stops.every((s) => s.color[0] === s.color[1] && s.color[1] === s.color[2]), `measured off the rings at three stops, greys (${palette.stops.length} kept)`);
  validateProject(PROJ, m);
  // a dry run writes nothing
  const before = readdirSync(join(PROJ, 'images')).sort().join(' ');
  const dry = await applyOps(PROJ, [{ op: 'fieldStrokes', source: 'photo', id: 'dry-one', bake: true, spacing: 8 }], { dryRun: true });
  assert(dry.layerIds.includes('dry-one') && readdirSync(join(PROJ, 'images')).sort().join(' ') === before && !manifestOf(PROJ).layers.some((l) => l.id === 'dry-one'), 'the dry run planned a layer and saved nothing');
});

await test('the op refuses: a taken id, a missing layer, a bad parameter, nothing to follow', async () => {
  const before = readFileSync(join(PROJ, 'manifest.json'), 'utf8');
  const tries: Array<[Op, RegExp]> = [
    [{ op: 'fieldStrokes', source: 'photo', id: 'strands', bake: true }, /duplicate id/],
    [{ op: 'fieldStrokes', source: 'photo', id: 'photo', bake: true }, /duplicate id/],
    [{ op: 'fieldStrokes', source: 'photo', id: 'x1', bake: true, spacing: 0 }, /spacing/],
    [{ op: 'fieldStrokes', source: 'photo', id: 'x2', bake: true, palette: { colors: [[1, 2, 3]], bands: 4 } }, /either measured/],
    [{ op: 'fieldStrokes', source: 'photo', id: 'x3', bake: true, mask: { layer: 'nope' } }, /nope/],
    [{ op: 'fieldStrokes', source: 'region', id: 'x4', bake: true }, /no stroke was planned/],
  ];
  for (const [op, want] of tries) {
    let got = '';
    try { await applyOps(PROJ, [op]); } catch (e) { got = e instanceof Error ? e.message : String(e); }
    assert(want.test(got), `${(op as { id?: string }).id}: refused with /${want.source}/, got "${got.slice(0, 90)}"`);
  }
  assert(readFileSync(join(PROJ, 'manifest.json'), 'utf8') === before, 'and the document is as it was');
});

await test('the op as records: under the cap they are stored and replayed; over it, only a bake', async () => {
  await applyOps(PROJ, [{ op: 'fieldStrokes', source: 'rings', id: 'ring-strokes', spacing: 22, length: [10, 14], width: 1.5, opacity: 0.8, jitter: 0, shift: 0, seed: 9 }]);
  const layer = manifestOf(PROJ).layers.find((l) => l.id === 'ring-strokes')!;
  const records = layer.strokes as Array<Record<string, unknown>>;
  assert(Array.isArray(records) && records.length > 5 && records.length < 40, `${records?.length} records — a coarse grid on the rings`);
  assert(records.every((q) => q.by === 'agent'), 'each stamped with who added it');
  assert(layer.recipe === undefined, 'records are the data; a bake carries the recipe');
  validateProject(PROJ, manifestOf(PROJ));
  const px = await painted(PROJ, layer.imageFile!);
  assert(px.touched > 20, `the native engine replayed them (${px.touched} px)`);
  // the cap: a dense plan on a wide canvas
  const BIG = newProject('big', 408, 408, [['photo', 'photo.png', stripes(30, 12, 408, 408)]]);
  let got = '';
  try { await applyOps(BIG, [{ op: 'fieldStrokes', source: 'photo', id: 'too-many', spacing: 3 }]); } catch (e) { got = e instanceof Error ? e.message : String(e); }
  assert(/exceed the 10,000 cap/.test(got) && !readdirSync(join(BIG, 'images')).includes('too-many.png'), `over the cap as records is refused before anything is written ("${got.slice(0, 80)}")`);
  const t0 = Date.now();
  await applyOps(BIG, [{ op: 'fieldStrokes', source: 'photo', id: 'too-many', spacing: 3, bake: true }]);
  const ms = Date.now() - t0;
  const baked = manifestOf(BIG).layers.find((l) => l.id === 'too-many')!;
  assert(baked.recipe?.op === 'fieldStrokes' && baked.strokes === undefined, `baked where records were refused (${ms} ms)`);
  console.log(`      the bake: about ${((408 / 3) ** 2) | 0} strokes on 408×408 in ${ms} ms`);
});

await test("a native bake is the records' own pixels; the TS bake is another rasterizer", async () => {
  const spec = { source: 'rings', spacing: 12, length: [10, 14] as [number, number], width: 1.5, opacity: 0.8, jitter: 0, shift: 0, seed: 9 };
  await applyOps(PROJ, [
    { op: 'fieldStrokes', id: 'mode-records', ...spec },
    { op: 'fieldStrokes', id: 'mode-native', ...spec, bake: 'native' },
    { op: 'fieldStrokes', id: 'mode-ts', ...spec, bake: true },
  ]);
  const m = manifestOf(PROJ);
  const of = (id: string) => m.layers.find((l) => l.id === id)!;
  assert(of('mode-records').strokes !== undefined && of('mode-native').strokes === undefined && of('mode-ts').strokes === undefined, 'a bake keeps no records');
  assert(of('mode-native').recipe?.params.bake === 'native' && of('mode-ts').recipe?.params.bake === true, `the recipe names the rasterizer that ran (${JSON.stringify([of('mode-native').recipe?.params.bake, of('mode-ts').recipe?.params.bake])})`);
  const file = (id: string): Buffer => readFileSync(join(PROJ, of(id).imageFile!));
  assert(file('mode-native').equals(file('mode-records')), "the native bake is the records' file, byte for byte");
  const ts = pngRgba(file('mode-ts'));
  const rec = pngRgba(file('mode-records'));
  assert(ts.length === rec.length && ts.some((v, i) => v !== rec[i]), 'the TS bake is another rasterizer');
});

await test('a long list replays slice by slice: the file is the whole list in one pass', async () => {
  // a dense plan through a small slice — many processes where there would be
  // one. A million-record plan goes the same way: one JSON string of it is
  // longer than V8 builds, a slice of it is not
  const spec = { source: 'photo', spacing: 2.5, radius: 3, bake: 'native' as const };
  const asked = process.env.COMPO_REPLAY_CHUNK;
  process.env.COMPO_REPLAY_CHUNK = '23';
  let sliced: Buffer;
  try {
    await applyOps(PROJ, [{ op: 'fieldStrokes', id: 'sliced', ...spec }]);
    sliced = readFileSync(join(PROJ, manifestOf(PROJ).layers.find((l) => l.id === 'sliced')!.imageFile!));
  } finally {
    if (asked === undefined) delete process.env.COMPO_REPLAY_CHUNK;
    else process.env.COMPO_REPLAY_CHUNK = asked;
  }
  const { plan } = runFieldStrokes({ source: stripes(30), w: S, h: S, params: { spacing: 2.5, radius: 3 }, palette: { bands: 5 } });
  assert(plan.strokes.length > 30 * 23, `a plan of many slices (${plan.strokes.length} strokes)`);
  // the same records, the whole list in one process, over a blank layer
  const engine = resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  assert(existsSync(engine), 'the native engine is built');
  const one = mkdtempSync(join(TMP, 'one-pass-'));
  const blank = createCanvas(S, S);
  const png = join(one, 'layer.png');
  writeFileSync(png, blank.toBuffer('image/png'));
  const list = join(one, 'records.json');
  writeFileSync(list, JSON.stringify(fieldStrokeRecords(plan)));
  const ran = spawnSync(engine, ['paint-strokes', png, list, '--sx', '1', '--sy', '1'], { encoding: 'utf8' });
  assert(ran.status === 0, `one pass: ${ran.stderr || ran.stdout}`);
  const whole = readFileSync(png);
  assert(sliced.equals(whole), `slice after slice is the whole list, byte for byte (${plan.strokes.length} strokes, ${Math.ceil(plan.strokes.length / 23)} slices)`);
});

await test("the wasm engine replays one plan to the pixels the native binary writes: the editor's bake is the op's", async () => {
  const wasm = resolve('engine-rs', 'target', 'wasm32-unknown-unknown', 'release', 'compo_paint_wasm.wasm');
  if (!existsSync(wasm)) {
    console.log('      skipped — the wasm shell is not built');
    return;
  }
  const engine = await loadPaintEngineFromBytes(readFileSync(wasm));
  const { plan } = runFieldStrokes({
    source: rings(), w: S, h: S,
    params: { spacing: 12, length: [10, 14], width: 1.5, opacity: 0.8, jitter: 0, shift: 0, seed: 9 }, palette: { bands: 5 },
  });
  let yields = 0;
  const px = await replayFieldStrokes(engine, plan, S, S, () => { yields++; });
  const native = pngRgba(readFileSync(join(PROJ, manifestOf(PROJ).layers.find((l) => l.id === 'mode-native')!.imageFile!)));
  const differing = px.reduce((n, v, i) => n + (v !== native[i] ? 1 : 0), 0);
  assert(differing === 0, `the wasm shell and the native binary rasterize one plan alike (${plan.strokes.length} strokes, ${differing} bytes differ)`);
  assert(yields === Math.floor(plan.strokes.length / 256), `the loop yields every 256 strokes (${yields})`);
});

/** RGBA8 straight from an 8-bit RGBA PNG's own bytes. A canvas stores images
 *  premultiplied: under an alpha of 3 a straight 174 comes back as 170, and
 *  a comparison of two rasterizers has to see what was written. */
function pngRgba(png: Uint8Array): Uint8Array {
  const u32 = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  let p = 8;
  let w = 0;
  let h = 0;
  const idat: Buffer[] = [];
  while (p < png.length) {
    const len = u32(png, p);
    const type = Buffer.from(png.subarray(p + 4, p + 8)).toString('latin1');
    const data = png.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = u32(data, 0); h = u32(data, 4); }
    else if (type === 'IDAT') idat.push(Buffer.from(data));
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * 4;
  const px = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? cur[i - 4] : 0;
      const up = prev[i];
      const c = i >= 4 ? prev[i - 4] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const pp = a + up - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - up);
        const pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      cur[i] = v & 255;
    }
    px.set(cur, y * stride);
    prev = cur;
  }
  return px;
}

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
