import { createCanvas, loadImage } from '@napi-rs/canvas';
const load = async (file: string) => {
  const img = await loadImage(file);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, img.width, img.height).data;
};
// the photo's LIP centre: the reddest 60px window in the lip band
const d = await load('demo/portrait.compo/images/photo-base.png');
let bestX = 0, bestS = -1;
for (let x = 500; x < 900 - 60; x++) {
  let s = 0;
  for (let y = 545; y <= 600; y++) for (let i = x; i < x + 60; i++) {
    const p = (y * 1424 + i) * 4;
    s += Math.max(0, d[p] - (d[p + 1] + d[p + 2]) / 2); // red excess
  }
  if (s > bestS) { bestS = s; bestX = x; }
}
console.log('PHOTO lip centre window:', bestX, '-', bestX + 60, 'mid', bestX + 30);
// the drawn mouth centre: the ink runs' midpoint at the drawn mouth rows
const d2 = await load('demo/portrait.compo/images/line-art.png');
const ink = (x: number, y: number): boolean => { const p = (y * 1424 + x) * 4; return d2[p + 3] > 60 && 0.3 * d2[p] + 0.59 * d2[p + 1] + 0.11 * d2[p + 2] < 150; };
let minX = 1e9, maxX = -1;
for (let y = 590; y <= 640; y++) for (let x = 450; x < 950; x++) if (ink(x, y)) { if (x < minX) minX = x; if (x > maxX) maxX = x; }
console.log('DRAWN mouth extent:', minX, '-', maxX, 'mid', ((minX + maxX) / 2).toFixed(1));
// the drawn nose bridge x (the vertical line ~y 540-610)
const colCnt: Array<[number, number]> = [];
for (let x = 450; x < 500; x++) { let c = 0; for (let y = 540; y <= 610; y++) if (ink(x, y)) c++; if (c > 30) colCnt.push([x, c]); }
console.log('DRAWN nose bridge cols:', JSON.stringify(colCnt));
