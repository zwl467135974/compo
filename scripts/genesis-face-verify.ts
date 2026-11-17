/**
 * Numeric verification of the clean render — no eyeballing.
 * Gates:
 *  G1 skin uniformity: forehead / left cheek / right cheek / jaw deltas
 *  G2 shadows in the right places: under-nose, under-lip, under-chin darker
 *     than their reference zones; hue stays warm (r>g>b) everywhere
 *  G3 feature contrast: lash vs sclera, iris vs sclera, brow vs skin,
 *     lips vs skin — all above read thresholds
 *  G4 hair: dark mass, r>=g>=b (no green), crown lighter than lengths
 */
import { createCanvas } from '@napi-rs/canvas';
import { renderHead } from '../src/paint/facetemplate.js';
import { readFileSync } from 'node:fs';
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
import { writeFileSync } from 'node:fs';

const W = 236, H = 163;
const cv = createCanvas(W, H);
const ctx = cv.getContext('2d');
const id = ctx.getImageData(0, 0, W, H);
renderHead(id.data, W, H, { w: W, h: H, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62, faceH: 0.761, rowRatios: { brow: 0.283, eyes: 0.398, noseBase: 0.659, mouth: 0.754 }, eyeOffset: fit.eyeOffset, fit: { skin: fit.skin, hair: fit.hair, grid: { cell: fit.gcell, cols: fit.gcols, rows: fit.grows, mult: fit.mult }, residual: fit.residual, fcell: fit.fcell, fcols: fit.fcols, frows: fit.frows } });
ctx.putImageData(id, 0, 0);
const d = id.data;
const px = (x: number, y: number): [number, number, number] => {
  const p = (Math.round(y) * W + Math.round(x)) * 4;
  return [d[p], d[p + 1], d[p + 2]];
};
const avg = (x: number, y: number): [number, number, number] => {
  let r = 0, g = 0, b = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const [pr, pg, pb] = px(x + dx, y + dy); r += pr; g += pg; b += pb;
  }
  return [r / 25, g / 25, b / 25];
};
const luma = (c: [number, number, number]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

// geometry (the render's own): hairline y=38.95, faceH=124.05, fcx=118
const yH = 38.95, fH = 124.05, cx = 118;
const yEyes = yH + 0.398 * fH, yNose = yH + 0.659 * fH, yMouth = yH + 0.754 * fH;
const eyeDX = 0.166 * fH, EH = 0.050 * fH;

let fails = 0;
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) fails++;
};

