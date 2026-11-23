// Self-iteration pass 2 — the hair detail layer:
//   the crown lightening (the photo's lit crown = warm brown 125,98,85 —
//   the paint's 58,45,38 is far too dark);
//   the LIGHT WAVE strands: the drawn wave ink lines above the jaw are
//   stamped with the lit warm tone (the photo's waves catch light at
//   205,172,150) — the waves read as lit strands over the dark mass;
//   the lower-hair subtle strands: the long hair ink stamped with the
//   near-black family's lighter strands;
//   the glints: the brightest short accents at the crown waves.
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const la = await loadImage(root + '/images/line-art.png');
const layer = createCanvas(1424, 1796);
const ctx = layer.getContext('2d');
// 1. the crown lightening (the lit warm brown wash over the crown zone)
{
  const g = ctx.createRadialGradient(710, 300, 40, 710, 330, 320);
  g.addColorStop(0, 'rgba(125,98,85,0.55)');
  g.addColorStop(0.6, 'rgba(100,78,68,0.35)');
  g.addColorStop(1, 'rgba(80,62,54,0.15)');
  ctx.fillStyle = g;
  ctx.fillRect(400, 160, 640, 500);
}
// 2. stamp the ink pixels with the zone tones
const stamp = (zone: { X0: number; Y0: number; S: number; T: number }, tone: [number, number, number], r: number, alpha: number, glintEvery = 0): void => {
  const zc = createCanvas(zone.S, zone.T);
  const zctx = zc.getContext('2d');
  zctx.drawImage(la, zone.X0, zone.Y0, zone.S, zone.T, 0, 0, zone.S, zone.T);
  const zd = zctx.getImageData(0, 0, zone.S, zone.T).data;
  let k = 0;
  for (let y = 0; y < zone.T; y++) for (let x = 0; x < zone.S; x++) {
    if (zd[(y * zone.S + x) * 4 + 3] < 40) continue;
    k++;
    const glint = glintEvery > 0 && k % glintEvery === 0;
    const [tr, tg, tb] = glint ? [235, 205, 180] : tone;
    ctx.fillStyle = `rgba(${tr},${tg},${tb},${glint ? Math.min(1, alpha + 0.15) : alpha})`;
    ctx.beginPath();
    ctx.arc(zone.X0 + x, zone.Y0 + y, glint ? r * 0.8 : r, 0, Math.PI * 2);
    ctx.fill();
  }
};
// the waves above the jaw: the lit warm strands + the glints
stamp({ X0: 380, Y0: 160, S: 700, T: 620 }, [208, 175, 152], 2.6, 0.5, 9);
// the long hair below the jaw: the subtle near-black strands
stamp({ X0: 380, Y0: 780, S: 700, T: 700 }, [50, 44, 40], 2.2, 0.5, 0);
const hairPath = 'demo/portrait.compo/images/hair-detail.png';
writeFileSync(hairPath, layer.toBuffer('image/png'));
const proj = await import('../src/loader.js').then((m) => m.loadProject(root));
const has = proj.manifest.layers.some((l) => l.id === 'hair-detail');
const ops: Array<Record<string, unknown>> = [];
if (has) ops.push({ op: 'replaceImage', id: 'hair-detail', source: hairPath });
else ops.push({ op: 'addLayer', layer: { id: 'hair-detail', kind: 'image', name: '头发·光波与发丝', visible: true, opacity: 0.8,
  imageFile: 'images/hair-detail.png' }, above: 'paint-base' });
await applyOps(root, ops);
const { loadProject: lp2 } = await import('../src/loader.js');
const { renderProjectPng: rpp2 } = await import('../src/render.js');
const png = await rpp2(lp2(root));
writeFileSync('demo/genesis-face/selfiter2-full.png', png);
const cur = await loadImage('demo/genesis-face/selfiter2-full.png');
const cc = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
cc.getContext('2d').drawImage(cur, 0, 0, cc.width, cc.height);
const out = `demo/genesis-face/selfiter2-view-${Date.now() % 100000}.png`;
writeFileSync(out, cc.toBuffer('image/png'));
console.log(out);
