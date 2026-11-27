/**
 * The painted portrait (the iteration list's §5). The hand-made run is the
 * reference: `demo/paint/*.ts` painted `demo/portrait.compo` over eleven
 * days; the kernels under `src/paint/portrait-*.ts` give the same
 * measurements from the same photo and the same parse. Checked here:
 *
 *   the four kernels against the hand-made run's tracked outputs — the
 *                     region masks, the tone curves and fields, the features
 *                     layer, the line art and its shadow
 *   the three ops     what they make, and what they refuse
 *   palette.curve     strokes take the tone layers' own recorded curve
 *   the command       the batch `compo painted-portrait` lays out
 *   the line, end to end — a clean project, one batch, and the task card's
 *                     numbers (cases/task-corpus/portrait-painted-001)
 *
 * The parse comes from the tracked label map, set on the photo as
 * `faceParse` stores one — so all of it runs without the model; only the
 * `faceParse { rect }` check itself needs the model installed.
 * Run: npx tsx test/painted-portrait.test.ts
 */
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { FORMAT_ID, FORMAT_VERSION, type Layer, type LayerRecipe } from '../src/types.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { faceParseAvailable } from '../src/ml-parse.js';
import { faceParseClassIds, faceParseClassNames, rleDecodeFaceParse, rleEncodeFaceParse } from '../src/paint/face-parse-core.js';
import { planPortraitRegions, PARSE } from '../src/paint/portrait-regions.js';
import { measurePortraitTone } from '../src/paint/portrait-tone.js';
import { paintPortraitFeatures, type PortraitJewellery } from '../src/paint/portrait-features.js';
import { reconcilePortraitInk } from '../src/paint/portrait-ink.js';
import { portraitPlatform } from '../src/portrait-node.js';
import { paintedPortraitOps, type PaintedPortraitInkRules, type PaintedPortraitParams } from '../src/painted-portrait.js';
import { reopenable, rerunBatch, rerunIsExact } from '../src/recipe.js';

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

const W = 1424, H = 1796, N = W * H;
const HAND = 'demo/portrait.compo/images';
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

async function rgba(file: string): Promise<Uint8ClampedArray> {
  const img = await loadImage(readFileSync(file));
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  return cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
}
/** an opaque gray PNG as a 0..1 plane (a compo mask: luma = reveal) */
async function planeOf(file: string): Promise<Float32Array> {
  const d = await rgba(file);
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) out[i] = d[i * 4] / 255;
  return out;
}
const hardDiff = (a: Float32Array, b: Float32Array): number => { let n = 0; for (let i = 0; i < N; i++) if ((a[i] > 0.5) !== (b[i] > 0.5)) n++; return n; };
const softDiff = (a: Float32Array, b: Float32Array): number => { let n = 0; for (let i = 0; i < N; i++) if (Math.abs(a[i] - b[i]) > 0.02) n++; return n; };
const meanDiff = (a: ArrayLike<number>, b: ArrayLike<number>, scale = 1): number => { let s = 0; for (let i = 0; i < N; i++) s += Math.abs(a[i] - b[i]); return (s / N) * scale; };

const photo = await rgba(`${HAND}/photo-base.png`);
/** the parse of the portrait photo: the tracked label map (a crop of the photo) set into the whole picture. `outside` is what the parser never saw — the hand-made run wrote 255 there, `faceParse` stores background (0). */
async function labels(outside: number): Promise<Uint8Array> {
  const crop = await rgba('demo/genesis-face/parse-labels.png');
  const cw = 1070, ch = 1260, X0 = 180, Y0 = 80;
  assert(crop.length === cw * ch * 4, `the tracked label map is ${cw}×${ch}`);
  const out = new Uint8Array(N).fill(outside);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) out[(y + Y0) * W + x + X0] = crop[(y * cw + x) * 4];
  return out;
}

type Box = [number, number, number, number];
// what the hand-made run read off this photo by eye, and the boxes its line-art rules skip
const JEWELLERY: PortraitJewellery = {
  stones: [{ x: 519, y: 627, r: 2.7 }, { x: 899, y: 647, r: 2.5 }],
  dangles: [[[897, 629], [899, 644]]],
  chain: { left: [[630, 986], [659, 1005], [719, 1068]], right: [[807, 986], [780, 1005], [727, 1068]], pendant: [723, 1068] },
};
const HUE_TINT: Box = [600, 990, 250, 130];
const INK_RULES: PaintedPortraitInkRules = {
  keep: [[449, 490, 545, 675], [880, 478, 962, 650]],
  remove: [[702, 578, 726, 648], [560, 984, 890, 1215]],
  jaw: { box: [560, 735, 870, 822], x: 706 },
};
const NOTCH: Box[] = [[462, 492, 512, 548], [878, 478, 926, 532]];

