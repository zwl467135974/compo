// line-vs-color correspondence audit: the ink overlaid 50% on the paint,
// cropped per region at 2-3x
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const paint = await loadImage('demo/portrait.compo/images/paint-base.png');
const earP = await loadImage('demo/portrait.compo/images/ear-paint.fill.png');
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const tag = String(Date.now() % 100000);
// composite: paint-base + ear-paint (both head-box space 944x652)
const comp = createCanvas(944, 652);
const cctx = comp.getContext('2d');
cctx.fillStyle = '#f2ece4';
cctx.fillRect(0, 0, 944, 652);
cctx.drawImage(paint, 0, 0);
cctx.drawImage(earP, 0, 0);
// ink: line-art canvas space -> head-box: offset (240,160)
const ink = createCanvas(944, 652);
ink.getContext('2d').drawImage(la, 240, 160, 944, 652, 0, 0, 944, 652);
const crop = async (name: string, X: number, Y: number, S: number, T: number, Z: number, inkAlpha: number): Promise<void> => {
  const c = createCanvas(S * Z, T * Z);
  const ctx = c.getContext('2d');
  ctx.drawImage(comp, X, Y, S, T, 0, 0, c.width, c.height);
  ctx.globalAlpha = inkAlpha;
  ctx.drawImage(ink, X, Y, S, T, 0, 0, c.width, c.height);
  ctx.globalAlpha = 1;
  const out = `demo/genesis-face/audit-${name}-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
};
await crop('eyeL', 200, 300, 160, 90, 3, 0.55);
await crop('eyeR', 380, 300, 160, 90, 3, 0.55);
await crop('brows', 240, 240, 380, 80, 2, 0.55);
await crop('nose', 380, 380, 180, 110, 3, 0.55);
await crop('mouth', 330, 470, 280, 90, 3, 0.55);
await crop('earL', 130, 290, 170, 250, 2, 0.55);
await crop('earR', 560, 290, 170, 250, 2, 0.55);
await crop('jaw', 280, 470, 400, 150, 2, 0.55);
await crop('hairline', 300, 100, 360, 130, 2, 0.55);
void crop;
