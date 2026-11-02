/**
 * aaa-oval — brute-forces the Rust AAA oval port against real canvas
 * ellipse fills (white on transparent → alpha = coverage) across sizes and
 * subpixel positions. Reports exact-match count and first divergences.
 *
 * Run: node .probe/aaa-oval.mjs [count]
 */
import { createCanvas } from '@napi-rs/canvas';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const RUST = 'engine-rs/target/release/compo-rs.exe';
const N = Number(process.argv[2] ?? 40);
let exact = 0, total = 0, worst = null;
const first = [];
for (let i = 0; i < N; i++) {
  // deterministic pseudo-random sweep: sizes 3..160, subpixel centers
  const r = (k) => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
  const W = 200, H = 120;
  const rx = 3 + r(1) * 60;
  const ry = 3 + r(2) * 45;
  const cx = rx + 2 + r(3) * (W - 2 * rx - 4);
  const cy = ry + 2 + r(4) * (H - 2 * ry - 4);
  const c = createCanvas(W, H);
  const x = c.getContext('2d');
  x.fillStyle = '#fff';
  x.beginPath();
  x.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  x.fill();
  const d = x.getImageData(0, 0, W, H).data;

  const p = spawnSync(RUST, ['__aaa', 'oval', String(W), String(H),
    cx.toFixed(6), cy.toFixed(6), rx.toFixed(6), ry.toFixed(6), '.probe/oval.cov'], { encoding: 'utf8' });
  if (p.status !== 0) { console.log('rust fail', p.stderr); process.exit(1); }
  const raw = readFileSync('.probe/oval.cov');
  const nl = raw.indexOf(10);
  const [l, t, bw] = raw.subarray(0, nl).toString().split(' ').map(Number);
  const cov = raw.subarray(nl + 1);

  let bad = 0, maxd = 0;
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const alpha = d[(py * W + px) * 4 + 3];
      const gx = px - l, gy = py - t;
      const mine = gx >= 0 && gy >= 0 && gx < bw ? cov[gy * bw + gx] : 0;
      const dd = Math.abs(alpha - mine);
      if (dd > 0) {
        bad++;
        maxd = Math.max(maxd, dd);
        if (first.length < 10) first.push(`case ${i} (${cx.toFixed(2)},${cy.toFixed(2)},${rx.toFixed(2)},${ry.toFixed(2)}): (${px},${py}) skia=${alpha} rust=${mine}`);
      }
    }
  }
  total++;
  if (bad === 0) exact++;
  else if (!worst || bad > worst.bad) worst = { i, bad, maxd, cx, cy, rx, ry };
}
console.log(`${exact}/${total} exact`);
if (worst) console.log(`worst: case ${worst.i} (${worst.cx.toFixed(2)},${worst.cy.toFixed(2)},r ${worst.rx.toFixed(2)}x${worst.ry.toFixed(2)}) — ${worst.bad} px off, max Δ${worst.maxd}`);
console.log(first.join('\n'));
