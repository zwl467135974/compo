// Colour rebuild, stage C — the TONE-CURVE layers.
// Each region (cloth / hair / skin) is painted from its own measured tone
// curve: the mean photo colour of the region's pixels at each luminance
// level. The levels are stacked as flat colour layers whose masks are the
// CUMULATIVE shares of a smoothed luminance field —
//   mask_k(x) = clamp((field(x) - level[k-1]) / (level[k] - level[k-1]), 0, 1)
// with the darkest level as the opaque base, so ordinary source-over
// compositing reproduces the piecewise-linear curve exactly:
//   colour(x) = curve(field(x))
// The field is a low-pass of the photo's luminance (never its colour), read
// only inside the region and extended to its edges from the inside — the
// photo's soft silhouettes (the hair's 10px bright fringe) cannot bleed in.
//
//   p-cloth        base (darkest stop)    mask cloth.region
//   p-cloth-t1..   lighter stops          clip p-cloth
//   p-hair         base                   mask hair.region
//   p-hair-t1..    lighter stops          clip p-hair
//   p-skin         base                   mask skin.region
//   p-skin-t1..    lighter stops          clip p-skin
// Usage: npx tsx demo/paint/c-layers.ts
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, luma, blurField, normalizedConvolution, erode, writeGrayPng, writeFileSync } from './lib.js';
import { applyOps, type Op } from '../../src/ops.js';
import { loadProject } from '../../src/loader.js';
import { renderProjectPng } from '../../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';

const N = DOC_W * DOC_H;
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const labels = await labelsAtDoc();
const regionOf = async (file: string): Promise<Float32Array> => {
  const m = await loadRgba(ROOT + '/images/' + file);
  const f = new Float32Array(N);
  for (let i = 0; i < N; i++) f[i] = m.d[i * 4] / 255;
  return f;
};
const skinR = await regionOf('skin.region.png'), hairR = await regionOf('hair.region.png'), clothR = await regionOf('cloth.region.png');
const L = new Float32Array(N);
for (let i = 0; i < N; i++) L[i] = luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2]);
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const binOf = (m: Float32Array): Float32Array => { const b = new Float32Array(N); for (let i = 0; i < N; i++) b[i] = m[i] >= 0.5 ? 1 : 0; return b; };
const classMask = (classes: number[]): Float32Array => {
  const set = new Set(classes);
  const m = new Float32Array(N);
  for (let i = 0; i < N; i++) m[i] = set.has(labels[i]) ? 1 : 0;
  return m;
};
const weightOf = (bin: Float32Array): Float32Array => new Float32Array(N).map((_, i) => (bin[i] > 0.5 ? 1 : 0));

// ------------------------------------------------------------ the fields ----
// SKIN: the features (brows, eyes, lips — painted as their own shapes) are
// not skin shading: their luminance is filled from the surroundings and that
// fill rules on them and ~4px around, so no dark rings; further out the
// photo's own shading (lids, socket, under-brow, under-lip, the jaw's shadow) stays
let skinField: Float32Array;
{
  const eyesBrows = classMask([CLS.browA, CLS.browB, CLS.eyeA, CLS.eyeB]);
  const lips = classMask([CLS.lipUpper, CLS.lipLower]);
  const feat = new Float32Array(N);
  for (let i = 0; i < N; i++) feat[i] = eyesBrows[i] || lips[i] ? 1 : 0;
  const w = new Float32Array(N);
  for (let i = 0; i < N; i++) w[i] = 1 - feat[i];
  // the skin's own low-pass: a NORMALIZED blur over the non-feature pixels.
  // A plain blur mixed the lashes' and the lips' darkness into the skin
  // around them (dark, bruise-like rings); blending a fill in over a zone
  // only moved the ring outward. Excluding the features, the field next to
  // an eye is the lid's own shade — and inside a feature it is the fill.
  void eyesBrows; void lips;
  skinField = normalizedConvolution(L, w, DOC_W, DOC_H, 4.5);
}
// HAIR: read only inside the parser's own hair class, extended to the painted
// edge from the inside (the photo's silhouette is a 10px bright fringe). The
// photo's hair is soft — its sheen is broad bands, not per-strand streaks — so
// the field is a real low-pass (a small blur read the 2-3px texture as marbling)
let hairField: Float32Array;
{
  // the parser carries "hair" on past the photo's bottom cut (white rows
  // there): everything stops at the painted hair region, which is cut
  const inHair = new Float32Array(N).map((_, i) => (labels[i] === CLS.hair && hairR[i] >= 0.5 ? 1 : 0));
  // the inward average feeds only the 5px rim between the parser's class
  // and the painted edge (the photo's silhouette is a bright blur); inside,
  // the field is the photo's OWN luma — the wave sheen lives there
  const ext = normalizedConvolution(L, weightOf(erode(inHair, DOC_W, DOC_H, 2)), DOC_W, DOC_H, 9);
  const core = erode(inHair, DOC_W, DOC_H, 6);
  const mixed = new Float32Array(N);
  for (let i = 0; i < N; i++) mixed[i] = core[i] > 0.5 ? L[i] : ext[i];
  hairField = blurField(mixed, DOC_W, DOC_H, 1.8, 255);
  // the photo is cut across the lengths: the field's last rows repeat the
  // last true row (the extension near the cut read as a lighter strip)
  let cutY = 0;
  for (let y = DOC_H - 1; y >= 0 && !cutY; y--) for (let x = 600; x < 840; x++) if (luma(photo.d[(y * DOC_W + x) * 4], photo.d[(y * DOC_W + x) * 4 + 1], photo.d[(y * DOC_W + x) * 4 + 2]) < 110) { cutY = y; break; }
  for (let y = cutY - 7; y < DOC_H; y++) for (let x = 0; x < DOC_W; x++) hairField[y * DOC_W + x] = hairField[(cutY - 8) * DOC_W + x];
}
// CLOTH: the same, from inside the top
let clothField: Float32Array;
{
  const wCloth = weightOf(erode(binOf(clothR), DOC_W, DOC_H, 3));
  clothField = blurField(normalizedConvolution(L, wCloth, DOC_W, DOC_H, 6), DOC_W, DOC_H, 2, 255);
}

