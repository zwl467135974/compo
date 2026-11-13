import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawFaceTemplate } from '../src/paint/facetemplate.js';
import { writeFileSync } from 'node:fs';
const img = await loadImage('demo/genesis-face/compare/images/real-id.png');
const W = img.width, H = img.height;
const photo = createCanvas(W, H);
photo.getContext('2d').drawImage(img, 0, 0);
// the model's h spans HAIR TOP → chin (the u2net matte: hair top y=20,
// true chin y≈178 → h=158); placing it at the skull-crown y=28 compressed
// everything ~5% and shifted it 8px down — the face read as 'carved too
// small' and the jaw shape distorted
const BH = 158;
const faceCv = createCanvas(W, BH);
const cctx = faceCv.getContext('2d');
const id = cctx.getImageData(0, 0, W, BH);
drawFaceTemplate(id.data, W, BH, { w: W, h: BH, mode: 'both', turn: 0, lightDeg: 90 });
cctx.putImageData(id, 0, 0);
// taller overlay canvas: the face (153) + margin below the chin, so the
// chin rounding is never cut by the canvas edge
const BH2 = BH + 25;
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
// the owner's red-line jaw annotation, digitized (jaw corners at the full
// face width, smooth C-curve to the chin) — drawn back so drawn-vs-spec
// is directly comparable
ctx.strokeStyle = 'rgba(255,0,0,0.85)';
ctx.lineWidth = 1.6;
ctx.beginPath();
ctx.moveTo(76.7, 136.7);
ctx.quadraticCurveTo(86, 155, 97, 165);
ctx.quadraticCurveTo(106, 172.5, 115, 174);
ctx.quadraticCurveTo(124, 172.5, 133, 165);
ctx.quadraticCurveTo(144, 155, 163.3, 135);
ctx.stroke();
const big = createCanvas(W * 3, H * 3);
const bctx = big.getContext('2d');
bctx.imageSmoothingEnabled = true;
bctx.drawImage(out, 0, 0, W * 3, H * 3);
writeFileSync('demo/genesis-face/overlay-3x.png', big.toBuffer('image/png'));
console.log('overlay shipped');
