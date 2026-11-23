// Colour rebuild, stage C — the flat-colour layers + their shade fields.
// Every layer here is a SOLID colour (a compo procedural fill) revealed by a
// mask: the region mask (stage A geometry) times a measured luminance band
// of the photo. The photo's tone never enters an output pixel — only which
// band of its own luminance a point falls in (a 0..1 mask value).
//   p-cloth        flat black           mask cloth.region
//   p-cloth-light  fold sheen        clip p-cloth      mask cloth.light
//   p-hair         flat dark brown      mask hair.region
//   p-hair-dark    the lengths       clip p-hair       mask hair.dark
//   p-hair-light   the lit waves     clip p-hair       mask hair.light
//   p-hair-glint   the crown sheen   clip p-hair       mask hair.glint
//   p-skin         flat skin           mask skin.region
//   p-skin-shadow  form shadow       clip p-skin       mask skin.shadow
//   p-skin-deep    the deepest shade clip p-skin       mask skin.deep
//   p-skin-light   the lit planes    clip p-skin       mask skin.light
// Usage: npx tsx demo/paint/c-layers.ts
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, luma, blurField, normalizedConvolution, dilate, writeGrayPng, writeFileSync } from './lib.js';
import { applyOps, type Op } from '../../src/ops.js';
import { loadProject } from '../../src/loader.js';
import { renderProjectPng } from '../../src/render.js';
import { createCanvas } from '@napi-rs/canvas';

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
const ss = (x: number, e0: number, e1: number): number => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const pctUnder = (mask: Float32Array, fracs: number[]): number[] => {
  const vals: number[] = [];
  for (let i = 0; i < N; i++) if (mask[i] >= 0.99) vals.push(L[i]);
  vals.sort((a, b) => a - b);
  return fracs.map((f) => vals[Math.min(vals.length - 1, Math.floor(f * vals.length))] ?? 0);
};
const masked = (f: Float32Array, region: Float32Array): Float32Array => { const o = new Float32Array(N); for (let i = 0; i < N; i++) o[i] = f[i] * region[i]; return o; };
const classMask = (classes: number[]): Float32Array => {
  const set = new Set(classes);
  const m = new Float32Array(N);
  for (let i = 0; i < N; i++) m[i] = set.has(labels[i]) ? 1 : 0;
  return m;
};

// ---------------------------------------------------------------- skin ----
// the features (brows, eyes, lips) are painted as their own shapes later:
// their luminance is not skin shading, so it is filled from the surroundings
// before the field is read (the nose class stays — its shading IS the nose)
{
  const feat = classMask([CLS.browA, CLS.browB, CLS.eyeA, CLS.eyeB, CLS.lipUpper, CLS.lipLower]);
  const w = new Float32Array(N);
  for (let i = 0; i < N; i++) w[i] = 1 - feat[i];
  const filled = normalizedConvolution(L, w, DOC_W, DOC_H, 14);
  // the fill rules ON the features and ~8px around them (fading out by ~15px):
  // the lashes / the iris / the lips must not bleed into the skin as dark
  // rings, while the real shading further out (socket, under-brow, under-lip)
  // stays
  const m = blurField(dilate(feat, DOC_W, DOC_H, 8), DOC_W, DOC_H, 6);
  const F0 = blurField(L, DOC_W, DOC_H, 4.5, 255), F1 = blurField(filled, DOC_W, DOC_H, 4.5, 255);
  const Ls = new Float32Array(N);
  for (let i = 0; i < N; i++) Ls[i] = F1[i] * m[i] + F0[i] * (1 - m[i]);
  const [p04, p78, p97] = pctUnder(masked(new Float32Array(N).fill(1), skinR), [0.04, 0.78, 0.97]);
  console.log('skin luma p04/p78/p97', p04, p78, p97);
  const shadow = new Float32Array(N), deep = new Float32Array(N), light = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (skinR[i] <= 0) continue;
    const s = Math.max(0, Math.min(1, (p78 - Ls[i]) / (p78 - p04)));
    shadow[i] = ss(s, 0.1, 0.8) * skinR[i];
    deep[i] = ss(s, 0.62, 1) * 0.85 * skinR[i];
    light[i] = ss((Ls[i] - p78) / (p97 - p78), 0.35, 1) * skinR[i];
  }
  writeGrayPng(ROOT + '/images/skin.shadow.png', shadow, DOC_W, DOC_H);
  writeGrayPng(ROOT + '/images/skin.deep.png', deep, DOC_W, DOC_H);
  writeGrayPng(ROOT + '/images/skin.light.png', blurField(light, DOC_W, DOC_H, 7), DOC_W, DOC_H);
}

