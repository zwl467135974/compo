import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const png = await renderProjectPng(loadProject('demo/portrait.compo'));
writeFileSync('demo/genesis-face/honest-current.png', png);
const cur = await loadImage('demo/genesis-face/honest-current.png');
const photo = await loadImage('demo/portrait.compo/images/photo-base.png');
// side by side, head region, aligned
const X0 = 300, Y0 = 100, S = 800, T = 700;
const c = createCanvas(S, T);
const ctx = c.getContext('2d');
ctx.drawImage(photo, X0, Y0, S, T, 0, 0, S, T);
ctx.drawImage(cur, X0, Y0, S, T, S + 4, 0, S, T);
// thin divider
ctx.strokeStyle = '#fff';
ctx.lineWidth = 4;
ctx.beginPath();
ctx.moveTo(S / 2, 0);
ctx.lineTo(S / 2, T);
ctx.stroke();
const out = `demo/genesis-face/honest-compare-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
