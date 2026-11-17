/**
 * genesis-face-grid-compare — the SEE capability of the face-paint loop:
 * split the head box into a 10×12 grid, compare per-cell mean colour and
 * edge energy between the reference photo and the painted render, rank the
 * worst cells, and write a three-panel visual (photo | render | ΔE heat).
 *
 * The owner's method (2026-11-17): per-cell numbers FIRST, then the whole
 * image read — point fixes from eyeballing alone kept mis-locating the
 * defects (the ear geometry took two owner corrections to land).
 *
 * Run: npx tsx scripts/genesis-face-grid-compare.ts
 * Gate: mean ΔE ≤ 15 (the soft-focus boundary cells keep a residual the
 * crisp paint edge cannot close — see the face-paint manual's walls)
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';

const photoPath = 'demo/genesis-face/compare/images/real-id.png';
const renderPath = process.argv[2] ?? 'demo/genesis-face/painted-strokes.png';
const Y0 = 20; // the head box: photo rows 20..183
const W = 236, H = 163;
const S = 3;
const W3 = W * S, H3 = H * S;
const COLS = 10, ROWS = 12;
const CW = W / COLS, CH = H / ROWS;

const photoImg = await loadImage(photoPath);
const renderImg = await loadImage(renderPath);
const rc3 = createCanvas(W3, H3);
rc3.getContext('2d').drawImage(renderImg, 0, 0);

// photo head box at native 3x
const pc3 = createCanvas(W3, H3);
pc3.getContext('2d').drawImage(photoImg, 0, Y0, W, H, 0, 0, W3, H3);

const P3 = pc3.getContext('2d').getImageData(0, 0, W3, H3).data;
const R3 = rc3.getContext('2d').getImageData(0, 0, W3, H3).data;

const lum = (d: Uint8ClampedArray, i: number) =>
  0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

// edge energy at native 3x: mean |∇L| per cell
const edgeAt = (d: Uint8ClampedArray, cx0: number, cy0: number, cx1: number, cy1: number) => {
  let s = 0, n = 0;
  for (let y = cy0 + 3; y < cy1 - 3; y += 3) for (let x = cx0 + 3; x < cx1 - 3; x += 3) {
    const i = (y * W3 + x) * 4;
    const gx = lum(d, i + 12) - lum(d, i - 12);
    const gy = lum(d, i + W3 * 12) - lum(d, i - W3 * 12);
    s += Math.hypot(gx, gy); n++;
  }
  return n ? s / n : 0;
};

type Cell = { c: number; r: number; pr: number; pg: number; pb: number; rr: number; rg: number; rb: number; dE: number; ep: number; er: number };
const cells: Cell[] = [];
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
  const x0 = Math.round(c * CW) * S, x1 = Math.round((c + 1) * CW) * S;
  const y0 = Math.round(r * CH) * S, y1 = Math.round((r + 1) * CH) * S;
  let pr = 0, pg = 0, pb = 0, rr = 0, rg = 0, rb = 0, n = 0;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
    const i = (y * W3 + x) * 4;
    pr += P3[i]; pg += P3[i + 1]; pb += P3[i + 2];
    rr += R3[i]; rg += R3[i + 1]; rb += R3[i + 2]; n++;
  }
  pr /= n; pg /= n; pb /= n; rr /= n; rg /= n; rb /= n;
  const dE = Math.hypot(pr - rr, pg - rg, pb - rb);
  cells.push({ c, r, pr, pg, pb, rr, rg, rb, dE, ep: edgeAt(P3, x0, y0, x1, y1), er: edgeAt(R3, x0, y0, x1, y1) });
}

const mean = (f: (k: Cell) => number) => cells.reduce((s, k) => s + f(k), 0) / cells.length;
const sorted = [...cells].sort((a, b) => b.dE - a.dE);
const meanDE = mean(k => k.dE);
console.log(`cells=${cells.length}  meanΔE=${meanDE.toFixed(1)}  p90ΔE=${sorted[Math.floor(cells.length * 0.1)].dE.toFixed(1)}  maxΔE=${sorted[0].dE.toFixed(1)}`);
console.log(`edge  mean photo=${mean(k => k.ep).toFixed(1)} render=${mean(k => k.er).toFixed(1)}`);
console.log('\nASCII ΔE heat (row-major, one char per cell, 0-9):');
for (let r = 0; r < ROWS; r++) {
  let line = '';
  for (let c = 0; c < COLS; c++) line += Math.min(9, Math.round(cells[r * COLS + c].dE / 12)).toString();
  console.log(`  r${String(r).padStart(2)} ${line}`);
}
console.log('\nworst 18 cells (col,row | photo RGB | render RGB | ΔE | edgeP/edgeR):');
for (const k of sorted.slice(0, 18)) {
  const at = (v: number) => Math.round(v).toString().padStart(3);
  console.log(`  c${k.c} r${String(k.r).padStart(2)} | ${at(k.pr)},${at(k.pg)},${at(k.pb)} | ${at(k.rr)},${at(k.rg)},${at(k.rb)} | ${k.dE.toFixed(0).padStart(3)} | ${k.ep.toFixed(0)}/${k.er.toFixed(0)}`);
}

// the visual: photo | render | ΔE heat, all gridded, at 3x
const PANEL = 40, GAP = 12;
const out = createCanvas(W3 * 3 + GAP * 2, H3 + PANEL * 2);
const o = out.getContext('2d');
o.fillStyle = '#111'; o.fillRect(0, 0, out.width, out.height);
o.fillStyle = '#eee'; o.font = `${PANEL - 8}px sans-serif`;
o.fillText('PHOTO', 8, PANEL - 10);
o.fillText('RENDER', W3 + GAP + 8, PANEL - 10);
o.fillText('dE HEAT', (W3 + GAP) * 2 + 8, PANEL - 10);
const heat = createCanvas(W3, H3);
const hd = heat.getContext('2d').createImageData(W3, H3);
for (const k of cells) {
  const t = Math.min(1, k.dE / 60);
  // green (small) -> yellow -> red (large)
  const R = Math.round(255 * Math.min(1, t * 2)), G = Math.round(255 * Math.min(1, 2 - t * 2)), B = 40;
  for (let y = Math.round(k.r * CH) * S; y < Math.round((k.r + 1) * CH) * S; y++)
    for (let x = Math.round(k.c * CW) * S; x < Math.round((k.c + 1) * CW) * S; x++) {
      const i = (y * W3 + x) * 4;
      hd.data[i] = R; hd.data[i + 1] = G; hd.data[i + 2] = B; hd.data[i + 3] = 255;
    }
}
heat.getContext('2d').putImageData(hd, 0, 0);
const grid = (x0: number) => {
  o.strokeStyle = 'rgba(0,255,255,0.55)'; o.lineWidth = 1;
  for (let c = 1; c < COLS; c++) { o.beginPath(); o.moveTo(x0 + Math.round(c * CW) * S + 0.5, 0); o.lineTo(x0 + Math.round(c * CW) * S + 0.5, H3); o.stroke(); }
  for (let r = 1; r < ROWS; r++) { o.beginPath(); o.moveTo(x0, Math.round(r * CH) * S + 0.5); o.lineTo(x0 + W3, Math.round(r * CH) * S + 0.5); o.stroke(); }
};
o.drawImage(pc3, 0, PANEL); grid(0);
o.drawImage(rc3, W3 + GAP, PANEL); grid(W3 + GAP);
o.drawImage(heat, (W3 + GAP) * 2, PANEL); grid((W3 + GAP) * 2);
// annotate the worst cells on the heat panel
o.font = '22px monospace'; o.fillStyle = '#fff'; o.strokeStyle = '#000';
for (const k of sorted.slice(0, 18)) {
  const x = (W3 + GAP) * 2 + Math.round(k.c * CW) * S + 4, y = PANEL + Math.round((k.r + 0.8) * CH) * S;
  const t = Math.round(k.dE).toString();
  o.strokeText(t, x, y); o.fillText(t, x, y);
}
writeFileSync('demo/genesis-face/grid-compare.png', out.toBuffer('image/png'));
console.log('\nwrote demo/genesis-face/grid-compare.png');
console.log(meanDE <= 15 ? 'GRID-COMPARE GATE GREEN (mean ΔE ≤ 15)' : 'GRID-COMPARE GATE FAIL');
if (meanDE > 15) process.exit(1);
