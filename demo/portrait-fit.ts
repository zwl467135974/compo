// measure the OWNER's hand-drawn corrections on the BIG base (944x1196)
// -> least-squares ellipse + hairline apex + ear band -> face-fit.json
// doc->fit mapping: fit = (doc - OFF) / S  (x), (doc - OFF) / S (y)
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync, readFileSync } from 'node:fs';

const fitData = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const S = 4, OFF = 80;
const cxGuess = fitData.centerX * S;
const yHairline = fitData.yHairline * S + OFF;
const fh = fitData.faceHpx * S;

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
const mid = (r: [number, number]) => (r[0] + r[1]) / 2;

// CLEAN oval rows: exactly curtain+oval on each side (ear rows have 3+)
const pts: Array<[number, number]> = [];
const faceTop = yHairline + 0.28 * fh, faceBot = yHairline + 1.05 * fh;
for (let y = Math.round(faceTop); y <= Math.min(img.height - 4, Math.round(faceBot)); y += 3) {
  const L = runsAt(y).filter((r) => mid(r) < cxGuess);
  const R = runsAt(y).filter((r) => mid(r) > cxGuess);
  if (L.length !== 2 || R.length !== 2) continue;
  const [curtL, ovalL] = L;
  const [ovalR, curtR] = R;
  // the curtain hugs the canvas side, the oval is the inner pair
  if (mid(curtL) > cxGuess - 240 || mid(ovalL) > cxGuess - 30 || mid(ovalL) < cxGuess - 165) continue;
  if (mid(curtR) < cxGuess + 240 || mid(ovalR) > cxGuess + 165 || mid(ovalR) < cxGuess + 30) continue;
  pts.push([mid(ovalL), y, mid(ovalR)]);
}
console.log('clean oval rows:', pts.length);
if (pts.length < 40) { console.log('NOT ENOUGH OVAL STROKES — draw the face outline first'); process.exit(1); }

// the ellipse says a is CONSTANT: fit (cy,b) by minimizing the variance
// of the per-row implied a
let best: any = null;
const bMax = Math.round(fh * 0.62), bMin = Math.round(fh * 0.42);
for (let cy = Math.round(yHairline + fh * 0.5); cy <= Math.round(yHairline + fh * 0.72); cy += 1) {
  for (let b = bMin; b <= bMax; b += 1) {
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
if (!best) { console.log('ELLIPSE FIT FAILED'); process.exit(1); }
const a = best.m;

// the dome apex: the first WIDE run crossing the centre band (the part
// line stays ~16px at x4; the flattened dome stroke goes 40+)
let apexY = -1;
for (let y = Math.round(yHairline - 0.25 * fh); y < yHairline + 0.35 * fh; y++) {
  const hit = runsAt(y).find((r) => r[0] < cxGuess + 27 && r[1] > cxGuess - 27 && r[1] - r[0] >= 40);
  if (hit) { apexY = y; break; }
}

// ears: dark runs just OUTSIDE the oval edge (not the far curtain)
let earLtop = 1e9, earLbot = -1, earRtop = 1e9, earRbot = -1, pokeL = 0, pokeR = 0;
for (let y = Math.round(yHairline + 0.2 * fh); y < img.height; y += 2) {
  const dy = (y - best.cy) / best.b;
  if (Math.abs(dy) >= 1) continue;
  const edgeL = cxGuess - a * Math.sqrt(1 - dy * dy);
  const edgeR = cxGuess + a * Math.sqrt(1 - dy * dy);
  for (const r of runsAt(y)) {
    const m = mid(r);
    if (r[1] > edgeL - 73 && r[1] < edgeL - 5 && m > edgeL - 110) {
      earLtop = Math.min(earLtop, y); earLbot = Math.max(earLbot, y);
      pokeL = Math.max(pokeL, edgeL - r[0]);
    }
    if (r[0] > edgeR + 5 && r[0] < edgeR + 73 && m < edgeR + 110) {
      earRtop = Math.min(earRtop, y); earRbot = Math.max(earRbot, y);
      pokeR = Math.max(pokeR, r[1] - edgeR);
    }
  }
}
const earTop = Math.max(earLtop, earRtop);
const earBot = Math.min(earLbot, earRbot);
const ownerFace = {
  cx: +(cxGuess / S).toFixed(2), cy: +(best.cy / S).toFixed(2),
  a: +(a / S).toFixed(2), b: +(best.b / S).toFixed(2),
  apexY: +((apexY - OFF) / S).toFixed(2),
  earTopT: +(((earTop) - yHairline) / fh).toFixed(3),
  earBotT: +(((earBot) - yHairline) / fh).toFixed(3),
  poke: +((Math.min(pokeL, pokeR)) / fh).toFixed(3),
};
console.log('fit:', JSON.stringify(ownerFace), 'rows', best.cnt, 'residual', best.e.toFixed(1),
  'earL y', earLtop, '-', earLbot, 'earR y', earRtop, '-', earRbot);
fitData.ownerFace = ownerFace;
writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fitData, null, 1));
console.log('written to face-fit.json');
