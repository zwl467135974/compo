// trace the OWNER's pen shapes on the BIG base (944x1196) into
// face-fit.json ownerFace: the drawn face outline's per-row extents
// become `rows`, each drawn ear blob becomes `earRowsL/R` — the line art
// consumes the traces DIRECTLY (no parametric approximation)
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync, readFileSync } from 'node:fs';

const fitData = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const S = 4, OFF = 80, PX = 240; // the photo sits at (240, 80) on the 1424x1796 canvas
const cx = fitData.centerX * S + PX;
const yHairline = fitData.yHairline * S + OFF;
const fh = fitData.faceHpx * S;
const manifest = JSON.parse(readFileSync('demo/portrait.compo/manifest.json', 'utf8'));
const W = manifest.canvas.width, H = manifest.canvas.height;

const ownerLayers = manifest.layers.filter((l: any) => l.id !== 'photo-ref' && l.id !== 'line-art');
if (!ownerLayers.length) { console.log('NO OWNER STROKES — draw first'); process.exit(1); }
const masks: Array<{ id: string; w: number; h: number; area: number; data: Uint8ClampedArray; tx: number; ty: number }> = [];
for (const l of ownerLayers) {
  const img = await loadImage('demo/portrait.compo/' + l.imageFile);
  const c = createCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  const d = c.getContext('2d').getImageData(0, 0, img.width, img.height).data;
  let area = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 60) area++;
  const t = l.transform ?? { x: 0, y: 0, width: img.width, height: img.height };
  masks.push({ id: l.id, w: img.width, h: img.height, area, data: d, tx: t.x, ty: t.y });
  console.log('layer', l.id, 'area', area, 'at', t.x, t.y);
}
masks.sort((p, q) => q.area - p.area);
const face = masks[0];
const earMasks = masks.slice(1).filter((m) => m.area > 300);

// per-row face extents (doc px)
const raw: Array<{ y: number; xl: number; xr: number }> = [];
for (let y = 0; y < H; y++) {
  let xl = -1, xr = -1;
  for (let x = 0; x < W; x++) if (dark(face, x, y)) { if (xl < 0) xl = x; xr = x; }
  if (xl >= 0 && xr - xl > 12) raw.push({ y, xl, xr });
}
console.log('face rows:', raw.length, 'span y', raw[0]?.y, '-', raw[raw.length - 1]?.y);
if (raw.length < 60) { console.log('NOT ENOUGH FACE STROKES'); process.exit(1); }

const smooth = (vals: number[], k = 2): number[] => vals.map((_, i) => {
  const a = vals.slice(Math.max(0, i - k), i + k + 1);
  return a.reduce((p, q) => p + q, 0) / a.length;
});
// resample to uniform t steps, half as a faceH fraction
const t0 = (raw[0].y - yHairline) / fh, t1 = (raw[raw.length - 1].y - yHairline) / fh;
const rows: Array<[number, number]> = [];
for (let t = t0; t <= t1 + 1e-9; t += 0.025) {
  const y = yHairline + t * fh;
  const near = raw.filter((r) => Math.abs(r.y - y) <= fh * 0.02);
  if (!near.length) continue;
  const half = near.reduce((p, r) => p + (r.xr - r.xl) / 2, 0) / near.length;
  rows.push([+t.toFixed(3), +(half / fh).toFixed(4)]);
}
const halves = smooth(rows.map((r) => r[1]), 2);
for (let i = 0; i < rows.length; i++) rows[i][1] = +halves[i].toFixed(4);
console.log('rows:', rows.length, 't', rows[0][0], '..', rows[rows.length - 1][0]);

// ear blobs: per-row outer/inner x -> [t, outerF, innerF] (fh fractions,
// POSITIVE distances from the face centre; the consumer mirrors by side)
const traceEar = (m: typeof face): Array<[number, number, number]> => {
  const perRow: Array<{ y: number; lo: number; hi: number }> = [];
  for (let y = 0; y < m.h; y++) {
    let lo = -1, hi = -1;
    // LOCAL pixel test — dark() expects doc coords and would subtract the
    // transform twice here
    for (let x = 0; x < m.w; x++) if (m.data[(y * m.w + x) * 4 + 3] > 60) { if (lo < 0) lo = x; hi = x; }
    if (lo >= 0) perRow.push({ y: m.ty + y, lo: m.tx + lo, hi: m.tx + hi });
  }
  if (perRow.length < 10) return [];
  const midSide = (perRow[0].lo + perRow[0].hi) / 2 < cx ? -1 : 1;
  const out: Array<[number, number, number]> = [];
  for (const r of perRow) {
    const t = (r.y - yHairline) / fh;
    if (t < -0.1 || t > 1.2) continue;
    const outer = midSide < 0 ? r.lo : r.hi;
    const inner = midSide < 0 ? r.hi : r.lo;
    out.push([+t.toFixed(3), +((cx - outer) * midSide / fh).toFixed(4), +((cx - inner) * midSide / fh).toFixed(4)]);
  }
  // smooth the two fraction tracks
  const o = smooth(out.map((r) => r[1]), 2), i2 = smooth(out.map((r) => r[2]), 2);
  for (let i = 0; i < out.length; i++) { out[i][1] = +o[i].toFixed(4); out[i][2] = +i2[i].toFixed(4); }
  return out;
};
let earRowsL: Array<[number, number, number]> | undefined;
let earRowsR: Array<[number, number, number]> | undefined;
for (const m of earMasks) {
  const rowsE = traceEar(m);
  if (!rowsE.length) continue;
  const side = rowsE[0][1] !== rowsE[0][2] && m.tx + m.w / 2 < cx ? 'L' : 'R';
  const first = rowsE[0];
  const midX = (first[1] + first[2]) / 2;
  if (m.tx + m.w / 2 < cx) earRowsL = rowsE; else earRowsR = rowsE;
  console.log('ear', m.id, 'side', side, 'rows', rowsE.length, 't', rowsE[0][0], '..', rowsE[rowsE.length - 1][0]);
}

// the hairline apex: keep the previous measurement (the owner drew no
// hairline this round)
const apexY = fitData.ownerFace?.apexY ?? fitData.yHairline + 0.13 * fitData.faceHpx;
fitData.ownerFace = { apexY: +apexY.toFixed(2), rows, ...(earRowsL ? { earRowsL } : {}), ...(earRowsR ? { earRowsR } : {}) };
writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fitData, null, 1));
console.log('written to face-fit.json');

function dark(m: typeof face, x: number, y: number): boolean {
  const lx = x - m.tx, ly = y - m.ty;
  if (lx < 0 || ly < 0 || lx >= m.w || ly >= m.h) return false;
  return m.data[(ly * m.w + lx) * 4 + 3] > 60;
}
