// ear paint v2: region = dilated blob + FILLED HOLES (the ear skin inside
// the drawn contour), mask edges feathered; skin tone from the cheek.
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
const ink = new Uint8Array(zw * zh);
for (let i = 0; i < zw * zh; i++) if (zd[i * 4 + 3] > 40) ink[i] = 1;
const dilate = (src: Uint8Array, r: number): Uint8Array => {
  const o = new Uint8Array(zw * zh);
  for (let i = 0; i < zw * zh; i++) if (src[i]) {
    const x = i % zw, y = (i / zw) | 0;
    for (let dyy = -r; dyy <= r; dyy++) for (let dxx = -r; dxx <= r; dxx++) {
      const xx = x + dxx, yy = y + dyy;
      if (xx >= 0 && yy >= 0 && xx < zw && yy < zh && dxx * dxx + dyy * dyy <= r * r) o[yy * zw + xx] = 1;
    }
  }
  return o;
};
const closeM = (src: Uint8Array, r: number): Uint8Array => dilate(dilate(src, r), r); // approx closing
const blob = closeM(dilate(ink, 3), 3);
// fill enclosed holes: flood the outside from the border through non-blob
const outside = new Uint8Array(zw * zh);
const q: number[] = [];
for (let x = 0; x < zw; x++) {
  if (!blob[x]) { outside[x] = 1; q.push(x); }
  if (!blob[(zh - 1) * zw + x]) { outside[(zh - 1) * zw + x] = 1; q.push((zh - 1) * zw + x); }
}
for (let y = 0; y < zh; y++) {
  const a = y * zw, b = a + zw - 1;
  if (!blob[a]) { outside[a] = 1; q.push(a); }
  if (!blob[b]) { outside[b] = 1; q.push(b); }
}
while (q.length) {
  const idx = q.pop()!;
  const x = idx % zw, y = (idx / zw) | 0;
  for (const [dxx, dyy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dxx, ny = y + dyy;
    if (nx < 0 || ny < 0 || nx >= zw || ny >= zh) continue;
    const ni = ny * zw + nx;
    if (!blob[ni] && !outside[ni]) { outside[ni] = 1; q.push(ni); }
  }
}
const region = new Uint8Array(zw * zh);
let px = 0;
for (let i = 0; i < zw * zh; i++) if (!outside[i]) { region[i] = 1; px++; }
console.log('region px:', px);
// feathered mask + skin fill from paint-base samples
const pb = await loadImage(root + '/images/paint-base.png');
const pc = createCanvas(pb.width, pb.height);
const pctx = pc.getContext('2d');
pctx.drawImage(pb, 0, 0);
const pd = pctx.getImageData(0, 0, pb.width, pb.height).data;
const samples = [[335, 400], [340, 440], [320, 465], [350, 385]];
const skin: number[] = [0, 0, 0];
for (const [x, y] of samples) {
  const i = (y * pb.width + x) * 4;
  skin[0] += pd[i] / 4; skin[1] += pd[i + 1] / 4; skin[2] += pd[i + 2] / 4;
}
const skinCss = `rgb(${skin.map((v) => Math.round(v)).join(',')})`;
console.log('skin tone:', skinCss);
// feathered blob mask
const maskSoft = createCanvas(zw, zh);
const msctx = maskSoft.getContext('2d');
const hard = createCanvas(zw, zh);
const hctx = hard.getContext('2d');
const hd = hctx.createImageData(zw, zh);
for (let i = 0; i < zw * zh; i++) {
  hd.data[i * 4] = 255; hd.data[i * 4 + 1] = 255; hd.data[i * 4 + 2] = 255;
  hd.data[i * 4 + 3] = region[i] ? 255 : 0;
}
hctx.putImageData(hd, 0, 0);
msctx.filter = 'blur(2px)';
msctx.drawImage(hard, 0, 0);
writeFileSync(root + '/images/ear-paint.mask.png', maskSoft.toBuffer('image/png'));
const fill = createCanvas(zw, zh);
const fctx = fill.getContext('2d');
fctx.fillStyle = skinCss;
fctx.fillRect(0, 0, zw, zh);
writeFileSync(root + '/images/ear-paint.fill.png', fill.toBuffer('image/png'));
await applyOps(root, [
  ...([{ op: 'removeLayer', id: 'ear-paint' }]),
  { op: 'addLayer', layer: { id: 'ear-paint', kind: 'image', name: '左耳·肤色', visible: true, opacity: 0.85,
    imageFile: 'images/ear-paint.fill.png', transform: { x: X0, y: Y0, width: zw, height: zh },
    mask: { file: 'images/ear-paint.mask.png', enabled: true } }, above: 'paint-base' },
]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-ear-full.png', png);
const full = await loadImage('demo/genesis-face/coloring-ear-full.png');
const c = createCanvas(zw * 2, zh * 2);
c.getContext('2d').drawImage(full, X0, Y0, zw, zh, 0, 0, zw * 2, zh * 2);
const out = `demo/genesis-face/ear-paint2-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
