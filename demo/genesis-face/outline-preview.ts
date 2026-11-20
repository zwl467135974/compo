import { readFileSync, writeFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawFaceOutline } from '../../src/paint/face-outline.js';
import { scaleFit, headSpecFromFit } from '../../src/paint/face-fit.js';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const S = 4, W = 236 * S, H = 163 * S;
const sfit = scaleFit(fit, W, H);
const spec = { w: W, h: H, ...headSpecFromFit(sfit), paper: fit.paper ?? [244, 241, 236] };
const cv = createCanvas(W, H);
const ctx = cv.getContext('2d');
const id = ctx.getImageData(0, 0, W, H);
drawFaceOutline(id.data, W, H, spec);
ctx.putImageData(id, 0, 0);
writeFileSync('demo/genesis-face/outline-solo.png', cv.toBuffer('image/png'));
// the A/B: photo head box at 3x, line art over it at 0.55
const photo = await loadImage('demo/genesis-face/compare/images/real-id.png');
const c2 = createCanvas(W, H);
const g2 = c2.getContext('2d');
g2.drawImage(photo, 0, 20, 236, 163, 0, 0, W, H);
g2.globalAlpha = 0.55;
g2.drawImage(cv, 0, 0);
g2.globalAlpha = 1;
writeFileSync('demo/genesis-face/outline-over-photo.png', c2.toBuffer('image/png'));
console.log('wrote outline-solo.png + outline-over-photo.png');
