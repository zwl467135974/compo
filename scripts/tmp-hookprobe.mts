import { createCanvas, loadImage } from '@napi-rs/canvas';
const img = await loadImage('demo/genesis-face/painted-strokes.png');
const cv = createCanvas(img.width, img.height);
cv.getContext('2d').drawImage(img, 0, 0);
const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
const at = (x: number, y: number) => `${d[(y*img.width+x)*4]},${d[(y*img.width+x)*4+1]},${d[(y*img.width+x)*4+2]}`;
for (const y of [290, 310, 330]) {
  const row: string[] = [];
  for (let x = 170; x <= 215; x += 2) row.push(at(x, y));
  console.log('y=' + y, row.join(' | '));
}