// ---------------------------------------------------------------- hair ----
{
  const Lh = blurField(L, DOC_W, DOC_H, 2.2, 255);
  const [p02, p50, p90] = pctUnder(masked(new Float32Array(N).fill(1), hairR), [0.02, 0.5, 0.9]);
  console.log('hair luma p02/p50/p90', p02, p50, p90);
  const dark = new Float32Array(N), light = new Float32Array(N), glint = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (hairR[i] <= 0) continue;
    dark[i] = ss((p50 - Lh[i]) / (p50 - p02), 0.05, 0.95) * hairR[i];
    light[i] = ss((Lh[i] - p50) / (p90 - p50), 0.05, 1) * hairR[i];
    glint[i] = ss((Lh[i] - 125) / (175 - 125), 0, 1) * hairR[i];
  }
  writeGrayPng(ROOT + '/images/hair.dark.png', dark, DOC_W, DOC_H);
  writeGrayPng(ROOT + '/images/hair.light.png', light, DOC_W, DOC_H);
  writeGrayPng(ROOT + '/images/hair.glint.png', glint, DOC_W, DOC_H);
}

// --------------------------------------------------------------- cloth ----
{
  const Lc = blurField(L, DOC_W, DOC_H, 5, 255);
  const light = new Float32Array(N);
  for (let i = 0; i < N; i++) light[i] = ss((Lc[i] - 27) / (52 - 27), 0.15, 1) * clothR[i];
  writeGrayPng(ROOT + '/images/cloth.light.png', light, DOC_W, DOC_H);
}

// ------------------------------------------------------------- the layers ----
// the palette: every colour of the painting, from palette.json's bands
const PAINT = {
  'p-cloth': [27, 23, 24], 'p-cloth-light': [70, 62, 62],
  'p-hair': [46, 32, 28], 'p-hair-dark': [20, 13, 11], 'p-hair-light': [122, 95, 82], 'p-hair-glint': [178, 144, 124],
  'p-skin': [228, 197, 179], 'p-skin-shadow': [198, 160, 142], 'p-skin-deep': [156, 114, 102], 'p-skin-light': [246, 218, 204],
} as const;
writeFileSync('demo/genesis-face/paint-params.json', JSON.stringify({
  note: 'stage C — flat colour layers (compo procedural fills) + measured luminance-band masks. Colours: mean photo colour of a luminance band under the region (b-palette.ts).',
  colours: PAINT,
  skin: { featureFillSigma: 14, fieldSigma: 4.5, bands: { shadow: [0.1, 0.8], deep: [0.62, 1], light: [0.25, 1] }, lumaPct: [0.04, 0.78, 0.97] },
  hair: { fieldSigma: 2.2, lumaPct: [0.02, 0.5, 0.9], glintLuma: [125, 175] },
  cloth: { fieldSigma: 5, luma: [27, 52] },
}, null, 1));

