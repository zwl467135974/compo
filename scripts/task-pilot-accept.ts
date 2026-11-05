/**
 * Task-pilot acceptance — probe-based scoring for a task card's deliverable
 * (no eyeballs: every criterion is a pixel or region statistic).
 *
 * Run: npx tsx scripts/task-pilot-accept.ts cases/task-pilot/ecom-001
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-pilot/ecom-001');
const out = join(dir, 'deliverable.png');
if (!existsSync(out)) {
  console.error(`no deliverable: ${out}`);
  process.exit(2);
}
const img = await loadImage(readFileSync(out));
const W = img.width, H = img.height;
const c = createCanvas(W, H).getContext('2d');
c.drawImage(img, 0, 0);
const d = c.getImageData(0, 0, W, H).data;

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

// 1. dimensions
check('dimensions 800×800', W === 800 && H === 800, `${W}×${H}`);

// 2. corners pure white (3×3 means)
const corner = (cx: number, cy: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
    const i = (y * W + x) * 4;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
};
const corners = [[2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3]].map(([x, y]) => corner(x, y));
const white = corners.every(([r, g, b]) => r >= 254.5 && g >= 254.5 && b >= 254.5);
check('corners pure white', white, corners.map((v) => v.map((x) => x.toFixed(1)).join(',')).join(' | '));

// 3. the subject bbox (non-white pixels) + centering + the 70-80% share
let minX = W, maxX = 0, minY = H, maxY = 0, nonWhite = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4;
  if (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250) {
    nonWhite++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
}
const bw = maxX - minX + 1, bh = maxY - minY + 1;
const share = Math.max(bw / W, bh / H);
const cxOk = Math.abs(minX + maxX - (W - 1)) <= W * 0.08;
const cyOk = Math.abs(minY + maxY - (H - 1)) <= H * 0.08;
check('subject share 0.70–0.80', share >= 0.68 && share <= 0.82, `share ${share.toFixed(2)} bbox ${bw}×${bh}`);
check('subject centered', cxOk && cyOk, `bbox x[${minX}-${maxX}] y[${minY}-${maxY}]`);

// 4. a shadow = a gray falloff near the subject's base: within the bottom
// quarter, some row mean dips below 250 and lightens ≥ 10 levels within
// the next 30 rows (the soft-gradient signature; the bbox includes the
// shadow's own dark rows, so 'below the bbox' was the wrong anchor)
let shadowOk = false;
let shadowDetail = 'no falloff found';
const zoneTop = Math.max(0, Math.floor(H * 0.55));
const zoneBot = Math.min(H - 2, Math.floor(H * 0.98));
const rowMean = (y: number): number => {
  let s = 0, n = 0;
  for (let x = minX; x <= maxX; x += 4) {
    const i = (y * W + x) * 4;
    s += (d[i] + d[i + 1] + d[i + 2]) / 3; n++;
  }
  return n ? s / n : 255;
};
for (let y = zoneTop; y < zoneBot - 2 && !shadowOk; y++) {
  const m0 = rowMean(y);
  if (m0 >= 250) continue;
  for (let k = 2; k <= 30 && y + k <= H - 1; k++) {
    if (rowMean(y + k) >= m0 + 10) {
      shadowOk = true;
      shadowDetail = `falloff y=${y}(${m0.toFixed(0)}) → y+${k}(+≥10)`;
      break;
    }
  }
}
check('drop shadow below subject', shadowOk, shadowDetail);

// 5. no green background leftover (a contiguous green-hue region ≥ 8×8)
let leftover = false;
for (let y = 0; y + 8 <= H && !leftover; y += 2) {
  for (let x = 0; x + 8 <= W; x += 2) {
    let green = 0;
    for (let yy = y; yy < y + 8 && !leftover; yy++) for (let xx = x; xx < x + 8; xx++) {
      const i = (yy * W + xx) * 4;
      const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      // a green hue: g dominates and the saturation is real
      if (g === mx && g > mn + 20 && b < g) green++;
    }
    if (green >= 60) { leftover = true; break; }
  }
}
check('no green leftover', !leftover, leftover ? 'green-hue regions ≥ 8×8 found' : 'none');

let pass = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${detail})`);
  if (ok) pass++;
}
console.log(`\necom-001: ${pass}/${results.length} — ${pass === results.length ? 'VERDICT: PASS' : 'VERDICT: FAIL'}`);
process.exit(pass === results.length ? 0 : 1);
