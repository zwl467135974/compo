import { readFileSync, writeFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawFaceOutline } from '../../src/paint/face-outline.js';
import { scaleFit, headSpecFromFit } from '../../src/paint/face-fit.js';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
// the FULL-PHOTO render space: the owner draws on the whole photo, so the
// line art renders at the doc canvas with the head box placed by
// yHairlinePx (buildGeom's bottom-anchored default would fill the canvas)
const S = 4, W = 356 * S, H = 449 * S; // 1424 x 1796 — margins for the body/hair the owner draws
const PX = (W - 236 * S) / 2, OFF = 20 * S; // the photo sits centred, top margin 80
const sfit = scaleFit(fit, 236 * S, 163 * S);
const headSpec = headSpecFromFit(sfit);
const fhDoc = fit.faceHpx * S;
const spec = {
  ...headSpec,
  faceH: fhDoc / H,
  yHairlinePx: fit.yHairline * S + OFF,
  ownerFace: fit.ownerFace
    ? { ...fit.ownerFace, apexY: fit.ownerFace.apexY * S }
    : undefined,
  paper: fit.paper ?? [244, 241, 236],
};
const cv = createCanvas(W, H);
const ctx = cv.getContext('2d');
const id = ctx.getImageData(0, 0, W, H);
drawFaceOutline(id.data, W, H, spec);
ctx.putImageData(id, 0, 0);
writeFileSync('demo/genesis-face/outline-solo.png', cv.toBuffer('image/png'));
// the A/B: the FULL photo at x4, line art over it at 0.55 (same space)
const photo = await loadImage('demo/genesis-face/compare/images/real-id.png');
const c2 = createCanvas(W, H);
const g2 = c2.getContext('2d');
g2.drawImage(photo, 0, 0, photo.width, photo.height, 0, 0, W, H);
g2.globalAlpha = 0.55;
g2.drawImage(cv, 0, 0);
g2.globalAlpha = 1;
writeFileSync('demo/genesis-face/outline-over-photo.png', c2.toBuffer('image/png'));
console.log('wrote outline-solo.png + outline-over-photo.png');
