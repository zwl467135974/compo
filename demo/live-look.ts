import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const png = await renderProjectPng(loadProject('demo/portrait.compo'));
writeFileSync('demo/genesis-face/live-look-full.png', png);
const la = await loadImage('demo/genesis-face/live-look-full.png');
// the whole canvas at a viewable scale
const c = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
c.getContext('2d').drawImage(la, 0, 0, c.width, c.height);
const out = `demo/genesis-face/live-look-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
