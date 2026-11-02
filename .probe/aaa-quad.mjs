/**
 * aaa-quad — brute-forces the Rust AAA polygon port against canvas fills of
 * rotated rects (white on transparent → alpha = coverage). Isolates the
 * walker + alpha formulas from the quad-edge snapping.
 *
 * Run: node .probe/aaa-quad.mjs [count]
 */
import { createCanvas } from '@napi-rs/canvas';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const RUST = 'engine-rs/target/release/compo-rs.exe';
const N = Number(process.argv[2] ?? 40);
let exact = 0, total = 0;
const first = [];
for (let i = 0; i < N; i++) {
  const r = (k) => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
  const W = 200, H = 150;
  const cx = 60 + r(1) * 80, cy = 40 + r(2) * 70;
  const rw = 20 + r(3) * 90, rh = 15 + r(4) * 60;
  const ang = r(5) * 180;
  // quad corners in canvas coords (f64 → f32 where the engine sees them)
  const corners = [];
  for (let k = 0; k < 4; k++) {
    const a = ang * Math.PI / 180 + k * Math.PI / 2;
    const sx = (k < 2 ? 1 : -1) * (k === 0 || k === 3 ? 1 : 1); // explicit below
  }
  // rect centered at (cx, cy), rotated by ang: corners at ±(rw/2, rh/2)
  const pts = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([sx, sy]) => {
    const lx = sx * rw / 2, ly = sy * rh / 2;
    const ca = Math.cos(ang * Math.PI / 180), sa = Math.sin(ang * Math.PI / 180);
    return [cx + lx * ca - ly * sa, cy + lx * sa + ly * ca];
  });

  const c = createCanvas(W, H);
  const x = c.getContext('2d');
  x.fillStyle = '#fff';
  x.beginPath();
  x.moveTo(pts[0][0], pts[0][1]);
  for (let k = 1; k < 4; k++) x.lineTo(pts[k][0], pts[k][1]);
  x.closePath();
  x.fill();
  const d = x.getImageData(0, 0, W, H).data;

  const args = ['__aaa', 'quad', String(W), String(H)];
  for (const p of pts) args.push(p[0].toFixed(6), p[1].toFixed(6));
  args.push('.probe/quad.cov');
  const p2 = spawnSync(RUST, args, { encoding: 'utf8' });
  if (p2.status !== 0) { console.log('rust fail', p2.stderr.slice(0, 200)); process.exit(1); }
  const raw = readFileSync('.probe/quad.cov');
  const nl = raw.indexOf(10);
  const [l, t, bw] = raw.subarray(0, nl).toString().split(' ').map(Number);
  const cov = raw.subarray(nl + 1);

  let bad = 0, maxd = 0;
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const alpha = d[(py * W + px) * 4 + 3];
      const gx = px - l, gy = py - t;
      const h = cov.length / Math.max(bw, 1);
      const mine = gx >= 0 && gy >= 0 && gx < bw && gy < h ? cov[gy * bw + gx] : 0;
      if (alpha !== mine) {
        bad++;
        maxd = Math.max(maxd, Math.abs(alpha - mine));
        if (first.length < 8) first.push(`case ${i} ang=${ang.toFixed(1)}: (${px},${py}) skia=${alpha} rust=${mine}`);
      }
    }
  }
  total++;
  if (bad === 0) exact++;
}
console.log(`${exact}/${total} exact`);
console.log(first.join('\n'));
