import { readFileSync } from 'node:fs';
import { buildGeom } from '../src/paint/facetemplate.js';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const S = 4, W = 236 * S, H = 299 * S, OFF = 20 * S;
const fhDoc = fit.faceHpx * S;
const g = buildGeom(W, H, 0, fhDoc / H, {
  yHairlinePx: fit.yHairline * S + OFF,
  rows: fit.rows, eyeOffset: fit.eyeOffset,
  outline: fit.outline, outlineL: fit.outlineL, outlineR: fit.outlineR,
  hairlineCols: fit.hairlineCols, hairHalf: fit.hairHalf, hairHalfL: fit.hairHalfL, hairHalfR: fit.hairHalfR,
  earBand: fit.earBand, earBands: fit.earBands, browShape: fit.browShape,
} as any);
console.log('yHairline', g.yHairline.toFixed(1), 'faceH', g.faceH.toFixed(1));
for (const y of [300, 500, 700, 731, 750, 800, 900, 1100]) {
  console.log(`y=${y} halfL=${g.halfAt(y, -1).toFixed(1)} halfR=${g.halfAt(y, 1).toFixed(1)}`);
}
const hh = fit.hairHalfL ?? fit.hairHalf;
console.log('hairL table tail:', JSON.stringify(hh.slice(-6)));
