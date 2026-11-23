// Zoom a doc rectangle of any PNGs side by side (nearest-neighbour upscal
// e off by default — smooth downscale for photos): the pixel-level reader.
// Usage: npx tsx demo/paint/zoom.ts <scale> <x0> <y0> <w> <h> <tag> <file...>
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const [scale, x0, y0, w, h, tag, ...files] = process.argv.slice(2);
const S = Number(scale), X = Number(x0), Y = Number(y0), W = Number(w), H = Number(h);
const cw = Math.round(W * S), ch = Math.round(H * S);
const sheet = createCanvas(cw * files.length + (files.length - 1) * 8, ch);
const ctx = sheet.getContext('2d');
ctx.fillStyle = '#303030';
ctx.fillRect(0, 0, sheet.width, sheet.height);
for (const [i, file] of files.entries()) {
  const img = await loadImage(readFileSync(file));
  ctx.save();
  ctx.beginPath();
  ctx.rect(i * (cw + 8), 0, cw, ch);
  ctx.clip();
  // at integer scales draw each pixel as a block (crisp), else smooth
  if (Number.isInteger(S)) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, X, Y, W, H, i * (cw + 8), 0, cw, ch);
  } else {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, X, Y, W, H, i * (cw + 8), 0, cw, ch);
  }
  ctx.restore();
}
const out = `demo/genesis-face/zoom-${tag}-${Date.now() % 100000}.png`;
writeFileSync(out, sheet.toBuffer('image/png'));
console.log(out);
