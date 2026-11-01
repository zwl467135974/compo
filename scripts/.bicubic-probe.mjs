// Recover the effective 16-tap weights at a failing output pixel by rendering
// unit-impulse images through the real canvas, then compare against the
// candidate weight formulas.
import { createCanvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
const f = Math.fround;

const P_TAB = readFileSync(new URL('../engine-rs/tables/skia-pdraw.bin', import.meta.url));
const P = (c, a) => P_TAB[(a << 8) | c];

const SW = 100, SH = 100, DW = 80, DH = 60;
const DX = 41, DY = 23; // an output pixel to probe

const B = f(1 / 3), C = f(1 / 3);
const rowsF = [
  [f(f(1 / 6) * B), f(f(-f(3 / 6) * B) - C), f(f(f(3 / 6) * B) + f(2 * C)), f(f(-f(1 / 6) * B) - C)],
  [f(1 - f(f(2 / 6) * B)), 0, f(f(-3 + f(f(12 / 6) * B)) + C), f(f(2 - f(f(9 / 6) * B)) - C)],
  [f(f(1 / 6) * B), f(f(f(3 / 6) * B) + C), f(f(3 - f(f(15 / 6) * B)) - f(2 * C)), f(f(-2 + f(f(9 / 6) * B)) + C)],
  [0, 0, f(-C), f(f(f(1 / 6) * B) + C)],
];
const wHorner = (t, r) => f(t * (f(t * (f(t * r[3] + r[2])) + r[1])) + r[0]);
function mitchell(x) {
  x = Math.abs(x);
  if (x < 1) return f(((12 - 9 * B - 6 * C) * x * x * x + (-18 + 12 * B + 6 * C) * x * x + (6 - 2 * B)) / 6);
  if (x < 2) return f(((-B - 6 * C) * x * x * x + (6 * B + 30 * C) * x * x + (-12 * B - 48 * C) * x + (8 * B + 24 * C)) / 6);
  return 0;
}

const inv_x = f(1 / f(DW / SW)), inv_y = f(1 / f(DH / SH));
const g = f(f(DY + 0.5) * inv_y);
const r = f(f(DX + 0.5) * inv_x);
const fy = f(g + 0.5 - Math.floor(g + 0.5));
const fx = f(r + 0.5 - Math.floor(r + 0.5));
const ys = [-3, -1, 1, 3].map((k) => Math.min(SH - 1, Math.max(0, Math.floor(f(g + k * 0.5)))));
const xs = [-3, -1, 1, 3].map((k) => Math.min(SW - 1, Math.max(0, Math.floor(f(r + k * 0.5)))));
console.log('sample r,g =', r, g, ' fx,fy =', fx, fy);
console.log('taps xs', xs, 'ys', ys);

const wyCand = rowsF.map((row) => wHorner(fy, row));
const wxCand = rowsF.map((row) => wHorner(fx, row));
const wyLeg = [mitchell(f(fy + 1)), mitchell(fy), mitchell(f(fy - 1)), mitchell(f(fy - 2))];
const wxLeg = [mitchell(f(fx + 1)), mitchell(fx), mitchell(f(fx - 1)), mitchell(f(fx - 2))];

// impulse probes: 16 renders, one hot texel each (alpha 255, value 255 → texel 1.0)
const measured = [];
for (const [j, ty] of ys.entries()) {
  for (const [i, tx] of xs.entries()) {
    const cv = createCanvas(SW, SH);
    const x = cv.getContext('2d');
    const id = x.createImageData(SW, SH);
    id.data[(ty * SW + tx) * 4] = 255; id.data[(ty * SW + tx) * 4 + 1] = 255;
    id.data[(ty * SW + tx) * 4 + 2] = 255; id.data[(ty * SW + tx) * 4 + 3] = 255;
    x.putImageData(id, 0, 0);
    const dst = createCanvas(DW, DH);
    const dctx = dst.getContext('2d');
    dctx.imageSmoothingEnabled = true;
    dctx.imageSmoothingQuality = 'high';
    dctx.drawImage(cv, 0, 0, DW, DH);
    measured.push(dst.data()[(DY * DW + DX) * 4] / 255);
  }
}
console.log('measured effective weights (y-outer, x-inner):');
for (let j = 0; j < 4; j++) {
  const row = measured.slice(j * 4, j * 4 + 4);
  console.log('  y', j, row.map((v) => v.toFixed(5)).join('  '));
  console.log('    horner', [0, 1, 2, 3].map((i) => (wxCand[i] * wyCand[j]).toFixed(5)).join('  '));
  console.log('    legacy', [0, 1, 2, 3].map((i) => (wxLeg[i] * wyLeg[j]).toFixed(5)).join('  '));
}
console.log('cand sums: horner', wyCand.reduce((a, b) => a + b, 0) * wxCand.reduce((a, b) => a + b, 0),
  'legacy', wyLeg.reduce((a, b) => a + b, 0) * wxLeg.reduce((a, b) => a + b, 0),
  'measured', measured.reduce((a, b) => a + b, 0));
