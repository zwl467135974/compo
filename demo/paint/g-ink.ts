// Colour rebuild, stage G — the line art reconciled with the paint.
// The ink is classified by GEOMETRY against the region masks (never by
// hand-picking strokes):
//   KEPT      the owner's hand-drawn lines (the jaw U, the left ear) and the
//             generator's lines that still describe the paint: the face
//             outline / hairline, the hair's inner wave lines, the neck sides
//   REMOVED   ink outside the painted subject or within 6px of its outer
//             edge (the old hair contour floated 5-30px off the photo's
//             hair edge and ran double on the right), the old feature lines
//             (brows, eye outlines, the nose stroke — the paint carries
//             them now), the old collar shapes, compact specks (never a
//             thin short stroke: the owner's ear hooks are that thin)
//   DRAWN     the outer silhouette (hair + shoulder tops, from the region
//             boundary), the neckline, the necklace chain
// Usage: npx tsx demo/paint/g-ink.ts
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, luma, dilate, erode, components, components as comps2, blurField, writeFileSync, Pad, traceWindow, pathOf, polylinePath } from './lib.js';
import { createCanvas, Path2D, type SKRSContext2D } from '@napi-rs/canvas';
import { traceMaskToSubpaths } from '../../src/paint/trace.js';
import { applyOps, type Op } from '../../src/ops.js';
import { loadProject } from '../../src/loader.js';
import { renderProjectPng } from '../../src/render.js';

const N = DOC_W * DOC_H;
// the source is ALWAYS the pre-reconciliation ink (the v29 vectorizer's output
// plus the owner's merged strokes): it is kept in the project as a hidden
// layer the first time this runs, so the classification can be re-run and
// the owner's hand can always be compared against
const proj0 = loadProject(ROOT);
const hasOrig = proj0.manifest.layers.some((l) => l.id === 'ink-original');
const ink = await loadRgba(ROOT + (hasOrig ? '/images/ink-original.png' : '/images/line-art.png'));
const photoPx = await loadRgba(ROOT + '/images/photo-base.png');
const photoLuma = (i: number): number => luma(photoPx.d[i * 4], photoPx.d[i * 4 + 1], photoPx.d[i * 4 + 2]);
const labels = await labelsAtDoc();
const readMask = async (file: string): Promise<Float32Array> => {
  const m = await loadRgba(ROOT + '/images/' + file);
  const v = new Float32Array(N);
  for (let i = 0; i < N; i++) v[i] = m.d[i * 4] / 255;
  return v;
};
const skinM = await readMask('skin.region.png'), hairM = await readMask('hair.region.png'), clothM = await readMask('cloth.region.png');
const subject = new Float32Array(N);
for (let i = 0; i < N; i++) subject[i] = skinM[i] >= 0.5 || hairM[i] >= 0.5 || clothM[i] >= 0.5 ? 1 : 0;

