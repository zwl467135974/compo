// Skin refinement (step 5 + 6):
//   face-zones layer (head-box space): the blush ellipses at the
//   cheekbones, the forehead/nose-bridge highlight, the temple/jaw-side
//   shading — soft gradient fills, the tones sampled from the photo;
//   feature boxes excluded.
//   neck layer (doc space): the neck skin filled inside the owner's neck
//   lines (sealed flood from (712,900)), slightly darker than the face,
//   with the under-jaw shadow band feathered below the jaw U.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const photo = await loadImage(root + '/images/photo-base.png');
const pc = createCanvas(photo.width, photo.height);
const pctx = pc.getContext('2d');
pctx.drawImage(photo, 0, 0);
const pd = pctx.getImageData(0, 0, photo.width, photo.height).data;
const sample = (x: number, y: number): [number, number, number] => {
  const i = (y * photo.width + x) * 4;
  return [pd[i], pd[i + 1], pd[i + 2]];
};
// --- 5. the face zones layer (head-box 944x652) --------------------------
const tones = {
  cheekBlush: sample(615, 585),   // the photo's cheek blush zone
  forehead: sample(700, 350),     // the forehead highlight zone
  temple: sample(585, 400),       // the temple side (shadow side)
  bridge: sample(712, 470),       // the nose bridge highlight
};
const fz = createCanvas(944, 652);
const fzctx = fz.getContext('2d');
const softFill = (x: number, y: number, rx: number, ry: number, tone: [number, number, number], alpha: number): void => {
  const g = fzctx.createRadialGradient(x, y, 0, x, y, Math.max(rx, ry));
  g.addColorStop(0, `rgba(${tone[0]},${tone[1]},${tone[2]},${alpha})`);
  g.addColorStop(1, `rgba(${tone[0]},${tone[1]},${tone[2]},0)`);
  fzctx.fillStyle = g;
  fzctx.save();
  fzctx.translate(x, y);
  fzctx.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
  fzctx.translate(-x, -y);
  fzctx.beginPath();
  fzctx.arc(x, y, Math.max(rx, ry), 0, Math.PI * 2);
  fzctx.fill();
  fzctx.restore();
};
// the blush: the cheekbones (head-box: the cheeks at (380,420)/(560,415))
softFill(380, 425, 55, 32, tones.cheekBlush, 0.3);
softFill(560, 420, 55, 32, tones.cheekBlush, 0.3);
// the forehead highlight
softFill(470, 200, 90, 55, tones.forehead, 0.35);
// the nose bridge highlight
softFill(473, 300, 14, 70, tones.bridge, 0.3);
// the temples + the jaw sides shading (slightly darker/cooler)
softFill(335, 330, 40, 60, tones.temple, 0.3);
softFill(600, 330, 40, 60, tones.temple, 0.3);
softFill(350, 520, 45, 55, tones.temple, 0.25);
softFill(590, 515, 45, 55, tones.temple, 0.25);
writeFileSync(root + '/images/face-zones.png', fz.toBuffer('image/png'));
await applyOps(root, [
  { op: 'addLayer', layer: { id: 'face-zones', kind: 'image', name: '脸部肤色分区', visible: true, opacity: 1,
    imageFile: 'images/face-zones.png', transform: { x: 240, y: 160, width: 944, height: 652 } }, above: 'paint-base' },
]);
// --- 6. the neck layer (doc space 1424x1796) ------------------------------
const la = await loadImage(root + '/images/line-art.png');
const lc = createCanvas(1424, 1796);
const lcctx = lc.getContext('2d');
lcctx.drawImage(la, 0, 0);
const ink = lcctx.getImageData(0, 0, 1424, 1796).data;
const neck = new Uint8Array(1424 * 1796);
{
  // sealed flood from the neck interior (712,930), zone-clipped
  const inkSealed = new Uint8Array(1424 * 1796);
  for (let i = 0; i < 1424 * 1796; i++) if (ink[i]) {
    const x = i % 1424, y = (i / 1424) | 0;
    for (let dyy = -2; dyy <= 2; dyy++) for (let dxx = -2; dxx <= 2; dxx++) {
      const xx = x + dxx, yy = y + dyy;
      if (xx >= 0 && yy >= 0 && xx < 1424 && yy < 1796) inkSealed[yy * 1424 + xx] = 1;
    }
  }
  const seed = 930 * 1424 + 712;
  const q: number[] = [];
  if (!inkSealed[seed] && seed > 790 * 1424 && seed < 1200 * 1424) { neck[seed] = 1; q.push(seed); }
  while (q.length) {
    const idx = q.pop()!;
    const x = idx % 1424, y = (idx / 1424) | 0;
    if (y < 792 || y > 1198) continue;
    if (x < 545 || x > 878) continue;
    for (const [dxx, dyy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dxx, ny = y + dyy;
      if (nx < 545 || nx > 878 || ny < 792 || ny > 1198) continue;
      const ni = ny * 1424 + nx;
      if (inkSealed[ni] || neck[ni]) continue;
      neck[ni] = 1;
      q.push(ni);
    }
  }
}
let neckPx = 0;
for (let i = 0; i < 1424 * 1796; i++) if (neck[i]) neckPx++;
console.log('neck region px:', neckPx);
if (neckPx < 5000 || neckPx > 120000) { console.log('NECK REGION ABNORMAL — skipping the neck paint'); }
else {
  const nc = createCanvas(1424, 1796);
  const nctx = nc.getContext('2d');
  const nd = nctx.createImageData(1424, 1796);
  // the neck tone: the cheek skin slightly darker + the vertical gradient
  // (darker under the jaw, lighter toward the collar)
  for (let i = 0; i < 1424 * 1796; i++) {
    if (!neck[i]) continue;
    const y = (i / 1424) | 0;
    const t = Math.min(1, Math.max(0, (y - 800) / 380));
    const r = Math.round(206 + (218 - 206) * t);
    const g = Math.round(170 + (184 - 170) * t);
    const b = Math.round(158 + (174 - 158) * t);
    const o = i * 4;
    nd.data[o] = r; nd.data[o + 1] = g; nd.data[o + 2] = b; nd.data[o + 3] = 255;
  }
  nctx.putImageData(nd, 0, 0);
  // the under-jaw shadow: a soft dark band following the jaw U (feathered)
  const sh = createCanvas(1424, 1796);
  const shc = sh.getContext('2d');
  shc.strokeStyle = 'rgba(150,110,100,0.5)';
  shc.lineWidth = 26;
  shc.filter = 'blur(9px)';
  shc.beginPath();
  shc.moveTo(600, 790);
  shc.quadraticCurveTo(712, 850, 830, 785);
  shc.stroke();
  nctx.drawImage(sh, 0, 0);
  // keep only inside the neck region
  nctx.globalCompositeOperation = 'destination-in';
  nctx.drawImage(nc, 0, 0);
  nctx.globalCompositeOperation = 'source-over';
  writeFileSync(root + '/images/neck-paint.png', nc.toBuffer('image/png'));
  await applyOps(root, [
    { op: 'addLayer', layer: { id: 'neck-paint', kind: 'image', name: '脖子·肤色', visible: true, opacity: 0.92,
      imageFile: 'images/neck-paint.png' }, above: 'paint-base' },
  ]);
}
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-skin-full.png', png);
const cur = await loadImage('demo/genesis-face/coloring-skin-full.png');
const cc = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
cc.getContext('2d').drawImage(cur, 0, 0, cc.width, cc.height);
const out = `demo/genesis-face/skin-zones-view-${Date.now() % 100000}.png`;
writeFileSync(out, cc.toBuffer('image/png'));
console.log(out);
