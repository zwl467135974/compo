import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const img = await loadImage('demo/portrait.compo/images/ear-paint.fill.png');
const c = createCanvas(img.width * 2, img.height * 2);
c.getContext('2d').drawImage(img, 0, 0, img.width * 2, img.height * 2);
const out = `demo/genesis-face/ear-layer-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
