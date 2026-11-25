/**
 * The solid-colour layer and tone bands (the iteration list's 3.8). A flat
 * colour with a mask used to be a full-size image; now it is a number:
 * `kind: "solid"` with `solid.color`, over the canvas or its transform's
 * rectangle, taking a mask, a clip, opacity and a blend like any pixel
 * layer. `toneBands` measures a region's luminance→colour curve and writes
 * it as solid layers — what fifteen hand-built layers of the portrait did.
 * Run: npx tsx test/solid-layer.test.ts
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { initializeCanvas, readPsd } from 'ag-psd';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectCanvas, renderProjectDeep } from '../src/render.js';
import { renderViewCanvas } from '../src/render-view.js';
import { exportPsd } from '../src/psd-write.js';
import { autoLevels, lumaField, rampMask, toneCurve } from '../src/paint/tone-bands.js';
import { dependencyCone } from '../src/dependents.js';
import type { AssetMap, ComposePlatform } from '../src/compose.js';
import type { Layer } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);
const platform: ComposePlatform = { createCanvas: (w: number, h: number) => createCanvas(w, h) as never };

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

const W = 64, H = 32;
const TMP = mkdtempSync(join(tmpdir(), 'compo-solid-'));

/** a horizontal gray ramp, luma 0 at the left edge to 255 at the right —
 *  a file OUTSIDE any project (addLayer's imageSource is imported) */
const RAMP = (() => {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  for (let x = 0; x < W; x++) {
    const v = Math.round((255 * x) / (W - 1));
    cx.fillStyle = `rgb(${v},${v},${v})`;
    cx.fillRect(x, 0, 1, H);
  }
  const path = join(TMP, 'ramp.png');
  writeFileSync(path, cv.toBuffer('image/png'));
  return path;
})();
/** one flat tone everywhere — a region with a single tone to measure */
const FLAT = (() => {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = 'rgb(120,90,60)';
  cx.fillRect(0, 0, W, H);
  const path = join(TMP, 'flat.png');
  writeFileSync(path, cv.toBuffer('image/png'));
  return path;
})();
/** an opaque mask source outside any project: white where `inside(x, y)` */
function maskSource(name: string, inside: (x: number, y: number) => boolean): string {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#000';
  cx.fillRect(0, 0, W, H);
  cx.fillStyle = '#fff';
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (inside(x, y)) cx.fillRect(x, y, 1, 1);
  const path = join(TMP, name);
  writeFileSync(path, cv.toBuffer('image/png'));
  return path;
}

function fresh(name: string): string {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 8, canvas: { width: W, height: H }, layers: [],
  }) + '\n');
  return dir;
}
type Ctx = { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } };
const ctxOf = async (dir: string): Promise<Ctx> => ((await renderProjectCanvas(loadProject(dir))) as unknown as ReturnType<typeof createCanvas>).getContext('2d');
const px = (c: Ctx, x: number, y = 8): string => { const d = c.getImageData(x, y, 1, 1).data; return `${d[0]},${d[1]},${d[2]},${d[3]}`; };
const rgba = (c: Ctx, x: number, y = 8): number[] => Array.from(c.getImageData(x, y, 1, 1).data);
const near = (a: number[], b: number[], tol: number): boolean => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const SOLID = (id: string, color: number[], extra: Record<string, unknown> = {}): Layer => ({ id, kind: 'solid', solid: { color }, ...extra } as unknown as Layer);
const PAPER = (id: string): Op => ({ op: 'addLayer', layer: { id, kind: 'image' }, imageSource: RAMP }) as Op;

await test('the loader: a solid needs version 25, a colour and no image file', () => {
  const dir = fresh('load');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 25, canvas: { width: W, height: H }, layers: [SOLID('s', [10, 20, 30])] }) + '\n');
  assert(loadProject(dir).manifest.layers[0].kind === 'solid', 'read back as a solid');
  const bad = (patch: Record<string, unknown>, version: number, want: string): void => {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version, canvas: { width: W, height: H }, layers: [{ ...SOLID('s', [10, 20, 30]), ...patch }] }) + '\n');
    let msg = '';
    try { loadProject(dir); } catch (e) { msg = (e as Error).message; }
    assert(msg.includes(want), `${want}: got "${msg}"`);
  };
  bad({}, 24, 'require version 25');
  bad({ solid: { color: [300, 0, 0] } }, 25, 'solid.color');
  bad({ imageFile: 'images/x.png' }, 25, 'must not carry imageFile');
  bad({ recipe: { op: 7 } }, 25, 'recipe');
});

