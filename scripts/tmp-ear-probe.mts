import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
// the photo's ear zone (head box): rows 85..130, x 48..85 — print a luma map
const img = await loadImage('demo/genesis-face/compare/images/real-id.png');
const cv = createCanvas(img.width, img.height);
cv.getContext('2d').drawImage(img, 0, 0);
const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
const lum = (x: number, y: number): number => { const p = ((y + 20) * img.width + x) * 4; return Math.round(0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2]); };
let out = '';
for (let y = 85; y <= 130; y += 3) {
  let line = '';
  for (let x = 46; x <= 84; x += 2) {
    const l = lum(x, y);
    line += l > 175 ? '##' : l > 140 ? '++' : l > 100 ? '--' : l > 70 ? '..' : '  ';
  }
  out += `y${y} ${line}\n`;
}
console.log(out);
console.log('legend: ## >175 (bright skin) ++ >140 (skin) -- >100 (lit hair) .. >70 (dark hair)    blank <70');
// crop the photo ear zone enlarged for viewing
const z = createCanvas(160, 200);
z.getContext('2d').imageSmoothingEnabled = false;
z.getContext('2d').drawImage(cv.getContext('2d').canvas, 46, 105, 80, 100, 0, 0, 160, 200);
writeFileSync('demo/genesis-face/zoom-photo-ear.png', z.toBuffer('image/png'));
