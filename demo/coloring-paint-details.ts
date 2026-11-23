// Feature details painted from the photo's measured geometry + tones
// (parameters only, zero photo pixels):
//   right+left brows: erase the painted bars, re-fill with skin, then
//     paint per-row dark spans (the measured silhouette = the natural
//     taper), soft-blurred;
//   mouth: erase the painted lips, then the upper lip / parting / lower
//     lip / corner pinches per the measured spans and tones.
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
// paint-space = head-box: doc (x,y) -> (x-240, y-160)
const ink = (x: number, y: number, r: number, g: number, b: number, a: number): void => {
  ctx.fillStyle = `rgba(${r},${g},${b},${a})`;
  ctx.fillRect(x - 240, y - 160, 1, 1);
};
const skinPatch = (x0: number, y0: number, x1: number, y1: number, tone: string): void => {
  const layer = createCanvas(pb.width, pb.height);
  const lc = layer.getContext('2d');
  lc.fillStyle = tone;
  lc.fillRect(x0 - 240, y0 - 160, x1 - x0, y1 - y0);
  const soft = createCanvas(pb.width, pb.height);
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(3px)';
  sctx.drawImage(layer, 0, 0);
  ctx.drawImage(soft, 0, 0);
};
// --- the brows: erase the bars, paint the measured rows ------------------
// sample the skin around each bar
const skinSample = (x: number, y: number): [number, number, number] => {
  const i = (y * photo.width + x) * 4;
  return [pd[i], pd[i + 1], pd[i + 2]];
};
const sR = skinSample(800, 430), sL = skinSample(620, 430);
skinPatch(742, 436, 892, 482, `rgb(${sR.map((v) => Math.round(v)).join(',')})`);
skinPatch(556, 436, 706, 482, `rgb(${sL.map((v) => Math.round(v)).join(',')})`);
const paintBrow = (xFrom: number, xTo: number, inkAt: (x: number, y: number) => boolean): void => {
  const rows: Array<{ y: number; x0: number; x1: number }> = [];
  for (let y = 444; y <= 474; y += 2) {
    let x0 = -1, x1 = -1;
    for (let x = xFrom; x <= xTo; x++) {
      if (inkAt(x, y)) { if (x0 < 0) x0 = x; x1 = x; }
    }
    if (x0 >= 0) rows.push({ y, x0, x1 });
  }
  for (const row of rows) {
    const w = row.x1 - row.x0;
    const t = Math.min(1, w / 60); // the wider the row, the more opaque (the brow body)
    for (let x = row.x0; x <= row.x1; x++) {
      const edge = Math.min(x - row.x0, row.x1 - x);
      const a = (edge <= 1 ? 0.45 : 0.85) * (0.55 + 0.45 * t);
      ink(x, row.y, 96, 74, 58, a);
    }
  }
  // soften
  const layer = createCanvas(pb.width, pb.height);
  void layer;
};
const rightBrowInk = (x: number, y: number): boolean => {
  const i = (y * photo.width + x) * 4;
  return 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2] < 152 && x >= 750 && x <= 878 && y >= 444 && y <= 472;
};
const leftBrowInk = (x: number, y: number): boolean => {
  const i = (y * photo.width + x) * 4;
  return 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2] < 152 && x >= 560 && x <= 700 && y >= 444 && y <= 472;
};
paintBrow(750, 878, rightBrowInk);
paintBrow(560, 700, leftBrowInk);
// soften both brows
const softenAll = createCanvas(pb.width, pb.height);
{
  const sc = softenAll.getContext('2d');
  sc.filter = 'blur(1.3px)';
  sc.drawImage(c, 0, 0);
  ctx.clearRect(0, 0, pb.width, pb.height);
  ctx.drawImage(softenAll, 0, 0);
}
// --- the mouth: erase the painted lips, paint the measured geometry ------
const sMouth = skinSample(600, 672);
const skinMouth = `rgb(${sMouth.map((v) => Math.round(v)).join(',')})`;
skinPatch(585, 678, 850, 748, skinMouth);
// the lip rows (the tight reddish threshold): per-row spans
const isLip = (x: number, y: number): boolean => {
  const i = (y * photo.width + x) * 4;
  const r = pd[i], g = pd[i + 1];
  return r > 150 && r - g > 45;
};
const lipRows: Array<{ y: number; x0: number; x1: number }> = [];
for (let y = 686; y <= 748; y += 2) {
  let x0 = -1, x1 = -1;
  for (let x = 600; x <= 830; x++) {
    if (isLip(x, y)) { if (x0 < 0) x0 = x; x1 = x; }
  }
  if (x0 >= 0) lipRows.push({ y, x0, x1 });
}
// the parting row (the darkest)
let partY = 701;
{
  let dv = 999;
  for (let y = 695; y <= 725; y++) {
    let s = 0, n = 0;
    for (let x = 650; x <= 780; x++) { s += luma(x, y); n++; }
    if (s / n < dv) { dv = s / n; partY = y; }
  }
}
console.log('lip rows:', lipRows.length, 'parting:', partY);
// the tones
const toneAt = (x: number, y: number): [number, number, number] => {
  const i = (y * photo.width + x) * 4;
  return [pd[i], pd[i + 1], pd[i + 2]];
};
const upTone = toneAt(712, partY - 4);
const loTone = toneAt(720, partY + 8);
// paint the upper lip: the rows above the parting
for (const row of lipRows) {
  if (row.y >= partY) continue;
  for (let x = row.x0 + 2; x <= row.x1 - 2; x++) {
    const i = (row.y * photo.width + x) * 4;
    ink(x, row.y, pd[i], pd[i + 1], pd[i + 2], 0.75);
  }
}
// paint the lower lip: the rows below the parting
for (const row of lipRows) {
  if (row.y < partY) continue;
  for (let x = row.x0 + 3; x <= row.x1 - 3; x++) {
    const i = (row.y * photo.width + x) * 4;
    ink(x, row.y, pd[i], pd[i + 1], pd[i + 2], 0.7);
  }
}
// the parting line
{
  const layer = createCanvas(pb.width, pb.height);
  const lc = layer.getContext('2d');
  lc.strokeStyle = 'rgb(112,58,62)';
  lc.lineWidth = 1.6;
  lc.lineCap = 'round';
  lc.beginPath();
  lc.moveTo(636, partY - 1);
  lc.quadraticCurveTo(712, partY + 3, 790, partY - 2);
  lc.stroke();
  const soft = createCanvas(pb.width, pb.height);
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(1px)';
  sctx.drawImage(layer, 0, 0);
  ctx.drawImage(soft, 0, 0);
}
// the corner pinches
for (const [x, y] of [[638, partY], [786, partY]]) {
  const [r, g, b] = toneAt(x, y);
  const layer = createCanvas(pb.width, pb.height);
  const lc = layer.getContext('2d');
  lc.fillStyle = `rgba(${r * 0.72 | 0},${g * 0.72 | 0},${b * 0.72 | 0},0.85)`;
  lc.beginPath();
  lc.arc(x - 240, y - 160, 2.6, 0, Math.PI * 2);
  lc.fill();
  const soft = createCanvas(pb.width, pb.height);
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(1.5px)';
  sctx.drawImage(layer, 0, 0);
  ctx.drawImage(soft, 0, 0);
}
// soften the whole mouth region
const softenMouth = createCanvas(pb.width, pb.height);
{
  const sc = softenMouth.getContext('2d');
  sc.filter = 'blur(1.1px)';
  sc.drawImage(c, 0, 0);
  ctx.clearRect(0, 0, pb.width, pb.height);
  ctx.drawImage(softenMouth, 0, 0);
}
writeFileSync(root + '/images/paint-base.png', c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'paint-base', source: root + '/images/paint-base.png' }]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-details-full.png', png);
// the review crops
const cur = await loadImage('demo/genesis-face/coloring-details-full.png');
for (const [name, X0, Y0, S2, T2, Z] of [
  ['brows', 560, 425, 380, 70, 2], ['mouth', 580, 660, 280, 100, 3],
] as Array<[string, number, number, number, number, number]>) {
  const cc = createCanvas(S2 * Z, T2 * Z);
  cc.getContext('2d').drawImage(cur, X0, Y0, S2, T2, 0, 0, cc.width, cc.height);
  const o = `demo/genesis-face/painted-${name}-${Date.now() % 100000}.png`;
  writeFileSync(o, cc.toBuffer('image/png'));
  console.log(o);
}
