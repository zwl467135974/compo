/**
 * Task acceptance archviz-001 — 效果图后期 (probe-based).
 * Run: npx tsx scripts/task-accept-archviz001.ts cases/task-corpus/archviz-001
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/archviz-001');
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
const meanAt = (x0: number, y0: number, x1: number, y1: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
};
const lum = (v: [number, number, number]): number => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];

// 1. dimensions
check('dimensions 900×680', W === 900 && H === 680, `${W}×${H}`);

// 2. entourage placed — the tree canopies (olive green, g dominant) and the
// person (dark navy)
const t1 = meanAt(105, 340, 145, 380);
check('tree-L canopy olive', t1[1] > t1[0] && t1[1] > t1[2] && t1[1] < 200, t1.map((v) => v.toFixed(0)).join(','));
const t2 = meanAt(765, 360, 805, 400);
check('tree-R canopy olive', t2[1] > t2[0] && t2[1] > t2[2] && t2[1] < 200, t2.map((v) => v.toFixed(0)).join(','));
const person = meanAt(445, 415, 475, 455);
check('person dark navy', person[0] < 90 && person[2] < 130 && lum(person) < 90, person.map((v) => v.toFixed(0)).join(','));

// 3. vignette — the corner luminance < 0.85× the center
const corner = lum(meanAt(5, 5, 45, 45));
const sky = lum(meanAt(420, 20, 480, 60));
check('vignette corner darker than sky', corner < sky * 0.85, `corner ${corner.toFixed(0)} vs sky ${sky.toFixed(0)}`);

// 4. depth tint — the render's bottom band is bluer (b−r) than the top band
const bottom = meanAt(60, 500, 360, 530);
const drBot = bottom[2] - bottom[0];
const rawRef = JSON.parse(readFileSync(join(dir, 'facade-ref.json'), 'utf-8')) as { bottom_br_raw: number };
check('depth tint bluer than raw bottom', drBot > rawRef.bottom_br_raw + 5, `deliverable b−r ${drBot.toFixed(0)} vs raw ${rawRef.bottom_br_raw}`);

// 5. the analysis strip — the diagram bg + ≥2 bar colors
const stripBg = meanAt(20, 610, 50, 640);
check('strip bg', stripBg[0] > 225 && stripBg[1] > 225, stripBg.map((v) => v.toFixed(0)).join(','));
const bar1 = meanAt(80, 640, 130, 674);
const bar2 = meanAt(500, 610, 550, 640);
check('strip bars colored', (bar1[2] > bar1[0] + 30 || bar1[1] > bar1[0] + 30) && (bar2[1] > bar2[2] + 30), `bar1 ${bar1.map((v) => v.toFixed(0)).join(',')} bar2 ${bar2.map((v) => v.toFixed(0)).join(',')}`);

// 6. the facade kept — the facade center matches the raw render's facade
const raw = JSON.parse(readFileSync(join(dir, 'facade-ref.json'), 'utf-8')) as { facade: [number, number, number] };
const facade = meanAt(450, 300, 520, 350);
check('facade kept', Math.abs(facade[0] - raw.facade[0]) < 14 && Math.abs(facade[1] - raw.facade[1]) < 14, `ref ${raw.facade.join(',')} vs ${facade.map((v) => v.toFixed(0)).join(',')}`);

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
