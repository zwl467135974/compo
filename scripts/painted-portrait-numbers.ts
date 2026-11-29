/**
 * The card's numbers for a painting: mean |ΔRGB| from the photo by region
 * — skin, hair, cloth (the card's own region masks, eroded as its
 * acceptance instrument erodes them) — and over the whole picture.
 *
 * Run, from the repo root:
 *   npx tsx scripts/painted-portrait-numbers.ts <painting.png> [<painting.png>...]
 * A bare name is the card's (`photo`, `deliverable`, `hand-made`).
 * (The acceptance itself — the thresholds, the size — is
 * scripts/task-accept-portrait-painted001.ts.)
 */
import { meanAbs, rgba, resolveImage, CARD, type Pic } from './painted-portrait-look.js';
import { resolve } from 'node:path';

const photo = await rgba(resolveImage('photo'));
/** a mask kept only where a (2r+1)² box round the pixel is wholly inside it */
const erode = (p: Pic, r: number): Uint8Array => {
  const m = new Uint8Array(p.w * p.h);
  for (let y = r; y < p.h - r; y++) for (let x = r; x < p.w - r; x++) {
    let ok = true;
    for (let yy = y - r; yy <= y + r && ok; yy++) for (let xx = x - r; xx <= x + r; xx++) if (p.d[(yy * p.w + xx) * 4] < 128) { ok = false; break; }
    if (ok) m[y * p.w + x] = 1;
  }
  return m;
};
const region = async (file: string, r: number): Promise<Uint8Array> => erode(await rgba(resolve(CARD, 'materials', file)), r);
const masks: Record<string, Uint8Array> = { skin: await region('skin.region.png', 3), hair: await region('hair.region.png', 4), cloth: await region('cloth.region.png', 3) };
for (const t of process.argv.slice(2)) {
  const p = await rgba(resolveImage(t));
  const line = (k: string): string => { const m = meanAbs(photo, p, masks[k]!); return `${k} ${m.mean.toFixed(2)} (${m.signed.map((v) => v.toFixed(1)).join(',')})`; };
  console.log(`${t}  ${line('skin')}  ${line('hair')}  ${line('cloth')}  all ${meanAbs(photo, p).mean.toFixed(2)}`);
}
if (process.argv.length < 3) console.error('usage: npx tsx scripts/painted-portrait-numbers.ts <painting.png> [...]');
