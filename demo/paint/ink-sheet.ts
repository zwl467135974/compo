// Crops of PNGs composited over WHITE, side by side. For the ink layers:
// they are dark strokes with alpha, and the zoom sheet draws a bare layer on
// a dark ground, where the strokes vanish. (Zoom for anything opaque.)
// Usage: npx tsx demo/paint/ink-sheet.ts <scale> <x0> <y0> <w> <h> <tag> <png...>
//   e.g. ... 4 440 470 110 200 earL demo/portrait.compo/images/ink-original.png demo/portrait.compo/images/line-art.png
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const [scale, x0, y0, w, h, tag, ...files] = process.argv.slice(2);
const S = Number(scale), W = Number(w), H = Number(h);
const cv = createCanvas((W * S + 6) * files.length, H * S);
const g = cv.getContext('2d');
g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, cv.height);
for (let k = 0; k < files.length; k++) {
  const img = await loadImage(readFileSync(files[k]));
  const c = createCanvas(W, H), cg = c.getContext('2d');
  cg.fillStyle = '#ffffff'; cg.fillRect(0, 0, W, H);
  cg.drawImage(img, -Number(x0), -Number(y0));
  g.imageSmoothingEnabled = false;
  g.drawImage(c, k * (W * S + 6), 0, W * S, H * S);
}
const out = `demo/genesis-face/ink-sheet-${tag}-${Date.now() % 100000}.png`;
writeFileSync(out, cv.toBuffer('image/png'));
console.log(out);
