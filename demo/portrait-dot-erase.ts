// only the residue dot: erase ink within r7 of (545,705)
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const W = 1424, H = 1796;
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.drawImage(la, 0, 0, W, H);
const id = ctx.getImageData(0, 0, W, H);
const d = id.data;
let dot = 0;
for (let y = 696; y <= 714; y++) for (let x = 536; x <= 554; x++) {
  if ((x - 545) ** 2 + (y - 705) ** 2 <= 81 && d[(y * W + x) * 4 + 3] > 40) dot++;
}
for (let y = 696; y <= 714; y++) for (let x = 536; x <= 554; x++) {
  if ((x - 545) ** 2 + (y - 705) ** 2 > 49) continue;
  const i = (y * W + x) * 4;
  d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = 0;
}
ctx.putImageData(id, 0, 0);
const out = 'demo/genesis-face/line-art-dot-erased.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: out }]);
console.log('dot px found:', dot, '- erased, pushed');
