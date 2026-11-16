/**
 * genesis-face-dense — 密集读取（owner's proposal, 2026-11-16）：
 * 1. u2net 抠出人脸+头发（去掉背景）
 * 2. 对 head box 内的被摄主体做逐格（4px）平均 → 低通 → 真值场
 * 3. 在实测特征点采样锚点色（虹膜/巩膜/唇/眉/睫毛）
 * 输出 demo/genesis-face/face-field.json → renderHead 的 reference 模式
 *
 * Run: npx tsx scripts/genesis-face-dense.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
import { mlSubjectMatte } from '../src/ml-matte.js';

const photoPath = 'demo/genesis-face/compare/images/real-id.png';
const Y0 = 20; // the head box: photo rows 20..183
const W = 236, H = 163;
const CELL = 3; // 3px cells → 79×55 field

const photo = await loadImage(photoPath);
const PW = photo.width;
const pc = createCanvas(PW, photo.height);
pc.getContext('2d').drawImage(photo, 0, 0);
const pd = pc.getContext('2d').getImageData(0, 0, PW, photo.height).data;

// 1. segment the subject (face + hair; background removed)
const modelRoot = process.env.COMPO_MODELS ?? 'models';
const matte = await mlSubjectMatte(new Uint8Array(readFileSync(photoPath)), modelRoot, 'u2net');
if (!matte) throw new Error('no matte model available');
// MlMatteResult.matte is a PNG (white = subject) — decode to the raw map
const matteImg = await loadImage(matte.matte as unknown as Buffer);
const mc = createCanvas(matteImg.width, matteImg.height);
mc.getContext('2d').drawImage(matteImg, 0, 0);
const md = mc.getContext('2d').getImageData(0, 0, matteImg.width, matteImg.height).data;
const M = md;

const pPx = (x: number, y: number): [number, number, number] => {
  const p = ((y | 0) * PW + (x | 0)) * 4;
  return [pd[p], pd[p + 1], pd[p + 2]];
};
const mAt = (x: number, y: number): number => M[(((y | 0) * PW + (x | 0)) * 4)] / 255; // matte red channel

// 2. the dense field: per-cell masked mean, then a smoothing pass
const cols = Math.ceil(W / CELL), rows = Math.ceil(H / CELL);
let fr: Float32Array = new Float32Array(cols * rows), fg = new Float32Array(cols * rows), fb = new Float32Array(cols * rows), fc = new Float32Array(cols * rows);
for (let cy = 0; cy < rows; cy++) {
  for (let cx = 0; cx < cols; cx++) {
    let r = 0, g = 0, b = 0, c = 0;
    for (let dy = 0; dy < CELL; dy++) {
      const y = cy * CELL + dy;
      if (y >= H) break;
      for (let dx = 0; dx < CELL; dx++) {
        const x = cx * CELL + dx;
        if (x >= W) break;
        const m = mAt(x, y + Y0);
        if (m < 0.5) continue;
        const [pr, pg, pb] = pPx(x, y + Y0);
        r += pr * m; g += pg * m; b += pb * m; c += m;
      }
    }
    const i = cy * cols + cx;
    if (c > 0) { fr[i] = r / c; fg[i] = g / c; fb[i] = b / c; fc[i] = Math.min(1, c / (CELL * CELL * 0.6)); }
  }
}
// low-pass: 1 cell blur ×2 (kills pore/strand noise, keeps the shading field)
const blur = (arr: Float32Array): Float32Array<ArrayBuffer> => {
  const out = new Float32Array(arr.length);
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = cx + dx, yy = cy + dy;
      if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) continue;
      s += arr[yy * cols + xx]; n++;
    }
    out[cy * cols + cx] = s / n;
  }
  return out;
};
for (let pass = 0; pass < 1; pass++) { fr = blur(fr); fg = blur(fg); fb = blur(fb); fc = blur(fc); }

// 3. feature anchors sampled at the measured positions (photo coords)
const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));
const lm = reading.landmarks;
const avgAt = (x: number, y: number, rad: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
    // the landmarks are ALREADY photo coords — pPx/mAt take photo coords
    if (mAt(x + dx, y + dy) < 0.5) continue;
    const [pr, pg, pb] = pPx(x + dx, y + dy);
    r += pr; g += pg; b += pb; n++;
  }
  return n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : [0, 0, 0];
};
const anchors = {
  irisL: avgAt(lm.leftEye[0], lm.leftEye[1], 2),
  irisR: avgAt(lm.rightEye[0], lm.rightEye[1], 2),
  scleraL: avgAt((lm.leftEye[0] + lm.mouthLeft[0]) / 2 - 14, lm.leftEye[1] + 2, 1),
  lipUp: avgAt(117, 151, 2),
  lipLo: avgAt(117, 158, 2),
  browL: avgAt(lm.leftEye[0] - 2, lm.leftEye[1] - 19, 2),
  browR: avgAt(lm.rightEye[0] + 2, lm.rightEye[1] - 19, 2),
  lash: avgAt(lm.rightEye[0], lm.rightEye[1] - 7, 1),
  nostril: avgAt(117, 140, 1),
};

// serialize
const out = {
  cell: CELL, cols, rows, Y0,
  rgb: Array.from({ length: cols * rows * 3 }, (_, i) => {
    const k = i % 3;
    const ci = (i - k) / 3;
    return Math.round([fr, fg, fb][k][ci]);
  }),
  cov: Array.from(fc, (v) => Math.round(v * 100) / 100),
  anchors,
};
writeFileSync('demo/genesis-face/face-field.json', JSON.stringify(out));
console.log(`field ${cols}×${rows} cells @${CELL}px; anchors:`, JSON.stringify(anchors));
