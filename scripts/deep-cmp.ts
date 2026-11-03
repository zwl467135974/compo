/**
 * deep-cmp — compares two deep containers sample by sample (the rust-deep
 * parity gate's decode side; zlib streams differ byte-wise across node and
 * flate2, so PNG-16/EXR parity is decoded-bit parity — HDR is RLE-only and
 * byte-compares in the gate).
 * Run: tsx scripts/deep-cmp.ts png16|exr <file-a> <file-b>
 */
import { decodePng16 } from '../src/png16.js';
import { readExr } from '../src/exr.js';
import { readFileSync } from 'node:fs';

const mode = process.argv[2];
const a = new Uint8Array(readFileSync(process.argv[3]));
const b = new Uint8Array(readFileSync(process.argv[4]));
if (mode === 'png16') {
  const ra = await decodePng16(a);
  const rb = await decodePng16(b);
  let diff = 0, worst = 0;
  if (ra.width !== rb.width || ra.height !== rb.height) {
    console.log(`SIZE ${ra.width}x${ra.height} vs ${rb.width}x${rb.height}`);
    process.exit(1);
  }
  for (let i = 0; i < ra.rgba16.length; i++) {
    if (ra.rgba16[i] !== rb.rgba16[i]) {
      diff++;
      worst = Math.max(worst, Math.abs(ra.rgba16[i] - rb.rgba16[i]));
    }
  }
  console.log(`DIFF ${diff} of ${ra.rgba16.length} worst ${worst}`);
  process.exit(diff === 0 ? 0 : 1);
} else if (mode === 'exr') {
  const ra = await readExr(a);
  const rb = await readExr(b);
  let diff = 0;
  if (ra.width !== rb.width || ra.height !== rb.height) {
    console.log(`SIZE ${ra.width}x${ra.height} vs ${rb.width}x${rb.height}`);
    process.exit(1);
  }
  for (let i = 0; i < ra.rgba.length; i++) {
    if (ra.rgba[i] !== rb.rgba[i]) diff++;
  }
  console.log(`DIFF ${diff} of ${ra.rgba.length}`);
  process.exit(diff === 0 ? 0 : 1);
} else {
  throw new Error(`unknown mode ${mode}`);
}
