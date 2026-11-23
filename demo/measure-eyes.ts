// measure the photo's eye geometry per eye: per-row dark spans (the lid
// opening), the iris cluster (the darkest), the upper-lid crest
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
const eyes = [
  { name: 'L', xc: 627, x0: 575, x1: 685, y0: 470, y1: 535 },
  { name: 'R', xc: 799, x0: 745, x1: 855, y0: 470, y1: 535 },
];
for (const e of eyes) {
  console.log(`== eye ${e.name} ==`);
  let irisSumX = 0, irisSumY = 0, irisN = 0, irisTop = 999, irisBot = -1;
  const rows: string[] = [];
  for (let y = e.y0; y <= e.y1; y += 2) {
    let x0 = -1, x1 = -1;
    let darkN = 0, darkSumX = 0, darkSumY = 0, darkTop = 999, darkBot = -1;
    for (let x = e.x0; x <= e.x1; x++) {
      const L = luma(x, y);
      if (L < 140) { if (x0 < 0) x0 = x; x1 = x; }
      if (L < 75) { darkN++; darkSumX += x; darkSumY += y; darkTop = Math.min(darkTop, y); darkBot = Math.max(darkBot, y); }
    }
    if (x0 >= 0) rows.push(`y${y}: span ${x0}-${x1} (w ${x1 - x0})`);
    if (darkN > 3) {
      irisSumX += darkSumX; irisSumY += darkSumY; irisN += darkN;
      irisTop = Math.min(irisTop, darkTop); irisBot = Math.max(irisBot, darkBot);
    }
  }
  console.log(rows.join('\n'));
  if (irisN) console.log(`iris cluster: centre (${(irisSumX / irisN).toFixed(0)},${(irisSumY / irisN).toFixed(0)}) y ${irisTop}-${irisBot}, n ${irisN}`);
}
