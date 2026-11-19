import { readFileSync, writeFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { drawFaceOutline } from '../../src/paint/face-outline.js';
import { scaleFit, headSpecFromFit } from '../../src/paint/face-fit.js';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const S = 3, W = 236 * S, H = 163 * S;
const sfit = scaleFit(fit, W, H);
const spec = { w: W, h: H, ...headSpecFromFit(sfit), paper: fit.paper ?? [244, 241, 236] };
for (const tag of ['base', 'noflow', 'nohair']) {
  process.env.NO_FLOW = tag === 'noflow' ? '1' : '';
  process.env.NO_HAIR = tag === 'nohair' ? '1' : '';
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.getImageData(0, 0, W, H);
  drawFaceOutline(id.data, W, H, spec);
  ctx.putImageData(id, 0, 0);
  writeFileSync(`demo/genesis-face/trace-${tag}-${Date.now() % 100000}.png`, cv.toBuffer('image/png'));
}
console.log('wrote 3 variants');
