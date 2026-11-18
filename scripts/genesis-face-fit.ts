/**
 * genesis-face-fit — 参数拟合（owner's correction, 2026-11-16）：
 * 密集读取的数据不做像素复用——只用来拟合我们自己的渲染参数。
 * 本脚本与 faceFit op 走同一条代码路径（src/paint/face-fit.ts 的 fitFace：
 * 抠图 → 3px 掩码低通场 → 肤/发百分位调色板 → 两阶段阻尼修正网格 →
 * 残差场 + 发流场），落盘完整拟合参数 → face-fit.json。
 *
 * Run: npx tsx scripts/genesis-face-fit.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
import { mlSubjectMatte } from '../src/ml-matte.js';
import { parseFaceLabels } from '../src/ml-parse.js';
import { fitFace } from '../src/paint/face-fit.js';

const photoPath = 'demo/genesis-face/compare/images/real-id.png';
const Y0 = 20; // the head box: photo rows 20..183
const W = 236, H = 163;

const photo = await loadImage(photoPath);

// 1. matte (photo-sized PNG) → the raw map cropped to the head box
const modelRoot = process.env.COMPO_MODELS ?? 'models';
const matte = await mlSubjectMatte(new Uint8Array(readFileSync(photoPath)), modelRoot, 'u2net');
if (!matte) throw new Error('no matte model');
const matteImg = await loadImage(matte.matte as unknown as Buffer);
const mc = createCanvas(matteImg.width, matteImg.height);
mc.getContext('2d').drawImage(matteImg, 0, 0);
const md = mc.getContext('2d').getImageData(0, 0, matteImg.width, matteImg.height).data;
const matteRaw = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  matteRaw[y * W + x] = md[(((y + Y0) * photo.width + x) * 4)];
}

// 2. the head-box pixels
const cc = createCanvas(W, H);
cc.getContext('2d').drawImage(photo, 0, -Y0);
const pix = { W, H, data: cc.getContext('2d').getImageData(0, 0, W, H).data };

// 3. fit — the tuned rows (YuNet-derived, the plateau the render was tuned
//    at) + the per-eye asymmetry from the reading's landmarks
const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));
const lm = reading.landmarks;
const faceHpx = Math.round(H * 0.761);
const eyeMid = (lm.leftEye[1] + lm.rightEye[1]) / 2 - Y0;
const parse = await parseFaceLabels(pix, modelRoot);
console.log('face parse:', parse ? 'served (semantic brow shapes)' : 'model absent — hand-rolled rows');
const fit = fitFace(pix, matteRaw, {
  parse: parse ?? undefined,
  faceH: 0.761,
  rows: { brow: 0.283, eyes: 0.398, noseBase: 0.659, mouth: 0.754 },
  eyeOffset: {
    left: +(((lm.leftEye[1] - Y0 - eyeMid) / faceHpx).toFixed(4)),
    right: +(((lm.rightEye[1] - Y0 - eyeMid) / faceHpx).toFixed(4)),
  },
});

writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fit));
console.log('palette skin:', JSON.stringify(fit.skin));
console.log('palette hair:', JSON.stringify(fit.hair));
console.log(`correction grid ${fit.gcols}×${fit.grows} @${fit.gcell}px; field ${fit.fcols}×${fit.frows} @${fit.fcell}px (residual + flow); rows ${JSON.stringify(fit.rows)}; eyeOffset ${JSON.stringify(fit.eyeOffset)}`);
