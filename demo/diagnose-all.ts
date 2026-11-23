// triple-source crops: photo | paint-base | line-art ink — ears + brows
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const proj = loadProject(root);
const pb = proj.manifest.layers.find((l) => l.id === 'paint-base');
const paint = await loadImage(root + '/' + pb.imageFile);
const photo = await loadImage(root + '/images/photo-base.png');
const la = await loadImage(root + '/images/line-art.png');
const earP = await loadImage(root + '/images/ear-paint.fill.png');
const tag = String(Date.now() % 100000);
// ears: photo doc (410,470,150,220) | paint box (170,310,150,220) | ear-paint layer (canvas 944x652 @240,160)
{
  const S = 150, T = 220, Z = 2;
  const c = createCanvas(S * 3 * Z + 20, T * Z);
  const ctx = c.getContext('2d');
  ctx.drawImage(photo, 410, 470, S, T, 0, 0, S * Z, T * Z);
  ctx.drawImage(paint, 170, 310, S, T, (S * Z) + 10, 0, S * Z, T * Z);
  ctx.drawImage(earP, 170, 310, S, T, (S * 2 * Z) + 20, 0, S * Z, T * Z);
  const out = `demo/genesis-face/diag-ears-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
}
// brows: photo doc (560,440,300,90) | paint box (320,280,300,90) | ink doc same
{
  const X0 = 560, Y0 = 440, S = 300, T = 90, Z = 2;
  const c = createCanvas(S * Z, T * 3 * Z + 20);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(photo, X0, Y0, S, T, 0, 0, S * Z, T * Z);
  ctx.drawImage(paint, X0 - 240, Y0 - 160, S, T, 0, T * Z + 10, S * Z, T * Z);
  ctx.drawImage(la, X0, Y0, S, T, 0, (T * 2) * Z + 20, S * Z, T * Z);
  const out = `demo/genesis-face/diag-brows-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
}
void applyOps;