// ---------------------------------------------------------- the curves ----
type RGB = [number, number, number];
const hex = (c: RGB): string => '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
/** the mean photo colour of `inside` pixels at each luminance level (the
 *  tone curve); levels too few pixels voted for take their neighbours'
 *  interpolation */
const toneCurve = (name: string, levels: number[], inside: Uint8Array): RGB[] => {
  const sum: RGB[] = levels.map(() => [0, 0, 0]);
  const votes: number[] = levels.map(() => 0);
  // each pixel votes for the two levels it sits between
  for (let i = 0; i < N; i++) {
    if (!inside[i]) continue;
    const Lv = L[i];
    let k = 0;
    while (k < levels.length - 2 && Lv > levels[k + 1]) k++;
    const t = clamp((Lv - levels[k]) / (levels[k + 1] - levels[k]), 0, 1);
    for (const [j, wt] of [[k, 1 - t], [k + 1, t]] as Array<[number, number]>) {
      if (wt <= 0) continue;
      sum[j][0] += photo.d[i * 4] * wt; sum[j][1] += photo.d[i * 4 + 1] * wt; sum[j][2] += photo.d[i * 4 + 2] * wt; votes[j] += wt;
    }
  }
  const out: RGB[] = levels.map((_, j) => (votes[j] >= 40 ? (sum[j].map((v) => v / votes[j]) as RGB) : [NaN, NaN, NaN]));
  for (let j = 0; j < levels.length; j++) {
    if (!Number.isNaN(out[j][0])) continue;
    let a = j - 1, b = j + 1;
    while (a >= 0 && Number.isNaN(out[a][0])) a--;
    while (b < levels.length && Number.isNaN(out[b][0])) b++;
    if (a < 0 && b >= levels.length) throw new Error(name + ': no pixels at all');
    if (a < 0) { out[j] = [...out[b]] as RGB; continue; }
    if (b >= levels.length) { out[j] = [...out[a]] as RGB; continue; }
    const t = (levels[j] - levels[a]) / (levels[b] - levels[a]);
    out[j] = out[a].map((v, c) => v + (out[b][c] - v) * t) as RGB;
  }
  console.log(name + ' tone curve (luma → rgb):', levels.map((lv, j) => `${lv}→(${out[j].map(Math.round).join(',')})`).join('  '));
  return out;
};
const insideOf = (bin: Float32Array, r: number): Uint8Array => { const e = erode(bin, DOC_W, DOC_H, r); const u = new Uint8Array(N); for (let i = 0; i < N; i++) u[i] = e[i] > 0.5 ? 1 : 0; return u; };