// the kernels, once, on the hand-made run's own inputs
const lab255 = await labels(255);
const handRegions = { skin: await planeOf(`${HAND}/skin.region.png`), hair: await planeOf(`${HAND}/hair.region.png`), cloth: await planeOf(`${HAND}/cloth.region.png`) };
const regions = planPortraitRegions(photo, lab255, W, H, { bottomProbe: [600, 840], notch: NOTCH });
const tone = measurePortraitTone(photo, lab255, W, H, regions);
const features = paintPortraitFeatures(portraitPlatform, photo, lab255, W, H, { jewellery: JEWELLERY, hueTint: HUE_TINT });
const ink = reconcilePortraitInk(portraitPlatform, await rgba(`${HAND}/ink-original.png`), photo, lab255, regions, W, H, regions.frame, INK_RULES);

await test('regions: the kernel gives the hand-made masks — no hard difference, the feather within a hair', () => {
  const mine = { skin: regions.skin, hair: regions.hair, cloth: regions.cloth };
  for (const key of ['skin', 'hair', 'cloth'] as const) {
    let over = 0;
    for (let i = 0; i < N; i++) if (Math.abs(mine[key][i] - handRegions[key][i]) > 0.5) over++;
    assert(over === 0, `${key}: ${over} px differ by more than 0.5`);
    // the two low-passes are not the same curve: a hair's width of the feather falls on different sides of the edge
    assert(hardDiff(mine[key], handRegions[key]) < 150, `${key}: ${hardDiff(mine[key], handRegions[key])} px fall on different sides of the mask edge`);
    assert(softDiff(mine[key], handRegions[key]) < N * 0.003, `${key}: ${softDiff(mine[key], handRegions[key])} px differ by more than 0.02`);
  }
  // the hair notch over each ear is a default when no box is given: a box over the top of each ear piece
  const auto = planPortraitRegions(photo, lab255, W, H, { bottomProbe: [600, 840] });
  assert(hardDiff(auto.skin, regions.skin) < 400 && hardDiff(auto.hair, regions.hair) < 400, `the default notch stands ${hardDiff(auto.skin, regions.skin)} / ${hardDiff(auto.hair, regions.hair)} px from the hand-made boxes`);
  // the photo is cut across the chest and at its two sides: every region ends on those lines
  assert(regions.frame?.bottom === 1275 && regions.frame.cutL === 240 && regions.frame.cutR === 1183, `frame ${JSON.stringify(regions.frame)}`);
  assert(planPortraitRegions(photo, lab255, W, H, { frame: 'none' }).frame === null, 'frame none leaves the frame unmeasured');
  let leaked = 0;
  for (const m of [regions.skin, regions.hair, regions.cloth]) for (let y = 1275; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x] > 0) leaked++;
  assert(leaked === 0, `${leaked} px of paint below the photo's bottom cut`);
});

await test('tone: the kernel measures the hand-made curves to the unit, and the same fields', async () => {
  const params = JSON.parse(readFileSync('demo/genesis-face/paint-params.json', 'utf8')) as Record<string, { levels: number[]; curve: number[][] }>;
  for (const key of ['cloth', 'hair', 'skin'] as const) {
    assert(tone[key].levels.join() === params[key].levels.join(), `${key}: stops ${tone[key].levels.join()} against the hand-made ${params[key].levels.join()}`);
    for (let k = 0; k < params[key].curve.length; k++) for (let c = 0; c < 3; c++) {
      assert(Math.abs(tone[key].colors[k][c] - params[key].curve[k][c]) <= 1.01, `${key} stop ${k}, channel ${c}: ${tone[key].colors[k][c]} against the hand-made ${params[key].curve[k][c]}`);
    }
    const handField = await planeOf(`${HAND}/${key}.field.png`);
    const handLuma = Float32Array.from(handField, (v) => v * 255); // the plane reader gives 0..1; the field is 0..255
    assert(meanDiff(tone[key].field, handLuma) < 0.8, `${key} field: mean ${meanDiff(tone[key].field, handLuma).toFixed(2)}/255 from the hand-made`);
    for (let k = 1; k < tone[key].levels.length; k++) {
      const handRamp = await planeOf(`${HAND}/${key}.t${k}.png`);
      assert(meanDiff(tone[key].ramps[k - 1], handRamp, 255) < 2, `${key} stop ${k}'s mask: mean ${meanDiff(tone[key].ramps[k - 1], handRamp, 255).toFixed(2)}/255 from the hand-made`);
    }
  }
  assert(tone.blush, 'the skin gets its blush');
  const handBlush = await planeOf(`${HAND}/skin.blush.png`);
  assert(meanDiff(tone.blush!.mask, handBlush) < 0.5, `blush: mean ${meanDiff(tone.blush!.mask, handBlush).toFixed(2)}/255`);
  // the skin field is not the photo's own shading at the features: inside an
  // eye the photo is dark, and the field is the skin around it — filled the
  // same way as the hand-made run's
  const handSkin = Float32Array.from(await planeOf(`${HAND}/skin.field.png`), (v) => v * 255);
  let eye = 0, eyeDiff = 0, photoDark = 0;
  for (let i = 0; i < N; i++) if (lab255[i] === PARSE.eyeA || lab255[i] === PARSE.eyeB) {
    eye++;
    eyeDiff += Math.abs(tone.skin.field[i] - handSkin[i]);
    if (0.299 * photo[i * 4] + 0.587 * photo[i * 4 + 1] + 0.114 * photo[i * 4 + 2] < 90) photoDark++;
  }
  assert(eye > 2000 && photoDark > eye * 0.5, `the eyes are dark in the photo (${photoDark} of ${eye} px)`);
  // inside the features both the numerator and the denominator of the
  // normalized average are small, and the hand-made low-pass carried an
  // 8-bit quantization: there the two fields differ by a few levels (the
  // features layer covers it); measured, the bound is twice what it is today
  assert(eyeDiff / eye < 8, `inside the eyes the field differs from the hand-made by ${(eyeDiff / eye).toFixed(2)}/255 on average`);
});

