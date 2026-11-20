import { createCanvas, loadImage } from '@napi-rs/canvas';
const load = async (file: string) => {
  const img = await loadImage(file);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return { d: ctx.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height };
};
const lum = (d: Uint8ClampedArray, w: number, x: number, y: number): number => {
  const p = (y * w + x) * 4;
  return 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
};
// darkest 26x18 window in a region, 2 picks with min separation
const findEyes = (d: Uint8ClampedArray, w: number, x0: number, x1: number, y0: number, y1: number) => {
  const wins: Array<[number, number, number]> = []; // x, y, score
  for (let x = x0; x <= x1 - 26; x += 2) for (let y = y0; y <= y1 - 18; y += 2) {
    let s = 0;
    for (let yy = y; yy < y + 18; yy += 2) for (let xx = x; xx < x + 26; xx += 2) s += 255 - lum(d, w, xx, yy);
    wins.push([x + 13, y + 9, s]);
  }
  wins.sort((a, b) => b[2] - a[2]);
  const picked: Array<[number, number]> = [];
  for (const [x, y] of wins) {
    if (picked.every(([px, py]) => Math.hypot(px - x, py - y) > 90)) picked.push([x, y]);
    if (picked.length === 2) break;
  }
  picked.sort((a, b) => a[0] - b[0]);
  return picked;
};
const photo = await load('demo/portrait.compo/images/photo-base.png');
const eyesP = findEyes(photo.d, photo.w, 560, 880, 460, 560);
console.log('PHOTO irises:', eyesP.map(([x, y]) => `(${x},${y})`).join(' '), 'midX:', ((eyesP[0][0] + eyesP[1][0]) / 2).toFixed(1), 'midY:', ((eyesP[0][1] + eyesP[1][1]) / 2).toFixed(1));
const solo = await load('demo/genesis-face/outline-solo.png');
const eyesS = findEyes(solo.d, solo.w, 560, 880, 460, 560);
console.log('LINE  irises:', eyesS.map(([x, y]) => `(${x},${y})`).join(' '), 'midX:', ((eyesS[0][0] + eyesS[1][0]) / 2).toFixed(1), 'midY:', ((eyesS[0][1] + eyesS[1][1]) / 2).toFixed(1));
