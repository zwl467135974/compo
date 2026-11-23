// Feature details v2: erase the old brow bars + the painted lips from
// paint-base (skin fills, feathered), then paint the brows + the mouth on
// SEPARATE layers as filled shapes (opaque, then blurred) — no per-pixel
// strokes. All geometry + tones measured from the photo (parameters only).
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const photo = await loadImage(root + '/images/photo-base.png');
const pc = createCanvas(photo.width, photo.height);
const pctx = pc.getContext('2d');
pctx.drawImage(photo, 0, 0);
const pd = pctx.getImageData(0, 0, photo.width, photo.height).data;
const luma = (x: number, y: number): number => {
  const i = (y * photo.width + x) * 4;
  return 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2];
};
const proj = loadProject(root);
const pbL = proj.manifest.layers.find((l) => l.id === 'paint-base');
const pb = await loadImage(root + '/' + pbL.imageFile);
const c = createCanvas(pb.width, pb.height);
const ctx = c.getContext('2d');
ctx.drawImage(pb, 0, 0);
// (paint-base sampled directly below — pbTone kept trivial)
const eraseRect = (docX0: number, docY0: number, docX1: number, docY1: number, tone: string, blurPx: number): void => {
  const layer = createCanvas(pb.width, pb.height);
  const lc = layer.getContext('2d');
  lc.fillStyle = tone;
  lc.fillRect(docX0 - 240, docY0 - 160, docX1 - docX0, docY1 - docY0);
  const soft = createCanvas(pb.width, pb.height);
  const sctx = soft.getContext('2d');
  sctx.filter = `blur(${blurPx}px)`;
  sctx.drawImage(layer, 0, 0);
  ctx.drawImage(soft, 0, 0);
};
// sample paint-base's own skin for the erase fills
const pbData = ctx.getImageData(0, 0, pb.width, pb.height).data;
const pbSample = (docX: number, docY: number): string => {
  const i = ((docY - 160) * pb.width + (docX - 240)) * 4;
  return `rgb(${pbData[i]},${pbData[i + 1]},${pbData[i + 2]})`;
};
eraseRect(750, 438, 890, 480, pbSample(800, 430), 4);
eraseRect(556, 438, 706, 480, pbSample(630, 430), 4);
eraseRect(585, 676, 850, 750, pbSample(700, 668), 4);
// --- the brows: the measured silhouettes on a brow layer -----------------
const browLayer = createCanvas(pb.width, pb.height);
const bctx = browLayer.getContext('2d');
const browRows = (xFrom: number, xTo: number): Array<{ y: number; x0: number; x1: number }> => {
  const rows: Array<{ y: number; x0: number; x1: number }> = [];
  for (let y = 444; y <= 474; y += 2) {
    let x0 = -1, x1 = -1;
    for (let x = xFrom; x <= xTo; x++) {
      if (luma(x, y) < 152) { if (x0 < 0) x0 = x; x1 = x; }
    }
    if (x0 >= 0 && x1 > x0) rows.push({ y, x0, x1 });
  }
  return rows;
};
const paintBrow = (rows: Array<{ y: number; x0: number; x1: number }>, extendInner: number): void => {
  for (const row of rows) {
    const x0 = row.x0 - extendInner;
    const w = row.x1 - x0;
    const body = Math.min(1, w / 60);
    bctx.fillStyle = `rgba(96,74,58,${(0.6 + 0.35 * body).toFixed(2)})`;
    bctx.fillRect(x0 - 240, row.y - 160, w, 2);
  }
};
paintBrow(browRows(750, 880), 14); // the right brow: the inner end extends left
paintBrow(browRows(560, 702), 0);  // the left brow as measured
const browSoft = createCanvas(pb.width, pb.height);
{
  const bs = browSoft.getContext('2d');
  bs.filter = 'blur(1.4px)';
  bs.drawImage(browLayer, 0, 0);
}
// --- the mouth: the measured lip silhouette on a mouth layer -------------
const mouthLayer = createCanvas(pb.width, pb.height);
const mctx = mouthLayer.getContext('2d');
const isLip = (x: number, y: number): boolean => {
  const i = (y * photo.width + x) * 4;
  const r = pd[i], g = pd[i + 1], b = pd[i + 2];
  return r > 160 && r - g > 50 && r - b > 35;
};
const lipRows: Array<{ y: number; x0: number; x1: number }> = [];
for (let y = 686; y <= 748; y++) {
  let x0 = -1, x1 = -1;
  for (let x = 600; x <= 830; x++) {
    if (isLip(x, y)) { if (x0 < 0) x0 = x; x1 = x; }
  }
  if (x0 >= 0 && x1 - x0 > 8) lipRows.push({ y, x0, x1 });
}
let partY = 701;
{
  let dv = 999;
  for (let y = 695; y <= 725; y++) {
    let s = 0, n = 0;
    for (let x = 650; x <= 780; x++) {
      const i = (y * photo.width + x) * 4;
      s += 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2];
      n++;
    }
    if (s / n < dv) { dv = s / n; partY = y; }
  }
}
const toneAt = (x: number, y: number): [number, number, number] => {
  const i = (y * photo.width + x) * 4;
  return [pd[i], pd[i + 1], pd[i + 2]];
};
console.log('lip rows:', lipRows.length, 'parting:', partY);
for (const row of lipRows) {
  const [r, g, b] = row.y < partY ? toneAt(712, Math.max(690, partY - 4)) : toneAt(722, Math.min(738, partY + 8));
  mctx.fillStyle = `rgba(${r},${g},${b},0.82)`;
  mctx.fillRect(row.x0 - 240, row.y - 160, row.x1 - row.x0, 1);
}
mctx.strokeStyle = 'rgb(112,58,62)';
mctx.lineWidth = 1.6;
mctx.lineCap = 'round';
mctx.beginPath();
mctx.moveTo(636 - 240, partY - 1 - 160);
mctx.quadraticCurveTo(712 - 240, partY + 3 - 160, 790 - 240, partY - 2 - 160);
mctx.stroke();
for (const [x, y] of [[638, partY], [786, partY]]) {
  const [r, g, b] = toneAt(x, y);
  mctx.fillStyle = `rgba(${(r * 0.7) | 0},${(g * 0.7) | 0},${(b * 0.7) | 0},0.85)`;
  mctx.beginPath();
  mctx.arc(x - 240, y - 160, 2.6, 0, Math.PI * 2);
  mctx.fill();
}
const mouthSoft = createCanvas(pb.width, pb.height);
{
  const ms = mouthSoft.getContext('2d');
  ms.filter = 'blur(1.6px)';
  ms.drawImage(mouthLayer, 0, 0);
}
// --- assemble -------------------------------------------------------------
ctx.drawImage(browSoft, 0, 0);
ctx.drawImage(mouthSoft, 0, 0);
writeFileSync(root + '/images/paint-base.png', c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'paint-base', source: root + '/images/paint-base.png' }]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-details-full.png', png);
const cur = await loadImage('demo/genesis-face/coloring-details-full.png');
for (const [name, X0, Y0, S2, T2, Z] of [
  ['brows', 560, 425, 380, 70, 2],
  ['mouth', 580, 655, 280, 105, 3],
] as Array<[string, number, number, number, number, number]>) {
  const cc = createCanvas(S2 * Z, T2 * Z);
  cc.getContext('2d').drawImage(cur, X0, Y0, S2, T2, 0, 0, cc.width, cc.height);
  const o = `demo/genesis-face/painted2-${name}-${Date.now() % 100000}.png`;
  writeFileSync(o, cc.toBuffer('image/png'));
  console.log(o);
}
