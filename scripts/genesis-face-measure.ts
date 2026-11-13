/**
 * Measure the REAL ID photo's facial proportions — the ground truth for
 * rebuilding the faceTemplate construction. The atelier starts from the
 * model, not from the schematic: this script extracts the skin-span width
 * profile per row plus the feature anchors (hairline / brow / eye / nose /
 * mouth / chin) so the construction constants come from the model.
 * Run: npx tsx scripts/genesis-face-measure.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const src = resolve('demo', 'genesis-face', 'compare', 'images', 'real-id.png');
const buf = readFileSync(src);
// decode via loadImage; take the dimensions from the PNG IHDR (bytes 16..24)
// because Image.width is unreliable on this build
const W = buf.readUInt32BE(16);
const H = buf.readUInt32BE(20);
const img = await loadImage(buf);
const cv = createCanvas(W, H);
const ctx = cv.getContext('2d');
ctx.drawImage(img, 0, 0, W, H);
const d = ctx.getImageData(0, 0, W, H).data;

const isSkin = (p: number): boolean => {
  const r = d[p], g = d[p + 1], b = d[p + 2];
  return r > g && g > b && r - b >= 18 && r >= 90 && g >= 60;
};
const isDark = (p: number): boolean => {
  const r = d[p], g = d[p + 1], b = d[p + 2];
  return 0.3 * r + 0.59 * g + 0.11 * b < 105;
};

// per-row skin: the LONGEST contiguous skin run (gaps ≤ 2px) — the raw
// min..max span included the ears (they're skin too) and inflated the
// cheekbone rows; the contiguous run is the visible face front
const span: { x0: number; x1: number; n: number }[] = [];
for (let y = 0; y < H; y++) {
  let best0 = -1, best1 = -1, bestN = 0;
  let run0 = -1, run1 = -1;
  for (let x = 0; x <= W; x++) {
    const skin = x < W && isSkin((y * W + x) * 4);
    if (skin) {
      if (run0 < 0) { run0 = x; }
      run1 = x;
    } else if (run0 >= 0 && (x - run1 > 2 || x === W)) {
      const n = run1 - run0 + 1;
      if (n > bestN) { bestN = n; best0 = run0; best1 = run1; }
      run0 = -1;
    }
  }
  span.push({ x0: best0, x1: best1, n: bestN });
}
// chin = last row with a meaningful skin run
let chinY = 0;
for (let y = 0; y < H; y++) if (span[y].n > 6) chinY = y;
// hairline = first row from the top where the skin run is wide and sustained
const maxW = Math.max(...span.map(s => s.n));
let hairY = 0;
for (let y = 0; y < H; y++) {
  if (span[y].n > 0.55 * maxW && span[y + 4]?.n > 0.55 * maxW && span[y + 8]?.n > 0.55 * maxW) { hairY = y; break; }
}
const faceH = chinY - hairY;
const maxRow = span.findIndex(s => s.n === maxW);

// dark-anchor rows: brow strokes and eyes are the dark pixel clusters
// inside the face span; nostrils the dark dots near the nose base
const darkCount = (y: number): number => {
  let n = 0;
  const s = span[y];
  if (s.x0 < 0) return 0;
  // count dark pixels only in the INNER 60% of the skin span — the raw
  // span borders touch the hair curtains, and their dark tips masqueraded
  // as a "brow" cluster at 26% of faceH
  const lo = Math.round(s.x0 + (s.x1 - s.x0) * 0.2);
  const hi = Math.round(s.x1 - (s.x1 - s.x0) * 0.2);
  for (let x = lo; x <= hi; x++) if (isDark((y * W + x) * 4)) n++;
  return n;
};
const clusterRow = (t0: number, t1: number): number => {
  let best = 0, bestY = hairY + t0 * faceH;
  for (let t = t0; t <= t1; t += 0.005) {
    const y = Math.round(hairY + t * faceH);
    const c = darkCount(y);
    if (c > best) { best = c; bestY = y; }
  }
  return bestY;
};
const browY = clusterRow(0.16, 0.33);
const eyeY = clusterRow(0.33, 0.50);
// dark runs at a row — for eye/pupil anchors
const darkRuns = (y: number): { x0: number; x1: number }[] => {
  const runs: { x0: number; x1: number }[] = [];
  const s = span[y];
  if (s.x0 < 0) return runs;
  let r0 = -1, r1 = -1;
  for (let x = s.x0; x <= s.x1 + 1; x++) {
    const dk = x <= s.x1 && isDark((y * W + x) * 4);
    if (dk) { if (r0 < 0) r0 = x; r1 = x; }
    else if (r0 >= 0) { if (r1 - r0 >= 1) runs.push({ x0: r0, x1: r1 }); r0 = -1; }
  }
  return runs;
};
const eyeRuns = darkRuns(Math.round(eyeY));
// nostrils: dark dots in the band just above the expected nose base
const nostrilRuns70 = darkRuns(Math.round(hairY + 0.66 * faceH));
// mouth: soft coral region in the lower face (the lips are muted coral on
// this model — a loose threshold centered on the face axis)
const redRows: { y: number; n: number; x0: number; x1: number }[] = [];
for (let y = hairY + Math.round(0.68 * faceH); y < chinY; y++) {
  let n = 0, x0 = -1, x1 = -1;
  for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    const r = d[p], g = d[p + 1], b = d[p + 2];
    if (r - g >= 16 && r - b >= 14 && r >= 115 && Math.abs(x - 118) < 42) { if (x0 < 0) x0 = x; x1 = x; n++; }
  }
  redRows.push({ y, n, x0, x1 });
}
const redMax = Math.max(...redRows.map(r => r.n));
const mouthRow = redRows.find(r => r.n === redMax)!;
const mouthY = mouthRow.y;
// nose base from the nostril shadows: darkest dark-cluster row in 58..72%
const nostrilY = (() => {
  let best = 0, bestY = hairY + 0.64 * faceH;
  for (let t = 0.58; t <= 0.72; t += 0.004) {
    const y = Math.round(hairY + t * faceH);
    const c = darkCount(y);
    if (c > best) { best = c; bestY = y; }
  }
  return bestY;
})();

const w = (y: number): number => span[Math.max(0, Math.min(H - 1, Math.round(y)))]?.n ?? 0;

console.log(`photo ${W}x${H}   faceH(hairline→chin) = ${faceH}px   maxW = ${maxW}px at ${(100 * (maxRow - hairY) / faceH).toFixed(0)}% of faceH`);
console.log('');
const row = (name: string, y: number) => {
  const ww = w(y);
  console.log(
    `${name.padEnd(10)} y=${String(Math.round(y)).padStart(4)}  ${(100 * (y - hairY) / faceH).toFixed(1).padStart(5)}% of faceH   width=${String(ww).padStart(3)}px = ${(ww / maxW).toFixed(2)} max`
  );
};
row('hairline', hairY);
row('brow', browY);
row('eye', eyeY);
row('nose base', nostrilY);
row('mouth', mouthY);
row('chin', chinY);
console.log('');
console.log('width profile every 5% of faceH (contiguous skin run):');
for (let t = 0; t <= 1.0; t += 0.05) {
  const y = hairY + t * faceH;
  const s = span[Math.round(y)];
  console.log(
    `  ${(100 * t).toFixed(0).padStart(3)}%  width=${String(s.n).padStart(3)}  ${(s.n / maxW).toFixed(2).padStart(4)}max  center=${s.x0 >= 0 ? Math.round((s.x0 + s.x1) / 2) : '-'}`
  );
}
console.log('');
console.log(`face aspect: maxW/faceH = ${(maxW / faceH).toFixed(3)}   (our template box: 0.742)`);
console.log(`brow ${(100 * (browY - hairY) / faceH).toFixed(1)}%, eye ${(100 * (eyeY - hairY) / faceH).toFixed(1)}%, mouth ${(100 * (mouthY - hairY) / faceH).toFixed(1)}% down the face`);
console.log(`eye dark runs at eye row:`, JSON.stringify(eyeRuns));
console.log(`nostril dark runs at 66% row:`, JSON.stringify(nostrilRuns70));
console.log(`mouth red run: x ${mouthRow.x0}..${mouthRow.x1} width=${mouthRow.x1 - mouthRow.x0 + 1}px at ${(100 * (mouthY - hairY) / faceH).toFixed(1)}%`);
console.log(`canon thirds: brow 33% / nose 67% / mouth ~80% — measured: brow ${(100 * (browY - hairY) / faceH).toFixed(0)}% nose ${(100 * (nostrilY - hairY) / faceH).toFixed(0)}% mouth ${(100 * (mouthY - hairY) / faceH).toFixed(0)}%`);
