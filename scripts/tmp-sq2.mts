import { createCanvas, loadImage } from '@napi-rs/canvas';
const img = await loadImage('demo/genesis-face/painted-strokes.png');
const imgSolo = await loadImage('demo/genesis-face/painted-strokes-solo.png');
const imgBase = await loadImage('demo/genesis-face/preview-clean.png');
const W3 = img.width, H3 = img.height;
const cv = createCanvas(W3, H3);
cv.getContext('2d').drawImage(img, 0, 0);
const d = cv.getContext('2d').getImageData(0, 0, W3, H3).data;
const cv2 = createCanvas(W3, H3);
cv2.getContext('2d').drawImage(imgSolo, 0, 0);
const d2 = cv2.getContext('2d').getImageData(0, 0, W3, H3).data;
const cv3 = createCanvas(W3, H3);
cv3.getContext('2d').drawImage(imgBase, 0, 0);
const d3 = cv3.getContext('2d').getImageData(0, 0, W3, H3).data;
for (const [x, y] of [[216, 336], [200, 300], [230, 400], [500, 380]]) {
  const p = (y * W3 + x) * 4;
  console.log(`3x(${x},${y}): comp rgba ${d[p]},${d[p+1]},${d[p+2]},${d[p+3]} | solo ${d2[p]},${d2[p+1]},${d2[p+2]},${d2[p+3]} | base(4x) rgba ${d3[p]},${d3[p+1]},${d3[p+2]},${d3[p+3]}`);
}