type Spec = { id: string; name: string; above: string; clipTo?: string; mask: string; opacity?: number };
const SPECS: Spec[] = [
  { id: 'p-cloth', name: '上衣·底色', above: 'canvas-tone', mask: 'cloth.region.png' },
  { id: 'p-cloth-light', name: '上衣·褶皱亮部', above: 'p-cloth', clipTo: 'p-cloth', mask: 'cloth.light.png' },
  { id: 'p-hair', name: '头发·底色', above: 'p-cloth-light', mask: 'hair.region.png' },
  { id: 'p-hair-dark', name: '头发·暗部', above: 'p-hair', clipTo: 'p-hair', mask: 'hair.dark.png' },
  { id: 'p-hair-light', name: '头发·受光发波', above: 'p-hair-dark', clipTo: 'p-hair', mask: 'hair.light.png' },
  { id: 'p-hair-glint', name: '头发·光泽', above: 'p-hair-light', clipTo: 'p-hair', mask: 'hair.glint.png', opacity: 0.9 },
  { id: 'p-skin', name: '肤色·脸脖耳', above: 'p-hair-glint', mask: 'skin.region.png' },
  { id: 'p-skin-shadow', name: '肤色·明暗', above: 'p-skin', clipTo: 'p-skin', mask: 'skin.shadow.png' },
  { id: 'p-skin-deep', name: '肤色·最深阴影', above: 'p-skin-shadow', clipTo: 'p-skin', mask: 'skin.deep.png', opacity: 0.9 },
  { id: 'p-skin-light', name: '肤色·受光面', above: 'p-skin-deep', clipTo: 'p-skin', mask: 'skin.light.png', opacity: 0.55 },
];

const proj = loadProject(ROOT);
const have = new Set(proj.manifest.layers.map((l) => l.id));
const ops: Op[] = [];
// the broken paint layers leave the view (removed for good in the wrap-up)
for (const id of ['body-paint', 'paint-base', 'hair-detail', 'neck-paint', 'face-zones', 'ear-paint']) {
  if (have.has(id)) ops.push({ op: 'updateLayer', id, patch: { visible: false } });
}
for (const s of SPECS) {
  const hex = '#' + (PAINT as Record<string, readonly number[]>)[s.id].map((v) => v.toString(16).padStart(2, '0')).join('');
  if (have.has(s.id)) {
    ops.push({ op: 'importImage', as: s.id, fill: { width: DOC_W, height: DOC_H, background: hex } });
    ops.push({ op: 'updateLayer', id: s.id, patch: { name: s.name, visible: true, opacity: s.opacity ?? 1, ...(s.clipTo ? { clipTo: s.clipTo } : {}) } });
  } else {
    ops.push({ op: 'importImage', as: s.id, fill: { width: DOC_W, height: DOC_H, background: hex } });
    ops.push({ op: 'addLayer', above: s.above, layer: { id: s.id, kind: 'image', name: s.name, visible: true, opacity: s.opacity ?? 1, imageFile: `images/${s.id}.png`, ...(s.clipTo ? { clipTo: s.clipTo } : {}) } });
  }
  ops.push({ op: 'setMask', id: s.id, file: `images/${s.mask}` });
}
ops.push({ op: 'updateLayer', id: 'photo-ref', patch: { visible: false } });
ops.push({ op: 'updateLayer', id: 'line-art', patch: { visible: true } });
await applyOps(ROOT, ops);
console.log('layers pushed:', SPECS.length);

// ------------------------------------------------------------- the look ----
const full = await renderProjectPng(loadProject(ROOT));
writeFileSync('demo/genesis-face/paint-c-full.png', full);
const img = await loadImageBytes(full);
const view = createCanvas(Math.round(DOC_W * 0.72), Math.round(DOC_H * 0.72));
view.getContext('2d').drawImage(img, 0, 0, view.width, view.height);
const out = `demo/genesis-face/paint-c-view-${Date.now() % 100000}.png`;
writeFileSync(out, view.toBuffer('image/png'));
console.log(out);

async function loadImageBytes(bytes: Buffer): Promise<import('@napi-rs/canvas').Image> {
  return (await import('@napi-rs/canvas')).loadImage(bytes);
}
