
import { readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { patchFill } from './.pf-trace-impl.js';
const img = await loadImage(readFileSync(process.argv[2]));
const cv = createCanvas(img.width, img.height); const ctx = cv.getContext('2d');
ctx.drawImage(img, 0, 0);
const id = ctx.getImageData(0, 0, img.width, img.height);
const W = img.width, H = img.height;
const cov = new Uint8Array(W * H);
for (let y = 100; y < 145; y++) for (let x = 100; x < 160; x++) cov[y * W + x] = 255;
const ok = patchFill(id.data, W, H, cov, 7);
console.error('PF result ' + ok);
