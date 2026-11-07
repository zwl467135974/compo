/**
 * Task acceptance ecom-002 — 详情页拼图 (probe-based, no eyeballs).
 * Run: npx tsx scripts/task-accept-ecom002.ts cases/task-corpus/ecom-002
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/ecom-002');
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
const px = (x: number, y: number): [number, number, number] => {
  const i = (y * W + x) * 4;
  return [d[i], d[i + 1], d[i + 2]];
};
// a 9×9 mean around a point (band signatures are flat; the mean is robust)
const band = (y0: number, y1: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = 40; x < W - 40; x += 7) {
    const i = (y * W + x) * 4;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
};

// 1. dimensions
check('dimensions 790×1220', W === 790 && H === 1220, `${W}×${H}`);

// 2. module order — the color signature per module band
const heroBand = (x0: number, x1: number, y0: number, y1: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x += 7) {
    const i = (y * W + x) * 4;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
};
const hero = heroBand(520, 760, 80, 160);
check('hero band warm-light', hero[0] > 200 && hero[2] > 140 && hero[0] > hero[2], hero.map((v) => v.toFixed(0)).join(','));
const da = band(480, 560);
check('detail-a light weave', da[0] > 200 && da[1] > 190, da.map((v) => v.toFixed(0)).join(','));
const db = band(740, 800);
check('detail-b dark', db[0] < 110 && db[2] < 110, db.map((v) => v.toFixed(0)).join(','));
const spec = heroBand(40, 760, 944, 956);
check('spec near-white', spec[0] > 235 && spec[1] > 235, spec.map((v) => v.toFixed(0)).join(','));
const cta = band(1120, 1180);
check('cta red band', cta[0] > 180 && cta[0] > cta[1] + 60 && cta[0] > cta[2] + 60, cta.map((v) => v.toFixed(0)).join(','));

// 3. seam continuity — no all-white rows at the four module boundaries
const seams = [420, 680, 940, 1100];
for (const y of seams) {
  let whiteRows = 0;
  for (const yy of [y - 1, y, y + 1]) {
    let nonWhite = 0;
    for (let x = 20; x < W - 20; x += 5) {
      const [r, g, b] = px(x, yy);
      if (r < 253 || g < 253 || b < 253) nonWhite++;
    }
    if (nonWhite < (W - 40) / 5 * 0.5) whiteRows++;
  }
  check(`seam y=${y} continuous`, whiteRows === 0, `white-ish rows ${whiteRows}/3`);
}

// 4. text bands present — dark pixels within each module's caption rectangles
const textBands: Array<[string, number, number, number, number]> = [
  ['hero title', 40, 260, 60, 210],
  ['detail-a caption', 40, 360, 620, 646],
  ['detail-b caption', 430, 750, 890, 916],
  ['spec rows', 60, 700, 18, 130],
];
for (const [name, x0, x1, y0, y1] of textBands) {
  let dark = 0, n = 0;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
    const [r, g, b] = px(x, y);
    n++;
    if (r < 120 && g < 120 && b < 120) dark++;
  }
  check(`text band ${name}`, dark / n > 0.04, `dark ${(100 * dark / n).toFixed(1)}%`);
}

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
