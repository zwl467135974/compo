import { createCanvas, loadImage } from '@napi-rs/canvas';
const img = await loadImage('demo/genesis-face/compare/images/real-id.png');
const W = img.width;
const cv = createCanvas(W, img.height);
cv.getContext('2d').drawImage(img, 0, 0);
const d = cv.getContext('2d').getImageData(0, 0, W, img.height).data;
for (let y = 150; y <= 232; y += 2) {
  let acc = 0, n = 0;
  for (let x = 113; x <= 129; x++) {
    const p = (y * W + x) * 4;
    acc += 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2]; n++;
  }
  const l = acc / n;
  console.log(`y=${y}: ${l.toFixed(0)}  ${'#'.repeat(Math.round(l / 8))}`);
}
