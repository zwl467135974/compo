import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const png = await renderProjectPng(loadProject('demo/portrait.compo'));
writeFileSync('demo/genesis-face/inspect-full.png', png);
const la = await loadImage('demo/genesis-face/inspect-full.png');
// upper half (head) and lower half (body) at ~1.1x
for (const [name, Y0, Y1] of [['head', 100, 900], ['body', 880, 1660]] as Array<[string, number, number]>) {
  const c = createCanvas(Math.round(1424 * 1.05), Math.round((Y1 - Y0) * 1.05));
  c.getContext('2d').drawImage(la, 0, Y0, 1424, Y1 - Y0, 0, 0, c.width, c.height);
  const out = `demo/genesis-face/inspect-${name}-${Date.now() % 100000}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
}
