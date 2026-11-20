import { readFileSync, writeFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawFaceOutline } from '../src/paint/face-outline.js';
import { scaleFit } from '../src/paint/face-fit.js';
import { headSpecFromFit } from '../src/paint/face-fit.js';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const S = 4, W = 236 * S, H = 299 * S, OFF = 20 * S;
const sfit = scaleFit(fit, 236 * S, 163 * S);
const headSpec = headSpecFromFit(sfit);
const fhDoc = fit.faceHpx * S;
const spec: any = {
  ...headSpec, faceH: fhDoc / H, yHairlinePx: fit.yHairline * S + OFF,
  ownerFace: fit.ownerFace ? { ...fit.ownerFace, apexY: fit.ownerFace.apexY * S } : undefined,
  paper: fit.paper ?? [244, 241, 236],
};
const solo = await loadImage('demo/genesis-face/outline-solo.png');
const soloCv = createCanvas(solo.width, solo.height);
soloCv.getContext('2d').drawImage(solo, 0, 0);
const sd = soloCv.getContext('2d').getImageData(0, 0, solo.width, solo.height).data;
const inkSolo = (x: number, y: number): boolean => {
  const p = (y * solo.width + x) * 4;
  return sd[p + 3] > 60 && (0.3 * sd[p] + 0.59 * sd[p + 1] + 0.11 * sd[p + 2]) < 150;
};
console.log('SOLO (current file):');
for (const y of [730, 760, 900, 1150]) {
  const runs: string[] = [];
  let s = -1;
  for (let x = 100; x < 900; x++) {
    if (inkSolo(x, y) && s < 0) s = x;
    else if (!inkSolo(x, y) && s >= 0) { runs.push(`${s}-${x - 1}(${x - s})`); s = -1; }
  }
  if (s >= 0) runs.push(`${s}-899`);
  console.log('  y=' + y, runs.join(' '));
}
for (const kill of ['NO_CURTAIN', 'NO_PART', 'NO_LOCKS']) {
  process.env[kill] = '1';
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.getImageData(0, 0, W, H);
  drawFaceOutline(id.data, W, H, spec);
  ctx.putImageData(id, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;
  const ink = (x: number, y: number): boolean => {
    const p = (y * W + x) * 4;
    return d[p + 3] > 60 && (0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2]) < 150;
  };
  const out: string[] = [];
  for (const y of [730, 900, 1150]) {
    const runs: string[] = [];
    let s = -1;
    for (let x = 100; x < 900; x++) {
      if (ink(x, y) && s < 0) s = x;
      else if (!ink(x, y) && s >= 0) { runs.push(`${s}-${x - 1}(${x - s})`); s = -1; }
    }
    if (s >= 0) runs.push(`${s}-899`);
    out.push('y=' + y + ': ' + (runs.join(' ') || 'clean'));
  }
  console.log(kill + ':\n  ' + out.join('\n  '));
  process.env[kill] = '';
}
