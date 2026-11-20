// (a) corrections alone (whole canvas, half scale)  (b) overlay full  (c) overlay left-ear zoom
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const fx = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const W = 1424, H = 1796;
const tag = String(Date.now() % 100000);
// (a) fixes alone, half scale
{
  const c = createCanvas(W / 2, H / 2);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(fx, 0, 0, W, H, 0, 0, W / 2, H / 2);
  const out = `demo/genesis-face/er-fixes-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
}
// (b) overlay full, half scale: line art black + fixes red
{
  const c = createCanvas(W / 2, H / 2);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(la, 0, 0, W, H, 0, 0, W / 2, H / 2);
  const tmp = createCanvas(W, H);
  const tctx = tmp.getContext('2d');
  tctx.drawImage(fx, 0, 0);
  const od = tctx.getImageData(0, 0, W, H);
  for (let i = 0; i < od.data.length; i += 4) {
    if (od.data[i + 3] > 40) { od.data[i] = 220; od.data[i + 1] = 25; od.data[i + 2] = 25; }
  }
  tctx.putImageData(od, 0, 0);
  ctx.drawImage(tmp, 0, 0, W, H, 0, 0, W / 2, H / 2);
  const out = `demo/genesis-face/er-overlay-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
}
// (c) left-ear zoom overlay (doc 360-640 x 440-740)
{
  const X0 = 360, Y0 = 440, X1 = 640, Y1 = 740, Z = 3;
  const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(la, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, c.width, c.height);
  const tmp = createCanvas(X1 - X0, Y1 - Y0);
  const tctx = tmp.getContext('2d');
  tctx.drawImage(fx, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, X1 - X0, Y1 - Y0);
  const od = tctx.getImageData(0, 0, X1 - X0, Y1 - Y0);
  for (let i = 0; i < od.data.length; i += 4) {
    if (od.data[i + 3] > 40) { od.data[i] = 220; od.data[i + 1] = 25; od.data[i + 2] = 25; }
  }
  tctx.putImageData(od, 0, 0);
  ctx.drawImage(tmp, 0, 0, c.width, c.height);
  const out = `demo/genesis-face/er-earzoom-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
}
