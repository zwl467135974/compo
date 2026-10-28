/**
 * Writes a 4-frame animated GIF fixture (a ball bouncing left→right over a
 * color-shifting background, frame 2 with a transparent notch) — the
 * UI-suite's design-gif-timeline card imports it through the real editor
 * path, and the unit tests decode it. Delays are intentionally uneven so
 * retiming asserts can see a change.
 * Usage: npx tsx scripts/make-gif-fixture.ts <out.gif>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { encodeGif } from '../src/gif.js';

const out = process.argv[2] ?? 'tmp/ui-materials/bounce.gif';
const W = 120;
const H = 90;
const DELAYS = [100, 200, 150, 100];

const frame = (k: number): Uint8ClampedArray => {
  const rgba = new Uint8ClampedArray(W * H * 4);
  const bg: [number, number, number] = [30 + k * 25, 24, 60 - k * 10];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = bg[0];
      rgba[i + 1] = bg[1];
      rgba[i + 2] = bg[2];
      rgba[i + 3] = 255;
    }
  }
  // the ball: 16px, marches right 18px per frame
  const cx = 16 + k * 18;
  const cy = H / 2;
  for (let y = cy - 8; y < cy + 8; y++) {
    for (let x = cx - 8; x < cx + 8; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > 64) continue;
      const i = (y * W + x) * 4;
      rgba[i] = 255;
      rgba[i + 1] = 230;
      rgba[i + 2] = 40;
    }
  }
  // frame 2: a transparent notch (top-left) — exercises binary alpha
  if (k === 2) {
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 12; x++) {
        rgba[(y * W + x) * 4 + 3] = 0;
      }
    }
  }
  return rgba;
};

const bytes = encodeGif(W, H, DELAYS.map((delayMs, k) => ({ rgba: frame(k), delayMs })), { loopCount: 0 });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, bytes);
console.log(`wrote ${out} (${bytes.length} bytes, 4 frames ${W}x${H}, delays ${DELAYS.join('/')})`);
