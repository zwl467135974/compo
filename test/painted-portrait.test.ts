/**
 * The painted portrait (the iteration list's §5). The hand-made run is the
 * reference: `demo/paint/*.ts` painted `demo/portrait.compo` over eleven
 * days; the kernels under `src/paint/portrait-*.ts` give the same
 * measurements from the same photo and the same parse. Checked here:
 *
 *   the four kernels against the hand-made run's tracked outputs — the
 *                     region masks, the tone curves and fields, the features
 *                     layer, the line art and its shadow
 *   the four ops     what they make, and what they refuse
 *   the glaze         values and tints reproduce the photo's smoothed colour
 *   palette.curve     strokes take the tone layers' own recorded curve
 *   the command       the batch `compo painted-portrait` lays out — every
 *                     region glazed (2026-11-29), the skin glazed alone,
 *                     and the line of 11-27 without the glaze
 *   the line, end to end — a clean project, one batch, and the task card's
 *                     numbers (cases/task-corpus/portrait-painted-001)
 *   the runner        the editor's way: the same batch laid on a stack
 *                     without the op channel's disk (src/paint/portrait-run.ts),
 *                     its strokes baked through the engine's wasm shell —
 *                     the op channel's files, byte for byte
 *
 * The parse comes from the tracked label map, set on the photo as
 * `faceParse` stores one — so all of it runs without the model; only the
 * `faceParse { rect }` check itself needs the model installed. The strokes
 * are the paint engine's (the batch's `bake: "native"`, 2026-11-30): the op
 * channel needs the native engine built, the runner's tests the wasm shell.
 * Run: npx tsx test/painted-portrait.test.ts
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
import { planPortraitGlaze, type PortraitGlazeParams } from '../src/paint/portrait-glaze.js';
import { erode, gaussBlur, normalizedBlur } from '../src/paint/portrait-fields.js';
import { measurePortraitTone } from '../src/paint/portrait-tone.js';
import { paintPortraitFeatures, type PortraitJewellery } from '../src/paint/portrait-features.js';
import { reconcilePortraitInk } from '../src/paint/portrait-ink.js';
import { portraitPlatform } from '../src/portrait-node.js';
import { loadPaintEngineFromBytes, type PaintEngine } from '../editor/src/paint-engine.js';
import { paintedPortraitOps, PORTRAIT_STROKES_GLAZED, type PaintedPortraitInkRules, type PaintedPortraitParams } from '../src/painted-portrait.js';
import { reopenable, rerunBatch, rerunIsExact } from '../src/recipe.js';
import { renderSubset } from '../src/render-view.js';
import { portraitFileRgba, runPortraitOps, type PortraitRunDoc } from '../src/paint/portrait-run.js';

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
/** an 8-bit RGBA PNG's pixels as stored — inflated and unfiltered here, through no premultiplied surface: a canvas gives the colour 0 under a zero alpha, and the engine leaves a stroke's colour there */
async function rawRgba(file: string): Promise<Uint8ClampedArray> {
  const { inflateSync } = await import('node:zlib');
  const b = readFileSync(file);
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlaced = 0;
  const idat: Buffer[] = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p), name = b.toString('latin1', p + 4, p + 8);
    const data = b.subarray(p + 8, p + 8 + len);
    if (name === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]!; type = data[9]!; interlaced = data[12]!; }
    else if (name === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  assert(depth === 8 && interlaced === 0 && type === 6, `${file}: ${depth}-bit, colour type ${type}, interlaced ${interlaced} — a bake is written as 8-bit RGBA`);
  const stride = w * 4;
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8ClampedArray(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]!;
    const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? line[i - 4]! : 0, up = prev[i]!, c = i >= 4 ? prev[i - 4]! : 0;
      if (f === 1) line[i] = (line[i]! + a) & 255;
      else if (f === 2) line[i] = (line[i]! + up) & 255;
      else if (f === 3) line[i] = (line[i]! + ((a + up) >> 1)) & 255;
      else if (f === 4) {
        const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c);
        line[i] = (line[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
      }
    }
    out.set(line, y * stride);
    prev = line;
  }
  return out;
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
/** what the card passes (2026-11-29): the photo, the line art it hides under the painting, and where to probe the subject's bottom — everything the old line read off the photo by eye is painted by the glaze */
const PARAMS: PaintedPortraitParams = { source: 'photo', ink: 'ink', id: 'painted', regions: { bottomProbe: [600, 840] } };
/** the glaze on the skin alone: the hair and the cloth keep their tone bands, the line art stays over them, and what no measurement finds there is still passed */
const SKIN: PaintedPortraitParams = { ...PARAMS, glaze: { regions: ['skin'] }, jewellery: { stones: JEWELLERY.stones }, inkRules: { keep: INK_RULES.keep, remove: INK_RULES.remove } };
/** the line as it stood on 11-27: no glaze — the features rebuilt from measured shapes, the jewellery, the garment's tint and the jaw line as the hand-made run had them */
const UNGLAZED: PaintedPortraitParams = { ...PARAMS, glaze: false, jewellery: JEWELLERY, hueTint: HUE_TINT, inkRules: INK_RULES };
const lab0 = await labels(0);
/** the layer list of a project that has not been painted yet */
const freshLayers = (): Array<{ id: string; faceParse?: unknown }> => [{ id: 'paper' }, { id: 'photo' }, { id: 'ink' }];

/** the command's batch applied to a clean project — the line, end to end */
const paint = async (name: string, p: PaintedPortraitParams): Promise<{ dir: string; ops: Op[]; report: Awaited<ReturnType<typeof applyOps>> }> => {
  const dir = fresh(name);
  await applyOps(dir, [parseOp(lab0)]);
  const ops = paintedPortraitOps(p, loadProject(dir).manifest.layers);
  const report = await applyOps(dir, ops);
  return { dir, ops, report };
};
const painted = paint('painted', PARAMS);
const skinOnly = paint('skin-only', SKIN);

