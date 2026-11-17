import { createCanvas, loadImage } from '@napi-rs/canvas';
const img = await loadImage('demo/genesis-face/preview-clean.png');
const W = 236, H = 163;
const cv = createCanvas(W, H);
cv.getContext('2d').drawImage(img, 0, 0, W, H);
const d = cv.getContext('2d').getImageData(0, 0, W, H).data;
for (const [x, y] of [[65, 150], [70, 155], [80, 160], [150, 160], [160, 155], [96, 166]] as Array<[number, number]>) {
  const p = (y * W + x) * 4;
  console.log(`(${x},${y}) rgba ${d[p]},${d[p+1]},${d[p+2]},${d[p+3]}`);
}
