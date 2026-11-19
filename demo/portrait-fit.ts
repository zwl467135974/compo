// fit the OWNER's hand-drawn face geometry from the owner-fixes layer:
// clean-row ellipse fit + dome apex + ear extents -> face-fit.json ownerFace
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync, readFileSync } from 'node:fs';

const img = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const c = createCanvas(img.width, img.height);
const ctx = c.getContext('2d');
ctx.drawImage(img, 0, 0);
const d = ctx.getImageData(0, 0, img.width, img.height).data;
const dark = (x: number, y: number): boolean => d[(y * img.width + x) * 4 + 3] > 60;
const runsAt = (y: number): Array<[number, number]> => {
  const runs: Array<[number, number]> = [];
  let s = -1;
  for (let x = 0; x < img.width; x++) {
    if (dark(x, y) && s < 0) s = x;
    else if (!dark(x, y) && s >= 0) { runs.push([s, x - 1]); s = -1; }
  }
  if (s >= 0) runs.push([s, img.width - 1]);
  return runs;
};
const cxGuess = 354;
const mid = (r: [number, number]) => (r[0] + r[1]) / 2;

// CLEAN oval rows: exactly curtain+oval on each side (ear rows have 3+)
const pts: Array<[number, number]> = [];
for (let y = 110; y <= 475; y += 2) {
  const L = runsAt(y).filter((r) => mid(r) < cxGuess);
  const R = runsAt(y).filter((r) => mid(r) > cxGuess);
  if (L.length !== 2 || R.length !== 2) continue;
  const [curtL, ovalL] = L;
  const [ovalR, curtR] = R;
  if (mid(curtL) > 165 || mid(ovalL) < 175 || mid(ovalL) > 330) continue;
  if (mid(curtR) < 545 || mid(ovalR) > 535 || mid(ovalR) < 380) continue;
  pts.push([mid(ovalL), y, mid(ovalR)]);
}
console.log('clean oval rows:', pts.length);

// the ellipse says a is CONSTANT: fit (cy,b) by minimizing the variance
// of the per-row implied a (the old symmetric-residual metric was blind
// to b — it slid the boundary and sheared the ellipse tall)
let best: any = null;
for (let cy = 250; cy <= 330; cy += 1) {
  for (let b = 150; b <= 230; b += 1) {
    const as: number[] = [];
    for (const [xl, y, xr] of pts) {
      const dy = (y - cy) / b;
      if (Math.abs(dy) >= 0.92) continue;
      const s = Math.sqrt(1 - dy * dy);
      as.push((xr - xl) / 2 / s);
    }
    if (as.length < 50) continue;
    const m = as.reduce((p, q) => p + q, 0) / as.length;
    const err = as.reduce((p, q) => p + (q - m) * (q - m), 0) / as.length;
    if (!best || err < best.e) best = { cy, b, e: err, m, cnt: as.length };
  }
}
const a = best.m;

// the dome apex: the first WIDE run crossing the centre band (the part
// line stays ~12px; the flattened dome stroke goes 30+)
let apexY = -1;
for (let y = 20; y < 220; y++) {
  const hit = runsAt(y).find((r) => r[0] < cxGuess + 20 && r[1] > cxGuess - 20 && r[1] - r[0] >= 30);
  if (hit) { apexY = y; break; }
}

// ears: dark runs just OUTSIDE the oval edge (not the far curtain)
let earLtop = 1e9, earLbot = -1, earRtop = 1e9, earRbot = -1, pokeL = 0, pokeR = 0;
for (let y = 150; y < img.height; y += 2) {
  const dy = (y - best.cy) / best.b;
  if (Math.abs(dy) >= 1) continue;
  const edgeL = cxGuess - a * Math.sqrt(1 - dy * dy);
  const edgeR = cxGuess + a * Math.sqrt(1 - dy * dy);
  for (const r of runsAt(y)) {
    const m = mid(r);
    if (r[1] > edgeL - 55 && r[1] < edgeL - 4 && m > 140) {
      earLtop = Math.min(earLtop, y); earLbot = Math.max(earLbot, y);
      pokeL = Math.max(pokeL, edgeL - r[0]);
    }
    if (r[0] > edgeR + 4 && r[0] < edgeR + 55 && m < 620) {
      earRtop = Math.min(earRtop, y); earRbot = Math.max(earRbot, y);
      pokeR = Math.max(pokeR, r[1] - edgeR);
    }
  }
}
const yHairline = 100, fh = 371;
// the ear BAND = the intersection of the two sides (a stray curtain run
// on one side must not stretch the band); the poke = the smaller side
const earTop = Math.max(earLtop, earRtop);
const earBot = Math.min(earLbot, earRbot);
// the fit file lives in FIT space (236x163) — the measurements came off
// the 708x489 render, so divide the pixel fields by S; the t-ratios are
// space-free
const S = 3;
const ownerFace = {
  cx: +(cxGuess / S).toFixed(2), cy: +(best.cy / S).toFixed(2),
  a: +(a / S).toFixed(2), b: +(best.b / S).toFixed(2),
  apexY: +(apexY / S).toFixed(2),
  earTopT: +(((earTop) - yHairline) / fh).toFixed(3),
  earBotT: +(((earBot) - yHairline) / fh).toFixed(3),
  poke: +((Math.min(pokeL, pokeR)) / fh).toFixed(3),
};
console.log('fit:', JSON.stringify(ownerFace), 'rows', best.cnt, 'residual', best.e.toFixed(1),
  'earL y', earLtop, '-', earLbot, 'earR y', earRtop, '-', earRbot, 'pokeL', pokeL.toFixed(0), 'pokeR', pokeR.toFixed(0));
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
fit.ownerFace = ownerFace;
writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fit, null, 1));
console.log('written to face-fit.json');
