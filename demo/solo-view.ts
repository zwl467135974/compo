import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const img = await loadImage('demo/genesis-face/outline-solo.png');
const c = createCanvas(712, 898);
c.getContext('2d').drawImage(img, 0, 0, 712, 898);
const out = `demo/genesis-face/solo-view-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
