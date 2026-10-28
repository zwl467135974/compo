/**
 * Writes a multi-page PDF fixture (solid red page 1, blue page 2) — the
 * UI-suite's design-pdf-import card imports it through the real editor path.
 * Usage: npx tsx scripts/make-pdf-fixture.ts <out.pdf>
 */
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { encodePdfPages } from '../src/pdf.js';

const out = process.argv[2] ?? 'tmp/ui-materials/pdf-two-pages.pdf';
const W = 300;
const H = 200;
const solid = (rgb: [number, number, number]): Uint8ClampedArray => {
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = `rgb(${rgb.join(',')})`;
  ctx.fillRect(0, 0, W, H);
  return ctx.getImageData(0, 0, W, H).data;
};
const pdf = await encodePdfPages(
  [
    { rgba: solid([220, 30, 30]), W, H },
    { rgba: solid([30, 60, 220]), W, H },
  ],
  async (d) => new Uint8Array(deflateSync(Buffer.from(d))),
);
writeFileSync(out, pdf);
console.log(`wrote ${out} (${pdf.length} bytes, 2 pages ${W}x${H})`);