await test('features: the kernel paints the hand-made features layer', async () => {
  const ref = await rgba(`${HAND}/p-features.png`);
  let hard = 0, soft = 0, rgb = 0, n = 0, painted = 0;
  for (let i = 0; i < N; i++) {
    const a = ref[i * 4 + 3], b = features.rgba[i * 4 + 3];
    if (Math.abs(a - b) > 32) hard++;
    if (Math.abs(a - b) > 2) soft++;
    if (b > 0) painted++;
    if (a > 128 && b > 128) { for (let c = 0; c < 3; c++) rgb += Math.abs(ref[i * 4 + c] - features.rgba[i * 4 + c]); n++; }
  }
  assert(hard === 0, `${hard} px differ in opacity by more than 32`);
  assert(soft < 1500, `${soft} px differ in opacity by more than 2`);
  assert(rgb / (3 * Math.max(1, n)) < 1.5, `mean colour difference where both are opaque: ${(rgb / (3 * Math.max(1, n))).toFixed(2)}`);
  assert(painted > 40000, `${painted} px painted`);
  // both eyes were measured, the lips were read off the redness, and the
  // jewellery points were painted as given
  assert(features.notes.filter((line) => line.startsWith('eye at (')).length === 2, features.notes.join('\n'));
  assert(features.notes.some((line) => line.startsWith('lips: x 654..776')), features.notes.join('\n'));
  const at = (px: { rgba: Uint8ClampedArray }, x: number, y: number): number => px.rgba[(y * W + x) * 4 + 3];
  assert(at(features, 519, 627) > 200 && at(features, 899, 647) > 200, 'the two studs');
  assert(at(features, 723, 1088) > 200, 'the pendant');
  // without the jewellery nothing of it is painted — it is a parameter, never a default
  const bare = paintPortraitFeatures(portraitPlatform, photo, lab255, W, H);
  assert(at(bare, 723, 1088) === 0 && at(bare, 899, 647) < 40, 'no pendant, no studs, without the points');
  const noEyes = paintPortraitFeatures(portraitPlatform, photo, lab255, W, H, { features: { eyes: false } });
  assert(!noEyes.notes.some((line) => line.startsWith('eye at (')), 'eyes off: none analysed');
});

await test('ink: the kernel gives the hand-made line art and the same under-jaw shadow', async () => {
  const ref = await rgba(`${HAND}/line-art.png`);
  let on = 0, refOn = 0, rgb = 0, n = 0;
  for (let i = 0; i < N; i++) {
    if (ink.rgba[i * 4 + 3] > 40) on++;
    if (ref[i * 4 + 3] > 40) refOn++;
    if (ink.rgba[i * 4 + 3] > 128 && ref[i * 4 + 3] > 128) { for (let c = 0; c < 3; c++) rgb += Math.abs(ref[i * 4 + c] - ink.rgba[i * 4 + c]); n++; }
  }
  assert(Math.abs(on - refOn) < refOn * 0.05, `${on} px of ink against the hand-made ${refOn}`);
  assert(rgb / (3 * Math.max(1, n)) < 1, `mean ink colour difference: ${(rgb / (3 * Math.max(1, n))).toFixed(2)}`);
  assert(ink.shadow, 'the under-jaw shadow is laid');
  const refShadow = await rgba(`${HAND}/p-jaw-shadow.png`);
  let shadowDiff = 0;
  for (let i = 0; i < N; i++) if (Math.abs(ink.shadow![i * 4 + 3] - refShadow[i * 4 + 3]) > 2) shadowDiff++;
  assert(shadowDiff === 0, `${shadowDiff} px of the shadow differ by more than 2`);
  assert(ink.notes.some((line) => line.startsWith('jaw line tracked over x 586..839')), ink.notes.join('\n'));
  // with no ink at all there is no jaw line to hang a shadow on — and the
  // silhouette and the neckline are still drawn
  const none = reconcilePortraitInk(portraitPlatform, new Uint8ClampedArray(N * 4), photo, lab255, regions, W, H, regions.frame, INK_RULES);
  assert(none.shadow === null, 'no jaw line in the ink, no shadow');
  let silhouette = 0;
  for (let i = 0; i < N; i++) if (none.rgba[i * 4 + 3] > 40) silhouette++;
  assert(silhouette > 3000, `with no ink at all the silhouette and the neckline are still drawn (${silhouette} px)`);
});