await test('addLayer makes a solid, moves the document to v25, and the composite is exactly the colour', async () => {
  const dir = fresh('add');
  const r = await applyOps(dir, [{ op: 'addLayer', layer: SOLID('sky', [200, 30, 90]) } as Op]);
  assert(r.touched.includes('sky') && r.receipts?.[0]?.kind === 'solid', `the receipt names it a solid: ${JSON.stringify(r.receipts?.[0])}`);
  const rc = r.receipts![0];
  assert(rc.solid?.color.join() === '200,30,90' && rc.coverage === 1 && rc.doc?.w === W && rc.doc?.h === H, `the numbers are the colour and the rectangle: ${JSON.stringify(rc)}`);
  const m = loadProject(dir).manifest;
  assert(m.version === 25, `version 25, got ${m.version}`);
  assert(px(await ctxOf(dir), 5) === '200,30,90,255', `the exact colour, got ${px(await ctxOf(dir), 5)}`);
  let msg = '';
  try { await applyOps(dir, [{ op: 'addLayer', layer: { id: 'none', kind: 'solid' } } as Op]); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('solid.color'), `a solid without a colour is refused: ${msg}`);
  // changing it is one number
  const u = await applyOps(dir, [{ op: 'updateLayer', id: 'sky', patch: { solid: { color: [12, 34, 56] } } } as Op]);
  assert(u.receipts?.[0]?.solid?.color.join() === '12,34,56' && px(await ctxOf(dir), 5) === '12,34,56,255', `the new colour everywhere: ${JSON.stringify(u.receipts?.[0]?.solid)} ${px(await ctxOf(dir), 5)}`);
});

await test('a solid takes a transform, a mask and opacity', async () => {
  const dir = fresh('props');
  await applyOps(dir, [PAPER('paper'), { op: 'addLayer', layer: SOLID('patch', [255, 0, 0], { transform: { x: 10, y: 5, width: 20, height: 10 } }) } as Op]);
  let c = await ctxOf(dir);
  assert(px(c, 15, 7) === '255,0,0,255', `inside the rectangle: the colour, got ${px(c, 15, 7)}`);
  assert(px(c, 5, 7) === '20,20,20,255', `outside it: the paper shows (the ramp at x=5), got ${px(c, 5, 7)}`);
  assert(px(c, 15, 20) === '61,61,61,255', `below it: the paper (the ramp's luma at x=15 is 61), got ${px(c, 15, 20)}`);
  // the mask is canvas-sized and linked: its left half covers the layer's left half
  await applyOps(dir, [
    { op: 'setMask', id: 'patch', source: maskSource('half.png', (x) => x < W / 2) } as Op,
    { op: 'updateLayer', id: 'patch', patch: { opacity: 0.5 } } as Op,
  ]);
  c = await ctxOf(dir);
  // the paper's luma at x=15 is 61: half red over it is 158/30/30
  assert(near(rgba(c, 15, 7), [158, 30, 30, 255], 2), `masked in, at half opacity over the paper: half red, got ${rgba(c, 15, 7)}`);
  assert(near(rgba(c, 25, 7), [101, 101, 101, 255], 2), `masked out: the paper alone (luma 101 at x=25), got ${rgba(c, 25, 7)}`);
});