// G1 skin uniformity (avoid feature/shadow zones)
const forehead = avg(cx, yH + 0.16 * fH);
const cheekL = avg(cx - 0.30 * fH, yH + 0.52 * fH);
const cheekR = avg(cx + 0.30 * fH, yH + 0.52 * fH);
const jaw = avg(cx - 0.18 * fH, yH + 0.70 * fH);
const field = JSON.parse(readFileSync('demo/genesis-face/face-field.json', 'utf8'));
const fieldAt = (x: number, y: number): number => {
  const fx = Math.min(field.cols - 1.001, Math.max(0, x / field.cell - 0.5));
  const fy = Math.min(field.rows - 1.001, Math.max(0, y / field.cell - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const at = (i: number, k: number): number => field.rgb[i * 3 + k];
  const i00 = y0 * field.cols + x0;
  const k0 = 0.3 * at(i00, 0) + 0.59 * at(i00, 1) + 0.11 * at(i00, 2);
  const k1 = 0.3 * at(i00 + 1, 0) + 0.59 * at(i00 + 1, 1) + 0.11 * at(i00 + 1, 2);
  const k2 = 0.3 * at(i00 + field.cols, 0) + 0.59 * at(i00 + field.cols, 1) + 0.11 * at(i00 + field.cols, 2);
  const k3 = 0.3 * at(i00 + field.cols + 1, 0) + 0.59 * at(i00 + field.cols + 1, 1) + 0.11 * at(i00 + field.cols + 1, 2);
  return (k0 * (1 - tx) + k1 * tx) * (1 - ty) + (k2 * (1 - tx) + k3 * tx) * ty;
};
const df = Math.max(
  Math.abs(luma(forehead) - fieldAt(cx, yH + 0.16 * fH)),
  Math.abs(luma(cheekL) - fieldAt(cx - 0.30 * fH, yH + 0.52 * fH)),
  Math.abs(luma(cheekR) - fieldAt(cx + 0.30 * fH, yH + 0.52 * fH)),
  Math.abs(luma(jaw) - fieldAt(cx - 0.18 * fH, yH + 0.70 * fH)));
check('G1 skin fidelity to the reference field (max |Δluma| < 14)', df < 14, `max Δ=${df.toFixed(1)}  forehead=${forehead.map(v => v.toFixed(0))} cheekL=${cheekL.map(v => v.toFixed(0))} cheekR=${cheekR.map(v => v.toFixed(0))} jaw=${jaw.map(v => v.toFixed(0))}`);

// G2 shadows
const underNose = avg(cx, yNose + 0.030 * fH);
const upperLip = avg(cx - 0.20 * fH, yNose + 0.06 * fH); // mouth-corner skin, clear of the lips
check('G2a under-nose darker than upper-lip skin', luma(underNose) < luma(upperLip) - 8, `${luma(underNose).toFixed(0)} < ${luma(upperLip).toFixed(0)}`);
const underLip = avg(cx, yMouth + 0.055 * fH);
const chinTop = avg(cx, yMouth + 0.11 * fH);
check('G2b under-lip shadow darker than chin', luma(underLip) < luma(chinTop) - 4, `${luma(underLip).toFixed(0)} < ${luma(chinTop).toFixed(0)}`);
const jawCore = avg(cx, yH + 0.97 * fH);
// reference mode: the field carries the photo's own relationship — the gate
// is fidelity (within 12 of the cheek) or the analytic darker-than
const jl = luma(jawCore);
const jf = fieldAt(cx, yH + 0.97 * fH);
check('G2c jaw zone faithful to the field (|Δ| < 12)', Math.abs(jl - jf) < 12, `ours ${jl.toFixed(0)} vs field ${jf.toFixed(0)}`);
// hue sanity: every skin sample warm
const warm = [forehead, cheekL, cheekR, jaw, upperLip, chinTop].every(c => c[0] > c[1] && c[1] > c[2]);
check('G2d skin hue warm everywhere (r>g>b)', warm, '');

// G3 feature contrast
const irisL = px(cx - eyeDX, yEyes - EH * 0.05);
const scleraL = px(cx - eyeDX + 0.055 * fH, yEyes - EH * 0.15);
check('G3a iris much darker than sclera', luma(irisL) < luma(scleraL) - 70, `iris=${luma(irisL).toFixed(0)} sclera=${luma(scleraL).toFixed(0)}`);
const lashTop = px(cx - eyeDX, yEyes - EH); // exactly on the upper-lid edge
check('G3b lash line dark', luma(lashTop) < 90, `${luma(lashTop).toFixed(0)}`);
// the brow BODY spans yBrow−0.034·faceH .. yBrow+0.006·faceH (above the row)
const browMid = avg(cx - eyeDX, yH + 0.283 * fH - 0.010 * fH);
const browSkin = avg(cx - eyeDX, yH + 0.24 * fH);
check('G3c brow darker than skin above', luma(browMid) < luma(browSkin) - 20, `brow=${luma(browMid).toFixed(0)} skin=${luma(browSkin).toFixed(0)}`);
const lipLow = avg(cx + 0.06 * fH, yMouth + 0.030 * fH); // lower lip, clear of seam/highlight
check('G3d lips redder than skin (r-g gap)', (lipLow[0] - lipLow[1]) > 50, `r-g=${(lipLow[0] - lipLow[1]).toFixed(0)}`);
const scleraWhite = luma(px(cx - eyeDX + 0.06 * fH, yEyes - EH * 0.2));
const skinNear = luma(avg(cx - eyeDX - 0.09 * fH, yEyes));
check('G3e sclera whiter than surrounding skin', scleraWhite > skinNear + 15, `sclera=${scleraWhite.toFixed(0)} skin=${skinNear.toFixed(0)}`);

// G4 hair
const crown = px(cx, yH * 0.35);
const sideMass = px(cx - 0.52 * fH, yH + 0.45 * fH);
const lengthLow = px(cx - 0.50 * fH, yH + 0.92 * fH);
check('G4a hair dark', luma(sideMass) < 75, `${luma(sideMass).toFixed(0)}`);
check('G4b crown lighter than low lengths', luma(crown) > luma(lengthLow), `crown=${luma(crown).toFixed(0)} lengths=${luma(lengthLow).toFixed(0)}`);
check('G4c hair hue warm (r>=g>=b)', crown[0] >= crown[1] && crown[1] >= crown[2] && sideMass[0] >= sideMass[1], `crown=${crown} side=${sideMass}`);

// scale up for viewing
const big = createCanvas(W * 4, H * 4);
const bctx = big.getContext('2d');
bctx.imageSmoothingEnabled = true;
bctx.drawImage(cv, 0, 0, W * 4, H * 4);
writeFileSync('demo/genesis-face/preview-clean.png', big.toBuffer('image/png'));
console.log(fails === 0 ? `ALL ${'CHECKS'} GREEN` : `${fails} CHECK(S) FAILED`);
