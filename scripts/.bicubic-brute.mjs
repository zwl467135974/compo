// Brute-force the bicubic weight/accumulation variants against a real
// canvas draw of the banded pattern (256→128 at (200,200)).
import { createCanvas, loadImage } from '@napi-rs/canvas';

const f = Math.fround;
const F32 = new Float32Array(1), U32 = new Uint32Array(F32.buffer);
const nu = (v) => { F32[0] = v; U32[0] += (v >= 0 ? 1 : -1); return F32[0]; };
const nd = (v) => { F32[0] = v; U32[0] -= (v > 0 ? 1 : -1); return F32[0]; };
function fma32(a, b, c) {
  const p = a * b; const s = p + c; const bb = s - p;
  const err = (p - (s - bb)) + (c - bb);
  const r = f(s);
  if (r === s || err === 0) return r;
  const n = s > r ? nu(r) : nd(r);
  const m = (r + n) / 2;
  if (s !== m) return r;
  return err > 0 ? Math.max(r, n) : Math.min(r, n);
}
const mul = (a, b) => f(a * b), add = (a, b) => f(a + b);
const B = f(1 / 3), C = f(1 / 3);
const rows = [
  [f(f(1 / 6) * B), f(f(-f(3 / 6) * B) - C), f(f(f(3 / 6) * B) + f(2 * C)), f(f(-f(1 / 6) * B) - C)],
  [f(1 - f(f(2 / 6) * B)), 0, f(f(-3 + f(f(12 / 6) * B)) + C), f(f(2 - f(f(9 / 6) * B)) - C)],
  [f(f(1 / 6) * B), f(f(f(3 / 6) * B) + C), f(f(3 - f(f(15 / 6) * B)) - f(2 * C)), f(f(-2 + f(f(9 / 6) * B)) + C)],
  [0, 0, f(-C), f(f(f(1 / 6) * B) + C)],
];
function mitch(xx) {
  xx = Math.abs(xx);
  if (xx < 1) return f(((12 - 9 * B - 6 * C) * xx * xx * xx + (-18 + 12 * B + 6 * C) * xx * xx + (6 - 2 * B)) / 6);
  if (xx < 2) return f(((-B - 6 * C) * xx * xx * xx + (6 * B + 30 * C) * xx * xx + (-12 * B - 48 * C) * xx + (8 * B + 24 * C)) / 6);
  return 0;
}
function mitchNest(xx) {
  xx = Math.abs(xx);
  const a1 = f((12 - 9 * B - 6 * C) / 6), b1 = f((-18 + 12 * B + 6 * C) / 6), c1 = f((6 - 2 * B) / 6);
  const a2 = f((-B - 6 * C) / 6), b2 = f((6 * B + 30 * C) / 6), c2 = f((-12 * B - 48 * C) / 6), d2 = f((8 * B + 24 * C) / 6);
  if (xx < 1) return f(f(f(mul(xx, a1) + b1) * xx) + c1);
  if (xx < 2) return f(f(f(f(mul(xx, a2) + b2) * xx) + c2) * xx) + d2;
  return 0;
}
const WS = {
  mFma: (t) => rows.map((r) => fma32(t, fma32(t, fma32(t, r[3], r[2]), r[1]), r[0])),
  mPlain: (t) => rows.map((r) => add(mul(t, add(mul(t, add(mul(t, r[3]), r[2])), r[1])), r[0])),
  piece: (t) => [mitch(f(t + 1)), mitch(t), mitch(f(1 - t)), mitch(f(2 - t))],
  pieceNest: (t) => [mitchNest(f(t + 1)), mitchNest(t), mitchNest(f(1 - t)), mitchNest(f(2 - t))],
};

function makeBands(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y++) for (let gx = 0; gx < 4; gx++) {
    x.fillStyle = `rgb(${(y * 7 + gx * 61) % 256},${(y * 3 + gx * 127) % 256},${(y * 11 + gx * 29) % 256})`;
    x.fillRect(gx * 64, y, 64, 1);
  }
  return cv.toBuffer('image/png');
}
const fract = (v) => f(v - Math.floor(v));

const src0 = createCanvas(256, 256);
src0.getContext('2d').drawImage(await loadImage(makeBands(256, 256)), 0, 0);
const sid = src0.getContext('2d').getImageData(0, 0, 256, 256).data;
const dst = createCanvas(512, 512);
const dx = dst.getContext('2d');
dx.imageSmoothingEnabled = true;
dx.imageSmoothingQuality = 'high';
dx.drawImage(src0, 200, 200, 128, 128);
const ref = dst.data();

function run(wf, accMode, prodMode) {
  let bad = 0, worst = 0, first = '';
  for (let dy = 0; dy < 128; dy++) {
    const g = fma32(f(dy + 0.5), 2, 0);
    const fy = fract(f(g + 0.5));
    const wy = wf(fy);
    const ys = [-3, -1, 1, 3].map((k) => Math.max(0, Math.min(255, Math.floor(f(g + k * 0.5)))));
    for (let dxi = 0; dxi < 128; dxi++) {
      const r = fma32(f(dxi + 0.5), 2, 0);
      const fx = fract(f(r + 0.5));
      const wx = wf(fx);
      const xs = [-3, -1, 1, 3].map((k) => Math.max(0, Math.min(255, Math.floor(f(r + k * 0.5)))));
      const A = [0, 0, 0, 0];
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        const ti = (ys[j] * 256 + xs[i]) * 4;
        for (let ch = 0; ch < 4; ch++) {
          const tv = mul(sid[ti + ch], f(1 / 255));
          A[ch] = prodMode === 'pre'
            ? (accMode === 'fma' ? fma32(mul(wx[i], wy[j]), tv, A[ch]) : add(A[ch], mul(mul(wx[i], wy[j]), tv)))
            : (accMode === 'fma' ? fma32(wy[j], mul(tv, wx[i]), A[ch]) : add(A[ch], mul(wy[j], mul(tv, wx[i]))));
        }
      }
      const oi = ((200 + dy) * 512 + 200 + dxi) * 4;
      const aC = Math.min(1, Math.max(0, A[3]));
      for (let ch = 0; ch < 4; ch++) {
        const v = ch < 3 ? Math.min(aC, Math.max(0, A[ch])) : aC;
        const got = Math.floor(fma32(v, 255, 0.5));
        const d = Math.abs(ref[oi + ch] - got);
        if (d) { bad++; worst = Math.max(worst, d); if (!first) first = `(${200 + dxi},${200 + dy})ch${ch} got ${got} ref ${ref[oi + ch]}`; }
      }
    }
  }
  return { bad, worst, first };
}

for (const [wname, wf] of Object.entries(WS)) for (const accMode of ['plain', 'fma']) for (const prodMode of ['pre', 'left']) {
  const { bad, worst, first } = run(wf, accMode, prodMode);
  console.log(wname.padEnd(10), accMode.padEnd(6), prodMode.padEnd(5), 'bad', String(bad).padStart(5), 'worst', String(worst).padStart(3), bad === 0 ? '  <== EXACT' : first);
}
