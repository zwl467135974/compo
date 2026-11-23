// fix: the painted right brow sits 11-17px right of the photo's (dx0
// 0.105->0.09, dx1 0.339->0.29 of faceH) — re-render paint-base, re-apply
// the eye/nose/mouth detail passes; the ears darken to sit in the hair.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
// 1. correct the fit's right brow
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
fit.browShape.right.dx0 = 0.09;
fit.browShape.right.dx1 = 0.29;
writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fit, null, 1));
delete fit.ownerFace;
await applyOps(root, [{ op: 'updateLayer', id: 'photo-ref', patch: { faceFit: fit } }]);
// 2. re-render the base with the corrected brow, re-apply the details
await applyOps(root, [
  { op: 'faceRender', id: 'photo-ref', into: 'paint-base', w: 944, h: 652 },
  { op: 'faceDetail', id: 'photo-ref', into: 'paint-base', regions: ['eyeL', 'eyeR'], scale: 5 },
  { op: 'faceDetail', id: 'photo-ref', into: 'paint-base', regions: ['nose'], scale: 3 },
  { op: 'faceDetail', id: 'photo-ref', into: 'paint-base', regions: ['mouth'], scale: 3 },
]);
// 3. the ears: darken toward the hair-shadowed tone
const ear = await loadImage(root + '/images/ear-paint.fill.png');
const c = createCanvas(ear.width, ear.height);
const ctx = c.getContext('2d');
ctx.drawImage(ear, 0, 0);
const id = ctx.getImageData(0, 0, ear.width, ear.height);
const d = id.data;
for (let i = 0; i < ear.width * ear.height; i++) {
  if (d[i * 4 + 3] === 0) continue;
  d[i * 4] = Math.max(0, d[i * 4] - 14);
  d[i * 4 + 1] = Math.max(0, d[i * 4 + 1] - 12);
  d[i * 4 + 2] = Math.max(0, d[i * 4 + 2] - 10);
}
ctx.putImageData(id, 0, 0);
const out = 'demo/portrait.compo/images/ear-paint.fill.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'ear-paint', source: out }]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-fixbrow-full.png', png);
// the brow diagnostic again: photo | paint | ink
const photo = await loadImage(root + '/images/photo-base.png');
const proj = loadProject(root);
const pb = proj.manifest.layers.find((l) => l.id === 'paint-base');
const paint = await loadImage(root + '/' + pb.imageFile);
const la = await loadImage(root + '/images/line-art.png');
const X0 = 560, Y0 = 440, S = 300, T = 90, Z = 2;
const cc = createCanvas(S * Z, T * 3 * Z + 20);
const cctx = cc.getContext('2d');
cctx.fillStyle = '#fff';
cctx.fillRect(0, 0, cc.width, cc.height);
cctx.drawImage(photo, X0, Y0, S, T, 0, 0, S * Z, T * Z);
cctx.drawImage(paint, X0 - 240, Y0 - 160, S, T, 0, T * Z + 10, S * Z, T * Z);
cctx.drawImage(la, X0, Y0, S, T, 0, (T * 2) * Z + 20, S * Z, T * Z);
const o2 = `demo/genesis-face/diag-brows-after-${Date.now() % 100000}.png`;
writeFileSync(o2, cc.toBuffer('image/png'));
console.log(o2);
