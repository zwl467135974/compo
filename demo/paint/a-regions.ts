// Colour rebuild, stage A — the REGION masks. Each region is the face
// parser's class shape (geometry only): smoothed, hole-filled, kept as its
// largest connected piece, then resolved by priority (hair over skin over
// cloth) and feathered 1px. No rectangle ever touches an edge again.
// Writes images/<region>.region.png (compo masks) + a contour overlay.
// Usage: npx tsx demo/paint/a-regions.ts
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, smoothBinary, fillHoles, keepLargest, blurField, luma, dilate, writeGrayPng, writeRgbPng } from './lib.js';

const labels = await labelsAtDoc();
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const N = DOC_W * DOC_H;
const of = (classes: number[]): Float32Array => {
  const set = new Set(classes);
  const m = new Float32Array(N);
  for (let i = 0; i < N; i++) m[i] = set.has(labels[i]) ? 1 : 0;
  return m;
};
const union = (a: Float32Array, b: Float32Array): Float32Array => { const o = new Float32Array(N); for (let i = 0; i < N; i++) o[i] = a[i] || b[i] ? 1 : 0; return o; };
const subtract = (a: Float32Array, b: Float32Array): Float32Array => { const o = new Float32Array(N); for (let i = 0; i < N; i++) o[i] = a[i] && !b[i] ? 1 : 0; return o; };
const area = (m: Float32Array): number => { let n = 0; for (let i = 0; i < N; i++) n += m[i]; return n; };

// --- skin: face + both ears + the neck, one continuous piece ----------------
let skin = of([CLS.face, CLS.earA, CLS.earB, CLS.neck]);
skin = smoothBinary(skin, DOC_W, DOC_H, 3.6);
skin = fillHoles(skin, DOC_W, DOC_H); // eyes / brows / nose / lips sit inside the face
skin = keepLargest(skin, DOC_W, DOC_H, 1);
console.log('skin px', area(skin));

// --- hair --------------------------------------------------------------------
let hair = of([CLS.hair]);
hair = smoothBinary(hair, DOC_W, DOC_H, 3.6);
hair = fillHoles(hair, DOC_W, DOC_H);
hair = keepLargest(hair, DOC_W, DOC_H, 1);
console.log('hair px', area(hair));

// --- cloth: the parser's panel ∪ the dark pixels that are not hair -----------
const dark = new Float32Array(N);
for (let i = 0; i < N; i++) dark[i] = luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2]) < 62 ? 1 : 0;
let cloth = union(of([CLS.cloth]), subtract(dark, hair));
cloth = smoothBinary(cloth, DOC_W, DOC_H, 3.6);
cloth = fillHoles(cloth, DOC_W, DOC_H); // the necklace sits on the top
cloth = keepLargest(cloth, DOC_W, DOC_H, 3, 3000); // the centre panel + the two shoulders (the hair curtains part them)
console.log('cloth px', area(cloth));

// the parser's edge sits at the fringe START (luma 220); the eye reads the
// hair to the transition's midpoint (luma 150, measured 3-4px further in
// than the fringe start on each side) — so the painted hair grows 3px out
hair = dilate(hair, DOC_W, DOC_H, 3);
// --- priority: hair over skin over cloth -------------------------------------
cloth = subtract(cloth, union(skin, hair));
skin = subtract(skin, hair);
const feather = (m: Float32Array): Float32Array => blurField(m, DOC_W, DOC_H, 1.5);
const skinM = feather(skin), hairM = feather(hair), clothM = feather(cloth);
writeGrayPng(ROOT + '/images/skin.region.png', skinM, DOC_W, DOC_H);
writeGrayPng(ROOT + '/images/hair.region.png', hairM, DOC_W, DOC_H);
writeGrayPng(ROOT + '/images/cloth.region.png', clothM, DOC_W, DOC_H);
console.log('regions written');

// --- the contour overlay: the regions over the photo + the line art -----------
const la = await loadRgba(ROOT + '/images/line-art.png');
const edgeOf = (m: Float32Array): Uint8Array => {
  const e = new Uint8Array(N);
  for (let y = 1; y < DOC_H - 1; y++) for (let x = 1; x < DOC_W - 1; x++) {
    const i = y * DOC_W + x;
    if (m[i] >= 0.5 && (m[i - 1] < 0.5 || m[i + 1] < 0.5 || m[i - DOC_W] < 0.5 || m[i + DOC_W] < 0.5)) e[i] = 1;
  }
  return e;
};
const es = edgeOf(skinM), eh = edgeOf(hairM), ec = edgeOf(clothM);
const r = new Float32Array(N), g = new Float32Array(N), b = new Float32Array(N);
const X0 = 260, Y0 = 100, W = 900, H = 1220;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (Y0 + y) * DOC_W + X0 + x, o = y * W + x;
  r[o] = photo.d[i * 4]; g[o] = photo.d[i * 4 + 1]; b[o] = photo.d[i * 4 + 2];
  const a = la.d[i * 4 + 3] / 255;
  if (a > 0.05) { const k = 0.75 * a; r[o] = r[o] * (1 - k) + 20 * k; g[o] = g[o] * (1 - k) + 20 * k; b[o] = b[o] * (1 - k) + 20 * k; }
  if (es[i]) { r[o] = 0; g[o] = 230; b[o] = 255; }
  if (eh[i]) { r[o] = 255; g[o] = 220; b[o] = 0; }
  if (ec[i]) { r[o] = 60; g[o] = 110; b[o] = 255; }
}
const out = `demo/genesis-face/regions-overlay-${Date.now() % 100000}.png`;
writeRgbPng(out, r, g, b, W, H);
console.log(out);
