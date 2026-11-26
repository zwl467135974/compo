/**
 * Task acceptance: portrait-painted-001 — photo → painted portrait.
 * The numeric half of the closing card: region-interior RGB fidelity against
 * the source photo, using the same masks and erosion that calibrated the
 * 2026-11-24 portrait run. The cold-judge half is recorded in TASK.md.
 * Run: npx tsx scripts/task-accept-portrait-painted001.ts cases/task-corpus/portrait-painted-001
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/portrait-painted-001');
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

interface Rgba { w: number; h: number; d: Uint8ClampedArray }
async function rgba(file: string): Promise<Rgba> {
  const img = await loadImage(readFileSync(file));
  const cv = createCanvas(img.width, img.height);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, d: ctx.getImageData(0, 0, img.width, img.height).data };
}

function erode(mask: Rgba, radius: number): Uint8Array {
  const out = new Uint8Array(mask.w * mask.h);
  for (let y = radius; y < mask.h - radius; y++) {
    for (let x = radius; x < mask.w - radius; x++) {
      let keep = true;
      for (let yy = y - radius; yy <= y + radius && keep; yy++) {
        for (let xx = x - radius; xx <= x + radius; xx++) {
          if (mask.d[(yy * mask.w + xx) * 4] < 128) { keep = false; break; }
        }
      }
      if (keep) out[y * mask.w + x] = 1;
    }
  }
  return out;
}

function meanAbsRgb(photo: Rgba, painted: Rgba, region: Uint8Array): { mean: number; signed: number[]; n: number } {
  const signed = [0, 0, 0];
  let abs = 0;
  let n = 0;
  for (let i = 0; i < region.length; i++) {
    if (!region[i] || photo.d[i * 4 + 3] < 250) continue;
    for (let c = 0; c < 3; c++) {
      const delta = painted.d[i * 4 + c] - photo.d[i * 4 + c];
      signed[c] += delta;
      abs += Math.abs(delta);
    }
    n++;
  }
  return { mean: n ? abs / (n * 3) : 0, signed: signed.map((v) => n ? v / n : 0), n };
}

const required = [
  'materials/portrait-base.png',
  'materials/skin.region.png',
  'materials/hair.region.png',
  'materials/cloth.region.png',
  'deliverable.png',
];
for (const rel of required) {
  if (!existsSync(join(dir, rel))) {
    console.error(`missing material: ${join(dir, rel)}`);
    process.exit(2);
  }
}

const photo = await rgba(join(dir, 'materials/portrait-base.png'));
const painted = await rgba(join(dir, 'deliverable.png'));
check('dimensions 1424×1796', painted.w === 1424 && painted.h === 1796, `${painted.w}×${painted.h}`);
check('source and deliverable share dimensions', photo.w === painted.w && photo.h === painted.h, `${photo.w}×${photo.h} vs ${painted.w}×${painted.h}`);

const specs = [
  ['skin', 'skin.region.png', 3, 6.5],
  ['hair', 'hair.region.png', 4, 6.0],
  ['cloth', 'cloth.region.png', 3, 4.0],
] as const;
for (const [name, file, radius, limit] of specs) {
  const region = await rgba(join(dir, 'materials', file));
  check(`${name} region matches canvas`, region.w === painted.w && region.h === painted.h, `${region.w}×${region.h}`);
  if (region.w !== painted.w || region.h !== painted.h) continue;
  const m = meanAbsRgb(photo, painted, erode(region, radius));
  check(`${name} mean |ΔRGB| ≤ ${limit}`, m.mean <= limit, `${m.mean.toFixed(2)} (signed ${m.signed.map((v) => v.toFixed(1)).join(',')}, n=${m.n})`);
}

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}${ok ? `  (${detail})` : `  — ${detail}`}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
