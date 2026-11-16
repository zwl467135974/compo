/**
 * genesis-face-paint — the post-processing pipeline on the faceTemplate
 * base render: soften (gaussian) → contrast (curves) → pore grain →
 * brightness (exposure). The painter's finishing pass, done directly on
 * the pixels — no adjustment-layer format to fight with.
 * Run: npx tsx scripts/genesis-face-paint.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = await loadImage(resolve('demo/genesis-face', 'out.png'));
const W = src.width, H = src.height;
const cv = createCanvas(W, H);
const ctx = cv.getContext('2d');
ctx.drawImage(src, 0, 0);

// ---- 1. SOFTEN: a 3px gaussian blur mixed at 30% over the original —
// melts the procedural hard edges into the skin (the painter's glaze)
const soft = createCanvas(W, H);
const sctx = soft.getContext('2d');
sctx.filter = 'blur(3px)';
sctx.drawImage(cv, 0, 0);
sctx.filter = 'none';
ctx.globalAlpha = 0.30;
ctx.drawImage(soft, 0, 0);
ctx.globalAlpha = 1.0;

// ---- 2. CONTRAST: the curves — pull the mids down slightly for depth
const img = ctx.getImageData(0, 0, W, H);
const dd = img.data;
for (let i = 0; i < dd.length; i += 4) {
  for (let c = 0; c < 3; c++) {
    const v = dd[i + c] / 255;
    dd[i + c] = Math.round(255 * Math.pow(v, 1.08)); // gentle S-curve
  }
}
ctx.putImageData(img, 0, 0);

// ---- 3. the pore grain: ±3 deterministic noise, uniform over the face
const grainData = ctx.getImageData(0, 0, W, H);
const gd = grainData.data;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    const lum = 0.3 * gd[p] + 0.59 * gd[p + 1] + 0.11 * gd[p + 2];
    const gA = Math.min(1, Math.max(0, 1 - Math.abs(lum - 185) / 120)) * 0.5;
    if (gA <= 0) continue;
    // a hash noise (deterministic per pixel)
    const h = ((x * 374761393 + y * 668265263) | 0);
    const gn = (((h ^ (h >>> 13)) >>> 0) % 1000) / 1000 - 0.5;
    gd[p] += gn * 6 * gA;
    gd[p + 1] += gn * 5 * gA;
    gd[p + 2] += gn * 4 * gA;
  }
}
ctx.putImageData(grainData, 0, 0);

// ---- 4. BRIGHTNESS: match the photo's beauty-light
ctx.globalCompositeOperation = 'multiply';
ctx.fillStyle = 'rgba(255, 252, 248, 1)'; // slightly warm white = brightness lift
ctx.fillRect(0, 0, W, H);
ctx.globalCompositeOperation = 'source-over';

writeFileSync(resolve('demo/genesis-face', 'face-painted.png'), cv.toBuffer('image/png'));
console.log('face-painted.png shipped');
