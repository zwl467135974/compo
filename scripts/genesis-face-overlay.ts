import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawFaceTemplate } from '../src/paint/facetemplate.js';
import { writeFileSync, readFileSync } from 'node:fs';
const img = await loadImage('demo/genesis-face/compare/images/real-id.png');
const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));
const dt = reading.derivedTemplate;

const W = img.width, H = img.height;
const photo = createCanvas(W, H);
photo.getContext('2d').drawImage(img, 0, 0);
// the model's h spans HAIR TOP → chin (hair top y=20, chin extended to
// y≈183 per the owner → h=163); the u2net matte crown was y=20
const BH = 163;
const faceCv = createCanvas(W, BH);
const cctx = faceCv.getContext('2d');
const id = cctx.getImageData(0, 0, W, BH);
drawFaceTemplate(id.data, W, BH, { w: W, h: BH, mode: 'both', turn: 0, lightDeg: 90, faceH: dt.faceHRatio, rowRatios: dt.rows });
cctx.putImageData(id, 0, 0);
// taller overlay canvas: the face (153) + margin below the chin, so the
// chin rounding is never cut by the canvas edge
const BH2 = BH + 20;
const ctor = createCanvas(W, BH2);
const pctx = ctor.getContext('2d');
pctx.fillStyle = 'rgb(246, 243, 238)'; // PAPER
pctx.fillRect(0, 0, W, BH2);
pctx.drawImage(faceCv, 0, 0);
const out = createCanvas(W, H);
const ctx = out.getContext('2d');
ctx.drawImage(photo, 0, 0);
ctx.globalAlpha = 0.55;
ctx.drawImage(ctor, 0, 20);
ctx.globalAlpha = 1;
// the YuNet five landmarks (photocraft-cli image.detectFaces — see
// demo/genesis-face/yunet-landmarks.json): CNN-measured truth drawn into
// the same image so drawn-vs-measured is directly comparable
const LM: Array<[number, number]> = [
  [96.45, 110.13], [137.27, 108.05], [117.06, 136.19],
  [100.97, 154.78], [138.31, 153.15],
];
ctx.fillStyle = 'rgba(0,120,255,0.9)';
for (const [lx, ly] of LM) {
  ctx.beginPath();
  ctx.arc(lx, ly, 2.2, 0, Math.PI * 2);
  ctx.fill();
}
const big = createCanvas(W * 3, H * 3);
const bctx = big.getContext('2d');
bctx.imageSmoothingEnabled = true;
bctx.drawImage(out, 0, 0, W * 3, H * 3);
writeFileSync('demo/genesis-face/overlay-3x.png', big.toBuffer('image/png'));
console.log('overlay shipped');