// ------------------------------------------------------------ 1. classify ----
const remove = new Uint8Array(N);
const inBox = (x: number, y: number, x0: number, y0: number, x1: number, y1: number): boolean => x >= x0 && x <= x1 && y >= y0 && y <= y1;
{ // outside the subject / on its outer fringe
  const inner = erode(subject, DOC_W, DOC_H, 6);
  for (let i = 0; i < N; i++) if (!subject[i] || !inner[i]) remove[i] = 1;
}
{ // the old feature lines
  const feat = new Float32Array(N);
  const set = new Set<number>([CLS.browA, CLS.browB, CLS.eyeA, CLS.eyeB]);
  for (let i = 0; i < N; i++) feat[i] = set.has(labels[i]) ? 1 : 0;
  // the old eye outlines run ~12px under the eye class (a scrap of the lower
  // arc survived a 9px zone); the brows need less
  for (let i = 0; i < N; i++) if (labels[i] === CLS.eyeA || labels[i] === CLS.eyeB) feat[i] = 2;
  const fzE = dilate(new Float32Array(N).map((_, i) => (feat[i] === 2 ? 1 : 0)), DOC_W, DOC_H, 17);
  const fzB = dilate(new Float32Array(N).map((_, i) => (feat[i] === 1 ? 1 : 0)), DOC_W, DOC_H, 9);
  for (let i = 0; i < N; i++) if (fzE[i] || fzB[i]) remove[i] = 1;
  for (let y = 578; y <= 648; y++) for (let x = 702; x <= 726; x++) remove[y * DOC_W + x] = 1; // the nose stroke
}
for (let y = 984; y <= 1215; y++) for (let x = 560; x <= 890; x++) remove[y * DOC_W + x] = 1; // the old collar shapes
{ // strokes lying on the bare black top (no hair under them in the photo)
  let scratched = 0;
  for (let i = 0; i < N; i++) {
    if (clothM[i] < 0.5 || hairM[i] >= 0.5) continue;
    if (photoLuma(i) < 50) { if (ink.d[i * 4 + 3] > 8 && !remove[i]) scratched++; remove[i] = 1; }
  }
  console.log('ink px removed over the bare top:', scratched);
}
{ // specks: small AND compact. Area alone deleted one of the owner's ear
  // strokes (a 25px-long, 1px hook of the inner ear: the hand-drawn structure
  // is the spec — a thin short line is never a speck)
  const bin = new Float32Array(N);
  for (let i = 0; i < N; i++) bin[i] = ink.d[i * 4 + 3] > 40 && !remove[i] ? 1 : 0;
  const { lab, comps } = components(bin, DOC_W, DOC_H);
  const speck = new Set<number>();
  for (const c of comps) {
    if (c.size >= 30) continue;
    let x0 = DOC_W, x1 = -1, y0 = DOC_H, y1 = -1;
    for (let i = 0; i < N; i++) if (lab[i] === c.label) { const x = i % DOC_W, y = (i - x) / DOC_W; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (Math.max(x1 - x0, y1 - y0) <= 7) speck.add(c.label);
  }
  let dropped = 0;
  for (let i = 0; i < N; i++) if (lab[i] && speck.has(lab[i])) { remove[i] = 1; dropped++; }
  console.log('ink components', comps.length, '| compact specks dropped', speck.size, '(', dropped, 'px ) | thin short strokes kept', comps.length - speck.size);
}
let kept = 0, gone = 0;
for (let i = 0; i < N; i++) { if (ink.d[i * 4 + 3] <= 8) continue; if (remove[i]) gone++; else kept++; }
console.log('ink px kept', kept, 'removed', gone);

// --------------------------------------------------------------- 2. draw ----
const INK: [number, number, number] = [46, 36, 33];
const layer = createCanvas(DOC_W, DOC_H);
const g = layer.getContext('2d');
// the kept strokes, recoloured to the one ink tone
{ const id = g.createImageData(DOC_W, DOC_H);
  const a0 = new Float32Array(N);
  for (let i = 0; i < N; i++) a0[i] = remove[i] ? 0 : ink.d[i * 4 + 3] / 255;
  // Each stroke is re-inked at ONE width: a 1.15px blur smooths the thinned
  // strokes' path (the owner's jaw line came out of the thinning as a
  // wobbling, beaded thread), then the blurred field is divided by the
  // stroke's own peak (a 5px max along it) and cut at a fixed share of that
  // peak — so a 1px hair line and a 2.5px jaw line both come out ≈ 2.3px.
  // (A plain blur + ramp made every line ~5px: the "thick black chin edge"
  // the owner had already flagged.)
  const a1 = blurField(a0, DOC_W, DOC_H, 1.15);
  const peak = dilate(a1, DOC_W, DOC_H, 5);
  for (let i = 0; i < N; i++) {
    const share = a1[i] / Math.max(0.06, peak[i]);
    const t = Math.max(0, Math.min(1, (share - 0.55) / 0.25));
    const faint = Math.min(1, peak[i] * 2.2); // very light strokes stay light
    const a = Math.round((t * t * (3 - 2 * t)) * faint * 255);
    id.data[i * 4] = INK[0]; id.data[i * 4 + 1] = INK[1]; id.data[i * 4 + 2] = INK[2]; id.data[i * 4 + 3] = a;
  }
  g.putImageData(id, 0, 0);
}
/** stroke the outline of a binary mask, only where it runs next to `near` */
const strokeOutline = (mask: Float32Array, width: number, near: Float32Array | null, nearR: number, clip: ((x: number, y: number) => boolean) | null): number => {
  const u8 = new Uint8Array(N);
  for (let i = 0; i < N; i++) u8[i] = mask[i] >= 0.5 ? 255 : 0;
  const subs = traceMaskToSubpaths(u8, DOC_W, DOC_H, 128, 1.8);
  const path = pathOf(subs);
  let drawn = 0;
  const pad = new Pad(0, 0, DOC_W, DOC_H);
  const c = pad.ctx;
  c.strokeStyle = `rgb(${INK.join(',')})`;
  c.lineWidth = width;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.save();
  if (near) {
    const nearPath = pathOf(traceMaskToSubpaths((() => { const v = new Uint8Array(N); const d = dilate(near, DOC_W, DOC_H, nearR); for (let i = 0; i < N; i++) v[i] = d[i] >= 0.5 ? 255 : 0; return v; })(), DOC_W, DOC_H, 128, 1.5));
    c.clip(nearPath);
  }
  c.beginPath();
  for (const s of subs) {
    const a = s.points;
    if (a.length < 2) continue;
    c.moveTo(a[0].x, a[0].y);
    for (let i = 1; i <= a.length; i++) {
      const p = a[i - 1], q = a[i % a.length];
      if (p.h2 && q.h1) c.bezierCurveTo(p.h2.x, p.h2.y, q.h1.x, q.h1.y, q.x, q.y); else c.lineTo(q.x, q.y);
    }
    c.closePath();
  }
  c.stroke();
  c.restore();
  // clip boxes afterwards (a canvas clip cannot express "not the bottom edge")
  const d = c.getImageData(0, 0, DOC_W, DOC_H);
  for (let y = 0; y < DOC_H; y++) for (let x = 0; x < DOC_W; x++) {
    const o = (y * DOC_W + x) * 4;
    if (d.data[o + 3] && clip && !clip(x, y)) d.data[o + 3] = 0;
    if (d.data[o + 3] > 40) drawn++;
  }
  c.putImageData(d, 0, 0);
  pad.commit(g);
  return drawn;
};
// the outer silhouette: the hair's top and sides + the shoulder tops (not the
// photo's cut edges: the bottom and the two vertical cuts stay open)
const onOpenEdge = (x: number, y: number): boolean => y < 1266 && x > 254 && x < 1172;
console.log('silhouette px', strokeOutline(subject, 2.3, null, 0, onOpenEdge));
// the neckline: the skin's outline where it meets the cloth
console.log('neckline px', strokeOutline(skinM, 1.8, clothM, 5, null));
// the necklace chain
{ const pad = new Pad(590, 960, 250, 140);
  const c = pad.ctx;
  c.strokeStyle = `rgb(${INK.join(',')})`;
  c.lineWidth = 1.0;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  for (const pts of [[[630, 986], [661, 1007], [719, 1068]], [[807, 986], [782, 1007], [727, 1068]]] as Array<Array<[number, number]>>) c.stroke(polylinePath(pts));
  c.lineWidth = 1.3;
  c.beginPath();
  c.moveTo(723, 1077); c.bezierCurveTo(719.5, 1080, 716.5, 1082.5, 716.5, 1085.5);
  c.bezierCurveTo(716.5, 1089.5, 719.5, 1091.5, 723, 1091.5);
  c.bezierCurveTo(726.5, 1091.5, 729.5, 1089.5, 729.5, 1085.5);
  c.bezierCurveTo(729.5, 1082.5, 726.5, 1080, 723, 1077);
  c.stroke();
  pad.commit(g);
}

// ------------------------------------------------------------- 3. push ----
writeFileSync('demo/genesis-face/line-art-g.png', layer.toBuffer('image/png'));
const ops: Op[] = [];
if (!hasOrig) {
  writeFileSync('demo/genesis-face/line-art-original.png', (await import('node:fs')).readFileSync(ROOT + '/images/line-art.png'));
  ops.push({ op: 'importImage', as: 'ink-original', source: 'demo/genesis-face/line-art-original.png' });
  ops.push({ op: 'addLayer', above: 'photo-ref', layer: { id: 'ink-original', kind: 'image', name: '线稿原稿（整理前·owner 手绘在此）', visible: false, opacity: 1, imageFile: 'images/ink-original.png' } });
}
ops.push({ op: 'importImage', as: 'line-art', source: 'demo/genesis-face/line-art-g.png' },
  { op: 'updateLayer', id: 'line-art', patch: { name: '线稿（与色块对齐稿）', visible: true, opacity: 0.62 } },
  { op: 'updateLayer', id: 'photo-ref', patch: { visible: false } },
);
await applyOps(ROOT, ops);
const full = await renderProjectPng(loadProject(ROOT));
writeFileSync('demo/genesis-face/paint-g-full.png', full);
const img = await (await import('@napi-rs/canvas')).loadImage(full);
const view = createCanvas(Math.round(DOC_W * 0.72), Math.round(DOC_H * 0.72));
view.getContext('2d').drawImage(img, 0, 0, view.width, view.height);
const out = `demo/genesis-face/paint-g-view-${Date.now() % 100000}.png`;
writeFileSync(out, view.toBuffer('image/png'));
console.log(out);
void blurField; void traceWindow; void luma; void comps2; void Path2D;
