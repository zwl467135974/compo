/**
 * genesis-face-fit — 参数拟合（owner's correction, 2026-11-16）：
 * 密集读取的数据不做像素复用——只用来拟合我们自己的渲染参数：
 *   STAGE 1  渲染无拟合底图 → 对真值场拟合 palette（她的肤色/发色百分位）
 *   STAGE 2  带 palette 渲染 → 对真值场拟合修正网格（光落点，12px 参数格）
 * 输出全部是参数；像素由 renderHead 的解析管线生成——画是我们画的。
 *
 * Run: npx tsx scripts/genesis-face-fit.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
import { mlSubjectMatte } from '../src/ml-matte.js';
import { renderHead } from '../src/paint/facetemplate.js';

const photoPath = 'demo/genesis-face/compare/images/real-id.png';
const Y0 = 20;
const W = 236, H = 163;
const CELL = 3;   // field cell
const GCELL = 6; // correction-grid cell (finer light structure, still parameters)
const gcols = Math.ceil(W / GCELL), grows = Math.ceil(H / GCELL);

const photo = await loadImage(photoPath);
const PW = photo.width;
const pc = createCanvas(PW, photo.height);
pc.getContext('2d').drawImage(photo, 0, 0);
const pd = pc.getContext('2d').getImageData(0, 0, PW, photo.height).data;

const modelRoot = process.env.COMPO_MODELS ?? 'models';
const matte = await mlSubjectMatte(new Uint8Array(readFileSync(photoPath)), modelRoot, 'u2net');
if (!matte) throw new Error('no matte model');
const matteImg = await loadImage(matte.matte as unknown as Buffer);
const mc = createCanvas(matteImg.width, matteImg.height);
mc.getContext('2d').drawImage(matteImg, 0, 0);
const md = mc.getContext('2d').getImageData(0, 0, matteImg.width, matteImg.height).data;

const pPx = (x: number, y: number): [number, number, number] => {
  const p = ((y | 0) * PW + (x | 0)) * 4;
  return [pd[p], pd[p + 1], pd[p + 2]];
};
const mAt = (x: number, y: number): number => md[(((y | 0) * PW + (x | 0)) * 4)] / 255;
const lum = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

// ---- the masked low-pass field over the head box ----
const cols = Math.ceil(W / CELL), rows = Math.ceil(H / CELL);
const FR = new Float32Array(cols * rows), FG = new Float32Array(cols * rows), FB = new Float32Array(cols * rows), FC = new Float32Array(cols * rows);
for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
  let r = 0, g = 0, b = 0, c = 0;
  for (let dy = 0; dy < CELL; dy++) { const y = cy * CELL + dy; if (y >= H) break;
    for (let dx = 0; dx < CELL; dx++) { const x = cx * CELL + dx; if (x >= W) break;
      const m = mAt(x, y + Y0); if (m < 0.5) continue;
      const [pr, pg, pb] = pPx(x, y + Y0);
      r += pr * m; g += pg * m; b += pb * m; c += m;
    } }
  const i = cy * cols + cx;
  if (c > 0) { FR[i] = r / c; FG[i] = g / c; FB[i] = b / c; FC[i] = Math.min(1, c / (CELL * CELL * 0.6)); }
}
const blur = (arr: Float32Array): Float32Array => {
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
const R = blur(blur(FR)), G = blur(blur(FG)), B = blur(blur(FB)), C = blur(blur(FC));
const fieldAt = (x: number, y: number): [number, number, number, number] | null => {
  const i = (Math.floor(y / CELL)) * cols + Math.floor(x / CELL);
  if (C[i] < 0.5) return null;
  return [R[i], G[i], B[i], C[i]];
};

// ---- STAGE 1: render without fit ----
const renderBase = (extra?: Record<string, unknown>): Uint8ClampedArray => {
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.getImageData(0, 0, W, H);
  renderHead(id.data, W, H, { w: W, h: H, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62, faceH: 0.761, rowRatios: { brow: 0.283, eyes: 0.398, noseBase: 0.659, mouth: 0.754 }, ...(extra ?? {}) });
  ctx.putImageData(id, 0, 0);
  return ctx.getImageData(0, 0, W, H).data;
};
const stage1 = renderBase();

// ---- palette fit: face/hair region luminance percentiles (vs STAGE 1) ----
const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));
const yHair = reading.face.hairlineY - Y0, fH = reading.face.faceH, fcx = reading.face.centerX;
const faceCells: Array<{ l: number; c: [number, number, number] }> = [];
const hairCells: Array<{ l: number; c: [number, number, number] }> = [];
for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
  const i = cy * cols + cx;
  if (C[i] < 0.5) continue;
  const x = cx * CELL + CELL / 2, y = cy * CELL + CELL / 2;
  const c: [number, number, number] = [R[i], G[i], B[i]];
  const t = (y - yHair) / fH;
  const isFace = t > 0.03 && t < 0.97 && Math.abs(x - fcx) < 0.42 * fH * 0.93;
  if (isFace && lum(c) < 110) continue; // feature darks out of the skin palette
  (isFace ? faceCells : hairCells).push({ l: lum(c), c });
}
faceCells.sort((a, b) => a.l - b.l);
hairCells.sort((a, b) => a.l - b.l);
const pick = (arr: Array<{ l: number; c: [number, number, number] }>, q: number): [number, number, number] => {
  if (!arr.length) return [0, 0, 0];
  return arr[Math.min(arr.length - 1, Math.floor(q * arr.length))].c;
};
const skin = { lit: pick(faceCells, 0.88), mid: pick(faceCells, 0.60), shadow: pick(faceCells, 0.28), deep: pick(faceCells, 0.16) };
const hair = { lit: pick(hairCells, 0.88), base: pick(hairCells, 0.50), dark: pick(hairCells, 0.14) };
// per-eye asymmetry (YuNet: real eyes differ vertically — the symmetric
// render was one source of the 'drawn' look)
const lm = reading.landmarks;
const eyeMid = (lm.leftEye[1] + lm.rightEye[1]) / 2;
const eyeOffset = {
  left: +(((lm.leftEye[1] - eyeMid) / fH).toFixed(4)),
  right: +(((lm.rightEye[1] - eyeMid) / fH).toFixed(4)),
};

// ---- correction grid: ITERATIVE fit (2 rounds — round k renders with the
// round k-1 grid and multiplies in the residual, converging to the field) ----
const mult: number[] = new Array(gcols * grows * 3).fill(1);
for (let iter = 0; iter < 3; iter++) { // damped: round 3 corrects the overshoot
  const stage = renderBase({ eyeOffset, fit: { skin, hair, grid: { cell: GCELL, cols: gcols, rows: grows, mult } } });
  for (let gy = 0; gy < grows; gy++) for (let gx = 0; gx < gcols; gx++) {
    let tr = 0, tg = 0, tb = 0, or_ = 0, og = 0, ob = 0, n = 0;
    for (let dy = 0; dy < GCELL; dy++) { const y = gy * GCELL + dy; if (y >= H) break;
      for (let dx = 0; dx < GCELL; dx++) { const x = gx * GCELL + dx; if (x >= W) break;
        const f = fieldAt(x, y);
        if (!f) continue;
        const p2 = (y * W + x) * 4;
        const sl = 0.3 * stage[p2] + 0.59 * stage[p2 + 1] + 0.11 * stage[p2 + 2];
        const fl = 0.3 * f[0] + 0.59 * f[1] + 0.11 * f[2];
        // boundary-contamination guard: cells where the field and our render
        // disagree wildly are face|hair straddlers — their multipliers would
        // paint a light rim along the boundary
        if (Math.abs(sl - fl) > 55) continue;
        tr += f[0]; tg += f[1]; tb += f[2];
        const p = (y * W + x) * 4;
        or_ += stage[p]; og += stage[p + 1]; ob += stage[p + 2]; n++;
      } }
    const gi = (gy * gcols + gx) * 3;
    if (n < 6) continue;
    // the RESIDUAL multiplies into the existing grid (not from-scratch), so
    // round 2 corrects round 1's leftover
    const clamp = (v: number) => Math.max(0.60, Math.min(1.55, v));
    // damped update (0.7) — undamped products oscillate around the target
    const damp = 0.7;
    const r1 = clamp(1 + ((tr / n) / Math.max(1, or_ / n) - 1) * damp);
    const g1 = clamp(1 + ((tg / n) / Math.max(1, og / n) - 1) * damp);
    const b1 = clamp(1 + ((tb / n) / Math.max(1, ob / n) - 1) * damp);
    mult[gi] = clamp(mult[gi] * r1); mult[gi + 1] = clamp(mult[gi + 1] * g1); mult[gi + 2] = clamp(mult[gi + 2] * b1);
  }
}
void stage1;

const fit = {
  gcell: GCELL, gcols, grows, mult: mult.map((v) => Math.round(v * 1000) / 1000),
  skin, hair, eyeOffset,
};
writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fit));
console.log('palette skin:', JSON.stringify(skin));
console.log('palette hair:', JSON.stringify(hair));
console.log(`correction grid ${gcols}×${grows} @${GCELL}px（两阶段拟合：palette → 带参渲染 → 网格残差）`);
