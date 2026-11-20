import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync, readFileSync } from 'node:fs';
const f = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const owner = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const W = 1424, H = 1796;
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, W, H);
ctx.drawImage(owner, 0, 0, W, H);
for (const side of ['earRowsL', 'earRowsR'] as const) {
  const rows: Array<[number, number, number]> = f.ownerFace[side] ?? [];
  ctx.strokeStyle = side === 'earRowsL' ? 'red' : 'blue';
  ctx.lineWidth = 2;
  ctx.beginPath();
  rows.forEach(([yF, oF], i) => { const x = oF * W, y = yF * H; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.stroke();
  ctx.strokeStyle = side === 'earRowsL' ? 'darkred' : 'darkblue';
  ctx.beginPath();
  rows.forEach(([yF, , iF], i) => { const x = iF * W, y = yF * H; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.stroke();
}
const out = `demo/genesis-face/ear-dump-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
