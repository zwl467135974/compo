/**
 * Task acceptance uiicon-001 — 图标三倍导出 (probe-based, 12 files).
 * Run: npx tsx scripts/task-accept-uiicon001.ts cases/task-corpus/uiicon-001
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/uiicon-001');
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

const ICONS = ['gear', 'heart', 'star', 'chat'] as const;
const SIZES = [64, 128, 192] as const;
// the dominant hues (grey gear = achromatic → use its own bucket)
const DOMINANT: Record<string, number> = { gear: -1, heart: 355, star: 45, chat: 210 };

type CV = { d: Uint8ClampedArray; W: number; H: number; bbox: [number, number, number, number]; hue: number; cornersClear: boolean };
const cvs: Record<string, Record<number, CV | null>> = {};

for (const name of ICONS) {
  cvs[name] = {};
  for (const size of SIZES) {
    const f = join(dir, 'icons', `${name}@${size === 64 ? '1x' : size === 128 ? '2x' : '3x'}.png`);
    if (!existsSync(f)) { cvs[name][size] = null; continue; }
    const img = await loadImage(readFileSync(f));
    const W = img.width, H = img.height;
    const c = createCanvas(W, H).getContext('2d');
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, W, H).data;
    // the content bbox (alpha > 8)
    let minX = W, maxX = 0, minY = H, maxY = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (d[(y * W + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    // the dominant hue (circular mean over the opaque px)
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (d[i + 3] < 128) continue;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx - mn < 24) continue; // achromatic (the gear)
      let h: number;
      if (mx === r) h = ((g - b) / (mx - mn)) % 6;
      else if (mx === g) h = (b - r) / (mx - mn) + 2;
      else h = (r - g) / (mx - mn) + 4;
      h = ((h * 60) % 360 + 360) % 360;
      sx += Math.cos((h * Math.PI) / 180);
      sy += Math.sin((h * Math.PI) / 180);
      n++;
    }
    const hue = n > 0 ? ((Math.atan2(sy / n, sx / n) * 180) / Math.PI + 360) % 360 : -1;
    const cornersClear = [0, W - 1].every((x) => [0, H - 1].every((y) => d[(y * W + x) * 4 + 3] < 8));
    cvs[name][size] = { d, W, H, bbox: [minX, maxX, minY, maxY], hue, cornersClear };
  }
}

// 1. the 12 files at the exact dims
let filesOk = 0;
for (const name of ICONS) for (const size of SIZES) {
  const cv = cvs[name][size];
  const f = `icons/${name}@${size === 64 ? '1x' : size === 128 ? '2x' : '3x'}.png`;
  if (cv && cv.W === size && cv.H === size) filesOk++;
  else check(`${f} dims`, false, cv ? `${cv.W}×${cv.H}` : 'missing');
}
check('12 files at exact dims', filesOk === 12, `${filesOk}/12`);

// 2. pixel alignment — the content bbox centered ±2 at every size
for (const name of ICONS) for (const size of SIZES) {
  const cv = cvs[name][size];
  if (!cv) continue;
  const bw = cv.bbox[1] - cv.bbox[0], bh = cv.bbox[3] - cv.bbox[2];
  const cxOff = Math.abs(cv.bbox[0] + cv.bbox[1] - (cv.W - 1));
  const cyOff = Math.abs(cv.bbox[2] + cv.bbox[3] - (cv.H - 1));
  check(`${name}@${size}x centered ±2`, cxOff <= 4 && cyOff <= 4, `cxOff ${cxOff} cyOff ${cyOff}`);
}

// 3. the palette held across the sizes (per icon: the hue at each size within ±18° of the @1x hue; the gear = achromatic at all)
for (const name of ICONS) {
  const h1 = cvs[name][64]?.hue ?? -1;
  for (const size of [128, 192]) {
    const hN = cvs[name][size]?.hue ?? -2;
    if (h1 < 0) check(`${name} achromatic held @${size}x`, hN < 0, `hue ${hN.toFixed(0)}`);
    else {
      const dev = Math.abs(((hN - h1 + 540) % 360) - 180);
      check(`${name} hue held @${size}x (±18°)`, dev <= 18, `@1x ${h1.toFixed(0)} vs @${size}x ${hN.toFixed(0)}`);
    }
  }
}

// 4. the palettes distinct pairwise (the @1x hues)
const hues = ICONS.map((n) => cvs[n][64]?.hue ?? -1);
let distinctOk = true;
outer: for (let i = 0; i < ICONS.length; i++) for (let j2 = i + 1; j2 < ICONS.length; j2++) {
  if (hues[i] < 0 || hues[j2] < 0) continue;
  const dev = Math.abs(((hues[j2] - hues[i] + 540) % 360) - 180);
  if (dev < 40) { distinctOk = false; check('palettes distinct pairwise', false, `${ICONS[i]} ${hues[i].toFixed(0)} vs ${ICONS[j2]} ${hues[j2].toFixed(0)}`); break outer; }
}
if (distinctOk) check('palettes distinct pairwise', true, hues.map((h) => h.toFixed(0)).join(','));

// 5. the corners transparent at @1x
for (const name of ICONS) {
  check(`${name} corners transparent @1x`, cvs[name][64]?.cornersClear === true, '');
}

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
