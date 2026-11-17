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

// the numbers come from the SHARED kernel (src/paint/grid-compare.ts) —
// the same cells the agent's compo_face_grid answers with, so the script's
// gate and the agent's numbers cannot drift
const { gridCompare } = await import('../src/paint/grid-compare.js');
const result = gridCompare(P3, R3, W3, H3, COLS, ROWS);
const cells = result.cells;
const sorted = [...cells].sort((a, b) => b.dE - a.dE);
const meanDE = result.meanDE;
console.log(`cells=${cells.length}  meanΔE=${result.meanDE.toFixed(1)}  p90ΔE=${result.p90DE.toFixed(1)}  maxΔE=${result.maxDE.toFixed(1)}`);
const mean = (f: (k: typeof cells[number]) => number) => cells.reduce((s, k) => s + f(k), 0) / cells.length;
console.log(`edge  mean photo=${mean(k => k.ep).toFixed(1)} render=${mean(k => k.er).toFixed(1)}`);
console.log('\nASCII ΔE heat (row-major, one char per cell, 0-9):');
for (const line of result.heat) console.log(`  ${line}`);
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