await test('a solid is a clip base', async () => {
  const dir = fresh('clip');
  await applyOps(dir, [PAPER('paper'),
    { op: 'addLayer', layer: SOLID('band', [0, 255, 0], { transform: { x: 8, y: 0, width: 8, height: H } }) } as Op,
    { op: 'addLayer', layer: { id: 'over', kind: 'image', clipTo: 'band' }, imageSource: RAMP } as Op]);
  let c = await ctxOf(dir);
  // inside the base's rect the clipped ramp is seen (its own luma at x=12 is 49)…
  assert(px(c, 12, 8) === '49,49,49,255', `inside the base the clipped layer shows, got ${px(c, 12, 8)}`);
  // …and with the clipped layer hidden, the band itself is what the base contributed
  await applyOps(dir, [{ op: 'updateLayer', id: 'over', patch: { visible: false } } as Op]);
  c = await ctxOf(dir);
  assert(px(c, 12, 8) === '0,255,0,255' && px(c, 7, 8) === '28,28,28,255', `the base alone: the band at x=12, the paper beside it at x=7, got ${px(c, 12, 8)} | ${px(c, 7, 8)}`);
  assert(px(c, 40, 8) === '162,162,162,255', `outside the base's rect the clipped ramp shows nothing — the paper is what is seen, got ${px(c, 40, 8)}`);
  const cone = dependencyCone(loadProject(dir).manifest, ['over']);
  assert(cone.includes('band'), "a solid base is in its clipped layer's cone");
});

await test('the deep compositor places a solid the same way (16-bit export reads it)', async () => {
  const dir = fresh('deep');
  await applyOps(dir, [{ op: 'addLayer', layer: SOLID('c', [51, 102, 204], { transform: { x: 4, y: 4, width: 10, height: 6 } }) } as Op]);
  const plane = await renderProjectDeep(loadProject(dir));
  const sample = (x: number): number[] => Array.from(plane.slice((7 * W + x) * 4, (7 * W + x) * 4 + 4));
  assert(near(sample(9), [0.2, 0.4, 0.8, 1], 0.004), `the colour as floats, got ${sample(9)}`);
  assert(sample(30)[3] === 0, `nothing outside the rectangle, got ${sample(30)}`);
  // a 10 px rectangle from x=4 covers the pixel centres 4.5..13.5
  assert(sample(13)[3] === 1 && sample(14)[3] === 0, `the rectangle is x 4..13 inclusive, got ${sample(13)} | ${sample(14)}`);
});

await test('a solid layer is written to a PSD as the pixels it stands for', async () => {
  const dir = fresh('psp');
  await applyOps(dir, [{ op: 'addLayer', layer: SOLID('sky', [12, 34, 56], { name: 'sky' }) } as Op]);
  const { bytes, report } = exportPsd(loadProject(dir).manifest, new Map() as AssetMap, platform);
  assert(report.layersWritten === 1, `one layer written, got ${report.layersWritten}`);
  const psd = readPsd(bytes, { skipCompositeImageData: true, skipThumbnail: true });
  const sky = (psd.children ?? []).find((l) => l.name === 'sky');
  assert(sky?.canvas, 'the solid layer is in the file');
  const d = (sky!.canvas as unknown as ReturnType<typeof createCanvas>).getContext('2d').getImageData(3, 3, 1, 1).data;
  assert(d[0] === 12 && d[1] === 34 && d[2] === 56, `with its colour, got ${Array.from(d)}`);
});

await test('a solid takes layer effects: a stroke and a shadow around its rectangle', async () => {
  const dir = fresh('effects');
  await applyOps(dir, [{ op: 'addLayer', layer: SOLID('card', [255, 0, 0], {
    transform: { x: 10, y: 5, width: 20, height: 10 },
    effects: {
      stroke: { size: 4, color: [0, 0, 255], opacity: 1, inside: false },
      shadow: { angle: 0, distance: 8, blur: 0, color: [0, 255, 0], opacity: 1 },
    },
  }) } as Op]);
  const c = await ctxOf(dir);
  assert(px(c, 20, 9) === '255,0,0,255', `the colour itself: ${px(c, 20, 9)}`);
  assert(px(c, 8, 9) === '0,0,255,255', `the stroke 2px outside the left edge: ${px(c, 8, 9)}`);
  assert(px(c, 34, 9) === '0,255,0,255', `the shadow right of the rectangle (10..30 shifted +8 → 18..38): ${px(c, 34, 9)}`);
  assert(px(c, 44, 9) === '0,0,0,0', `nothing beyond either: ${px(c, 44, 9)}`);
});

