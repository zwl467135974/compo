import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const img = await loadImage(process.argv[2]);
// eye band in head-box space: x 180-770, y 300-400 → doc eyes ~y500
const X0 = 170, Y0 = 290, X1 = 780, Y1 = 420, Z = 2;
const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
c.getContext('2d').drawImage(img, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, c.width, c.height);
const out = `demo/genesis-face/eye-crop-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
