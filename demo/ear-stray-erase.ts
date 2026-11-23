import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const ear = await loadImage(root + '/images/ear-paint.fill.png');
const c = createCanvas(ear.width, ear.height);
const ctx = c.getContext('2d');
ctx.drawImage(ear, 0, 0);
const id = ctx.getImageData(0, 0, ear.width, ear.height);
let n = 0;
for (let y = 240; y <= 720; y++) for (let x = 865; x < ear.width; x++) {
  const i = (y * ear.width + x) * 4;
  if (id.data[i + 3] > 0) { id.data[i + 3] = 0; n++; }
}
ctx.putImageData(id, 0, 0);
const out = root + '/images/ear-paint.fill.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'ear-paint', source: out }]);
console.log('stray erased:', n);