await test('toneBands: the measured curve reproduces the ramp with solid layers', async () => {
  const dir = fresh('tones');
  await applyOps(dir, [PAPER('photo')]);
  const r = await applyOps(dir, [{ op: 'toneBands', source: 'photo', id: 'skin', levels: [64, 128, 192], blur: 0 } as Op]);
  const m = loadProject(dir).manifest;
  assert(m.version === 25, 'version 25');
  const made = m.layers.filter((l) => l.kind === 'solid');
  assert(made.map((l) => l.id).join() === 'skin,skin-t1,skin-t2', `one layer per stop — the first is the base, got ${made.map((l) => l.id)}`);
  assert(made[0].clipTo === undefined && made.slice(1).every((l) => l.clipTo === 'skin'), 'the tone layers are clipped to the base');
  assert(made[0].recipe?.op === 'toneBands' && made[2].recipe?.part === 'tone 2', 'each layer carries the recipe and its part');
  const curve = made[0].recipe!.params.curve as Array<{ level: number; color: number[] }>;
  assert(curve.map((c) => c.level).join() === '64,128,192', `the curve is on the base for the agent to read: ${JSON.stringify(curve)}`);
  // a gray ramp measures gray stops — the end stops included
  for (const c of curve) assert(near(c.color, [c.level, c.level, c.level], 2), `stop ${c.level} is gray there, got ${c.color}`);
  // and the stack, read bottom to top, IS the curve
  const c8 = await ctxOf(dir);
  let worst = 0;
  const lumaAt = (x: number): number => Math.round((255 * x) / (W - 1));
  for (let x = 0; x < W; x++) {
    if (lumaAt(x) < 64 || lumaAt(x) > 192) continue; // beyond the end stops the picture is the end stop's colour
    const got = rgba(c8, x);
    worst = Math.max(worst, Math.abs(got[0] - lumaAt(x)), Math.abs(got[1] - got[0]));
  }
  assert(worst <= 3, `between the first and the last stop the composite follows the source's luma within 3 (worst ${worst})`);
  assert(near(rgba(c8, 2), [64, 64, 64, 255], 2) && near(rgba(c8, 61), [192, 192, 192, 255], 2), `beyond them it holds the end stop's colour, got ${rgba(c8, 2)} | ${rgba(c8, 61)}`);
  assert(made.every((l) => l.madeBy === 'agent' && r.touched.includes(l.id)), 'the op stamps its layers and reports them');
});

await test('toneBands: a region limits the bands, and the stops are found on their own', async () => {
  const dir = fresh('tones-region');
  await applyOps(dir, [PAPER('photo'), PAPER('face'),
    { op: 'setMask', id: 'face', source: maskSource('right.png', (x) => x >= W / 2) } as Op]);
  await applyOps(dir, [{ op: 'toneBands', source: 'photo', id: 'hair', bands: 3, mask: { layer: 'face', channel: 'mask' }, blur: 2 } as Op]);
  const m = loadProject(dir).manifest;
  const made = m.layers.filter((l) => l.kind === 'solid');
  assert(made.length === 3, `three stops, three layers, got ${made.length}`);
  const levels = made[0].recipe!.params.levels as number[];
  assert(levels[0] > 110 && levels[2] <= 255 && levels.every((v, k) => k === 0 || v > levels[k - 1]), `the stops span the region's own range (the right half of the ramp): ${levels}`);
  // hide the two pictures: what the bands paint is the right half only
  await applyOps(dir, [{ op: 'updateLayer', id: 'photo', patch: { visible: false } }, { op: 'updateLayer', id: 'face', patch: { visible: false } }] as Op[]);
  const c = await ctxOf(dir);
  assert(px(c, 4) === '0,0,0,0', `nothing outside the region, got ${px(c, 4)}`);
  assert(near(rgba(c, 56), [225, 225, 225, 255], 12), `inside the region the ramp's tone (≈225 at x=56), got ${rgba(c, 56)}`);
});

