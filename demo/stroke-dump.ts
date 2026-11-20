// dump the tracedStrokes from face-fit.json to a diagnostic PNG
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync, readFileSync } from 'node:fs';
const f = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const W = 1424, H = 1796;
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, W, H);
const st: Array<Array<[number, number]>> = f.ownerFace.tracedStrokes;
st.forEach((s, i) => {
  ctx.strokeStyle = `hsl(${(i * 47) % 360}, 80%, 45%)`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  s.forEach(([xF, yF], j) => {
    const x = xF * W, y = yF * H;
    if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
});
console.log('strokes:', st.length, st.map((s) => s.length));
const out = `demo/genesis-face/stroke-dump-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
