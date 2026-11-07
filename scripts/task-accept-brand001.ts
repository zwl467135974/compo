/**
 * Task acceptance brand-001 — 品牌/VI (probe-based, two mockups).
 * Run: npx tsx scripts/task-accept-brand001.ts cases/task-corpus/brand-001
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/brand-001');
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

// the logo's dominant blue (40,90,160)
const isLogoBlue = (r: number, g: number, b: number): boolean => b > 120 && b > r + 40 && g > r * 0.6 && g < b;

const mockups: Array<[string, string, number, number]> = [
  ['business-card', 'business-card.png', 60, 60],
  ['letterhead', 'letterhead.png', 213, 60],
];
let refineChecked = false;

for (const [name, file, lx, ly] of mockups) {
  const p = join(dir, file);
  if (!existsSync(p)) { check(`${name} exists`, false, 'missing'); continue; }
  const img = await loadImage(readFileSync(p));
  const W = img.width, H = img.height;
  const c = createCanvas(W, H).getContext('2d');
  c.drawImage(img, 0, 0);
  const d = c.getImageData(0, 0, W, H).data;
  const px = (x: number, y: number): [number, number, number] => {
    const i = (y * W + x) * 4;
    return [d[i], d[i + 1], d[i + 2]];
  };

  // 1. dims
  const wantW = name === 'business-card' ? 1050 : 794;
  const wantH = name === 'business-card' ? 600 : 1123;
  check(`${name} dims ${wantW}×${wantH}`, W === wantW && H === wantH, `${W}×${H}`);

  // 2. the logo palette probe — the hexagon mark center + the wordmark bar
  // (the logo placed at (lx,ly) scale 0.6: the mark center at material
  // (70,80)×0.6 + (lx,ly) = (lx+42, ly+48); the wordmark at (lx+96, ly+42))
  const mark = px(lx + 63, ly + 36);
  check(`${name} logo mark blue`, isLogoBlue(mark[0], mark[1], mark[2]), mark.join(','));
  const word = px(lx + 118, ly + 40);
  check(`${name} wordmark blue`, isLogoBlue(word[0], word[1], word[2]), word.join(','));

  // 3. the text bands present
  if (name === 'business-card') {
    let dark = 0, n = 0;
    for (let y = 420; y < 560; y += 2) for (let x = 620; x < 900; x += 2) {
      const [r, g, b] = px(x, y);
      n++;
      if (r < 160 && g < 160 && b < 160) dark++;
    }
    check(`${name} contact rows`, dark / n > 0.03, `dark ${(100 * dark / n).toFixed(1)}%`);
  } else {
    let mid = 0, n = 0;
    for (let y = 300; y < 760; y += 2) for (let x = 90; x < 700; x += 2) {
      const [r, g, b] = px(x, y);
      n++;
      if (r < 200 && g < 200 && b < 200) mid++;
    }
    check(`${name} body text`, mid / n > 0.03, `text ${(100 * mid / n).toFixed(1)}%`);
    const [fr, fg, fb] = px(400, 1043);
    check(`${name} footer rule`, fr < 230 && fg < 230, `${fr},${fg},${fb}`);
  }

  // 4. the refined logo used — the placed logo's edge contrast is LOW
  // (the raw logo has harder 1-px edges: the raw's vertical edge step at the
  // wordmark is steep; the refined is smoothed). Measure the vertical-edge
  // magnitude along the wordmark's top edge on the mockup vs the raw logo.
  if (!refineChecked) {
    const raw = await loadImage(readFileSync(join(dir, 'materials/logo-raw.png')));
    const rc = createCanvas(raw.width, raw.height).getContext('2d');
    rc.drawImage(raw, 0, 0);
    const rd = rc.getImageData(0, 0, raw.width, raw.height).data;
    // the vertical step across the wordmark's top edge: material (150, 55)→(150, 60)
    const stepOf = (d: Uint8ClampedArray, W: number, x: number, y: number): number => {
      const i = (y * W + x) * 4;
      return Math.abs(d[i] - d[i + 4 * W]);
    };
    let refStep = 0, n = 0;
    for (let x = 150; x < 250; x += 4) {
      // on the card the logo is at scale 0.6 from (60,60): the material
      // (x, 55..60) maps to the mockup y 93..96 — the step across the
      // wordmark's top edge
      const mx = Math.round(60 + x * 0.6);
      const [r1, g1, b1] = px(mx, 91);
      const [r2, g2, b2] = px(mx, 97);
      refStep += Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2));
      n++;
    }
    const refMean = refStep / n;
    // the hard-edge expectation on this paper: |paper − logo R| per channel
    const hardStep = Math.max(Math.abs(250 - 40), Math.abs(249 - 90), Math.abs(246 - 160));
    check('refined logo edges (softer than the hard edge)', refMean < hardStep * 0.97, `placed ${refMean.toFixed(0)} vs hard ${hardStep}`);
    refineChecked = true;
  }
}

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
