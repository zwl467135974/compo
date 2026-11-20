import { readFileSync, writeFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { drawFaceOutline } from '../src/paint/face-outline.js';
import { portraitOutlineSpec } from './portrait-frame.js';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const prev = JSON.parse(readFileSync('demo/portrait.compo/manifest.json', 'utf8'));
const W = prev.canvas.width, H = prev.canvas.height;
process.env.NO_OWNER = process.env.NO_OWNER || '';
for (const kill of ['NONE', 'NO_OWNER', 'NO_CURTAIN', 'NO_PART']) {
  if (kill === 'NO_OWNER') process.env.NO_OWNER = '1';
  if (kill === 'NO_CURTAIN') process.env.NO_CURTAIN = '1';
  if (kill === 'NO_PART') process.env.NO_PART = '1';
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(W, H);
  drawFaceOutline(id.data, W, H, portraitOutlineSpec(fit, W, H));
  ctx.putImageData(id, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;
  const ink = (x: number, y: number): boolean => {
    const p = (y * W + x) * 4;
    return d[p + 3] > 60 && 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2] < 150;
  };
  const out: string[] = [];
  for (const y of [760, 900, 1000, 1150]) {
    const runs: string[] = [];
    let s = -1;
    for (let x = 100; x < 1340; x++) {
      if (ink(x, y) && s < 0) s = x;
      else if (!ink(x, y) && s >= 0) { runs.push(`${s}-${x - 1}(${x - s})`); s = -1; }
    }
    if (s >= 0) runs.push(`${s}-1339`);
    out.push('y=' + y + ': ' + (runs.join(' ') || 'clean'));
  }
  console.log(kill + ':\n  ' + out.join('\n  '));
  process.env.NO_CURTAIN = ''; process.env.NO_PART = '';
}