// ---------------------------------------------------------------- the ops ----
const TMP = mkdtempSync(join(tmpdir(), 'compo-portrait-'));
/** a clean project: the paper, the photo (hidden), and the original line art */
function fresh(name: string): string {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  copyFileSync(`${HAND}/photo-base.png`, join(dir, 'images', 'photo.png'));
  copyFileSync(`${HAND}/ink-original.png`, join(dir, 'images', 'ink.png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: W, height: H },
    layers: [
      { id: 'paper', kind: 'solid', name: '画布底色', solid: { color: [244, 241, 236] } },
      { id: 'photo', kind: 'image', name: '照片', imageFile: 'images/photo.png', visible: false },
      { id: 'ink', kind: 'image', name: '线稿原稿', imageFile: 'images/ink.png' },
    ],
  }, null, 2) + '\n');
  return dir;
}
const parseOp = (lab: Uint8Array): Op => ({ op: 'updateLayer', id: 'photo', patch: { faceParse: { W, H, rle: rleEncodeFaceParse(lab) } } });
const PARAMS: PaintedPortraitParams = {
  source: 'photo', ink: 'ink', id: 'painted', regions: { bottomProbe: [600, 840] },
  jewellery: JEWELLERY, hueTint: HUE_TINT, inkRules: INK_RULES,
};
const lab0 = await labels(0);
/** the layer list of a project that has not been painted yet */
const freshLayers = (): Array<{ id: string; faceParse?: unknown }> => [{ id: 'paper' }, { id: 'photo' }, { id: 'ink' }];

/** the command's batch applied to a clean project — the line, end to end */
const painted = (async () => {
  const dir = fresh('painted');
  await applyOps(dir, [parseOp(lab0)]);
  const ops = paintedPortraitOps(PARAMS, loadProject(dir).manifest.layers);
  const report = await applyOps(dir, ops);
  return { dir, ops, report };
})();

