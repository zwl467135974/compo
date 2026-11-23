import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const img = await loadImage('demo/genesis-face/live-look-full.png');
// both ear zones side by side at 3x
const c = createCanvas((200 * 3) * 2 + 20, 260 * 3);
const ctx = c.getContext('2d');
ctx.fillStyle = '#f2ece4';
ctx.fillRect(0, 0, c.width, c.height);
ctx.drawImage(img, 400, 460, 200, 260, 0, 0, 200 * 3, 260 * 3);
ctx.drawImage(img, 830, 460, 200, 260, 200 * 3 + 20, 0, 200 * 3, 260 * 3);
const out = `demo/genesis-face/ear-zones-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
