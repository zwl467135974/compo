import { createCanvas, loadImage } from '@napi-rs/canvas';
import { splineHalfAt } from '../src/paint/facetemplate.js';
import { writeFileSync, readFileSync } from 'node:fs';

// the owner's principle: the IMAGE is the judge. Draw the curves the
// renderer actually consumes (face-fit tables through the same spline)
// ON the photo and ON the render — red = parameter curve, green = the
// pixel's own edge, so agreement/divergence is visible directly.
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const maxHalf = 0.464 * fit.faceHpx;
const faceHalfAt = (y1: number, s: 1 | -1): number => {
  const t = (y1 - fit.yHairline) / fit.faceHpx;
  const tbl = s < 0 ? fit.outlineL : fit.outlineR;
  return splineHalfAt(tbl, Math.min(t, 1)) * maxHalf;
};
const S = 3;
const BW = 236, BH = 163; // head box at 1x
const photo = await loadImage('demo/genesis-face/compare/images/real-id.png');
const render = await loadImage('demo/genesis-face/painted-strokes.png');

const panel = (base: Awaited<ReturnType<typeof loadImage>>, isPhoto: boolean) => {
  const c = createCanvas(BW * S, BH * S);
  const g = c.getContext('2d');
  if (isPhoto) g.drawImage(base, 0, 20, BW, BH, 0, 0, BW * S, BH * S);
  else g.drawImage(base, 0, 0);
  // green: the pixels' own edge (walk out from centre, first strong
  // non-skin pixel: dark hair OR white paper)
  const d = g.getImageData(0, 0, BW * S, BH * S).data;
  const lum = (x: number, y: number) => {
    const p = (y * BW * S + x) * 4;
    return 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
  };
  g.fillStyle = 'rgba(0,200,80,0.9)';
  for (let y1 = Math.round(fit.yHairline) + 6; y1 < BH; y1 += 2) {
    const y3 = y1 * S;
    for (const dir of [-1, 1]) {
      let ex = -1;
      for (let x1 = fit.centerX; x1 > 0 && x1 < BW; x1 += dir) {
        const l = lum(x1 * S, y3);
        if (l < 120 || l > 235) { ex = x1; break; }
      }
      if (ex > 0) g.fillRect(ex * S - 1, y3 - 1, 3, 3);
    }
  }
  // red: the parameter curve the renderer draws
  g.strokeStyle = 'rgba(230,30,30,0.95)';
  g.lineWidth = 2;
  for (const s of [-1, 1] as Array<1 | -1>) {
    g.beginPath();
    for (let t = 0; t <= 1.0; t += 0.004) {
      const y1 = fit.yHairline + t * fit.faceHpx;
      const x1 = fit.centerX + s * faceHalfAt(y1, s);
      if (t === 0) g.moveTo(x1 * S, y1 * S); else g.lineTo(x1 * S, y1 * S);
    }
    g.stroke();
  }
  return c;
};
const a = panel(photo, true);
const b = panel(render, false);
const sheet = createCanvas(BW * S * 2 + 12, BH * S);
const sg = sheet.getContext('2d');
sg.fillStyle = '#111'; sg.fillRect(0, 0, sheet.width, sheet.height);
sg.drawImage(a, 0, 0);
sg.drawImage(b, BW * S + 12, 0);
writeFileSync('demo/genesis-face/forensic-overlay.png', sheet.toBuffer('image/png'));
console.log('wrote forensic-overlay.png', sheet.width, sheet.height);