const CLOTH_LEVELS = [22, 32, 55];
const HAIR_LEVELS = [16, 28, 42, 60, 85, 125];
const SKIN_LEVELS = [128, 152, 174, 192, 205, 216];
const curves = {
  cloth: toneCurve('cloth', CLOTH_LEVELS, insideOf(binOf(clothR), 4)),
  hair: toneCurve('hair', HAIR_LEVELS, insideOf(classMask([CLS.hair]), 4)),
  skin: toneCurve('skin', SKIN_LEVELS, insideOf(binOf(skinR), 3)),
};
// One skin curve is dominated by whatever dark skin is most abundant — the
// neck's shadow, which is browner than the face's (eye sockets, under the
// lip, the jaw's sides). A face-only curve reads pinker in the low stops;
// the two cold judges read the one-curve shadows as "grey-brown blotches".
// The low stops take a mix biased toward the face's own shadow tone.
{
  const faceOnly = toneCurve('skinFace', SKIN_LEVELS, insideOf(binOf(classMask([CLS.face, CLS.earA, CLS.earB])), 3));
  for (let k = 0; k < SKIN_LEVELS.length; k++) {
    const w = SKIN_LEVELS[k] <= 180 ? 0.6 : 0.3;
    for (let c = 0; c < 3; c++) curves.skin[k][c] = curves.skin[k][c] * (1 - w) + faceOnly[k][c] * w;
  }
  console.log('skin curve after the face-weighted shadow tone:', SKIN_LEVELS.map((lv, k) => `${lv}→(${curves.skin[k].map(Math.round).join(',')})`).join('  '));
}
// The curve maps luma alone, so a pink cheek and a yellow forehead at one
// luma get one colour. The skin's REDNESS anomaly (its R − G above what its
// luma predicts, low-pass) is a second measured mask: where the skin is
// redder than its shade explains (cheeks, ears, nose tip, the lids) a flat
// blush colour shows through.
let blushMask: Float32Array;
{
  const inside = insideOf(binOf(skinR), 3);
  const bins: Array<number[]> = Array.from({ length: 24 }, () => []);
  for (let i = 0; i < N; i++) {
    if (!inside[i]) continue;
    const Lv = L[i];
    bins[Math.min(23, Math.floor(Lv / 12))].push(photo.d[i * 4] - photo.d[i * 4 + 1]);
  }
  const expected = bins.map((b) => (b.length ? b.reduce((a, v) => a + v, 0) / b.length : NaN));
  for (let k = 0; k < expected.length; k++) if (Number.isNaN(expected[k])) expected[k] = expected[Math.max(0, k - 1)];
  const anom = new Float32Array(N), w = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (!inside[i]) continue;
    const k = Math.min(23, Math.floor(L[i] / 12));
    anom[i] = photo.d[i * 4] - photo.d[i * 4 + 1] - expected[k];
    w[i] = 1;
  }
  // low-pass: blur(anom·w) / blur(w), the fields scaled to 8-bit
  const bw = blurField(w, DOC_W, DOC_H, 9);
  const scaled = new Float32Array(N).map((_, i) => clamp(anom[i] * w[i] / 40 + 0.5, 0, 1));
  const num = blurField(scaled, DOC_W, DOC_H, 9);
  blushMask = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = bw[i] > 0.05 ? (num[i] - 0.5) * 40 / bw[i] : 0;
    blushMask[i] = clamp((a - 4) / 12, 0, 1) * skinR[i];
  }
  writeGrayPng(`${ROOT}/images/skin.blush.png`, blurField(blushMask, DOC_W, DOC_H, 4), DOC_W, DOC_H);
}

