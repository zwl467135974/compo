/**
 * Task acceptance ecom-004 — SKU 色卡变体 (probe-based, 6 variants).
 * Run: npx tsx scripts/task-accept-ecom004.ts cases/task-corpus/ecom-004
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/ecom-004');
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

const load = async (p: string) => {
  const img = await loadImage(readFileSync(p));
  const W = img.width, H = img.height;
  const c = createCanvas(W, H).getContext('2d');
  c.drawImage(img, 0, 0);
  return { d: c.getImageData(0, 0, W, H).data, W, H };
};

// the cap region (doc coords): cap at material y 80..180 → placed at y 0..100
const capMean = (cv: { d: Uint8ClampedArray; W: number }): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 10; y < 90; y += 2) for (let x = 170; x < 430; x += 4) {
    const i = (y * cv.W + x) * 4;
    r += cv.d[i]; g += cv.d[i + 1]; b += cv.d[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
};
const hueOf = (r: number, g: number, b: number): number => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx - mn < 8) return -1; // achromatic
  let h: number;
  if (mx === r) h = ((g - b) / (mx - mn)) % 6;
  else if (mx === g) h = (b - r) / (mx - mn) + 2;
  else h = (r - g) / (mx - mn) + 4;
  return ((h * 60) % 360 + 360) % 360;
};
// circular mean over the region's pixels
const circHue = (cv: { d: Uint8ClampedArray; W: number }): number => {
  let sx = 0, sy = 0, n = 0;
  for (let y = 10; y < 90; y += 3) for (let x = 170; x < 430; x += 5) {
    const i = (y * cv.W + x) * 4;
    const h = hueOf(cv.d[i], cv.d[i + 1], cv.d[i + 2]);
    if (h < 0) continue;
    sx += Math.cos((h * Math.PI) / 180);
    sy += Math.sin((h * Math.PI) / 180);
    n++;
  }
  if (n === 0) return -1;
  return ((Math.atan2(sy / n, sx / n) * 180) / Math.PI + 360) % 360;
};

// 1. the 6 files exist at 600×700
const cvs: Array<{ d: Uint8ClampedArray; W: number; H: number } | null> = [];
for (let n = 0; n < 6; n++) {
  const f = join(dir, `sku-${n}.png`);
  if (!existsSync(f)) { cvs.push(null); continue; }
  const cv = await load(f);
  cvs.push(cv);
  check(`sku-${n} dims 600×700`, cv.W === 600 && cv.H === 700, `${cv.W}×${cv.H}`);
}
check('6 files exist', cvs.every((c) => c !== null), `${cvs.filter(Boolean).length}/6`);

const base = cvs[0]!;
if (base) {
  const h0 = circHue(base);
  // 2. per-variant hue delta (cap region): rot = N*60°
  for (let n = 1; n < 6; n++) {
    const cv = cvs[n]!;
    const hN = circHue(cv);
    const delta = ((hN - h0 - n * 60) % 360 + 360) % 360;
    const dev = Math.min(delta, 360 - delta);
    check(`sku-${n} cap hue +${n * 60}°±35`, dev <= 35, `base ${h0.toFixed(0)}° out ${hN.toFixed(0)}° dev ${dev.toFixed(0)}°`);
  }
  // 3. geometry identical: the coverage bbox + the luma stddev
  const bboxOf = (cv: { d: Uint8ClampedArray; W: number; H: number }): [number, number, number, number] => {
    let minX = cv.W, maxX = 0, minY = cv.H, maxY = 0;
    for (let y = 0; y < 600; y++) for (let x = 0; x < 600; x++) {
      const i = (y * cv.W + x) * 4;
      if (cv.d[i] < 250 || cv.d[i + 1] < 250 || cv.d[i + 2] < 250) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return [minX, maxX, minY, maxY];
  };
  const b0 = bboxOf(base);
  for (let n = 1; n < 6; n++) {
    const cv = cvs[n]!;
    const bN = bboxOf(cv);
    check(`sku-${n} geometry identical`, Math.abs(bN[0] - b0[0]) <= 1 && Math.abs(bN[1] - b0[1]) <= 1 && Math.abs(bN[2] - b0[2]) <= 1 && Math.abs(bN[3] - b0[3]) <= 1,
      `base ${b0.join('-')} vs ${bN.join('-')}`);
  }
  // saturation stddev per variant (a pure hue rotation keeps HSL S and L;
  // Rec601 luma legitimately moves — red to cyan raises it)
  const satSd = (cv: { d: Uint8ClampedArray; W: number }): number => {
    const ss: number[] = [];
    for (let y = 0; y < 600; y += 4) for (let x = 130; x < 470; x += 4) {
      const i = (y * cv.W + x) * 4;
      const mx = Math.max(cv.d[i], cv.d[i + 1], cv.d[i + 2]);
      const mn = Math.min(cv.d[i], cv.d[i + 1], cv.d[i + 2]);
      ss.push(mx <= 0 ? 0 : (mx - mn) / mx);
    }
    const m = ss.reduce((a, b) => a + b, 0) / ss.length;
    return Math.sqrt(ss.reduce((a, b) => a + (b - m) ** 2, 0) / ss.length);
  };
  const sd0 = satSd(base);
  for (let n = 1; n < 6; n++) {
    const sd = satSd(cvs[n]!);
    check(`sku-${n} saturation-structure kept`, Math.abs(sd - sd0) <= 2, `base ${sd0.toFixed(3)} vs ${sd.toFixed(3)}`);
  }
}

// 4. the name strips: dark pseudo-text + a distinct number-block color
const stripColors: Array<[number, number, number] | null> = [];
for (let n = 0; n < 6; n++) {
  const f = join(dir, `sku-${n}.png`);
  if (!existsSync(f)) { stripColors.push(null); continue; }
  const cv = await load(f);
  let dark = 0, nn = 0;
  for (let y = 630; y < 646; y += 2) for (let x = 40; x < 560; x += 2) {
    const i = (y * cv.W + x) * 4;
    nn++;
    if (cv.d[i] < 120 && cv.d[i + 1] < 120 && cv.d[i + 2] < 120) dark++;
  }
  check(`sku-${n} strip text`, dark / nn > 0.04, `dark ${(100 * dark / nn).toFixed(1)}%`);
  stripColors.push([cv.d[(638 * cv.W + 540) * 4], cv.d[(638 * cv.W + 540) * 4 + 1], cv.d[(638 * cv.W + 540) * 4 + 2]]);
}
const distinct = new Set(stripColors.filter(Boolean).map((c) => c!.map((v) => Math.round(v / 8)).join(',')));
check('strip number blocks distinct', distinct.size >= 5, `${distinct.size}/6 distinct`);

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
