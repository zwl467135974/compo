// line art: opaque-white-with-ink -> ink-on-transparent. Un-multiply from
// white: observed = ink*a + white*(1-a)  =>  a = (255-L)/(255-L_ink),
// L_ink = the graphite luminance (~43). Anti-aliased edges survive as
// partial alpha; the erased holes (alpha 0) stay transparent.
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
const INK_L = 0.299 * 46 + 0.587 * 42 + 0.114 * 38; // ~42.6
for (let i = 0; i < d.length; i += 4) {
  if (d[i + 3] === 0) continue;
  const L = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const a = Math.max(0, Math.min(255, Math.round((255 - L) / (255 - INK_L) * 255)));
  d[i] = 46; d[i + 1] = 42; d[i + 2] = 38; d[i + 3] = a;
}
ctx.putImageData(id, 0, 0);
const out = 'demo/genesis-face/line-art-ink.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: out }]);
console.log('line art converted to ink-on-transparent, pushed');
