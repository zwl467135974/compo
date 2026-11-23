// Neck v2: per-column fill between the owner's neck verticals (x ~600 to
// ~832), from the jaw U curve down to the collar (~y1140) — the tone =
// the vertical gradient (darker under the jaw -> lighter toward the
// collar) + the side contact shadow (near the hair curtains) + the soft
// under-jaw shadow band following the U curve.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const XL = 600, XR = 832, YTOP = 788, YBOT = 1142;
// the jaw U curve y(x): the owner's U (521,647)->(725,815)->(895,635)
const jawY = (x: number): number => {
  if (x <= 725) return 647 + (x - 521) * (815 - 647) / (725 - 521);
  return 815 - (x - 725) * (815 - 635) / (895 - 725);
};
const nc = createCanvas(1424, 1796);
const nctx = nc.getContext('2d');
for (let x = XL; x <= XR; x++) {
  const top = Math.round(Math.max(YTOP, jawY(x) + 6));
  const h = YBOT - top;
  const t = Math.min(1, Math.max(0, (top - 795) / 340));
  const r = Math.round(204 + (216 - 204) * t);
  const g = Math.round(168 + (182 - 168) * t);
  const b = Math.round(156 + (172 - 156) * t);
  nctx.fillStyle = `rgb(${r},${g},${b})`;
  nctx.fillRect(x, top, 1, h);
}
// the under-jaw shadow band (soft, below the U curve)
{
  const sh = createCanvas(1424, 1796);
  const shc = sh.getContext('2d');
  shc.strokeStyle = 'rgba(150,110,100,0.45)';
  shc.lineWidth = 30;
  shc.filter = 'blur(10px)';
  shc.beginPath();
  shc.moveTo(604, jawY(604) + 14);
  shc.quadraticCurveTo(712, jawY(712) + 26, 828, jawY(828) + 14);
  shc.stroke();
  nctx.drawImage(sh, 0, 0);
  // keep inside the neck column
  nctx.globalCompositeOperation = 'destination-in';
  nctx.fillStyle = '#fff';
  nctx.fillRect(XL, YTOP, XR - XL, YBOT - YTOP);
  nctx.globalCompositeOperation = 'source-over';
}
// the side contact shadow (toward the hair curtains)
{
  const gL = nctx.createLinearGradient(XL, 0, XL + 26, 0);
  gL.addColorStop(0, 'rgba(150,116,106,0.4)');
  gL.addColorStop(1, 'rgba(0,0,0,0)');
  nctx.fillStyle = gL;
  nctx.fillRect(XL, YTOP, 26, YBOT - YTOP);
  const gR = nctx.createLinearGradient(XR - 26, 0, XR, 0);
  gR.addColorStop(0, 'rgba(0,0,0,0)');
  gR.addColorStop(1, 'rgba(150,116,106,0.4)');
  nctx.fillStyle = gR;
  nctx.fillRect(XR - 26, YTOP, 26, YBOT - YTOP);
}
// soften
const soft = createCanvas(1424, 1796);
{
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(1.5px)';
  sctx.drawImage(nc, 0, 0);
}
writeFileSync(root + '/images/neck-paint.png', soft.toBuffer('image/png'));
const proj = loadProject(root);
const exists = proj.manifest.layers.some((l) => l.id === 'neck-paint');
const ops: Array<Record<string, unknown>> = [];
if (exists) ops.push({ op: 'replaceImage', id: 'neck-paint', source: root + '/images/neck-paint.png' });
else ops.push({ op: 'addLayer', layer: { id: 'neck-paint', kind: 'image', name: '脖子·肤色', visible: true, opacity: 0.95,
  imageFile: 'images/neck-paint.png' }, above: 'paint-base' });
await applyOps(root, ops);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-neck-full.png', png);
const cur = await loadImage('demo/genesis-face/coloring-neck-full.png');
const cc = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
cc.getContext('2d').drawImage(cur, 0, 0, cc.width, cc.height);
const out = `demo/genesis-face/neck-v2-view-${Date.now() % 100000}.png`;
writeFileSync(out, cc.toBuffer('image/png'));
console.log(out);
