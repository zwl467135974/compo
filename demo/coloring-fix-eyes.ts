// Eye repaint from the photo's measured geometry (parameters only):
// erase the painted eyes (skin fill), then per eye — the sclera almond
// (bezier through the measured corners/crest), the iris circle (measured
// centre/radius, near-black brown, the top tucked under the upper lid),
// the pupil, a small highlight, the dark upper lash band, the subtle
// lower lid, and the double-lid crease. The judge's eye verdict, fixed.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const proj = loadProject(root);
const pbL = proj.manifest.layers.find((l) => l.id === 'paint-base');
const pb = await loadImage(root + '/' + pbL.imageFile);
const c = createCanvas(pb.width, pb.height);
const ctx = c.getContext('2d');
ctx.drawImage(pb, 0, 0);
const pbTone = (x: number, y: number): string => {
  const i = ((y - 160) * pb.width + (x - 240)) * 4;
  return `rgb(${pbData(i)},${pbData(i + 1)},${pbData(i + 2)})`;
  function pbData(k: number): number {
    return 0;
  }
};
void pbTone;
const pbd = ctx.getImageData(0, 0, pb.width, pb.height).data;
const pbSample = (docX: number, docY: number): string => {
  const i = ((docY - 160) * pb.width + (docX - 240)) * 4;
  return `rgb(${pbd[i]},${pbd[i + 1]},${pbd[i + 2]})`;
};
// the measured eye params (doc space, from the photo dark-run scan)
const eyes = [
  {
    name: 'L', inner: [576, 515] as [number, number], crest: [628, 489] as [number, number],
    outer: [658, 520] as [number, number], lowMid: [616, 524] as [number, number],
    iris: [615, 507] as [number, number], irisR: 15, box: [570, 465, 90, 70] as [number, number, number, number],
  },
  {
    name: 'R', inner: [766, 515] as [number, number], crest: [812, 489] as [number, number],
    outer: [854, 520] as [number, number], lowMid: [812, 524] as [number, number],
    iris: [808, 506] as [number, number], irisR: 15, box: [742, 465, 90, 70] as [number, number, number, number],
  },
];
const SCLERA = 'rgb(242,236,231)';
const IRIS = 'rgb(72,48,34)';
const PUPIL = 'rgb(28,18,14)';
const LASH = 'rgb(52,36,26)';
for (const e of eyes) {
  const [bx0, by0, bw, bh] = e.box;
  // erase: paste the heavily blurred original over the box — the blur
  // inherits the surrounding skin tones, so the fill is seamless
  const blurSrc = createCanvas(pb.width, pb.height);
  const bsrc = blurSrc.getContext('2d');
  bsrc.filter = 'blur(14px)';
  bsrc.drawImage(pb, 0, 0);
  const patch = createCanvas(pb.width, pb.height);
  const pctx = patch.getContext('2d');
  pctx.drawImage(blurSrc, bx0 - 240, by0 - 160, bw + 2, bh + 2, bx0 - 240, by0 - 160, bw + 2, bh + 2);
  const soft = createCanvas(pb.width, pb.height);
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(8px)';
  sctx.drawImage(patch, 0, 0);
  ctx.drawImage(soft, 0, 0);
  // the almond layer: sclera + iris (clipped) drawn inside
  const almond = createCanvas(pb.width, pb.height);
  const ac = almond.getContext('2d');
  ac.fillStyle = SCLERA;
  ac.beginPath();
  ac.moveTo(e.inner[0] - 240, e.inner[1] - 160);
  ac.quadraticCurveTo(e.crest[0] - 240 - 22, e.crest[1] - 160 - 2, e.crest[0] - 240, e.crest[1] - 160);
  ac.quadraticCurveTo(e.outer[0] - 240 - 8, e.crest[1] - 160 + 8, e.outer[0] - 240, e.outer[1] - 160);
  ac.quadraticCurveTo(e.outer[0] - 240 - 20, e.outer[1] - 160 + 7, e.lowMid[0] - 240, e.lowMid[1] - 160);
  ac.quadraticCurveTo(e.inner[0] - 240 + 14, e.lowMid[1] - 160 - 2, e.inner[0] - 240, e.inner[1] - 160);
  ac.closePath();
  ac.fill();
  // the iris clipped to the almond
  ac.save();
  ac.clip();
  ac.fillStyle = IRIS;
  ac.beginPath();
  ac.arc(e.iris[0] - 240, e.iris[1] - 160, e.irisR, 0, Math.PI * 2);
  ac.fill();
  // the iris rim (slightly darker ring)
  ac.strokeStyle = 'rgba(40,26,18,0.8)';
  ac.lineWidth = 1.5;
  ac.stroke();
  // the pupil
  ac.fillStyle = PUPIL;
  ac.beginPath();
  ac.arc(e.iris[0] - 240, e.iris[1] - 160, 5, 0, Math.PI * 2);
  ac.fill();
  // the small highlight (the upper-left of the iris)
  ac.fillStyle = 'rgba(255,252,248,0.95)';
  ac.beginPath();
  ac.arc(e.iris[0] - 240 - 4.5, e.iris[1] - 160 - 5, 1.7, 0, Math.PI * 2);
  ac.fill();
  ac.restore();
  ctx.drawImage(almond, 0, 0);
  // the upper lash band: the dark stroke along the upper lid
  const lash = createCanvas(pb.width, pb.height);
  const lc = lash.getContext('2d');
  lc.strokeStyle = LASH;
  lc.lineWidth = 3.6;
  lc.lineCap = 'round';
  lc.beginPath();
  lc.moveTo(e.inner[0] - 240 + 2, e.inner[1] - 160 - 2);
  lc.quadraticCurveTo(e.crest[0] - 240 - 20, e.crest[1] - 160 - 5, e.crest[0] - 240, e.crest[1] - 160 - 3);
  lc.quadraticCurveTo(e.outer[0] - 240 - 6, e.crest[1] - 160 + 2, e.outer[0] - 240 - 1, e.outer[1] - 160 - 1);
  lc.stroke();
  const lashSoft = createCanvas(pb.width, pb.height);
  const ls = lashSoft.getContext('2d');
  ls.filter = 'blur(1.1px)';
  ls.drawImage(lash, 0, 0);
  ctx.drawImage(lashSoft, 0, 0);
  // the lower lid line (subtle)
  const low = createCanvas(pb.width, pb.height);
  const lowc = low.getContext('2d');
  lowc.strokeStyle = 'rgba(196,168,158,0.7)';
  lowc.lineWidth = 1.4;
  lowc.beginPath();
  lowc.moveTo(e.inner[0] - 240 + 6, e.inner[1] - 160 + 5);
  lc: void lowc;
  lowc.quadraticCurveTo(e.lowMid[0] - 240, e.lowMid[1] - 160 + 4, e.outer[0] - 240 - 8, e.outer[1] - 160 + 3);
  lowc.stroke();
  ctx.drawImage(low, 0, 0);
  // the double-lid crease (faint, above the lash band)
  const crease = createCanvas(pb.width, pb.height);
  const ccx = crease.getContext('2d');
  ccx.strokeStyle = 'rgba(178,148,136,0.55)';
  ccx.lineWidth = 1.2;
  ccx.beginPath();
  ccx.moveTo(e.inner[0] - 240 + 10, e.inner[1] - 160 - 10);
  ccx.quadraticCurveTo(e.crest[0] - 240 - 16, e.crest[1] - 160 - 14, e.crest[0] - 240 + 4, e.crest[1] - 160 - 10);
  ccx.stroke();
  const creaseSoft = createCanvas(pb.width, pb.height);
  const cs = creaseSoft.getContext('2d');
  cs.filter = 'blur(1px)';
  cs.drawImage(crease, 0, 0);
  ctx.drawImage(creaseSoft, 0, 0);
}
writeFileSync(root + '/images/paint-base.png', c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'paint-base', source: root + '/images/paint-base.png' }]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-fixeyes-full.png', png);
const cur = await loadImage('demo/genesis-face/coloring-fixeyes-full.png');
for (const [name, X0, Y0, S2, T2, Z] of [
  ['eyes', 555, 455, 320, 110, 3],
] as Array<[string, number, number, number, number, number]>) {
  const cc = createCanvas(S2 * Z, T2 * Z);
  cc.getContext('2d').drawImage(cur, X0, Y0, S2, T2, 0, 0, cc.width, cc.height);
  const o = `demo/genesis-face/fixeyes-${name}-${Date.now() % 100000}.png`;
  writeFileSync(o, cc.toBuffer('image/png'));
  console.log(o);
}
