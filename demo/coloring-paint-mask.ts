// paint-base shows only the painted HEAD: the renderHead raster fills its
// own paper tone everywhere — build a mask from "distance to the paper
// tone" (head pixels differ; paper pixels vanish), soft ramp + blur.
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const img = await loadImage('demo/portrait.compo/images/paint-base.png');
const W = img.width, H = img.height;
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.drawImage(img, 0, 0);
const d = ctx.getImageData(0, 0, W, H).data;
// paper tone from the corners
const pr = [0, 0, 0]; let pn = 0;
for (const [x, y] of [[6, 6], [W - 7, 6], [6, H - 7], [W - 7, H - 7]]) {
  const i = (y * W + x) * 4;
  pr[0] += d[i]; pr[1] += d[i + 1]; pr[2] += d[i + 2]; pn++;
}
pr[0] /= pn; pr[1] /= pn; pr[2] /= pn;
console.log('paper tone:', pr.map((v) => v.toFixed(0)).join(','));
const mask = createCanvas(W, H);
const mctx = mask.getContext('2d');
const md = mctx.createImageData(W, H);
for (let i = 0; i < W * H; i++) {
  const o = i * 4;
  const dist = Math.hypot(d[o] - pr[0], d[o + 1] - pr[1], d[o + 2] - pr[2]);
  const reveal = dist <= 14 ? 0 : dist >= 34 ? 255 : Math.round(((dist - 14) / 20) * 255);
  md.data[o] = 255; md.data[o + 1] = 255; md.data[o + 2] = 255; md.data[o + 3] = reveal;
}
mctx.putImageData(md, 0, 0);
// soften the ramp edge
const blurred = createCanvas(W, H);
const bctx = blurred.getContext('2d');
bctx.filter = 'blur(3px)';
bctx.drawImage(mask, 0, 0);
const out = 'demo/portrait.compo/images/paint-base.mask.png';
writeFileSync(out, blurred.toBuffer('image/png'));
await applyOps(root, [{ op: 'setMask', id: 'paint-base', file: 'images/paint-base.mask.png' }]);
console.log('paint-base masked to the head silhouette');
