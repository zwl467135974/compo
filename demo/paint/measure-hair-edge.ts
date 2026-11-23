// Where is the hair's true outer edge? Per sampled row, from each side:
//   ink   — the line art's outermost ink (alpha > 128) before the face
//   parse — the hair region mask's first pixel
//   l150  — the photo's first pixel darker than luma 150 (the white→hair
//           transition's midpoint), and l220 / l80 for the fringe's width
// Usage: npx tsx demo/paint/measure-hair-edge.ts [step=50]
import { loadRgba, DOC_W, DOC_H, ROOT, luma } from './lib.js';
const step = Number(process.argv[2] ?? 50);
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const hair = await loadRgba(ROOT + '/images/hair.region.png');
const la = await loadRgba(ROOT + '/images/line-art.png');
const L = (x: number, y: number): number => luma(photo.d[(y * DOC_W + x) * 4], photo.d[(y * DOC_W + x) * 4 + 1], photo.d[(y * DOC_W + x) * 4 + 2]);
console.log('  y  |  left: ink  parse  l220 l150 l80 | right: l80 l150 l220  parse  ink');
for (let y = 200; y <= 1150; y += step) {
  const first = (pred: (x: number) => boolean, from: number, to: number): number => {
    const s = Math.sign(to - from);
    for (let x = from; x !== to; x += s) if (pred(x)) return x;
    return -1;
  };
  const runs = (pred: (x: number) => boolean, from: number, to: number, need = 3): number => {
    // the first x where `pred` holds for `need` consecutive pixels (skips flyaway specks)
    const s = Math.sign(to - from);
    let run = 0;
    for (let x = from; x !== to; x += s) { run = pred(x) ? run + 1 : 0; if (run >= need) return x - s * (need - 1); }
    return -1;
  };
  const inkP = (x: number): boolean => la.d[(y * DOC_W + x) * 4 + 3] > 128;
  const hairP = (x: number): boolean => hair.d[(y * DOC_W + x) * 4] >= 128;
  const li = first(inkP, 200, 560), ri = first(inkP, 1250, 900);
  const lp = first(hairP, 200, 560), rp = first(hairP, 1250, 900);
  const l220 = runs((x) => L(x, y) < 220, 200, 700), l150 = runs((x) => L(x, y) < 150, 200, 700), l80 = runs((x) => L(x, y) < 80, 200, 700);
  const r80 = runs((x) => L(x, y) < 80, 1250, 700), r150 = runs((x) => L(x, y) < 150, 1250, 700), r220 = runs((x) => L(x, y) < 220, 1250, 700);
  const f = (v: number): string => (v < 0 ? '   -' : String(v).padStart(4));
  console.log(`${String(y).padStart(4)} |      ${f(li)} ${f(lp)} ${f(l220)} ${f(l150)} ${f(l80)} |        ${f(r80)} ${f(r150)} ${f(r220)} ${f(rp)} ${f(ri)}`);
}
