// Paint the LEFT ear: the region = the owner's drawn ear ink dilated and
// closed into a blob; the paint = the adjacent cheek skin tone, flat,
// masked by the blob. The rim/fold ink lines stay in the line-art layer
// above. Revert: removeLayer ear-paint.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';

// the ear zone (doc): x 410-560, y 470-690
const X0 = 410, Y0 = 470, X1 = 560, Y1 = 690;
const zw = X1 - X0, zh = Y1 - Y0;
const la = await loadImage(root + '/images/line-art.png');
const zone = createCanvas(zw, zh);
const zctx = zone.getContext('2d');
zctx.drawImage(la, X0, Y0, zw, zh, 0, 0, zw, zh);
const zd = zctx.getImageData(0, 0, zw, zh).data;
// ink -> dilate 4 -> close 6 -> blob
const ink = new Uint8Array(zw * zh);
for (let i = 0; i < zw * zh; i++) if (zd[i * 4 + 3] > 40) ink[i] = 1;
const dilate = (src: Uint8Array, r: number, sq: boolean): Uint8Array => {
  const out2 = new Uint8Array(zw * zh);
  for (let i = 0; i < zw * zh; i++) if (src[i]) {
    const x = i % zw, y = (i / zw) | 0;
    for (let dyy = -r; dyy <= r; dyy++) for (let dxx = -r; dxx <= r; dxx++) {
      const xx = x + dxx, yy = y + dyy;
      if (xx < 0 || yy < 0 || xx >= zw || yy >= zh) continue;
      if (sq && dxx * dxx + dyy * dyy > r * r) continue;
      out2[yy * zw + xx] = 1;
    }
  }
  return out2;
};
const blob = dilate(dilate(ink, 4, true), 3, false);
let blobPx = 0;
for (let i = 0; i < zw * zh; i++) if (blob[i]) blobPx++;
console.log('blob px:', blobPx);
// sample the adjacent cheek skin from paint-base (head-box coords)
const pb = await loadImage(root + '/images/paint-base.png');
const pc = createCanvas(pb.width, pb.height);
const pctx = pc.getContext('2d');
pctx.drawImage(pb, 0, 0);
const pd = pctx.getImageData(0, 0, pb.width, pb.height).data;
const samples = [[335, 400], [340, 440], [320, 465], [350, 385]]; // box coords
const skin: number[] = [0, 0, 0];
for (const [x, y] of samples) {
  const i = (y * pb.width + x) * 4;
  skin[0] += pd[i] / 4; skin[1] += pd[i + 1] / 4; skin[2] += pd[i + 2] / 4;
}
console.log('skin tone:', skin.map((v) => v.toFixed(0)).join(','));
// the mask png (white blob on black, luma = reveal) and the skin fill png
const mask = createCanvas(zw, zh);
const mctx = mask.getContext('2d');
const md = mctx.createImageData(zw, zh);
for (let i = 0; i < zw * zh; i++) {
  md.data[i * 4] = 255; md.data[i * 4 + 1] = 255; md.data[i * 4 + 2] = 255;
  md.data[i * 4 + 3] = blob[i] ? 255 : 0;
}
mctx.putImageData(md, 0, 0);
writeFileSync(root + '/images/ear-paint.mask.png', mask.toBuffer('image/png'));
const fill = createCanvas(zw, zh);
const fctx = fill.getContext('2d');
fctx.fillStyle = `rgb(${skin.map((v) => Math.round(v)).join(',')})`;
fctx.fillRect(0, 0, zw, zh);
writeFileSync(root + '/images/ear-paint.fill.png', fill.toBuffer('image/png'));
await applyOps(root, [
  { op: 'addLayer', layer: { id: 'ear-paint', kind: 'image', name: '左耳·肤色', visible: true, opacity: 0.85,
    imageFile: 'images/ear-paint.fill.png', transform: { x: X0, y: Y0, width: zw, height: zh },
    mask: { file: 'images/ear-paint.mask.png', enabled: true } }, above: 'paint-base' },
]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-ear-full.png', png);
const full = await loadImage('demo/genesis-face/coloring-ear-full.png');
const c = createCanvas(zw * 2, zh * 2);
c.getContext('2d').drawImage(full, X0, Y0, zw, zh, 0, 0, zw * 2, zh * 2);
const out = `demo/genesis-face/ear-paint-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