await test('toneBands: a region of one tone is the base layer alone', async () => {
  const dir = fresh('tones-flat');
  // one batch: the bands read the layer the batch itself brought in
  const r = await applyOps(dir, [{ op: 'addLayer', layer: { id: 'paper', kind: 'image' }, imageSource: FLAT } as Op,
    { op: 'toneBands', source: 'paper', id: 'tone', bands: 5 } as Op]);
  const m = loadProject(dir).manifest;
  const made = m.layers.filter((l) => l.kind === 'solid');
  assert(made.length === 1 && made[0].recipe?.part === 'base', `one stop, one layer, got ${made.length}: ${made.map((l) => l.recipe?.part)} (report: ${JSON.stringify((r as { report?: unknown }).report ?? r).slice(0, 300)})`);
  assert(((made[0].recipe!.params.levels as number[]).length === 1), `the recipe records the single stop: ${JSON.stringify(made[0].recipe!.params.levels)}`);
  await applyOps(dir, [{ op: 'updateLayer', id: 'paper', patch: { visible: false } }] as Op[]);
  const c = await ctxOf(dir);
  assert(px(c, 4) === '120,90,60,255' && px(c, 60) === '120,90,60,255', `the flat tone, everywhere: ${px(c, 4)} / ${px(c, 60)}`);
  // the ids and mask files a run would take are checked before anything is
  // written (a file overwritten here would not come back with a rejected batch)
  let msg = '';
  try { await applyOps(dir, [{ op: 'toneBands', source: 'paper', id: 'tone', bands: 5 } as Op]); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('duplicate id') && loadProject(dir).manifest.layers.length === 2, `the same id again is refused: ${msg}`);
  // the ids and mask files a run would take are checked before anything is
  // written (a file overwritten here would not come back with a rejected batch)
  await applyOps(dir, [PAPER('ramp')] as Op[]);
  msg = '';
  try {
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'band-t1', kind: 'image' }, imageSource: FLAT },
      { op: 'toneBands', source: 'ramp', id: 'band', levels: [50, 120, 200] }] as Op[]);
  } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('already belongs to a layer') && loadProject(dir).manifest.layers.length === 3 && !existsSync(join(dir, 'images', 'band.mask.png')), `a tone layer's id taken refuses the batch untouched: ${msg}`);
});

await test('toneBands: two tones are two plates without a blur, and the blur edge is a third', async () => {
  // a subject patch on a flat backdrop
  const two = (() => {
    const cv = createCanvas(W, H);
    const cx = cv.getContext('2d');
    cx.fillStyle = 'rgb(120,90,60)';
    cx.fillRect(0, 0, W, H);
    cx.fillStyle = 'rgb(200,180,160)';
    cx.fillRect(40, 8, 20, 16);
    const path = join(TMP, 'two.png');
    writeFileSync(path, cv.toBuffer('image/png'));
    return path;
  })();
  const dir = fresh('tones-two');
  await applyOps(dir, [{ op: 'addLayer', layer: { id: 'paper', kind: 'image' }, imageSource: two } as Op,
    { op: 'toneBands', source: 'paper', id: 'two', bands: 6, blur: 0 } as Op]);
  let made = loadProject(dir).manifest.layers.filter((l) => l.kind === 'solid');
  let colours = made.map((l) => l.solid!.color.join(','));
  assert(colours.join(' | ') === '120,90,60 | 200,180,160', `the luma has two values: six stops asked, two plates, got ${colours.join(' | ')}`);
  // a stop that measured the previous stop's colour again is not a plate
  // (a flat backdrop measures its own colour at more than one luma)
  await applyOps(dir, [{ op: 'toneBands', source: 'paper', id: 'soft', bands: 6, blur: 2 } as Op]);
  made = loadProject(dir).manifest.layers.filter((l) => l.kind === 'solid' && l.id.startsWith('soft'));
  colours = made.map((l) => l.solid!.color.join(','));
  assert(made.length === 3 && colours[0] === '120,90,60' && colours[2] === '200,180,160', `the blur's bleed at the patch edge is one plate between the tones, got ${colours.join(' | ')}`);
  assert(colours.every((c, k) => k === 0 || c !== colours[k - 1]), `no two plates of one colour: ${colours.join(' | ')}`);
  const mid = made[1].solid!.color;
  assert(mid[0] > 120 && mid[0] < 200 && mid[1] > 90 && mid[1] < 180, `the middle plate is the blend of the two: ${mid}`);
});

