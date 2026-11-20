// probe the rectangle artifacts: what layer makes them?
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const png = await renderProjectPng(loadProject('demo/portrait.compo'));
writeFileSync('demo/genesis-face/probe-full.png', png);
const img = await loadImage(png);
const c = createCanvas(img.width, img.height);
const ctx = c.getContext('2d');
ctx.drawImage(img, 0, 0);
const d = ctx.getImageData(0, 0, img.width, img.height).data;
const pts: Array<[string, number, number]> = [
  ['A tan-rect centre', 700, 760], ['B left-black-rect', 553, 740], ['C right-black-rect', 890, 740],
  ['D outside-left', 450, 760], ['E face skin', 700, 600], ['F below chin', 700, 900],
  ['G far-left canvas', 380, 760], ['H mouth area', 712, 700],
];
for (const [name, x, y] of pts) {
  const i = (y * img.width + x) * 4;
  console.log(`${name} (${x},${y}): rgba ${d[i]},${d[i + 1]},${d[i + 2]},${d[i + 3]}`);
}
