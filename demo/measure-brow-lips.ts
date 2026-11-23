// measure the photo's right-brow silhouette + the lip geometry (parameters)
import { loadImage, createCanvas } from '@napi-rs/canvas';
const photo = await loadImage('demo/portrait.compo/images/photo-base.png');
const c = createCanvas(photo.width, photo.height);
const ctx = c.getContext('2d');
ctx.drawImage(photo, 0, 0);
const d = ctx.getImageData(0, 0, photo.width, photo.height).data;
const luma = (x: number, y: number): number => {
  const i = (y * photo.width + x) * 4;
  return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
};
const isLip = (x: number, y: number): boolean => {
  const i = (y * photo.width + x) * 4;
  const r = d[i], g = d[i + 1], b = d[i + 2];
  return r > 140 && r - g > 22 && r - b > 15;
};
console.log('== the right brow rows (the dark span in x 735-880) ==');
for (let y = 434; y <= 478; y += 4) {
  let x0 = -1, x1 = -1, dark = 0;
  for (let x = 735; x <= 880; x++) {
    if (luma(x, y) < 152) { if (x0 < 0) x0 = x; x1 = x; dark++; }
  }
  if (x0 >= 0) console.log(`y${y}: ${x0}-${x1} (dark ${dark})`);
}
console.log('== the lip rows (the reddish spans in x 590-840) ==');
for (let y = 690; y <= 742; y += 4) {
  let x0 = -1, x1 = -1;
  for (let x = 590; x <= 840; x++) {
    if (isLip(x, y)) { if (x0 < 0) x0 = x; x1 = x; }
  }
  if (x0 >= 0) console.log(`y${y}: ${x0}-${x1} (w ${x1 - x0})`);
}
// the parting line: the darkest row across the mouth
let darkest = -1, dv = 999;
for (let y = 695; y <= 730; y++) {
  let s = 0, n = 0;
  for (let x = 640; x <= 790; x++) { s += luma(x, y); n++; }
  const avg = s / n;
  if (avg < dv) { dv = avg; darkest = y; }
}
console.log('the parting (darkest row): y', darkest, 'luma', dv.toFixed(0));
// the lip tones
const tone = (x: number, y: number): string => {
  const i = (y * photo.width + x) * 4;
  return `rgb(${d[i]},${d[i + 1]},${d[i + 2]})`;
};
console.log('the upper lip tone:', tone(700, 706), tone(760, 708));
console.log('the lower lip tone:', tone(712, 722), tone(740, 724));
console.log('the corner tone L:', tone(638, 702), 'R:', tone(800, 700));
