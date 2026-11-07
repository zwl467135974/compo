/**
 * Task acceptance ecom-003 — 直通车推广图 (probe-based, both variants).
 * Run: npx tsx scripts/task-accept-ecom003.ts cases/task-corpus/ecom-003
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/ecom-003');
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

const load = (p: string): { data: Uint8ClampedArray; W: number; H: number } | null => {
  const f = join(dir, p);
  if (!existsSync(f)) return null;
  const img = loadImage(readFileSync(f)) as unknown as { width: number; height: number; __then?: Promise<unknown> };
  return null; // placeholder replaced below (async flow)
};

// async flow: load both, then score
const canvases: Record<string, { d: Uint8ClampedArray; W: number; H: number }> = {};
for (const v of ['a', 'b'] as const) {
  const f = join(dir, `deliverable-${v}.png`);
  if (!existsSync(f)) {
    console.error(`no deliverable: ${f}`);
    process.exit(2);
  }
  const img = await loadImage(readFileSync(f));
  const W = img.width, H = img.height;
  const c = createCanvas(W, H).getContext('2d');
  c.drawImage(img, 0, 0);
  canvases[v] = { d: c.getImageData(0, 0, W, H).data, W, H };
}

const A = canvases.a, B = canvases.b;
for (const [v, cv] of [['a', A], ['b', B]] as const) {
  check(`dims ${v} 800×800`, cv.W === 800 && cv.H === 800, `${cv.W}×${cv.H}`);
  // subject bbox (non-bg pixels): the bg is flat; count pixels far from the
  // bg color of that variant
  const bgRef = v === 'a' ? [255, 246, 236] : [234, 242, 255];
  let minX = cv.W, maxX = 0, minY = cv.H, maxY = 0;
  for (let y = 100; y < 660; y++) for (let x = 180; x < 620; x++) {
    const i = (y * cv.W + x) * 4;
    if (Math.abs(cv.d[i] - bgRef[0]) > 12 || Math.abs(cv.d[i + 1] - bgRef[1]) > 12 || Math.abs(cv.d[i + 2] - bgRef[2]) > 12) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const share = Math.max(bw, bh) / cv.W;
  check(`subject share ${v} 0.45–0.75`, share >= 0.45 && share <= 0.75, `share ${share.toFixed(2)} bbox ${bw}×${bh}`);
  const cxOk = Math.abs(minX + maxX - (cv.W - 1)) <= cv.W * 0.12;
  const cyOk = Math.abs(minY + maxY - (cv.H - 1)) <= cv.H * 0.12;
  check(`subject centered ${v}`, cxOk && cyOk, `bbox x[${minX}-${maxX}] y[${minY}-${maxY}]`);
}

// badge color probes (bottom-right region means)
const meanAt = (cv: { d: Uint8ClampedArray; W: number }, x0: number, y0: number, x1: number, y1: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * cv.W + x) * 4;
    r += cv.d[i]; g += cv.d[i + 1]; b += cv.d[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
};
const badgeA = meanAt(A, 600, 600, 720, 720);
check('badge A red', badgeA[0] > 150 && badgeA[0] > badgeA[1] + 60, badgeA.map((v) => v.toFixed(0)).join(','));
const badgeB = meanAt(B, 600, 600, 720, 720);
check('badge B amber', badgeB[0] > 180 && badgeB[1] > 110 && badgeB[2] < 110, badgeB.map((v) => v.toFixed(0)).join(','));

// ribbon color probes (top-left corner means)
const ribA = meanAt(A, 55, 15, 75, 40);
check('ribbon A teal', ribA[1] > 90 && ribA[1] > ribA[0] && ribA[2] < 140, ribA.map((v) => v.toFixed(0)).join(','));
const ribB = meanAt(B, 55, 15, 75, 40);
check('ribbon B purple', ribB[0] > 80 && ribB[2] > 120 && ribB[1] < ribB[2], ribB.map((v) => v.toFixed(0)).join(','));

// variant delta: bg regions differ >10, subject region identical <2
const bgDelta = meanAt(A, 340, 20, 460, 120).map((v, i) => Math.abs(v - meanAt(B, 340, 20, 460, 120)[i]));
check('bg delta A vs B > 10', bgDelta[0] > 10 || bgDelta[2] > 10, bgDelta.map((v) => v.toFixed(1)).join(','));
let subDelta = 0, n = 0;
for (let y = 260; y < 420; y += 3) for (let x = 300; x < 420; x += 3) {
  const ia = (y * A.W + x) * 4, ib = (y * B.W + x) * 4;
  subDelta += Math.abs(A.d[ia] - B.d[ib]) + Math.abs(A.d[ia + 1] - B.d[ib + 1]) + Math.abs(A.d[ia + 2] - B.d[ib + 2]);
  n += 3;
}
check('subject identical <2', subDelta / n < 2, `mean ${(subDelta / n).toFixed(2)}`);

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
