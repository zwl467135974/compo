/**
 * The eyes' detail (the detail stage, 2026-11-29): the eye measured to the
 * pixel, the detail designed on what it measured, and the op that lays it.
 *
 *   the measurement   what was read off this photo by hand, column by column
 *                     (docs/ROADMAP.md, 2026-11-29): the opening, its two
 *                     margins, the lash band, the crease, the iris as a circle
 *                     through its sides, the pupil, the two reflections, the
 *                     corners
 *   the design        deterministic by seed; every stroke where it belongs —
 *                     the lashes toward the outer corner, the iris in the open
 *                     eye; every part goes when it is turned off
 *   the op            one layer, baked or as records; it re-runs exactly;
 *                     what it refuses
 *   the batch         where the detail goes, and when it is not laid
 *
 * The parse comes from the tracked label map, so nothing here needs the
 * model; the records' replay needs the native engine and is skipped without
 * it. Run: npx tsx test/portrait-detail.test.ts
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { FORMAT_ID, FORMAT_VERSION, type Layer } from '../src/types.js';
import { loadProject } from '../src/loader.js';
import { rleEncodeFaceParse } from '../src/paint/face-parse-core.js';
import { components } from '../src/paint/portrait-fields.js';
import { PARSE } from '../src/paint/portrait-regions.js';
import { measurePortraitEye, type EyeBox, type PortraitEyeMeasure } from '../src/paint/portrait-eye.js';
import { designPortraitEye, EYE_DETAIL_DEFAULTS, type PortraitEyeDetailParams } from '../src/paint/portrait-eye-detail.js';
import { rasterizeFieldStrokes, type FieldStrokePlan } from '../src/paint/field-strokes.js';
import { paintedPortraitOps, type PaintedPortraitParams } from '../src/painted-portrait.js';
import { rerunBatch, rerunIsExact } from '../src/recipe.js';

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

const W = 1424, H = 1796;
const HAND = 'demo/portrait.compo/images';
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
async function rgba(file: string): Promise<Uint8ClampedArray> {
  const img = await loadImage(readFileSync(file));
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  return cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
}
const near = (v: number, ref: number, tol: number, what: string): void => assert(Math.abs(v - ref) <= tol, `${what}: ${v.toFixed(2)} against ${ref} ± ${tol}`);

// ---------------------------------------------------------------- the measurement ----
/** the tracked label map set into the whole picture, as the other portrait tests read it */
async function labels(): Promise<Uint8Array> {
  const crop = await rgba('demo/genesis-face/parse-labels.png');
  const cw = 1070, ch = 1260, X0 = 180, Y0 = 80;
  const out = new Uint8Array(W * H).fill(0);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) out[(y + Y0) * W + x + X0] = crop[(y * cw + x) * 4];
  return out;
}
const photo = await rgba(`${HAND}/photo-base.png`);
const lab = await labels();
/** the parse's eye pieces as the op finds them: the two largest, left to right */
function eyeBoxes(labels: Uint8Array): EyeBox[] {
  const bin = new Float32Array(W * H);
  for (let i = 0; i < bin.length; i++) bin[i] = labels[i] === PARSE.eyeA || labels[i] === PARSE.eyeB ? 1 : 0;
  const { lab: l, comps } = components(bin, W, H);
  const out: EyeBox[] = [];
  for (const c of [...comps].sort((a, b) => b.size - a.size).slice(0, 2)) {
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let i = 0; i < bin.length; i++) if (l[i] === c.label) { const x = i % W, y = (i - x) / W; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    out.push([x0, y0, x1, y1]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}
const boxes = eyeBoxes(lab);
const left = measurePortraitEye(photo, boxes[0]!, W, H);
const right = measurePortraitEye(photo, boxes[1]!, W, H);

await test('measure: the left eye to the pixel — the opening, its margins, the band, the crease', () => {
  assert(boxes.length === 2, `two eye pieces in the parse (${boxes.length})`);
  assert(left.xa === 590 && left.xb === 651, `the opening x ${left.xa}..${left.xb}`);
  near(left.corners[0].x, 586.3, 1, 'the outer corner x'); near(left.corners[0].y, 514.4, 1.5, 'the outer corner y');
  near(left.corners[1].x, 651.5, 1.5, 'the inner corner x'); near(left.corners[1].y, 514.9, 1.5, 'the inner corner y');
  near(Math.min(...left.lid), 495.4, 1, 'the lid at its highest');
  near(left.lid[0]!, 510.4, 1.5, 'the lid at the outer end'); near(left.lid[left.lid.length - 1]!, 511.9, 1.5, 'the lid at the inner end');
  near(Math.max(...left.lower), 524.6, 1, 'the lower lid at its lowest');
  // read where the photo shows it: over the iris the lid is the curve through the columns beside it
  const overIris = Array.from(left.lid).filter((v) => v < 499).length;
  assert(overIris >= 8, `${overIris} columns with the lid above y 499 — the lid's arc over the iris`);
  const band = Float32Array.from(left.band).sort();
  near(band[band.length >> 1]!, 6.7, 0.8, 'the lash band at its median');
  assert(band[0]! >= 2 && band[band.length - 1]! <= 13, `the band from ${band[0]!.toFixed(1)} to ${band[band.length - 1]!.toFixed(1)} px`);
  // it runs on over the iris, where the photo shows no top to it: nowhere a gap
  assert(Float32Array.from(left.band).every((v) => v >= 2.5), `the band's least is ${Math.min(...left.band).toFixed(1)} px`);
  assert(left.crease.filter((v) => !Number.isNaN(v)).length >= left.crease.length * 0.8, 'the crease read over most of the opening');
  // the fold's shade, where the lid's light is a tenth gone above its brightest skin: well over the lashes
  near(left.crease[Math.floor(left.crease.length / 2)]!, 475, 3, 'the crease at the middle');
  assert(left.crease.every((v, i) => v < left.lid[i]! - 14), 'the crease lies well above the lid\'s edge');
  // the colours are the photo's: a dark lash line, light lid skin, a neutral sclera
  const luma = (c: number[]): number => 0.299 * c[0]! + 0.587 * c[1]! + 0.114 * c[2]!;
  assert(luma(left.colours.lash) < 110 && luma(left.colours.lidSkin) > 170, `lash ${left.colours.lash.join(',')} lid skin ${left.colours.lidSkin.join(',')}`);
  assert(Math.abs(left.colours.sclera[1] - left.colours.sclera[2]) < 8, `the sclera is neutral: ${left.colours.sclera.join(',')}`);
  assert(left.note.includes('eye over x 590..651'), left.note);
});

await test('measure: the iris a circle through its sides — the pupil where it shows, the reflections where they are', () => {
  near(left.iris.cx, 625.5, 1, 'the iris centre x'); near(left.iris.cy, 512, 2, 'the iris centre y'); near(left.iris.r, 15.5, 0.6, 'the iris radius');
  assert(left.pupil.measured, 'the left pupil is read');
  near(left.pupil.r, 1.5, 0.6, 'the pupil radius');
  assert(left.pupil.cx === left.iris.cx && left.pupil.cy === left.iris.cy, 'the pupil sits at the iris\'s centre');
  assert(left.glints.length === 2, `${left.glints.length} reflections`);
  const g = left.glints.map((q) => [q.x0, q.y0, q.x1, q.y1].join(','));
  near(left.glints[0]!.x0, 616, 1.5, 'the first reflection\'s left'); near(left.glints[0]!.y1, 512, 1.5, 'the first reflection\'s bottom');
  near(left.glints[1]!.x1, 633, 1.5, 'the second reflection\'s right'); near(left.glints[1]!.y0, 505, 1.5, 'the second reflection\'s top');
  assert(left.glints.every((q) => q.x1 > q.x0 && q.y1 > q.y0), `the reflections' boxes ${g.join(' | ')}`);
  // …and in the right eye the iris is as dark as its pupil: the pupil stays the prior's, and says so
  near(right.iris.cx, 799.1, 1, 'the right iris centre x'); near(right.iris.cy, 513.5, 2, 'the right iris centre y'); near(right.iris.r, 15.3, 0.6, 'the right iris radius');
  assert(!right.pupil.measured && Math.abs(right.pupil.r / right.iris.r - 0.25) < 1e-6, `the right pupil r ${right.pupil.r.toFixed(1)} of the iris ${right.iris.r.toFixed(1)}: the prior's`);
  assert(right.glints.length === 2 && right.note.includes("(the prior's)"), right.note);
});

await test('measure: the curves are curves — the lid over the lower lid, a band between them and the crease, the iris under the lid', () => {
  for (const eye of [left, right]) {
    const n = eye.lid.length;
    let worst = Infinity, bandOut = 0, creaseOut = 0, jump = 0;
    for (let i = 0; i < n; i++) {
      worst = Math.min(worst, eye.lower[i]! - eye.lid[i]!);
      if (!(eye.band[i]! >= 2 && eye.band[i]! <= 13)) bandOut++;
      if (!Number.isNaN(eye.crease[i]) && !(eye.crease[i]! < eye.lid[i]! - eye.band[i]! && eye.lid[i]! - eye.crease[i]! <= 46)) creaseOut++;
      if (i > 0) jump = Math.max(jump, Math.abs(eye.lid[i]! - eye.lid[i - 1]!), Math.abs(eye.lower[i]! - eye.lower[i - 1]!));
    }
    assert(worst >= 2, `the margins come within ${worst.toFixed(2)} px of each other inside the opening`);
    assert(bandOut === 0 && creaseOut === 0, `the band outside 2..13 px at ${bandOut} columns, the crease off the lid at ${creaseOut}`);
    assert(jump <= 1.3, `a margin steps ${jump.toFixed(2)} px between two columns`);
    // the iris: under the lid's edge at its top, over the lower lid's at its bottom
    const i = Math.round(eye.iris.cx - eye.xa);
    assert(eye.iris.cy - eye.iris.r <= eye.lid[i]! + 1, `the iris's top y ${(eye.iris.cy - eye.iris.r).toFixed(1)} shows below the lid's edge ${eye.lid[i]!.toFixed(1)}`);
    assert(eye.iris.cy + eye.iris.r > eye.lower[i]!, 'the iris\'s bottom lies under the lower lid');
    assert(eye.iris.cx > eye.xa + eye.iris.r * 0.5 && eye.iris.cx < eye.xb - eye.iris.r * 0.5, 'the iris lies inside the opening');
  }
});

await test('measure: where there is no eye it says so', () => {
  let message = '';
  try { measurePortraitEye(photo, [300, 900, 380, 960], W, H); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  assert(/^portraitEye: /.test(message), message);
});

// ---------------------------------------------------------------- the design ----
const measurePlan = (m: PortraitEyeMeasure, inner: 'left' | 'right', p: PortraitEyeDetailParams = EYE_DETAIL_DEFAULTS, seed = 7): FieldStrokePlan => {
  const { strokes } = designPortraitEye(m, inner, p, seed);
  return { strokes, stops: [], seeds: strokes.length };
};
const planLeft = measurePlan(left, 'right');
const planRight = measurePlan(right, 'left');

await test('design: the same seed gives the same strokes; another seed, other lashes', () => {
  assert(planLeft.strokes.length > 400, `${planLeft.strokes.length} strokes`);
  const same = measurePlan(left, 'right');
  assert(same.strokes.length === planLeft.strokes.length && same.strokes.every((s, k) => s.pts.length === planLeft.strokes[k]!.pts.length && s.pts.every((v, j) => v === planLeft.strokes[k]!.pts[j]) && s.width === planLeft.strokes[k]!.width && s.opacity === planLeft.strokes[k]!.opacity), 'the same seed, the same plan');
  const other = measurePlan(left, 'right', EYE_DETAIL_DEFAULTS, 8);
  assert(other.strokes.length === planLeft.strokes.length && other.strokes.some((s, k) => s.pts.some((v, j) => v !== planLeft.strokes[k]!.pts[j])), 'another seed moves lashes and fibres, and draws as many');
  for (const plan of [planLeft, planRight]) for (const s of plan.strokes) {
    assert(s.pts.every(Number.isFinite) && s.press.every((p) => p === 1), 'finite points, no pressure');
    assert(s.width > 0 && s.opacity > 0 && s.opacity <= 1 && s.color.every((c) => c >= 0 && c <= 255), `a stroke of width ${s.width}, opacity ${s.opacity}`);
  }
});

await test('design: every stroke lies by its eye — the lashes above the lid, growing and turning toward the outer corner; the iris in the open eye', () => {
  // the lashes are the strokes made of three segments that end above the lid's edge: take the
  // widest of them (a lash's root) and its plan's last point
  // (a lash's root segment: four points, the main row's width, the lashes' hardness)
  const lashRoots = planLeft.strokes.filter((s) => s.width > 0.05 * left.iris.r && s.width < 0.082 * left.iris.r && s.hardness === 0.6 && s.pts.length === 8);
  assert(lashRoots.length === 16, `${lashRoots.length} lashes`);
  let turning = 0;
  for (let k = 0; k < lashRoots.length; k++) {
    const s = lashRoots[k]!;
    const tip = planLeft.strokes[planLeft.strokes.indexOf(s) + 2]!;
    const root = [s.pts[0]!, s.pts[1]!], end = [tip.pts[tip.pts.length - 2]!, tip.pts[tip.pts.length - 1]!];
    // above the lid's margin, never inside the eye, and rising: at least a third of its length
    const len = Math.hypot(end[0]! - root[0]!, end[1]! - root[1]!);
    assert(root[1]! < 512 && end[1] < root[1]! && root[1]! - end[1]! >= 0.3 * len, `lash ${k} from (${root.join(',')}) to (${end.map((v) => v.toFixed(1)).join(',')})`);
    assert(root[0]! > left.xa + 0.5 && root[0]! < left.xb - 0.5, `lash ${k} grows at x ${root[0]!.toFixed(1)}, past the lid's last read column`);
    // the left eye's outer corner is its left end: the lash runs up and, toward that end, left
    if (end[0]! < root[0]! - 0.5) turning++;
  }
  assert(turning >= 12, `${turning} lashes lean toward the outer corner`);  // the iris: every stroke inside the limbal ring's radius lies in the open eye
  let outside = 0, inIris = 0;
  const lowerAt = (x: number): number => left.lower[Math.max(0, Math.min(left.lower.length - 1, Math.round(x - 0.5 - left.xa)))]!;
  for (const s of planLeft.strokes) {
    // only what begins inside the open eye is the eye's own: the margin's band and line sit on the lid's
    // edge, and the lower lid's shade begins under its edge, over the iris's hidden bottom
    { const i0 = Math.max(0, Math.min(left.lid.length - 1, Math.round(s.pts[0]! - 0.5 - left.xa)));
      if (!(s.pts[1]! > left.lid[i0]! + 1 && s.pts[1]! < lowerAt(s.pts[0]!))) continue; }
    for (let j = 0; j < s.pts.length; j += 2) {
    const x = s.pts[j]!, y = s.pts[j + 1]!;
    if (Math.hypot(x - left.iris.cx, y - left.iris.cy) > left.iris.r + 1) continue;
    inIris++;
    const i = Math.max(0, Math.min(left.lid.length - 1, Math.round(x - 0.5 - left.xa)));
    if (!(y > left.lid[i]! && y < left.lower[i]! + 0.6)) outside++;
    }
  }
  assert(inIris > 50 && outside === 0, `${outside} of ${inIris} points of the iris below the lower lid or above the lid's edge`);
});

await test('design: a part turned off draws nothing of itself, and every stroke\'s weight follows strength', () => {
  const off: PortraitEyeDetailParams = { ...EYE_DETAIL_DEFAULTS, lashes: null, iris: null, crease: null, band: null, corner: { shadow: 0, pink: 0 } };
  const less = measurePlan(left, 'right', off).strokes;
  assert(less.length < planLeft.strokes.length * 0.6, `${less.length} strokes without the lashes, the iris, the crease, the band and the corners`);
  assert(!less.some((s) => s.hardness === 0.6), 'no lash left');
  const faint = measurePlan(left, 'right', { ...EYE_DETAIL_DEFAULTS, strength: 0.2 }).strokes;
  assert(faint.length === planLeft.strokes.length && faint.every((s, k) => Math.abs(s.opacity - Math.min(1, planLeft.strokes[k]!.opacity * 0.2)) < 1e-9), 'a fifth of the strength, a fifth of every opacity');
  assert(measurePlan(left, 'right', { ...EYE_DETAIL_DEFAULTS, strength: 0 }).strokes.length === 0, 'no strength, no stroke');
  // the pupil of an eye that could not read its own takes the other eye's
  const both = measurePlan(right, 'left', { ...EYE_DETAIL_DEFAULTS, pupilRatio: left.pupil.r / left.iris.r }).strokes;
  const pupil = (plan: FieldStrokePlan): number => plan.strokes.filter((s) => s.hardness === 0.6 && s.pts.length === 4 && Math.hypot(s.pts[0]! - right.iris.cx, s.pts[1]! - right.iris.cy) < 0.6).map((s) => s.width)[0] ?? 0;
  near(pupil({ strokes: both, stops: [], seeds: 0 }), pupil(planRight) * (left.pupil.r / left.iris.r) / 0.25, 0.05, 'the right pupil by the left eye\'s ratio');
});

// ---------------------------------------------------------------- the op ----
const TMP = mkdtempSync(join(tmpdir(), 'compo-detail-'));
function fresh(name: string): string {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  copyFileSync(`${HAND}/photo-base.png`, join(dir, 'images', 'photo.png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: W, height: H },
    layers: [{ id: 'paper', kind: 'solid', name: '画布底色', solid: { color: [244, 241, 236] } }, { id: 'photo', kind: 'image', name: '照片', imageFile: 'images/photo.png', visible: false }],
  }, null, 2) + '\n');
  return dir;
}
const parseOp: Op = { op: 'updateLayer', id: 'photo', patch: { faceParse: { W, H, rle: rleEncodeFaceParse(lab) } } };
const raw = (op: unknown): Op => op as Op;
const refuses = async (dir: string, ops: Op[], words: string): Promise<void> => {
  let message = '';
  try { await applyOps(dir, ops); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  assert(message.includes(words), `expected the refusal to say "${words}", got: ${message || 'nothing'}`);
};
/** where a layer's pixels are, as a box; null where it is empty */
async function paintedBox(dir: string, id: string): Promise<[number, number, number, number] | null> {
  const layer = loadProject(dir).manifest.layers.find((l) => l.id === id);
  assert(layer?.imageFile, `no image layer "${id}"`);
  const d = await rgba(join(dir, layer.imageFile));
  let x0 = W, y0 = H, x1 = -1, y1 = -1, n = 0;
  for (let i = 0; i < W * H; i++) if (d[i * 4 + 3] > 0) { n++; const x = i % W, y = (i - x) / W; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return n ? [x0, y0, x1, y1] : null;
}

await test('op: portraitDetail bakes one layer of the agent\'s — over the eyes and nowhere else — and writes what it measured', async () => {
  const dir = fresh('baked');
  await applyOps(dir, [parseOp]);
  await applyOps(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', bake: 'ts', seed: 11 })]);
  const m = loadProject(dir).manifest;
  const layer = m.layers[m.layers.length - 1]!;
  assert(m.layers.length === 3 && layer.id === 'detail' && layer.madeBy === 'agent' && layer.name === '照片·眼睛细部', `the layer on top, the agent's: ${JSON.stringify([m.layers.map((l) => l.id), layer.madeBy, layer.name])}`);
  assert(layer.strokes === undefined, 'a bake keeps the recipe, not the records');
  const recipe = layer.recipe!;
  assert(recipe.op === 'portraitDetail' && recipe.seed === 11 && recipe.params.source === 'photo' && recipe.params.bake === 'ts' && rerunIsExact(recipe), `the recipe: ${JSON.stringify({ op: recipe.op, seed: recipe.seed, bake: recipe.params.bake })}`);
  const measured = recipe.params.measured as Array<{ iris: { cx: number }; corners: unknown[]; pupil: { r: number; measured: boolean }; opening: number[] }>;
  assert(measured.length === 2 && near0(measured[0]!.iris.cx, left.iris.cx) && measured[0]!.opening.join() === '590,651' && measured[1]!.pupil.measured === false, `what was measured, kept for the record: ${JSON.stringify(measured.map((q) => q.opening))}`);
  const box = await paintedBox(dir, 'detail');
  assert(box, 'nothing painted');
  // the lashes run above the parse's piece, the wing past the outer corner, the lower lid's shade below it
  assert(box![0] >= boxes[0]![0] - 24 && box![2] <= boxes[1]![2] + 24 && box![1] >= boxes[0]![1] - 34 && box![3] <= boxes[0]![3] + 16, `painted over ${box!.join(',')} — the eyes are ${boxes.map((b) => b.join(',')).join(' | ')}`);
  // nothing between the eyes' neighbourhoods: the nose bridge takes no stroke
  const d = await rgba(join(dir, layer.imageFile!));
  let between = 0;
  for (let y = 470; y < 560; y++) for (let x = 668; x < 762; x++) if (d[(y * W + x) * 4 + 3] > 0) between++;
  assert(between === 0, `${between} px painted between the eyes`);
  let far = 0;
  for (let i = 0; i < W * H; i++) { const x = i % W, y = (i - x) / W; if (d[i * 4 + 3] > 0 && (y < 460 || y > 560 || x < 560 || x > 870)) far++; }
  assert(far === 0, `${far} px painted away from the eyes`);
});
function near0(a: number, b: number): boolean { return Math.abs(a - b) < 1e-9; }

await test('op: one eye when one is asked for; nothing where there is nothing to draw', async () => {
  const dir = fresh('one');
  await applyOps(dir, [parseOp]);
  await applyOps(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', eyes: 'right', bake: 'ts' })]);
  const box = await paintedBox(dir, 'detail');
  assert(box && box![0] > 700, `the right eye alone: painted over ${box?.join(',')}`);
  const none = fresh('none');
  await applyOps(dir, [parseOp]);
  await applyOps(none, [parseOp]);
  await applyOps(none, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', strength: 0, bake: 'ts' })]);
  assert((await paintedBox(none, 'detail')) === null, 'no strength, a transparent layer');
});

await test('op: the recipe re-runs to the same pixels', async () => {
  const dir = fresh('rerun');
  await applyOps(dir, [parseOp]);
  await applyOps(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', bake: 'ts', lashes: { count: 16, curl: 1.4 }, iris: { fibres: 1.6, glints: 0.6 }, liner: { wing: 2 }, name: 'mine' })]);
  const first = loadProject(dir).manifest.layers.find((l) => l.id === 'detail')!;
  const again = rerunBatch(first.recipe!, 'detail');
  assert(again.length === 1 && again[0]!.id === 'detail-again' && again[0]!.seed === 7 && again[0]!.measured === undefined && (again[0]!.lashes as Record<string, number>).count === 16 && (again[0]!.liner as Record<string, number>).wing === 2, `the re-run's op: ${JSON.stringify(again[0])}`);
  await applyOps(dir, again as Op[]);
  const second = loadProject(dir).manifest.layers.find((l) => l.id === 'detail-again')!;
  assert(sha(new Uint8Array(await rgba(join(dir, first.imageFile!)))) === sha(new Uint8Array(await rgba(join(dir, second.imageFile!)))), 'the re-run differs from the first');
});

await test('op: as records for the paint engine — every record whole, and the pixels the engine replays them to', async () => {
  const dir = fresh('records');
  await applyOps(dir, [parseOp]);
  await applyOps(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail' })]);
  const m = loadProject(dir).manifest;
  const layer = m.layers[m.layers.length - 1]!;
  assert(m.version >= 13 && Array.isArray(layer.strokes) && layer.strokes!.length > 400 && layer.recipe!.params.bake === undefined, `${layer.strokes?.length ?? 0} records, version ${m.version}, recipe bake ${JSON.stringify(layer.recipe!.params.bake)}`);
  for (const rec of layer.strokes!.slice(0, 50)) {
    const b = rec.brush as Record<string, unknown>;
    assert(typeof b.size === 'number' && b.size > 0 && typeof b.hardness === 'number' && Array.isArray(b.color) && b.color.length === 4 && b.color.every((v) => (v as number) >= 0 && (v as number) <= 1) && typeof b.opacity === 'number' && b.flow === 1 && b.spacing === 0.04 && b.pressure_size === true && rec.by === 'agent' && Array.isArray(rec.points) && rec.points.length >= 2 && rec.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.pressure === 1), `a record: ${JSON.stringify(rec).slice(0, 200)}`);
  }
  const engine = process.env.COMPO_NATIVE_ENGINE ?? join(process.cwd(), 'engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  if (!existsSync(engine)) { console.log('      (the native paint engine is not built: the records\' replay is not checked)'); return; }
  const box = await paintedBox(dir, 'detail');
  assert(box, 'the engine replayed nothing');
  // the engine narrows a stroke where the brush would; the plan thins by narrower segments, so the two ways agree in what they paint
  const dir2 = fresh('baked-for-compare');
  await applyOps(dir2, [parseOp]);
  await applyOps(dir2, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', bake: 'ts' })]);
  const a = await rgba(join(dir, 'images/detail.png')), b = await rgba(join(dir2, 'images/detail.png'));
  let paintedA = 0, paintedB = 0, both = 0;
  for (let i = 3; i < a.length; i += 4) { if (a[i]! > 8) paintedA++; if (b[i]! > 8) paintedB++; if (a[i]! > 8 && b[i]! > 8) both++; }
  assert(paintedA > 3000 && Math.abs(paintedA - paintedB) / Math.max(paintedA, paintedB) < 0.25 && both / Math.max(paintedA, paintedB) > 0.7, `the engine painted ${paintedA} px, the shared brush ${paintedB}, both ${both}`);
});

await test('op: what it refuses', async () => {
  const dir = fresh('refuse');
  await applyOps(dir, [parseOp]);
  await applyOps(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', bake: 'ts' })]);
  const before = loadProject(dir).manifest.layers.map((l) => l.id).join();
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', bake: 'ts' })], 'a layer "detail" already exists');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', bake: 'ts', above: 'nope' })], 'no layer "nope"');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'paper', id: 'other', bake: 'ts' })], 'must be an image layer');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', bake: 'gpu' })], 'bake must be true, "ts" or "native"');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', eyes: 'up' })], 'eyes must be "left", "right" or both');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', strength: 3 })], 'strength');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', lashes: { count: 3 } })], 'lashes.count');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', lashes: { inner: 0.5, outer: 0.2 } })], 'lashes.outer is shorter than lashes.inner');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', iris: { pupil: 0 } })], 'iris.pupil');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', liner: { wig: 1 } })], 'liner has no "wig"');
  await refuses(dir, [raw({ op: 'portraitDetail', source: 'photo', id: 'other', pupil: 2 })], 'pupil');
  assert(loadProject(dir).manifest.layers.map((l) => l.id).join() === before, 'a refused batch leaves the layers as they were');
  // a photo without the eyes in its parse: the op names what it needs
  const blind = lab.map((v) => (v === PARSE.eyeA || v === PARSE.eyeB ? PARSE.skin : v));
  const dir2 = fresh('blind');
  await applyOps(dir2, [{ op: 'updateLayer', id: 'photo', patch: { faceParse: { W, H, rle: rleEncodeFaceParse(blind) } } }]);
  await refuses(dir2, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', bake: 'ts' })], 'shows 0 eye pieces');
  const dir3 = fresh('noparse');
  await refuses(dir3, [raw({ op: 'portraitDetail', source: 'photo', id: 'detail', bake: 'ts' })], 'carries no faceParse');
});