/** an op as a client's JSON would send it — the checks are for untyped input */
const raw = (op: unknown): Op => op as Op;
const refuses = async (dir: string, ops: Op[], words: string): Promise<void> => {
  let message = '';
  try { await applyOps(dir, ops); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  assert(message.includes(words), `expected the refusal to say "${words}", got: ${message || 'nothing'}`);
};
const find = (list: Op[], op: string, id?: string): Op | undefined => list.find((o) => o.op === op && (id === undefined || ('id' in o && o.id === id)));
const above = (o: Op | undefined): string | null | undefined => (o as { above?: string | null } | undefined)?.above;
const below = (o: Op | undefined): string | undefined => (o as { below?: string } | undefined)?.below;
const GLAZE_ID = /^painted-(cloth|hair|skin)-glaze(-v\d+|-[rgb][ms])?$/;
const TINT_ID = /^painted-(cloth|hair|skin)-glaze-[rgb][ms]$/;

/** flat layers over a start, as the compositor blends them — source-over, multiply, screen — in floats */
function compose(start: Float32Array, layers: Array<{ color: number[]; blend: 'normal' | 'multiply' | 'screen'; mask: Float32Array }>): Float32Array {
  const out = Float32Array.from(start);
  const n = start.length / 3;
  for (const L of layers) {
    for (let i = 0; i < n; i++) {
      const a = L.mask[i];
      if (a <= 0) continue;
      for (let c = 0; c < 3; c++) {
        const v = out[i * 3 + c];
        out[i * 3 + c] = L.blend === 'multiply' ? v * (1 - a * (1 - L.color[c] / 255))
          : L.blend === 'screen' ? v + a * (255 - v) * (L.color[c] / 255)
            : a * L.color[c] + (1 - a) * v;
      }
    }
  }
  return out;
}

await test('the command repaints the portrait from a clean project — one batch — and the card\'s numbers pass', async () => {
  const { dir, ops, report } = await painted;
  // the eyes' detail is the twelfth (2026-11-29): test/portrait-detail.test.ts
  assert(ops.length === 12 && report.applied === 12, `${report.applied} of ${ops.length} ops applied`);
  const png = await renderProjectPng(loadProject(dir));
  const card = join(TMP, 'card');
  cpSync('cases/task-corpus/portrait-painted-001/materials', join(card, 'materials'), { recursive: true });
  writeFileSync(join(card, 'deliverable.png'), png);
  const run = spawnSync(process.execPath, [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/task-accept-portrait-painted001.ts', card], { encoding: 'utf8' });
  const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  for (const line of out.split('\n')) if (/mean|VERDICT/.test(line)) console.log(`      ${line.trim()}`);
  assert(run.status === 0 && out.includes('VERDICT PASS'), `the card's instrument refused the op-painted portrait:\n${out}`);
});

await test('the stack the batch makes: each region\'s base, its tone stop, its glaze, its strokes — nothing over them — in order, every layer the agent\'s', async () => {
  const { dir } = await painted;
  const layers = loadProject(dir).manifest.layers;
  const ids = layers.map((l) => l.id);
  const at = (id: string): number => { const i = ids.indexOf(id); assert(i >= 0, `no layer "${id}"`); return i; };
  const get = (id: string): Layer => { const l = layers.find((x) => x.id === id); assert(l, `no layer "${id}"`); return l; };
  // the hidden helpers lie under the painting, out of its way
  for (const id of ['painted-cloth-field', 'painted-hair-field', 'painted-skin-field', 'painted-skin-dabs']) {
    assert(at(id) > at('ink') && at(id) < at('painted-cloth'), `"${id}" lies between the original ink and the painting`);
  }
  // bottom to top, region by region: the base under its one tone stop, the
  // glaze over them (the darkest value first, the tints last), the strokes
  let under = at('painted-skin-dabs');
  for (const region of ['cloth', 'hair', 'skin']) {
    const base = `painted-${region}`;
    assert(at(base) > under && at(`${base}-t1`) > at(base) && !ids.includes(`${base}-t2`), `${region}: its base, and the one tone stop a glazed region keeps`);
    const strokes = at(`${base}-strokes`);
    const glaze = ids.slice(at(`${base}-t1`) + 1, strokes);
    assert(glaze.length >= 6 && glaze[0] === `${base}-glaze` && glaze[1] === `${base}-glaze-v1` && glaze.every((id) => id.startsWith(`${base}-glaze`)),
      `${region}: its glaze lies whole between the tone stop and the strokes (${glaze.length} layers: ${glaze.join(' ')})`);
    under = strokes;
  }
  // every edge and every strand painted: no features to rebuild, no line art
  // to reconcile — and the skin's last strokes are the top of the painting but for the eyes'
  // detail, the one layer over them (2026-11-29)
  assert(under === ids.length - 2 && ids[ids.length - 1] === 'painted-detail' && !ids.some((id) => id === 'painted-features' || id.startsWith('painted-ink') || id === 'painted-skin-blush'), 'nothing over the skin\'s strokes but the eyes\' detail: no features, no line art, no jaw shadow, no blush');
  assert(get('ink').visible === false, 'the original line art is hidden under the painting');
  assert(get('painted-cloth').kind === 'solid' && get('painted-cloth').mask?.file === 'images/painted-cloth.region.png', 'the cloth is a flat colour under its region');
  assert(get('painted-cloth-t1').kind === 'solid' && get('painted-cloth-t1').clipTo === 'painted-cloth', 'a tone stop is a flat colour clipped to its base');
  // the glaze: flat greys for the values, each under its own mask and clipped to nothing
  for (const id of ids.filter((x) => GLAZE_ID.test(x) && !TINT_ID.test(x))) {
    const [r, g, b] = get(id).solid!.color;
    assert(get(id).kind === 'solid' && r === g && g === b && get(id).blendMode === undefined && get(id).clipTo === undefined && get(id).mask?.file === `images/${id}.mask.png`, `${id}: a flat grey under its own mask`);
  }
  // …and one flat tint per channel that needs it, multiplying where the
  // channel is below its luminance, screening where it is above
  const tints = ids.filter((x) => TINT_ID.test(x));
  assert(tints.length >= 9, `${tints.length} tints over the three regions`);
  for (const id of tints) {
    const l = get(id);
    const multiplies = id.endsWith('m');
    const others = multiplies ? 255 : 0;
    assert(l.kind === 'solid' && l.blendMode === (multiplies ? 'multiply' : 'screen') && l.solid!.color.filter((v) => v !== others).length === 1 && l.mask?.file === `images/${id}.mask.png`,
      `${id}: a tint of ONE channel, ${multiplies ? 'multiplying' : 'screening'}`);
  }
  for (const id of ['painted-cloth-strokes', 'painted-hair-strokes', 'painted-skin-strokes']) {
    const l = get(id);
    assert(l.kind === 'image' && l.clipTo === id.replace(/-strokes$/, '') && l.opacity !== undefined && l.opacity < 1, `${id}: an image layer clipped to its region, at its own opacity`);
  }
  assert(sha(readFileSync(join(dir, 'images', 'ink.png'))) === sha(readFileSync(`${HAND}/ink-original.png`)), 'the original line art is read, never written');
  for (const id of ['painted-cloth-field', 'painted-hair-field', 'painted-skin-field', 'painted-skin-dabs']) {
    const l = get(id);
    assert(l.kind === 'image' && l.visible === false && l.imageFile === `images/${id}.png`, `${id}: a hidden layer the stroke stage reads`);
  }
  for (const l of layers) if (l.id.startsWith('painted-')) assert(l.madeBy === 'agent', `${l.id} is recorded as the agent's`);
  assert(get('ink').madeBy === undefined, 'the original ink is nobody\'s rewrite: its record is as it was');
  // the skin takes no stroke on the features, nor near them (a dab is up to
  // 44px wide): the dab layer is clear of them and open on the forehead
  const dabs = await rgba(join(dir, 'images', 'painted-skin-dabs.png'));
  let onFeature = 0;
  for (let i = 0; i < N; i++) {
    const c = lab0[i];
    if (c === PARSE.browA || c === PARSE.browB || c === PARSE.eyeA || c === PARSE.eyeB || c === PARSE.lipUpper || c === PARSE.lipLower) onFeature += dabs[i * 4 + 3];
  }
  assert(onFeature === 0, `the dab layer reveals ${onFeature} over the features`);
  assert(dabs[(470 * W + 715) * 4 + 3] > 200, '…and the forehead');
});

await test('the glaze on the skin alone: the hair and the cloth keep their tone bands and their strokes\' curve, the line art stays — off the skin', async () => {
  const { dir, ops, report } = await skinOnly;
  assert(ops.length === 12 && report.applied === 12, `${report.applied} of ${ops.length} ops applied`);
  const layers = loadProject(dir).manifest.layers;
  const ids = layers.map((l) => l.id);
  const at = (id: string): number => { const i = ids.indexOf(id); assert(i >= 0, `no layer "${id}"`); return i; };
  const get = (id: string): Layer => layers.find((x) => x.id === id)!;
  const order = ['painted-cloth', 'painted-cloth-t2', 'painted-cloth-strokes', 'painted-hair', 'painted-hair-t5', 'painted-hair-strokes',
    'painted-skin', 'painted-skin-t1', 'painted-skin-glaze', 'painted-skin-glaze-v1', 'painted-skin-strokes', 'painted-features', 'painted-ink'];
  for (let k = 1; k < order.length; k++) assert(at(order[k]) > at(order[k - 1]), `"${order[k]}" must lie above "${order[k - 1]}"`);
  assert(ids.filter((id) => id.includes('-glaze')).every((id) => id.startsWith('painted-skin-glaze')), 'the skin alone is glazed');
  assert(!ids.includes('painted-ink-shadow') && !ids.includes('painted-skin-blush') && get('painted-ink').opacity === 0.56, 'the skin takes no ink and lays no blush; the lines that stay keep their opacity');
  const params = (id: string): Record<string, unknown> => get(id).recipe!.params as Record<string, unknown>;
  const hair = params('painted-hair-strokes').palette as { curve?: string; from?: string };
  const skin = params('painted-skin-strokes').palette as { curve?: string; from?: string };
  assert(hair.curve === 'painted-hair' && hair.from === undefined && skin.from === 'photo', 'over a tone band the strokes take its curve; over a glaze, the photo\'s tones');
  const features = params('painted-features');
  assert(features.features && Object.values(features.features as Record<string, unknown>).every((v) => v === false) && (features.jewellery as PortraitJewellery).stones?.length === 2, 'over the glaze the features op carries the jewellery alone');
  const inkParams = params('painted-ink');
  assert(inkParams.overSkin === false && inkParams.neckline === false && inkParams.jaw === undefined, 'the line art leaves the glazed skin be');
  // re-running from the project as it is: the same pixels, byte for byte
  for (const id of ['painted-features', 'painted-ink', 'painted-skin-glaze']) {
    const source = get(id);
    await applyOps(dir, rerunBatch(source.recipe!, id) as Op[]);
    const againLayer = loadProject(dir).manifest.layers.find((l) => l.id === `${id}-again`);
    assert(againLayer, `no layer "${id}-again" after the re-run`);
    const fileOf = (l: Layer): string => (l.kind === 'solid' ? l.mask!.file : l.imageFile!);
    assert(sha(readFileSync(join(dir, fileOf(againLayer)))) === sha(readFileSync(join(dir, fileOf(source)))), `${id}: the re-run differs from its first run`);
  }
});

await test('every layer carries its recipe; over a glaze the strokes take the photo\'s own tones; a re-run gives the same pixels', async () => {
  const { dir, report } = await painted;
  const layers = loadProject(dir).manifest.layers;
  const made = layers.filter((l) => report.touched.includes(l.id) && l.id.startsWith('painted-'));
  const glazes = made.filter((l) => l.recipe?.op === 'portraitGlaze');
  assert(made.length >= 30 && glazes.length === made.filter((l) => l.id.includes('-glaze')).length, `${made.length} layers made, ${glazes.length} of them the glaze`);
  for (const l of made) {
    const recipe: LayerRecipe = l.recipe!;
    assert(recipe && typeof recipe.op === 'string' && recipe.by === 'agent' && typeof recipe.at === 'number', `${l.id}: no recipe`);
    assert(rerunIsExact(recipe), `${l.id}: its recipe re-runs exactly — it reads other layers`);
    const [again] = rerunBatch(recipe, l.id) as Array<Record<string, unknown>>;
    assert(again.op === recipe.op && again.id === `${l.id}-again`, `${l.id}: the re-run goes to a new id`);
    // a stroke layer over a glaze measured its palette off the photo: the stroke
    // dialog opens again on that. Everything else is a record the editor shows.
    assert(reopenable(recipe) === (recipe.op === 'fieldStrokes' ? 'fieldStrokes' : null), `${l.id}: only the strokes reopen a dialog — the rest is the record the editor shows`);
  }
  const params = (id: string): Record<string, unknown> => layers.find((l) => l.id === id)!.recipe!.params as Record<string, unknown>;
  for (const region of ['cloth', 'hair', 'skin'] as const) {
    const palette = params(`painted-${region}-strokes`).palette as { from?: string; bands?: number; curve?: string; stops: unknown[] };
    assert(palette.from === 'photo' && typeof palette.bands === 'number' && palette.stops.length >= 2, `the ${region} strokes lie in the photo's own tones, measured where they land (${palette.stops.length} stops)`);
    const tone = params(`painted-${region}`);
    assert(tone.source === 'photo' && (tone.levels as Record<string, number[]>)[region].length === 2, `the ${region} tone recipe names what it measured, and keeps two stops under its glaze`);
  }
  assert(params('painted-skin').blush === false && (params('painted-skin').skinDabs as { margin: number }).margin === PORTRAIT_STROKES_GLAZED.skin!.margin, 'the glazed skin lays no blush, and its dabs keep clear of the features');
  assert(params('painted-skin-strokes').toneBelow === 150 && (params('painted-skin-strokes').mask as { layer: string }).layer === 'painted-skin-dabs', 'the skin strokes keep clear of creases and of the features');
  // the glaze's record: the stops its values were cut at, and the ratios it
  // measured — a re-run measures again and leaves the ratios out
  const base = layers.find((l) => l.id === 'painted-skin-glaze')!;
  const record = base.recipe!.params as Record<string, unknown>;
  assert(base.recipe!.part === 'base' && Array.isArray(record.levels) && (record.levels as number[]).length >= 4 && Array.isArray(record.ratios), 'the glaze records its stops and its ratios');
  assert(layers.find((l) => l.id === 'painted-skin-glaze-v1')!.recipe!.part === 'value' && layers.find((l) => l.id === 'painted-skin-glaze-rs')!.recipe!.part === 'glaze rs', 'each layer says which part of the glaze it is');
  const [again] = rerunBatch(base.recipe!, 'painted-skin-glaze') as Array<Record<string, unknown>>;
  assert(again.op === 'portraitGlaze' && again.id === 'painted-skin-glaze-again' && !('ratios' in again) && again.below === 'painted-skin-strokes' && again.region === 'skin', 'a re-run of the glaze measures its ratios again, and slips under the same strokes');
  // re-running from the project as it is: the same pixels, byte for byte.
  // A recipe of several layers (the glaze) is re-run whole, whichever of its
  // layers it is read from.
  for (const [id, againId] of [['painted-skin-glaze', 'painted-skin-glaze-again'], ['painted-skin-glaze-gm', 'painted-skin-glaze-gm-again-gm']] as const) {
    const source = layers.find((l) => l.id === id)!;
    await applyOps(dir, rerunBatch(source.recipe!, id) as Op[]);
    const m = loadProject(dir).manifest;
    const againLayer = m.layers.find((l) => l.id === againId);
    assert(againLayer, `no layer "${againId}" after the re-run`);
    assert(sha(readFileSync(join(dir, againLayer.mask!.file))) === sha(readFileSync(join(dir, source.mask!.file))), `${id}: the re-run differs from its first run`);
  }
  // both re-runs lie whole under the strokes, each as long as the first run
  const ids = loadProject(dir).manifest.layers.map((l) => l.id);
  const b0 = ids.indexOf('painted-skin-glaze'), b1 = ids.indexOf('painted-skin-glaze-bs'), strokes = ids.indexOf('painted-skin-strokes');
  const between = ids.slice(b1 + 1, strokes);
  const n = b1 - b0 + 1;
  assert(b0 > 0 && b1 > b0 && strokes > b1 && between.length === 2 * n && between.slice(0, n).every((id) => id.startsWith('painted-skin-glaze-again')) && between.slice(n).every((id) => id.startsWith('painted-skin-glaze-gm-again')),
    `the re-runs lie whole under the strokes: ${between.length} layers for the first run's ${n} × 2 (${between.slice(0, 2).join(' ')} … ${between.slice(-2).join(' ')})`);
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
  await refuses(dir, [raw({ op: 'portraitInk', source: 'photo', ink: 'ink', id: 'elsewhere', overSkin: 'no' })], 'overSkin must be true or false');
  await refuses(dir, [{ op: 'portraitFeatures', source: 'photo', id: 'painted-skin-t1' }], 'already exists');
  await refuses(dir, [{ op: 'fieldStrokes', source: 'painted-skin-field', id: 'elsewhere', palette: { curve: 'painted-skin-strokes' } }], 'carries no tone curve');
  await refuses(dir, [{ op: 'fieldStrokes', source: 'painted-skin-field', id: 'elsewhere', palette: { curve: 'nobody' } }], 'names no layer');
  await refuses(dir, [{ op: 'fieldStrokes', source: 'painted-skin-field', id: 'elsewhere', palette: { curve: 'painted-skin', bands: 3 } }], 'either a tone layer');
  await refuses(dir, [{ op: 'fieldStrokes', source: 'painted-skin-field', id: 'elsewhere', palette: { curve: 'painted-skin-glaze' } }], 'carries no tone curve');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'paper', id: 'elsewhere' }], 'must be an image layer');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'nobody', id: 'elsewhere' }], 'no layer "nobody"');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'painted-skin-glaze-v1' }], 'already exists');
  await refuses(dir, [raw({ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', region: 'teeth' })], 'region must be one of cloth, hair, skin');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', levels: [200, 100] }], 'levels must ascend');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', levels: [128] }], '2..40');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', step: 1 }], 'step must be a number 2..128');
  await refuses(dir, [raw({ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', sigma: 0 })], 'sigma must be a number 0.3..40');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', range: 300 }], 'range must be a number 0..255');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', edge: 99 }], 'edge must be a number 0..20');
  await refuses(dir, [raw({ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', glazes: true })], 'glazes must be false');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', above: 'painted', below: 'painted-ink' }], 'not both');
  await refuses(dir, [{ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', below: 'nobody' }], 'no layer "nobody"');
  await refuses(dir, [raw({ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', ratios: 1 })], 'has no "ratios"');
  await refuses(dir, [raw({ op: 'portraitGlaze', source: 'photo', id: 'elsewhere', regions: { notchFromEars: 1 } })], 'notchFromEars must be true or false');
  // the stack and its files are as they were
  assert(readFileSync(join(dir, 'manifest.json'), 'utf8') === before, 'a refused batch changed manifest.json');
  assert(readdirSync(images).sort().join() === filesBefore, 'a refused batch left files behind');
  // a photo without a parse: the op says how to get one
  const bare = fresh('unparsed');
  await refuses(bare, [{ op: 'portraitTone', source: 'photo', id: 'painted' }], 'carries no faceParse — run faceParse on it first');
  await refuses(bare, [{ op: 'portraitGlaze', source: 'photo', id: 'glaze' }], 'carries no faceParse — run faceParse on it first');
});

await test('the command lays the batch out: what runs, what reads what, and what is left out', async () => {
  const { ops } = await painted;
  const layers = loadProject((await painted).dir).manifest.layers;
  // the photo carries a parse and no box is asked for: none is run again
  const again = paintedPortraitOps(PARAMS, layers);
  assert(again.length === 12 && !again.some((o) => o.op === 'faceParse'), 'already parsed: 12 ops, no parse');
  assert(again.filter((o) => o.op === 'portraitGlaze').length === 3 && !again.some((o) => o.op === 'portraitFeatures' || o.op === 'portraitInk'), 'three glazes; nothing to rebuild, nothing to reconcile');
  assert(paintedPortraitOps({ ...PARAMS, parseRect: [180, 80, 1070, 1260] }, layers)[0]?.op === 'faceParse', 'a box runs the parse');
  // the original line art shows through nothing: it is hidden — unless asked to stay
  assert(again.filter((o) => o.op === 'updateLayer').length === 4 && again.some((o) => o.op === 'updateLayer' && o.id === 'ink' && (o as { patch: { visible?: boolean } }).patch.visible === false), 'the strokes\' opacities, and the original ink hidden');
  assert(!paintedPortraitOps({ ...PARAMS, ink: undefined }, layers).some((o) => o.op === 'updateLayer' && o.id === 'ink'), 'no line art named, nothing to hide');
  assert(!paintedPortraitOps({ ...PARAMS, keepInkVisible: true }, layers).some((o) => o.op === 'updateLayer' && o.id === 'ink'), 'keepInkVisible leaves the original showing');
  // what no measurement finds still runs, over the glaze
  const jewels = paintedPortraitOps({ ...PARAMS, jewellery: { stones: [{ x: 1, y: 2, r: 1 }] }, hueTint: [600, 990, 250, 130] }, layers);
  const jf = find(jewels, 'portraitFeatures');
  assert(jewels.length === 13 && above(jf) === 'painted-skin-strokes' && (jf as { features: Record<string, boolean> }).features.eyes === false, 'jewellery is laid over the skin\'s strokes, and rebuilds no feature');
  // the glaze slips under the first layer that must show over it
  for (const region of ['cloth', 'hair', 'skin']) {
    assert(below(find(again, 'portraitGlaze', `painted-${region}-glaze`)) === `painted-${region}-strokes`, `the ${region} glaze lies under its strokes`);
  }
  // stages off: the glaze takes what is above it for its anchor
  const noStrokes = paintedPortraitOps({ ...PARAMS, stages: { strokes: false } }, layers);
  assert(!noStrokes.some((o) => o.op === 'fieldStrokes') && below(find(noStrokes, 'portraitGlaze', 'painted-skin-glaze')) === undefined && above(find(noStrokes, 'portraitGlaze', 'painted-skin-glaze')) === 'painted-skin-t1', 'with nothing above it, the skin\'s glaze takes its place after its tone layers');
  const skinStrokes = paintedPortraitOps(SKIN, layers);
  const skinNoStrokes = paintedPortraitOps({ ...SKIN, stages: { strokes: false } }, layers);
  assert(below(find(skinStrokes, 'portraitGlaze', 'painted-skin-glaze')) === 'painted-skin-strokes' && above(find(skinNoStrokes, 'portraitFeatures')) === 'painted-skin-t1' && below(find(skinNoStrokes, 'portraitGlaze', 'painted-skin-glaze')) === 'painted-features', 'the skin glazed alone: under its strokes, else under the features that follow its tone layers');
  const noFeatures = paintedPortraitOps({ ...SKIN, stages: { features: false } }, layers);
  assert(above(find(noFeatures, 'portraitInk')) === 'painted-skin-strokes', 'without features the lines go above the skin strokes');
  const bare = paintedPortraitOps({ ...SKIN, stages: { strokes: false, features: false } }, layers);
  assert(below(find(bare, 'portraitGlaze', 'painted-skin-glaze')) === 'painted-ink', 'with strokes and features off, the skin\'s glaze lies under the line art');
  const nothing = paintedPortraitOps({ ...SKIN, stages: { strokes: false, features: false }, ink: undefined }, layers);
  assert(above(find(nothing, 'portraitGlaze', 'painted-skin-glaze')) === 'painted-skin-t1' && !nothing.some((o) => o.op === 'portraitInk'), 'with nothing above it, the skin\'s glaze takes its place after its tone layers');
  // the line art stays while a region is left for it to describe
  assert(find(skinStrokes, 'portraitInk') !== undefined && (find(skinStrokes, 'portraitInk') as { overSkin?: boolean }).overSkin === false, 'the skin glazed alone: the line art stays, off the skin');
  assert(paintedPortraitOps({ ...SKIN, glaze: { regions: ['skin', 'hair'] } }, layers).some((o) => o.op === 'portraitInk') && !paintedPortraitOps({ ...SKIN, glaze: { regions: ['skin', 'hair', 'cloth'] } }, layers).some((o) => o.op === 'portraitInk'), 'two regions glazed: still line art for the third; all three: none');
  assert(paintedPortraitOps({ ...SKIN, inkRules: INK_RULES }, layers).some((o) => o.op === 'portraitInk' && (o as { jaw?: unknown }).jaw !== undefined), 'a jaw named is looked for, as on 11-27');
  // a stroke layer hangs after the last visible layer of its region
  for (const [region, top] of [['cloth', 'painted-cloth-t1'], ['hair', 'painted-hair-t1'], ['skin', 'painted-skin-t1']] as const) {
    assert(above(find(again, 'fieldStrokes', `painted-${region}-strokes`)) === top, `the ${region} strokes hang after ${top}`);
  }
  for (const [region, top] of [['cloth', 'painted-cloth-t2'], ['hair', 'painted-hair-t5'], ['skin', 'painted-skin-t1']] as const) {
    assert(above(find(skinStrokes, 'fieldStrokes', `painted-${region}-strokes`)) === top, `the skin glazed alone: the ${region} strokes hang after ${top}`);
  }
  // every op's input is a layer the batch makes or the project has
  const have = new Set(layers.map((l) => l.id));
  for (const o of paintedPortraitOps({ ...PARAMS, parseRect: [180, 80, 1070, 1260] }, freshLayers())) {
    if ('id' in o) have.add(String(o.id));
    for (const key of ['source', 'ink', 'above', 'below'] as const) {
      const id = (o as Record<string, unknown>)[key];
      if (typeof id === 'string') assert(have.has(id), `${o.op} reads "${id}" before it exists`);
    }
    const mask = (o as { mask?: { layer: string } }).mask?.layer;
    if (mask) assert(have.has(mask), `${o.op} reads the region "${mask}" before it exists`);
    const from = (o as { palette?: { from?: string } }).palette?.from;
    if (from) assert(have.has(from), `${o.op} measures its palette on "${from}" before it exists`);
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
  bad({ ...PARAMS, glaze: { regions: ['teeth'] } } as unknown as PaintedPortraitParams, 'must name cloth, hair and/or skin');
  bad({ ...PARAMS, glaze: { regions: ['skin', 'hair'], levels: [40, 220] } }, 'names the stops of ONE region');
  // the stroke presets: over a glaze the skin's dabs stand apart, broad
  const skin = again.find((o) => o.op === 'fieldStrokes' && o.id === 'painted-skin-strokes') as Record<string, unknown>;
  assert(skin.toneBelow === 150 && skin.spacing === PORTRAIT_STROKES_GLAZED.skin!.spacing && (skin.width as number[])[1] / 2 <= PORTRAIT_STROKES_GLAZED.skin!.erode! && (skin.mask as { layer: string }).layer === 'painted-skin-dabs', 'the glazed skin\'s strokes keep clear of creases and of the features, and stand apart');
  const glazeOp = again.find((o) => o.op === 'portraitGlaze' && 'id' in o && o.id === 'painted-skin-glaze') as Record<string, unknown>;
  assert(glazeOp.region === 'skin' && glazeOp.clipTo === undefined && glazeOp.levels === undefined && glazeOp.sigma === undefined && glazeOp.range === undefined, 'the glaze measures its own stops, clipped to nothing, at the kernel\'s own low-pass');
  // the kernel's knobs go through
  const knobs = paintedPortraitOps({ ...PARAMS, glaze: { regions: ['skin'], sigma: 1.5, range: 0, edge: 0, step: 24, glazes: false } }, layers);
  const one = knobs.filter((o) => o.op === 'portraitGlaze') as unknown as Array<Record<string, unknown>>;
  assert(one.length === 1 && one[0]!.region === 'skin' && one[0]!.sigma === 1.5 && one[0]!.range === 0 && one[0]!.edge === 0 && one[0]!.step === 24 && one[0]!.glazes === false, 'what is asked of the glaze reaches it');
});

await test('without the glaze the batch is the line as it stood on 11-27', async () => {
  const layers = loadProject((await painted).dir).manifest.layers;
  const old = paintedPortraitOps(UNGLAZED, layers);
  assert(old.length === 10 && !old.some((o) => o.op === 'portraitGlaze'), '10 ops, no glaze');
  const tone = find(old, 'portraitTone') as Record<string, unknown>;
  assert(tone.levels === undefined && tone.blush === undefined, 'every tone stop and the blush are laid');
  const skin = find(old, 'fieldStrokes', 'painted-skin-strokes') as Record<string, unknown>;
  assert((skin.palette as { curve: string }).curve === 'painted-skin' && skin.spacing === 5, 'the skin strokes take the tone layers\' curve, as the stroke round painted them');
  const features = find(old, 'portraitFeatures') as Record<string, unknown>;
  assert(features.features === undefined && (features.hueTint as number[]).length === 4, 'the features are rebuilt from measured shapes');
  const ink = find(old, 'portraitInk') as Record<string, unknown>;
  assert((ink.jaw as { x: number }).x === 706 && ink.overSkin === undefined, 'the jaw line is looked for where the rules say');
});

await test('portraitGlaze on its own: under the layer it is told, every layer named, titled and carrying a recipe that re-runs to the same bytes', async () => {
  const dir = fresh('glaze');
  await applyOps(dir, [parseOp(lab0)]);
  await applyOps(dir, [
    { op: 'portraitTone', source: 'photo', id: 'tones' },
    { op: 'portraitGlaze', source: 'photo', id: 'face', region: 'skin', below: 'tones-hair', name: '脸' },
  ]);
  const layers = loadProject(dir).manifest.layers;
  const ids = layers.map((l) => l.id);
  const made = layers.filter((l) => l.id === 'face' || l.id.startsWith('face-'));
  assert(made.length >= 6 && ids[ids.indexOf('tones-hair') - made.length] === 'face' && ids[ids.indexOf('tones-hair') - 1] === made[made.length - 1]!.id, 'the glaze lies whole, directly under the layer named');
  assert(made[0]!.name === `脸·明暗 ${String(made[0]!.solid!.color[0])}` && made[1]?.name?.startsWith('脸·明暗 ') === true && made.some((l) => l.name === '脸·罩染 红·加'), `the layers are titled after the region: ${made.map((l) => l.name).join(' | ')}`);
  assert(made.every((l) => l.recipe?.op === 'portraitGlaze' && l.madeBy === 'agent'), 'every layer is the agent\'s, with its recipe');
  const base = made[0]!;
  await applyOps(dir, rerunBatch(base.recipe!, 'face') as Op[]);
  const again = loadProject(dir).manifest.layers.filter((l) => l.id === 'face-again' || l.id.startsWith('face-again-'));
  assert(again.length === made.length, `${again.length} layers again for ${made.length}`);
  for (let k = 0; k < made.length; k++) {
    assert(again[k]!.solid!.color.join() === made[k]!.solid!.color.join() && sha(readFileSync(join(dir, again[k]!.mask!.file))) === sha(readFileSync(join(dir, made[k]!.mask!.file))), `${made[k]!.id}: the re-run differs`);
  }
});

await test('glaze: the values reproduce the photo\'s smoothed luminance and the tints its smoothed colour — features included — as flat layers under masks', () => {
  const skin = regions.skin;
  const bin = Float32Array.from(skin, (v) => (v >= 0.5 ? 1 : 0));
  const core = erode(bin, W, H, 1);
  const deep = erode(bin, W, H, 3);
  // a plain low-pass: each channel a mean read only inside the region — the
  // layers reproduce exactly that
  const field = [0, 1, 2].map((c) => normalizedBlur(Float32Array.from({ length: N }, (_, i) => photo[i * 4 + c]), core, W, H, 1.5));
  const luma = new Float32Array(N);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < N; i++) if (core[i] > 0.5) { luma[i] = 0.299 * field[0][i] + 0.587 * field[1][i] + 0.114 * field[2][i]; lo = Math.min(lo, luma[i]); hi = Math.max(hi, luma[i]); }
  const plain = planPortraitGlaze(photo, skin, W, H, { sigma: 1.5, range: 0, edge: 0 });
  const of = (g: ReturnType<typeof planPortraitGlaze>): Float32Array => compose(new Float32Array(N * 3).fill(255), g.layers.map((l) => ({ color: l.color, blend: l.blend, mask: l.mask })));
  const o1 = of(plain);
  let count = 0, diff = 0, photoDiff = 0, outside = 0;
  for (let i = 0; i < N; i++) {
    if (deep[i] < 0.5) continue;
    count++;
    for (let c = 0; c < 3; c++) { diff += Math.abs(o1[i * 3 + c] - field[c][i]); photoDiff += Math.abs(o1[i * 3 + c] - photo[i * 4 + c]); }
    if (skin[i] === 0 && (o1[i * 3] !== 255 || o1[i * 3 + 1] !== 255 || o1[i * 3 + 2] !== 255)) outside++;
  }
  assert(count > 150000, `${count} px inside the skin`);
  assert(diff / (3 * count) < 0.5 && outside === 0, `the layers reproduce the smoothed channels to ${(diff / (3 * count)).toFixed(2)} (of 255), and nothing outside the region`);
  assert(photoDiff / (3 * count) < 1.5, `…which is the photo, features included, to ${(photoDiff / (3 * count)).toFixed(2)}`);
  // the stops span the region's own luminance
  assert(plain.levels[0]! <= lo && plain.levels[0]! > lo - 32 && Math.abs(plain.levels[plain.levels.length - 1]! - hi) < 0.01 && plain.levels.length >= 5, `stops ${plain.levels.join(', ')} for luminance ${lo.toFixed(0)}..${hi.toFixed(0)}`);
  // the values alone are a grey painting of the luminance
  const grey = planPortraitGlaze(photo, skin, W, H, { sigma: 1.5, range: 0, glazes: false, edge: 0 });
  const o2 = of(grey);
  let greyDiff = 0;
  for (let i = 0; i < N; i++) if (deep[i] > 0.5) greyDiff += Math.abs(o2[i * 3] - luma[i]);
  assert(grey.layers.every((l) => l.blend === 'normal') && greyDiff / count < 0.5, `the values alone: the luminance to ${(greyDiff / count).toFixed(2)}`);
  // the default low-pass is edge-preserving: still the photo, and a dark line
  // (the lashes, the iris) keeps a darkness a plain low-pass as wide averages away
  const g = planPortraitGlaze(photo, skin, W, H);
  const o3 = of(g);
  const o4 = of(planPortraitGlaze(photo, skin, W, H, { sigma: 2.4, range: 0, edge: 0 }));
  let keepDiff = 0, darkPlain = 0, darkKept = 0, dark = 0;
  const darkPx: number[] = [];
  for (let i = 0; i < N; i++) {
    if (deep[i] < 0.5) continue;
    for (let c = 0; c < 3; c++) keepDiff += Math.abs(o3[i * 3 + c] - photo[i * 4 + c]);
    const c0 = lab255[i];
    if (c0 === PARSE.browA || c0 === PARSE.browB || c0 === PARSE.eyeA || c0 === PARSE.eyeB) darkPx.push(i);
  }
  // the darkest third of the brows' and the eyes' pixels, against a plain
  // low-pass of the same width
  const lumaOf = (i: number): number => 0.299 * photo[i * 4] + 0.587 * photo[i * 4 + 1] + 0.114 * photo[i * 4 + 2];
  darkPx.sort((a, b) => lumaOf(a) - lumaOf(b));
  for (const i of darkPx.slice(0, Math.floor(darkPx.length / 3))) {
    dark++;
    darkPlain += 0.299 * o4[i * 3] + 0.587 * o4[i * 3 + 1] + 0.114 * o4[i * 3 + 2];
    darkKept += 0.299 * o3[i * 3] + 0.587 * o3[i * 3 + 1] + 0.114 * o3[i * 3 + 2];
  }
  assert(dark > 300 && darkKept / dark < darkPlain / dark - 3, `the brows' and eyes' darkest third: luma ${(darkKept / dark).toFixed(1)} against a plain low-pass's ${(darkPlain / dark).toFixed(1)}`);
  // every mask lies in 0..1, reaches a little past the region and never fades inside it
  const reach = gaussBlur(skin, W, H, 1.2);
  let stray = 0, thin = 0;
  for (const l of g.layers) for (let i = 0; i < N; i++) {
    const a = l.mask[i];
    if (a < 0 || a > 1 || (a > 0.001 && Math.max(skin[i], reach[i]) < 0.001)) stray++;
    if (l.kind === 'base' && skin[i] > 0.999 && a < 0.999) thin++;
  }
  assert(stray === 0 && thin === 0, `${stray} mask values out of range or out of the region's reach, ${thin} where the base fades inside the region`);
  assert(keepDiff / (3 * count) < 2, `the edge-preserving glaze stays the photo to ${(keepDiff / (3 * count)).toFixed(2)}`);
  // …and it reaches past it: the skin's own edge is not the painting's last row
  let beyond = 0;
  for (const l of g.layers.slice(0, 1)) for (let i = 0; i < N; i++) if (skin[i] === 0 && l.mask[i] > 0.01) beyond++;
  assert(beyond > 300, `${beyond} px of the painting lie past the region's edge`);
  // toward the regions beside it the photo is read from both sides of a
  // boundary. From its own region alone, the edge of a steep transition
  // (skin into hair) took the mean of its inside — a pale gap before the
  // hair, and the hair's first rows read as an outline (the owner, 2026-11-29)
  const union = new Float32Array(N);
  for (let i = 0; i < N; i++) union[i] = regions.skin[i] >= 0.5 || regions.hair[i] >= 0.5 || regions.cloth[i] >= 0.5 ? 1 : 0;
  const band = new Uint8Array(N);
  let bandN = 0;
  { const e = erode(bin, W, H, 5); for (let i = 0; i < N; i++) if (bin[i] > 0.5 && e[i] < 0.5) { band[i] = 1; bandN++; } }
  const off = (f: Float32Array): number => { let s = 0; for (let i = 0; i < N; i++) { if (!band[i]) continue; for (let c = 0; c < 3; c++) s += Math.abs(f[i * 3 + c] - photo[i * 4 + c]); } return s / (3 * Math.max(1, bandN)); };
  const ownSide = of(planPortraitGlaze(photo, skin, W, H, { sigma: 1.5, range: 0, edge: 0 }));
  const bothSides = of(planPortraitGlaze(photo, skin, W, H, { sigma: 1.5, range: 0, edge: 0 }, union));
  assert(bandN > 5000 && off(bothSides) < off(ownSide) * 0.75, `the 5px band inside the skin's edge: ${off(bothSides).toFixed(2)} from the photo read from both sides, against ${off(ownSide).toFixed(2)} from the skin's own side alone`);
  // …the painting is whole over the region's own feather wherever the subject
  // continues (a half-covered feather showed the tone layers beneath), and
  // complete under the regions painted over it
  const beneath = planPortraitGlaze(photo, skin, W, H, { sigma: 1.5, range: 0, edge: 0 }, union, regions.hair);
  const baseMask = beneath.layers[0]!.mask;
  let half = 0, underHair = 0, outer = 0;
  { const sb = new Float32Array(N); for (let i = 0; i < N; i++) sb[i] = union[i] >= 0.5 ? 1 : 0;
    const inner = erode(sb, W, H, 1);
    for (let i = 0; i < N; i++) {
      if (skin[i] > 0.001 && inner[i] > 0.5 && baseMask[i] < 0.999) half++;
      if (regions.hair[i] >= 0.5 && baseMask[i] < 0.999) underHair++;
      // (under the hair it is whole by design, and hidden there)
      if (inner[i] < 0.5 && regions.hair[i] < 0.5 && baseMask[i] > skin[i] + 0.001) outer++;
    } }
  assert(half === 0 && underHair === 0 && outer === 0, `${half} px of the skin's own feather half-covered, ${underHair} under the hair, ${outer} px of the outer edge covered past its fade`);
});

await test('glaze: what the kernel refuses', () => {
  const bad = (p: PortraitGlazeParams, words: string): void => {
    let message = '';
    try { planPortraitGlaze(photo, regions.skin, W, H, p); } catch (e) { message = e instanceof Error ? e.message : String(e); }
    assert(message.includes(words), `expected "${words}", got: ${message || 'nothing'}`);
  };
  bad({ levels: [200, 100, 150] }, 'levels must be 2..40 ascending');
  bad({ levels: [100] }, 'levels must be 2..40');
  bad({ levels: [100, 300] }, 'levels must be 2..40');
  bad({ step: 1 }, 'step must be 2..128');
  bad({ sigma: 0 }, 'sigma must be 0.3..40');
  bad({ range: 300 }, 'range must be 0..255');
  bad({ edge: 99 }, 'edge must be 0..20');
  let message = '';
  try { planPortraitGlaze(photo, new Float32Array(N), W, H); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  assert(message.includes('too small'), `an empty region: ${message}`);
  message = '';
  try { planPortraitGlaze(photo, new Float32Array(10), W, H); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  assert(message.includes('does not match'), `a region of another size: ${message}`);
});

await test('ink: the skin can be left without a line and the jaw without its own — the paint carries them', async () => {
  const original = await rgba(`${HAND}/ink-original.png`);
  const bare = reconcilePortraitInk(portraitPlatform, original, photo, lab255, regions, W, H, regions.frame, { keep: INK_RULES.keep, remove: INK_RULES.remove, overSkin: false, neckline: false });
  // the skin's interior: a line on its edge (a hair stroke beside it) may
  // still blur a pixel or two in
  const inner = erode(Float32Array.from(regions.skin, (v) => (v >= 0.5 ? 1 : 0)), W, H, 4);
  let on = 0, onSkin = 0;
  for (let i = 0; i < N; i++) if (bare.rgba[i * 4 + 3] > 8) { on++; if (inner[i] > 0.5) onSkin++; }
  assert(on > 1500 && onSkin === 0, `${onSkin} of ${on} px of ink lie over the skin`);
  assert(bare.shadow === null && bare.notes.some((line) => line.startsWith('jaw line: no ink found')), 'no jaw looked for, no shadow');
  // a jaw named is looked for still — and its shadow hangs on it
  const named = reconcilePortraitInk(portraitPlatform, original, photo, lab255, regions, W, H, regions.frame, { ...INK_RULES, overSkin: false, neckline: false });
  assert(named.shadow !== null && named.notes.some((line) => line.startsWith('jaw line tracked over x 586..839')), 'a named jaw is tracked, over skin that takes no other ink');
  // the line alone off: tracked, its own stroke removed in the band, none drawn — the shadow stays
  const noLine = reconcilePortraitInk(portraitPlatform, original, photo, lab255, regions, W, H, regions.frame, { ...INK_RULES, jawLine: false });
  let gone = 0;
  for (let i = 0; i < N; i++) if (ink.rgba[i * 4 + 3] > 40 && noLine.rgba[i * 4 + 3] <= 40) gone++;
  assert(gone > 500 && noLine.shadow !== null, `${gone} px of the drawn jaw line are gone, its shadow kept`);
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

// ------------------------------------------------ the editor's runner ----
/** a stack with the clock, the hand and the stamps left out: what the two surfaces lay is compared without them */
const bare = (layers: Layer[]): string => JSON.stringify(layers, (k, v) => (k === 'at' || k === 'by' || k === 'madeBy' ? undefined : v));
type Stack = ReturnType<typeof loadProject>['manifest'];
/** the stack a runner is handed: a working copy of a project */
const workingCopy = (dir: string): { doc: PortraitRunDoc; m: Stack } => {
  const m = loadProject(dir).manifest;
  return { m, doc: { layers: structuredClone(m.layers), canvas: { width: m.canvas.width, height: m.canvas.height }, version: m.version } };
};
type Host = Parameters<typeof runPortraitOps>[2];
/** the paint engine's wasm shell — what the editor bakes the batch's strokes through, read from the built file */
const WASM = resolve('engine-rs', 'target', 'wasm32-unknown-unknown', 'release', 'compo_paint_wasm.wasm');
const wasm: PaintEngine | null = existsSync(WASM) ? await loadPaintEngineFromBytes(readFileSync(WASM)) : null;
/** the runner's tests that bake need the shell, as the editor does */
const needsEngine = (): boolean => {
  if (wasm) return true;
  console.log('      skipped — the paint engine\'s wasm shell is not built (npm run engine:wasm)');
  return false;
};
/** what the op channel reads with Skia: the layer alone, at document size — and the engine the strokes are baked through */
const skiaHost = (dir: string, m: Stack, seen?: string[], baking?: number[]): Host => ({
  picture: async (id) => {
    const shot = await renderSubset({ root: dir, manifest: m }, [id]);
    return shot.canvas.getContext('2d')!.getImageData(0, 0, W, H).data;
  },
  ...(seen ? { step: async (op: Op) => { seen.push(op.op); } } : {}),
  engine: wasm!,
  ...(baking ? { progress: (done: number) => { baking.push(done); } } : {}),
});
const noRead: Host = { picture: async () => { throw new Error('a picture was read before the batch was refused'); }, engine: wasm! };
const refusal = async (ops: Op[], doc: PortraitRunDoc, host: Host = noRead): Promise<string> => {
  try { await runPortraitOps(ops, doc, host, portraitPlatform, 'owner'); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); }
};

await test('the shared runner lays a batch as the op channel lays it — the stroke layers byte for byte through the same engine, the rest of the files\' pixels, the stack, the recipes as the owner\'s', async () => {
  if (!needsEngine()) return;
  for (const [name, label, line] of [
    // painted here, for this comparison alone: a project other tests re-run recipes into holds more files than the batch wrote
    ['glazed', 'every region glazed', paint('runner-glazed-op', PARAMS)],
    ['unglazed', 'the line of 11-27, without the glaze', paint('runner-unglazed-op', UNGLAZED)],
  ] as const) {
    const { dir, ops } = await line;
    // the same batch from the same start, laid on a working copy
    const start = fresh(`runner-${name}-run`);
    await applyOps(start, [parseOp(lab0)]);
    const { doc, m } = workingCopy(start);
    const seen: string[] = [];
    const baking: number[] = [];
    const run = await runPortraitOps(ops, doc, skiaHost(start, m, seen, baking), portraitPlatform, 'owner');
    assert(seen.join() === ops.map((o) => o.op).join(), `${label}: the runner did not walk the batch in order (${seen.join()} against ${ops.map((o) => o.op).join()})`);
    assert(readdirSync(join(start, 'images')).sort().join() === 'ink.png,photo.png', `${label}: the runner wrote something under the project`);
    // the files: the names the op channel wrote, and their pixels
    const onDisk = readdirSync(join(dir, 'images')).filter((f) => f !== 'photo.png' && f !== 'ink.png').map((f) => `images/${f}`).sort();
    assert(run.files.map((f) => f.file).sort().join() === onDisk.join(), `${label}: the files are not the op channel's`);
    const laid = loadProject(dir).manifest;
    const opOf = new Map(laid.layers.map((l) => [l.imageFile, l.recipe?.op]));
    const hasDetail = ops.some((o) => o.op === 'portraitDetail');
    let worst = 0, lowAlpha = 0, baked = 0, differing = 0;
    for (const f of run.files) {
      const isBaked = opOf.get(f.file) === 'fieldStrokes' || opOf.get(f.file) === 'portraitDetail';
      const mine = portraitFileRgba(f.pixels, W, H);
      const theirs = isBaked ? await rawRgba(join(dir, f.file)) : await rgba(join(dir, f.file));
      if (isBaked) {
        // one engine baked both — the native binary wrote the op channel's file, the wasm shell the runner's: every channel, every pixel
        baked++;
        for (let i = 0; i < N * 4 && differing < 8; i++) {
          if (mine[i] !== theirs[i]) {
            differing++;
            console.log(`      ${label}: ${f.file}: byte ${i} (pixel ${Math.floor(i / 4)}, channel ${i % 4}): ${mine[i]} against ${theirs[i]}`);
          }
        }
        continue;
      }
      for (let i = 0; i < N * 4; i += 4) {
        // the alpha is the rasterizer's own, byte for byte; an opaque pixel's colour too
        if (mine[i + 3] !== theirs[i + 3]) throw new Error(`${label}: ${f.file}: the alpha differs at pixel ${i / 4} (${mine[i + 3]} against ${theirs[i + 3]})`);
        if (mine[i + 3] === 255) {
          if (mine[i] !== theirs[i] || mine[i + 1] !== theirs[i + 1] || mine[i + 2] !== theirs[i + 2]) throw new Error(`${label}: ${f.file}: an opaque pixel's colour differs at pixel ${i / 4}`);
        } else {
          // under a low alpha the op channel's file holds the colour through a canvas's premultiplied store: the same to half a level
          lowAlpha++;
          for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(mine[i + c] * mine[i + 3] / 255 - theirs[i + c] * theirs[i + 3] / 255));
        }
      }
    }
    assert(baked === (hasDetail ? 4 : 3), `${label}: ${baked} stroke files in the batch — three stroke layers${hasDetail ? ' and the eyes\' detail' : ''}`);
    assert(differing === 0, `${label}: ${differing} bytes of the stroke layers differ from the op channel's files`);
    assert(worst <= 1, `${label}: under a low alpha the colour differs by ${worst} levels, premultiplied`);
    assert(baking.length > 0 && Math.max(...baking) > 1000, `${label}: the bake said nothing while it ran (${baking.length} words)`);
    // the stack: the same layers, the same order, the same records — laid as the owner's
    assert(bare(doc.layers) === bare(laid.layers), `${label}: the stack differs from the op channel's`);
    assert(doc.version === laid.version, `${label}: format version ${doc.version} against the op channel's ${laid.version}`);
    const made = doc.layers.filter((l) => l.recipe && (l.recipe.op.startsWith('portrait') || l.recipe.op === 'fieldStrokes'));
    assert(made.length > 0 && made.every((l) => l.recipe!.by === 'owner' && l.madeBy === undefined), `${label}: a layer the runner made is not the owner's`);
    let records = 0;
    if (hasDetail) {
      // an engine bake keeps the records: the eyes' detail carries its strokes on both surfaces
      const detail = doc.layers.find((l) => l.id === 'painted-detail')!;
      const theirs = laid.layers.find((l) => l.id === 'painted-detail')!;
      assert(Array.isArray(theirs.strokes) && theirs.strokes.length > 400 && theirs.recipe?.params.bake === 'native', `the op channel's detail: ${theirs.strokes?.length} records, bake ${JSON.stringify(theirs.recipe?.params.bake)}`);
      assert(detail.strokes?.length === theirs.strokes.length && detail.strokes.every((r) => r.by === 'owner') && theirs.strokes.every((r) => r.by === 'agent'), `the runner's detail carries ${detail.strokes?.length} records as the owner's; the op channel's ${theirs.strokes.length} as the agent's`);
      records = detail.strokes.length;
    }
    console.log(`      ${label}: ${run.files.length} files — ${baked} stroke layers byte for byte, alpha and opaque colour identical in the rest, ${lowAlpha} pixels under a low alpha within ${worst.toFixed(0)} level premultiplied; ${made.length} layers laid as the owner's${hasDetail ? `, the detail with ${records} records` : ''}`);
  }
});

await test('the runner refuses before anything is laid — a taken id, a parse it does not run, strokes not baked through the paint engine', async () => {
  // the project is painted already: the batch's first op finds the id taken, and no picture is read for it
  const { dir } = await painted;
  const { doc } = workingCopy(dir);
  const before = JSON.stringify(doc.layers);
  const taken = await refusal(paintedPortraitOps(PARAMS, doc.layers), doc);
  assert(/portraitTone: a layer "painted-[a-z-]+" already exists/.test(taken), `taken id: ${taken}`);
  // the parse is the editor's own undo step, before the batch
  const parse = await refusal([{ op: 'faceParse', id: 'photo' }], doc);
  assert(parse.includes('parse the photo before the batch'), `faceParse: ${parse}`);
  assert(JSON.stringify(doc.layers) === before, 'a refused batch moved the stack');
  // one ink: the batch bakes every stroke op through the paint engine, and the runner lays no other bake —
  // the shared brush's (`bake: true`) and bare records are the op channel's. Said first, before a layer is looked up
  const batch = paintedPortraitOps(PARAMS, freshLayers());
  const strokes = batch.filter((o) => o.op === 'fieldStrokes' || o.op === 'portraitDetail');
  assert(strokes.length === 4 && strokes.every((o) => o.bake === 'native'), `the batch bakes its ${strokes.length} stroke ops through the paint engine: ${strokes.map((o) => JSON.stringify(o.bake)).join(' ')}`);
  const start = workingCopy(fresh('runner-ink')).doc;
  const shared = await refusal([{ ...strokes[0]!, bake: true }] as Op[], start);
  assert(shared.includes('fieldStrokes: the paint engine bakes strokes here'), `the shared brush's bake: ${shared}`);
  const { bake: _bake, ...bareRecords } = strokes[0]!;
  const records = await refusal([bareRecords as Op], start);
  assert(records.includes('fieldStrokes: the paint engine bakes strokes here'), `bare records: ${records}`);
  const detail = await refusal([{ ...strokes[3]!, bake: 'ts' }] as Op[], start);
  assert(detail.includes('portraitDetail: the paint engine bakes the detail here'), `the detail through the shared brush: ${detail}`);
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
