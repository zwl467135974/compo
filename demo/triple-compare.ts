// per-region triple compare: the photo (target) | the current render
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/current-full.png', png);
const cur = await loadImage('demo/genesis-face/current-full.png');
const photo = await loadImage(root + '/images/photo-base.png');
const tag = String(Date.now() % 100000);
const pair = async (name: string, X0: number, Y0: number, S: number, T: number, Z: number): Promise<void> => {
  const c = createCanvas(S * Z * 2 + 12, T * Z);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#888';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(photo, X0, Y0, S, T, 0, 0, S * Z, T * Z);
  ctx.drawImage(cur, X0, Y0, S, T, S * Z + 12, 0, S * Z, T * Z);
  const out = `demo/genesis-face/cmp-${name}-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
};
await pair('brow-right', 740, 425, 180, 70, 3);   // the right brow
await pair('mouth', 590, 660, 260, 90, 3);        // the mouth
await pair('ear-left', 400, 470, 160, 220, 2);    // the left ear
await pair('ear-right', 850, 440, 160, 220, 2);   // the right ear
void applyOps;