// ---------------------------------------------------------------- the batch ----
const PARAMS: PaintedPortraitParams = { source: 'photo', ink: 'ink', id: 'painted', regions: { bottomProbe: [600, 840] } };
const layers = (): Array<{ id: string; faceParse?: unknown }> => [{ id: 'paper' }, { id: 'photo', faceParse: 1 }, { id: 'ink' }];

await test('batch: the detail comes last of what is painted, over the skin\'s strokes, with the batch\'s seed — off by ask, and never over an unglazed face', () => {
  const ops = paintedPortraitOps(PARAMS, layers());
  const at = ops.findIndex((o) => o.op === 'portraitDetail');
  assert(at === ops.length - 4 && ops.slice(at + 1).every((o) => o.op === 'portraitGlaze'), `the detail comes after everything painted, before the glazes that slip under the strokes: ${ops.map((o) => o.op).join(' ')}`);
  const last = ops[at]! as Record<string, unknown>;
  // the batch's ink is the paint engine's (2026-11-30, the owner's decision): an engine bake keeps the records on the layer
  assert(last.id === 'painted-detail' && last.above === 'painted-skin-strokes' && last.bake === 'native' && last.seed === 7 && last.source === 'photo', JSON.stringify(last));
  const knobs = paintedPortraitOps({ ...PARAMS, seed: 3, detail: { lashes: { count: 10, under: false }, strength: 1.2, iris: { bounce: false } } }, layers());
  const d = knobs.find((o) => o.op === 'portraitDetail') as Record<string, unknown>;
  assert(d.seed === 3 && d.strength === 1.2 && JSON.stringify(d.lashes) === JSON.stringify({ count: 10, under: false }) && JSON.stringify(d.iris) === JSON.stringify({ bounce: false }), `the knobs pass through: ${JSON.stringify(d)}`);
  assert(!paintedPortraitOps({ ...PARAMS, stages: { detail: false } }, layers()).some((o) => o.op === 'portraitDetail'), 'stages.detail false: none');
  assert(!paintedPortraitOps({ ...PARAMS, detail: false }, layers()).some((o) => o.op === 'portraitDetail'), 'detail false: none');
  assert(!paintedPortraitOps({ ...PARAMS, glaze: false, stages: { detail: false } }, layers()).some((o) => o.op === 'portraitDetail'), 'the line of 11-27: none');
  let message = '';
  try { paintedPortraitOps({ ...PARAMS, glaze: false, stages: { detail: true } }, layers()); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  assert(message.includes('no continuous face to sit on'), message);
  // over the jewellery, when there are any: above the features
  const jewels = paintedPortraitOps({ ...PARAMS, jewellery: { stones: [{ x: 1, y: 2, r: 1 }] } }, layers());
  assert((jewels.find((o) => o.op === 'portraitDetail') as Record<string, unknown>).above === 'painted-features', 'above the features when they are laid');
});

const total = passed + failed;
console.log(`\n${passed}/${total} passed${failed ? `, ${failed} FAILED` : ''}`);
rmSync(TMP, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