await test('the kernels on their own: the field, the stops, the curve, the ramp', () => {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = Math.round((255 * x) / (W - 1)); d[i + 3] = 255; }
  const field = lumaField(d, W, H, 0);
  assert(field[10] === Math.round((255 * 10) / (W - 1)), 'no blur: the luma itself');
  const blurred = lumaField(d, W, H, 3);
  assert(Math.abs(blurred[W * 8 + 20] - field[W * 8 + 20]) < 0.5, 'a ramp blurs to itself away from the ends');
  const stops = autoLevels(field, null, 3);
  assert(stops.length === 3 && stops[0] < stops[1] && stops[1] < stops[2] && stops[0] <= 12 && stops[2] >= 243, `equal-population stops, cut a little inside the ends: ${stops}`);
  // equal population lands three of five stops inside one flat tone (a portrait
  // over a flat backdrop measured 85/85/86/99/149, and the layers between came
  // out empty): stops stay a visible step apart, and go where the mass is
  const backdrop = new Float32Array(64 * 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) backdrop[y * 64 + x] = x < 48 ? 85.3 : 85.3 + (x - 48) * 12;
  const apart = autoLevels(backdrop, null, 5);
  const step = (lv: number[]): boolean => lv.every((v, k) => k === 0 || v - lv[k - 1] >= 6);
  assert(apart.length === 5 && step(apart) && apart[0] === 85 && apart[4] === 254, `five stops a step apart over the tones the region holds: ${apart}`);
  assert(autoLevels(new Float32Array(100).fill(200), null, 5).length === 1, 'one tone: one stop, not five of the same colour');
  const two = autoLevels(new Float32Array(100).map((_, i) => (i < 70 ? 40 : 180)), null, 5);
  assert(two.length === 2 && two[0] === 40 && two[1] === 180, `two tones with nothing between stay two stops: ${two}`);
  assert(step(autoLevels(backdrop, null, 8)) && step(autoLevels(field, null, 12)), 'no count produces a hairline plate');
  const curve = toneCurve(d, field, null, [64, 128, 192]);
  assert(curve.map((s) => Math.round(s.color[0])).join() === '64,128,192', `gray in, gray out: ${JSON.stringify(curve.map((s) => s.color))}`);
  // a colour the luma alone cannot see: a red ramp keeps its red at every stop
  const red = new Uint8ClampedArray(d);
  for (let p = 0; p < red.length; p += 4) { red[p] = 220; red[p + 1] = Math.round(red[p + 2] * 0.6); }
  const rc = toneCurve(red, lumaField(red, W, H, 0), null, [64, 128, 192]);
  assert(rc.every((s) => s.color[0] === 220), `the measured colour is the source's, not a gray of the same luma: ${JSON.stringify(rc.map((s) => s.color))}`);
  const ramp = rampMask(field, 64, 128);
  const col = (luma: number): number => W * 8 + Math.min(W - 1, Math.round((luma / 255) * (W - 1)));
  assert(ramp[col(0)] === 0 && ramp[col(60)] === 0 && ramp[col(128)] === 1, 'nothing below the lower stop, everything from the upper');
  assert(Math.abs(ramp[col(96)] - 0.5) < 0.03, `half-way between the stops the mask is half, got ${ramp[col(96)]}`);
});

await test('the render view of a solid alone, and the cone preview of a batch that touches it', async () => {
  const dir = fresh('view');
  await applyOps(dir, [PAPER('paper'), { op: 'addLayer', layer: SOLID('c', [9, 8, 7], { name: 'ink' }) } as Op]);
  const { canvas } = await renderViewCanvas(loadProject(dir), { layers: ['c'] });
  const p = canvas.getContext('2d').getImageData(4, 4, 1, 1).data;
  assert(p[0] === 9 && p[1] === 8 && p[2] === 7 && p[3] === 255, `the solid layer alone is its colour, got ${Array.from(p)}`);
  const r = await applyOps(dir, [{ op: 'updateLayer', id: 'c', patch: { solid: { color: [70, 80, 90] } } } as Op], { preview: 'cone' });
  assert(r.preview?.scope === 'cone' && r.preview.layers?.join() === 'c', `only the solid is in the cone, got ${JSON.stringify(r.preview?.layers)}`);
  assert(px(await ctxOf(dir), 4) === '70,80,90,255', `a patch of the colour changes the colour, got ${px(await ctxOf(dir), 4)}`);
});

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const results = `${passed} passed, ${failed} failed`;
console.log(`solid-layer: ${results}`);
if (failed > 0) process.exit(1);
