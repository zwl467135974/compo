// (a) original line art lower face  (b) owner's correction alone  (c) overlay
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const fx = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const W = 1424, H = 1796;
const X0 = 430, Y0 = 600, X1 = 1000, Y1 = 880, Z = 2;
const tag = String(Date.now() % 100000);
const mk = async (name: string, draw: (ctx: any, w: number, h: number) => void) => {
  const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  draw(ctx, c.width, c.height);
  const out = `demo/genesis-face/review-${name}-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
};
const region = (ctx: any) => ctx.drawImage(la, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, (X1 - X0) * Z, (Y1 - Y0) * Z);
await mk('original', region);
await mk('fixes', (ctx) => {
  const tmp = createCanvas(X1 - X0, Y1 - Y0);
  tmp.getContext('2d').drawImage(fx, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, X1 - X0, Y1 - Y0);
  ctx.drawImage(tmp, 0, 0, (X1 - X0) * Z, (Y1 - Y0) * Z);
});
await mk('overlay', (ctx) => {
  region(ctx);
  // corrections in red
  const tmp = createCanvas(X1 - X0, Y1 - Y0);
  const tctx = tmp.getContext('2d');
  tctx.drawImage(fx, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, X1 - X0, Y1 - Y0);
  const od = tctx.getImageData(0, 0, X1 - X0, Y1 - Y0);
  for (let i = 0; i < od.data.length; i += 4) {
    if (od.data[i + 3] > 40) { od.data[i] = 220; od.data[i + 1] = 25; od.data[i + 2] = 25; }
  }
  tctx.putImageData(od, 0, 0);
  ctx.drawImage(tmp, 0, 0, (X1 - X0) * Z, (Y1 - Y0) * Z);
});