/** an op as a client's JSON would send it — the checks are for untyped input */
const raw = (op: unknown): Op => op as Op;
const refuses = async (dir: string, ops: Op[], words: string): Promise<void> => {
  let message = '';
  try { await applyOps(dir, ops); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  assert(message.includes(words), `expected the refusal to say "${words}", got: ${message || 'nothing'}`);
};

await test('the command repaints the portrait from a clean project — one batch — and the card\'s numbers pass', async () => {
  const { dir, ops, report } = await painted;
  assert(ops.length === 10 && report.applied === 10, `${report.applied} of ${ops.length} ops applied`);
  const png = await renderProjectPng(loadProject(dir));
  const card = join(TMP, 'card');
  cpSync('cases/task-corpus/portrait-painted-001/materials', join(card, 'materials'), { recursive: true });
  writeFileSync(join(card, 'deliverable.png'), png);
  const run = spawnSync(process.execPath, [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/task-accept-portrait-painted001.ts', card], { encoding: 'utf8' });
  const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  for (const line of out.split('\n')) if (/mean|VERDICT/.test(line)) console.log(`      ${line.trim()}`);
  assert(run.status === 0 && out.includes('VERDICT PASS'), `the card's instrument refused the op-painted portrait:\n${out}`);
});

await test('the stack the batch makes: tones, strokes, features, the line art — in order, every layer the agent\'s', async () => {
  const { dir } = await painted;
  const layers = loadProject(dir).manifest.layers;
  const ids = layers.map((l) => l.id);
  const at = (id: string): number => { const i = ids.indexOf(id); assert(i >= 0, `no layer "${id}"`); return i; };
  // bottom to top: the photo, the original ink, the regions' tones each
  // followed by its strokes, the blush, the skin strokes, the features, the
  // shadow, the line
  const order = ['photo', 'ink', 'painted-cloth', 'painted-cloth-t1', 'painted-cloth-t2', 'painted-cloth-strokes', 'painted-hair', 'painted-hair-t5', 'painted-hair-strokes',
    'painted-skin', 'painted-skin-t5', 'painted-skin-blush', 'painted-skin-strokes', 'painted-features', 'painted-ink-shadow', 'painted-ink'];
  for (let k = 1; k < order.length; k++) assert(at(order[k]) > at(order[k - 1]), `"${order[k]}" must lie above "${order[k - 1]}"`);
  // the hidden helpers lie under the painting, out of its way
  for (const id of ['painted-cloth-field', 'painted-hair-field', 'painted-skin-field', 'painted-skin-dabs']) {
    assert(at(id) > at('ink') && at(id) < at('painted-cloth'), `"${id}" lies between the original ink and the painting`);
  }
  const get = (id: string): Layer => { const l = layers.find((x) => x.id === id); assert(l, `no layer "${id}"`); return l; };
  assert(get('painted-cloth').kind === 'solid' && get('painted-cloth').mask?.file === 'images/painted-cloth.region.png', 'the cloth is a flat colour under its region');
  assert(get('painted-cloth-t1').kind === 'solid' && get('painted-cloth-t1').clipTo === 'painted-cloth', 'a tone stop is a flat colour clipped to its base');
  assert(get('painted-cloth-t2').mask?.file === 'images/painted-cloth-t2.mask.png', 'a tone stop\'s mask is the ramp between two stops');
  for (const id of ['painted-cloth-strokes', 'painted-hair-strokes', 'painted-skin-strokes']) {
    const l = get(id);
    assert(l.kind === 'image' && l.clipTo === id.replace(/-strokes$/, '') && l.opacity !== undefined && l.opacity < 1, `${id}: an image layer clipped to its region, at its own opacity`);
  }
  assert(get('painted-ink').opacity === 0.56 && get('ink').visible === false, 'the reconciled lines take the original\'s place at the line layer\'s opacity');
  assert(sha(readFileSync(join(dir, 'images', 'ink.png'))) === sha(readFileSync(`${HAND}/ink-original.png`)), 'the original line art is read, never written');
  for (const id of ['painted-cloth-field', 'painted-hair-field', 'painted-skin-field', 'painted-skin-dabs']) {
    const l = get(id);
    assert(l.kind === 'image' && l.visible === false && l.imageFile === `images/${id}.png`, `${id}: a hidden layer the stroke stage reads`);
  }
  for (const l of layers) if (l.id.startsWith('painted-')) assert(l.madeBy === 'agent', `${l.id} is recorded as the agent's`);
  assert(get('ink').madeBy === undefined, 'the original ink is nobody\'s rewrite: its record is as it was');
  // the skin takes no stroke on the features: the dab layer is clear of them and open on the forehead
  const dabs = await rgba(join(dir, 'images', 'painted-skin-dabs.png'));
  let onFeature = 0;
  for (let i = 0; i < N; i++) {
    const c = lab0[i];
    if (c === PARSE.browA || c === PARSE.browB || c === PARSE.eyeA || c === PARSE.eyeB || c === PARSE.lipUpper || c === PARSE.lipLower) onFeature += dabs[i * 4 + 3];
  }
  assert(onFeature === 0, `the dab layer reveals ${onFeature} over the features`);
  assert(dabs[(470 * W + 715) * 4 + 3] > 200, '…and the forehead');
});

await test('every layer carries its recipe; the strokes take the tone layers\' own curve; a re-run gives the same pixels', async () => {
  const { dir, report } = await painted;
  const layers = loadProject(dir).manifest.layers;
  const made = layers.filter((l) => report.touched.includes(l.id) && l.id.startsWith('painted-'));
  assert(made.length === 26, `${made.length} layers made`);
  for (const l of made) {
    const recipe: LayerRecipe = l.recipe!;
    assert(recipe && typeof recipe.op === 'string' && recipe.by === 'agent' && typeof recipe.at === 'number', `${l.id}: no recipe`);
    assert(rerunIsExact(recipe), `${l.id}: its recipe re-runs exactly — it reads other layers`);
    const [again] = rerunBatch(recipe, l.id) as Array<Record<string, unknown>>;
    assert(again.op === recipe.op && again.id === `${l.id}-again`, `${l.id}: the re-run goes to a new id`);
    assert(reopenable(recipe) === null, `${l.id}: no dialog reopens this recipe — the record is what the editor shows`);
  }
  const params = (id: string): Record<string, unknown> => layers.find((l) => l.id === id)!.recipe!.params as Record<string, unknown>;
  for (const region of ['cloth', 'hair', 'skin'] as const) {
    const stroke = params(`painted-${region}-strokes`);
    assert((stroke.palette as { curve?: string }).curve === `painted-${region}`, `the ${region} strokes name the ${region} tone layer's curve`);
    const stops = (stroke.palette as { stops: Array<{ level: number; color: number[] }> }).stops;
    const curve = ((params(`painted-${region}`).curve as Record<string, Array<{ level: number; color: number[] }>>)[region]);
    assert(stops.length === curve.length && stops.every((s, k) => s.level === curve[k].level && s.color.every((v, c) => Math.abs(v - curve[k].color[c]) <= 1)), `the ${region} strokes lie in the very colours under them`);
    assert(params(`painted-${region}`).source === 'photo', 'the tone recipe names what it measured');
    const [again] = rerunBatch(layers.find((l) => l.id === `painted-${region}`)!.recipe!, `painted-${region}`) as Array<Record<string, unknown>>;
    assert(!('curve' in again) && again.id === `painted-${region}-again`, 'a re-run measures its curve again — the recorded one is left out of the batch');
  }
  assert(params('painted-skin-strokes').toneBelow === 150 && (params('painted-skin-strokes').mask as { layer: string }).layer === 'painted-skin-dabs', 'the skin strokes keep clear of creases and of the features');
  assert(params('painted-features').jewellery !== undefined && Array.isArray(params('painted-features').hueTint), 'the features recipe keeps the points read off the photo');
  assert(layers.find((l) => l.id === 'painted-ink-shadow')!.recipe!.part === 'shadow', 'the shadow is the line op\'s second layer');
  // re-running from the project as it is: the same pixels, byte for byte.
  // A recipe of several layers (the line op makes the lines and their
  // shadow) is re-run whole, whichever of its layers it is read from.
  for (const [id, againId] of [['painted-features', 'painted-features-again'], ['painted-ink', 'painted-ink-again'], ['painted-ink-shadow', 'painted-ink-shadow-again-shadow']] as const) {
    const source = layers.find((l) => l.id === id)!;
    await applyOps(dir, rerunBatch(source.recipe!, id) as Op[]);
    const again = loadProject(dir).manifest.layers.find((l) => l.id === againId);
    assert(again, `no layer "${againId}" after the re-run`);
    assert(sha(readFileSync(join(dir, again.imageFile!))) === sha(readFileSync(join(dir, source.imageFile!))), `${id}: the re-run differs from its first run`);
  }
});

await test('the ops refuse what they cannot do, and a refused batch leaves the stack and its files as they were', async () => {
  const { dir } = await painted;
  const before = readFileSync(join(dir, 'manifest.json'), 'utf8');
  const images = join(dir, 'images');
  const filesBefore = readdirSync(images).sort().join();
  await refuses(dir, [{ op: 'portraitTone', source: 'photo', id: 'painted' }], 'already exists');
  await refuses(dir, [{ op: 'portraitTone', source: 'photo', id: 'painted-cloth' }], 'already exists');
  await refuses(dir, [{ op: 'portraitTone', source: 'photo', id: 'elsewhere', levels: { skin: [200, 100, 150] } }], 'must ascend');
  await refuses(dir, [{ op: 'portraitTone', source: 'photo', id: 'elsewhere', levels: { skin: [128] } }], '2..12');
  await refuses(dir, [raw({ op: 'portraitTone', source: 'photo', id: 'elsewhere', regions: { snapstep: 3 } })], 'regions has no "snapstep"');
  await refuses(dir, [{ op: 'portraitTone', source: 'photo', id: 'elsewhere', regions: { smooth: -1 } }], 'regions.smooth must be a number');
  await refuses(dir, [raw({ op: 'portraitTone', source: 'photo', id: 'elsewhere', regions: { frame: 'maybe' } })], 'regions.frame must be');
  await refuses(dir, [{ op: 'portraitTone', source: 'photo', id: 'elsewhere', regions: { bottomProbe: [900, 300] } }], 'widen to the right');
  await refuses(dir, [raw({ op: 'portraitTone', source: 'photo', id: 'elsewhere', blush: { opacity: 2 } })], 'blush.opacity must be a number 0..1');
  await refuses(dir, [raw({ op: 'portraitTone', source: 'photo', id: 'elsewhere', skinSigma: 'wide' })], 'skinSigma must be a number');
  await refuses(dir, [{ op: 'portraitTone', source: 'paper', id: 'elsewhere' }], 'must be an image layer');
  await refuses(dir, [{ op: 'portraitTone', source: 'nobody', id: 'elsewhere' }], 'no layer "nobody"');
  await refuses(dir, [raw({ op: 'portraitFeatures', source: 'photo', id: 'elsewhere', jewellery: { stones: [{ x: 1 }] } })], 'jewellery.stones[0].y must be a number');
  await refuses(dir, [{ op: 'portraitFeatures', source: 'photo', id: 'elsewhere', jewellery: { chain: { left: [[1, 2]], right: [[3, 4]], pendant: [5, 6] } } }], 'chain.left must be 2..8 points');
  await refuses(dir, [{ op: 'portraitFeatures', source: 'photo', id: 'elsewhere', hueTint: [1300, 990, 250, 130] }], 'runs past the');
  await refuses(dir, [raw({ op: 'portraitFeatures', source: 'photo', id: 'elsewhere', features: { brows: 'yes' } })], 'features must be');
  await refuses(dir, [{ op: 'portraitInk', source: 'photo', ink: 'paper', id: 'elsewhere' }], 'ink "paper" must be an image layer');
  await refuses(dir, [{ op: 'portraitInk', source: 'photo', ink: 'ink', id: 'elsewhere', jaw: { box: [560, 735, 870, 822], x: 10 } }], 'lies outside jaw.box');
  await refuses(dir, [{ op: 'portraitInk', source: 'photo', ink: 'ink', id: 'elsewhere', remove: [[10, 20, 5, 30]] }], 'is empty');
  await refuses(dir, [{ op: 'portraitInk', source: 'photo', ink: 'ink', id: 'elsewhere', opacity: 1.5 }], 'opacity must be a number 0..1');
  await refuses(dir, [{ op: 'portraitFeatures', source: 'photo', id: 'painted-skin-t1' }], 'already exists');
  await refuses(dir, [{ op: 'fieldStrokes', source: 'painted-skin-field', id: 'elsewhere', palette: { curve: 'painted-features' } }], 'carries no tone curve');
  await refuses(dir, [{ op: 'fieldStrokes', source: 'painted-skin-field', id: 'elsewhere', palette: { curve: 'nobody' } }], 'names no layer');
  await refuses(dir, [{ op: 'fieldStrokes', source: 'painted-skin-field', id: 'elsewhere', palette: { curve: 'painted-skin', bands: 3 } }], 'either a tone layer');
  // the stack and its files are as they were
  assert(readFileSync(join(dir, 'manifest.json'), 'utf8') === before, 'a refused batch changed manifest.json');
  assert(readdirSync(images).sort().join() === filesBefore, 'a refused batch left files behind');
  // a photo without a parse: the op says how to get one
  const bare = fresh('unparsed');
  await refuses(bare, [{ op: 'portraitTone', source: 'photo', id: 'painted' }], 'carries no faceParse — run faceParse on it first');
});

await test('the command lays the batch out: what runs, what reads what, and what is left out', async () => {
  const { ops } = await painted;
  const layers = loadProject((await painted).dir).manifest.layers;
  // the photo carries a parse and no box is asked for: none is run again
  const again = paintedPortraitOps(PARAMS, layers);
  assert(again.length === 10 && !again.some((o) => o.op === 'faceParse'), 'already parsed: 10 ops, no parse');
  assert(paintedPortraitOps({ ...PARAMS, parseRect: [180, 80, 1070, 1260] }, layers)[0]?.op === 'faceParse', 'a box runs the parse');
  // no line art: no line stage, and nothing is hidden
  const noInk = paintedPortraitOps({ ...PARAMS, ink: undefined }, layers);
  assert(!noInk.some((o) => o.op === 'portraitInk') && !noInk.some((o) => o.op === 'updateLayer' && o.id === 'ink'), 'no line art, no line stage');
  // the original stays visible when asked
  assert(!paintedPortraitOps({ ...PARAMS, keepInkVisible: true }, layers).some((o) => o.op === 'updateLayer' && o.id === 'ink'), 'keepInkVisible leaves the original showing');
  // stages off: what follows sits on what is top of the skin's group
  const above = (o: Op | undefined): string | null | undefined => (o as { above?: string | null } | undefined)?.above;
  const noStrokes = paintedPortraitOps({ ...PARAMS, stages: { strokes: false } }, layers);
  assert(!noStrokes.some((o) => o.op === 'fieldStrokes') && above(noStrokes.find((o) => o.op === 'portraitFeatures')) === 'painted-skin-blush', 'without strokes the features go above the blush');
  const noFeatures = paintedPortraitOps({ ...PARAMS, stages: { features: false } }, layers);
  assert(above(noFeatures.find((o) => o.op === 'portraitInk')) === 'painted-skin-strokes', 'without features the lines go above the skin strokes');
  // a stroke layer hangs after the last visible layer of its region
  for (const [region, top] of [['cloth', 'painted-cloth-t2'], ['hair', 'painted-hair-t5'], ['skin', 'painted-skin-blush']] as const) {
    assert(above(again.find((o) => o.op === 'fieldStrokes' && o.id === `painted-${region}-strokes`)) === top, `the ${region} strokes hang after ${top}`);
  }
  // every op's input is a layer the batch makes or the project has
  const have = new Set(layers.map((l) => l.id));
  for (const o of paintedPortraitOps({ ...PARAMS, parseRect: [180, 80, 1070, 1260] }, freshLayers())) {
    if ('id' in o) have.add(String(o.id));
    for (const key of ['source', 'ink', 'above'] as const) {
      const id = (o as Record<string, unknown>)[key];
      if (typeof id === 'string') assert(have.has(id), `${o.op} reads "${id}" before it exists`);
    }
    const mask = (o as { mask?: { layer: string } }).mask?.layer;
    if (mask) assert(have.has(mask), `${o.op} reads the region "${mask}" before it exists`);
  }
  // the layout is the same every time
  assert(JSON.stringify(ops) === JSON.stringify(again), 'the layout is the same every time');
  assert(JSON.stringify(paintedPortraitOps({ ...PARAMS, parseRect: [180, 80, 1070, 1260] }, layers).slice(1)) === JSON.stringify(again), 'a box only adds the parse in front');
  // what it refuses to lay
  const bad = (p: PaintedPortraitParams, words: string): void => {
    let message = '';
    try { paintedPortraitOps(p, layers); } catch (e) { message = e instanceof Error ? e.message : String(e); }
    assert(message.includes(words), `expected "${words}", got: ${message || 'nothing'}`);
  };
  bad({ ...PARAMS, source: 'nobody' }, 'no layer "nobody"');
  bad({ ...PARAMS, ink: 'nobody' }, 'no layer "nobody" for the line art');
  bad({ ...PARAMS, above: 'nobody' }, 'no layer "nobody" for above');
  bad({ ...PARAMS, id: 'two words' }, 'id must be letters');
  bad({ ...PARAMS, source: '' }, 'name the photo layer');
  // the stroke presets are what the stroke round measured
  const skin = again.find((o) => o.op === 'fieldStrokes' && o.id === 'painted-skin-strokes') as Record<string, unknown>;
  assert(skin.toneBelow === 150 && skin.spacing === 5 && (skin.mask as { layer: string }).layer === 'painted-skin-dabs', 'the skin strokes keep clear of creases and of the features');
});
await test('the class names of a parse follow the labels the model really writes', () => {
  // measured against the overlay: 12 the upper lip, 13 the lower, 14 the neck, 16 the cloth, 17 the hair
  assert(JSON.stringify(faceParseClassIds('uLip')) === '[12]' && JSON.stringify(faceParseClassIds('lLip')) === '[13]', 'the lips');
  assert(JSON.stringify(faceParseClassIds('neck')) === '[14]' && JSON.stringify(faceParseClassIds('cloth')) === '[16]' && JSON.stringify(faceParseClassIds('hair')) === '[17]', 'neck, cloth, hair');
  // a name that means several labels
  assert(JSON.stringify(faceParseClassIds('mouth')) === '[11,12,13]' && JSON.stringify(faceParseClassIds('lips')) === '[12,13]', 'the whole mouth');
  assert(JSON.stringify(faceParseClassIds('EarL')) === '[8]' && JSON.stringify(faceParseClassIds(3)) === '[3]' && faceParseClassIds('smile') === null && faceParseClassIds(99) === null, 'aliases, a raw label, and what names nothing');
  for (const name of faceParseClassNames()) assert(faceParseClassIds(name) !== null, `${name} is listed but does not resolve`);
  assert(faceParseClassNames().includes('mouth') && faceParseClassNames().includes('lips'), 'the unions are listed');
});

await test('setMask faceParse: "mouth" reveals both lips of a parse — the old name took the upper lip alone', async () => {
  const dir = fresh('classes');
  await applyOps(dir, [parseOp(lab0)]);
  await applyOps(dir, [
    { op: 'importImage', as: 'wash', fill: { width: W, height: H, background: '#000000' } },
    { op: 'addLayer', layer: { id: 'wash', kind: 'image', imageFile: 'images/wash.png' } },
    { op: 'setMask', id: 'wash', faceParse: { from: 'photo', classes: ['mouth'] } },
  ]);
  const mask = await rgba(join(dir, 'images', 'wash.mask.png'));
  const total = (cls: number): number => { let n = 0; for (let i = 0; i < N; i++) if (lab0[i] === cls) n++; return n; };
  let upper = 0, lower = 0, skin = 0;
  for (let i = 0; i < N; i++) {
    if (mask[i * 4] < 128) continue;
    if (lab0[i] === PARSE.lipUpper) upper++;
    else if (lab0[i] === PARSE.lipLower) lower++;
    else if (lab0[i] === PARSE.skin) skin++;
  }
  assert(upper >= total(PARSE.lipUpper) * 0.98 && lower >= total(PARSE.lipLower) * 0.98, `the mask holds ${upper} upper-lip and ${lower} lower-lip px of ${total(PARSE.lipUpper)} / ${total(PARSE.lipLower)}`);
  assert(skin < N * 0.002, `${skin} px of skin revealed by "mouth"`);
});

if (faceParseAvailable('models')) {
  await test('faceParse { rect } parses the box and sets it back in place — the same labels the hand-made run stored', async () => {
    const dir = fresh('box');
    await applyOps(dir, [{ op: 'faceParse', id: 'photo', rect: [180, 80, 1070, 1260] }]);
    const fp = loadProject(dir).manifest.layers.find((l) => l.id === 'photo')!.faceParse as { W: number; H: number; rle: number[] };
    assert(fp.W === W && fp.H === H, 'the stored map covers the whole layer');
    const stored = rleDecodeFaceParse(fp.rle, fp.W, fp.H)!;
    let different = 0;
    for (let i = 0; i < N; i++) if (stored[i] !== lab0[i]) different++;
    assert(different === 0, `${different} px of the box parse differ from the hand-made run's label map`);
    await refuses(dir, [{ op: 'faceParse', id: 'photo', rect: [0, 0, 5000, 10] }], 'whole pixels inside the');
    // the whole-photo parse is the poorer one: the brows and an ear go missing, and the hair swallows a shoulder
    const whole = fresh('whole');
    await applyOps(whole, [{ op: 'faceParse', id: 'photo' }]);
    const w = rleDecodeFaceParse((loadProject(whole).manifest.layers.find((l) => l.id === 'photo')!.faceParse as { rle: number[] }).rle, W, H)!;
    let earA = 0, boxEarA = 0, shoulder = 0, boxShoulder = 0;
    for (let i = 0; i < N; i++) {
      if (lab0[i] === PARSE.earA) boxEarA++;
      if (w[i] === PARSE.earA) earA++;
      if (w[i] === PARSE.cloth && i % W < 400) shoulder++;
      if (lab0[i] === PARSE.cloth && i % W < 400) boxShoulder++;
    }
    // label 7 spans both ears in the box parse; whole-photo it all but vanishes (17 px of 9586)
    assert(earA < boxEarA * 0.05 && shoulder === 0 && boxShoulder > 4000, `whole-photo: ${earA} px of label 7 against the box's ${boxEarA}; ${shoulder} px of the left shoulder against the box's ${boxShoulder}`);
  });
} else {
  console.log('  skip faceParse { rect } — model not installed');
}

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(`\npainted-portrait: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
