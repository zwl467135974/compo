import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const X0 = 560, Y0 = 620, X1 = 880, Y1 = 800, Z = 3;
const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
c.getContext('2d').drawImage(la, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, c.width, c.height);
const out = `demo/genesis-face/la-mouth-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
