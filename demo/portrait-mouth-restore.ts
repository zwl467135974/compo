// restore the mouth: my chin erase box (y694-830, x548-895) clipped the
// lower lip rows. The mouth is parametric (measured photo rows — nothing
// to do with the trace), so re-render it from the generator and paste the
// mouth box back over the current line art. Everything else untouched.
import { applyOps } from '../src/ops.js';
import { drawFaceOutline } from '../src/paint/face-outline.js';
import { portraitOutlineSpec } from './portrait-frame.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const W = 1424, H = 1796;
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const spec = portraitOutlineSpec(fit, W, H);
const fresh = createCanvas(W, H);
const fctx = fresh.getContext('2d');
const fimg = fctx.getImageData(0, 0, W, H);
drawFaceOutline(fimg.data, W, H, spec);
fctx.putImageData(fimg, 0, 0);
// current line art (chin-fixed + merged U)
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.drawImage(la, 0, 0, W, H);
// paste the generator's ink inside the mouth box only
const fd = fctx.getImageData(0, 0, W, H).data;
const id = ctx.getImageData(0, 0, W, H);
const X0 = 585, X1 = 835, Y0 = 680, Y1 = 745;
let n = 0;
for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
  const fi = (y * W + x) * 4;
  if (fd[fi + 3] > 0) {
    const i = (y * W + x) * 4;
    id.data[i] = fd[fi]; id.data[i + 1] = fd[fi + 1]; id.data[i + 2] = fd[fi + 2]; id.data[i + 3] = Math.max(id.data[i + 3], fd[fi + 3]);
    n++;
  }
}
ctx.putImageData(id, 0, 0);
const out = 'demo/genesis-face/line-art-mouth-restored.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: out }]);
console.log('mouth ink pasted:', n, 'px — pushed');
