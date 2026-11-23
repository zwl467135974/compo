import { loadProject } from '../src/loader.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const proj = loadProject(root);
const pb = proj.manifest.layers.find((l) => l.id === 'paint-base');
const img = await loadImage(root + '/' + pb.imageFile);
// left ear zone in head-box coords: (170,300)-(320,530)
const X0 = 170, Y0 = 300, X1 = 320, Y1 = 530, Z = 3;
const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
const ctx = c.getContext('2d');
ctx.drawImage(img, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, c.width, c.height);
// ink guide overlay: doc (410..560, 460..690) -> box (170..320, 300..530)
const la = await loadImage(root + '/images/line-art.png');
const tmp = createCanvas(X1 - X0, Y1 - Y0);
const tctx = tmp.getContext('2d');
tctx.drawImage(la, 240 + X0, 160 + Y0, X1 - X0, Y1 - Y0, 0, 0, X1 - X0, Y1 - Y0);


ctx.globalAlpha = 0.45;
ctx.drawImage(tmp, 0, 0, c.width, c.height);
ctx.globalAlpha = 1;
const out = `demo/genesis-face/ear-check2-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
