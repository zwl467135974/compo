import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const owner = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const W = 1424, H = 1796;
const X0 = 480, Y0 = 640, X1 = 940, Y1 = 860, Z = 2;
const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
const ctx = c.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, c.width, c.height);
ctx.drawImage(la, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, c.width, c.height);
const oc = createCanvas(X1 - X0, Y1 - Y0);
const octx = oc.getContext('2d');
octx.drawImage(owner, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, X1 - X0, Y1 - Y0);
const od = octx.getImageData(0, 0, X1 - X0, Y1 - Y0);
for (let i = 0; i < od.data.length; i += 4) {
  if (od.data[i + 3] > 40) { od.data[i] = 220; od.data[i + 1] = 30; od.data[i + 2] = 30; od.data[i + 3] = 160; }
}
octx.putImageData(od, 0, 0);
ctx.drawImage(oc, 0, 0, c.width, c.height);
const out = `demo/genesis-face/chin-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