// ----------------------------------------------------------- the layers ----
type Spec = { id: string; name: string; above: string; clipTo?: string; mask: string; colour: RGB; opacity?: number };
const SPECS: Spec[] = [];
const addRegion = (key: 'cloth' | 'hair' | 'skin', title: string, above: string, field: Float32Array, levels: number[], regionFile: string): string => {
  const rgb = curves[key];
  const ids = levels.map((_, k) => (k === 0 ? `p-${key}` : `p-${key}-t${k}`));
  // the field itself stays in the project (luma, 8-bit): the stroke stage
  // picks each stroke's colour from the same field and the same levels
  writeGrayPng(`${ROOT}/images/${key}.field.png`, new Float32Array(N).map((_, i) => field[i] / 255), DOC_W, DOC_H);
  SPECS.push({ id: ids[0], name: `${title}·底色`, above, mask: regionFile, colour: rgb[0] });
  for (let k = 1; k < levels.length; k++) {
    const mask = new Float32Array(N);
    for (let i = 0; i < N; i++) mask[i] = clamp((field[i] - levels[k - 1]) / (levels[k] - levels[k - 1]), 0, 1);
    const file = `${key}.t${k}.png`;
    writeGrayPng(`${ROOT}/images/${file}`, mask, DOC_W, DOC_H);
    SPECS.push({ id: ids[k], name: `${title}·色阶${levels[k]}`, above: ids[k - 1], clipTo: ids[0], mask: file, colour: rgb[k] });
  }
  return ids[ids.length - 1];
};
let top = 'canvas-tone';
top = addRegion('cloth', '上衣', top, clothField, CLOTH_LEVELS, 'cloth.region.png');
top = addRegion('hair', '头发', top, hairField, HAIR_LEVELS, 'hair.region.png');
top = addRegion('skin', '肤色', top, skinField, SKIN_LEVELS, 'skin.region.png');
SPECS.push({ id: 'p-skin-blush', name: '肤色·红晕（实测红度异常）', above: 'p-skin-t5', clipTo: 'p-skin', mask: 'skin.blush.png', colour: [238, 142, 138], opacity: 0.5 });
void top;

writeFileSync('demo/genesis-face/paint-params.json', JSON.stringify({
  note: 'stage C — tone-curve layers: per region, the measured luma→rgb curve (mean photo colour of the region at each level) stacked as flat colour layers with cumulative-share masks over a low-pass luminance field. No photo colour is copied: a layer is a flat colour, its mask is a function of the smoothed luminance. The skin curve\'s low stops are weighted toward the face-only shadow tone (the neck\'s shadow is browner).',
  cloth: { levels: CLOTH_LEVELS, curve: curves.cloth.map((c) => c.map(Math.round)) },
  hair: { levels: HAIR_LEVELS, curve: curves.hair.map((c) => c.map(Math.round)) },
  skin: { levels: SKIN_LEVELS, curve: curves.skin.map((c) => c.map(Math.round)), blush: [238, 142, 138] },
}, null, 1));

// the first attempt's shade layers and the shelved strand layer leave the stack
const RETIRED = ['p-cloth-light', 'p-hair-dark', 'p-hair-light', 'p-hair-glint', 'p-skin-shadow', 'p-skin-deep', 'p-skin-light', 'p-hair-strands'];
void RETIRED;
const proj = loadProject(ROOT);
const have = new Set(proj.manifest.layers.map((l) => l.id));
const ops: Op[] = [];
for (const id of RETIRED) if (have.has(id)) ops.push({ op: 'removeLayer', id });
for (const s of SPECS) {
  if (have.has(s.id)) {
    ops.push({ op: 'importImage', as: s.id, fill: { width: DOC_W, height: DOC_H, background: hex(s.colour) } });
    ops.push({ op: 'updateLayer', id: s.id, patch: { name: s.name, visible: true, opacity: s.opacity ?? 1, ...(s.clipTo ? { clipTo: s.clipTo } : {}) } });
  } else {
    ops.push({ op: 'importImage', as: s.id, fill: { width: DOC_W, height: DOC_H, background: hex(s.colour) } });
    ops.push({ op: 'addLayer', above: s.above, layer: { id: s.id, kind: 'image', name: s.name, visible: true, opacity: s.opacity ?? 1, imageFile: `images/${s.id}.png`, ...(s.clipTo ? { clipTo: s.clipTo } : {}) } });
  }
  ops.push({ op: 'setMask', id: s.id, file: `images/${s.mask}` });
}
ops.push({ op: 'updateLayer', id: 'photo-ref', patch: { visible: false } });
ops.push({ op: 'updateLayer', id: 'line-art', patch: { visible: true } });
await applyOps(ROOT, ops);
console.log('layers pushed:', SPECS.length, '| retired:', RETIRED.filter((id) => have.has(id)).join(','));

// ------------------------------------------------------------- the look ----
const full = await renderProjectPng(loadProject(ROOT));
writeFileSync('demo/genesis-face/paint-c-full.png', full);
const img = await loadImage(full);
const view = createCanvas(Math.round(DOC_W * 0.72), Math.round(DOC_H * 0.72));
view.getContext('2d').drawImage(img, 0, 0, view.width, view.height);
const out = `demo/genesis-face/paint-c-view-${Date.now() % 100000}.png`;
writeFileSync(out, view.toBuffer('image/png'));
console.log(out);
