// Colour rebuild, stage B — the TONE parameters. Every colour the painting
// uses is measured here from the photo as a luminance-band mean under a
// region mask, and written to palette.json. The paint reads ONLY this file.
// Usage: npx tsx demo/paint/b-palette.ts
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, luma, writeFileSync } from './lib.js';
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const labels = await labelsAtDoc();
const N = DOC_W * DOC_H;
const regionOf = async (file: string): Promise<Float32Array> => {
  const m = await loadRgba(ROOT + '/images/' + file);
  const f = new Float32Array(N);
  for (let i = 0; i < N; i++) f[i] = m.d[i * 4] / 255;
  return f;
};
const classMask = (classes: number[]): Float32Array => {
  const set = new Set(classes);
  const m = new Float32Array(N);
  for (let i = 0; i < N; i++) m[i] = set.has(labels[i]) ? 1 : 0;
  return m;
};
/** luma percentiles + the mean colour of the pixels in each luma band */
const tones = (mask: Float32Array, bands: Array<[number, number]>, fracs = [0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99]): Record<string, unknown> => {
  const vals: number[] = [];
  for (let i = 0; i < N; i++) if (mask[i] >= 0.99) vals.push(luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2]));
  vals.sort((a, b) => a - b);
  const pct = (f: number): number => vals[Math.min(vals.length - 1, Math.floor(f * vals.length))] ?? 0;
  const out: Record<string, unknown> = { px: vals.length, luma: fracs.map((f) => Math.round(pct(f))) };
  for (const [lo, hi] of bands) {
    const a = pct(lo), b = pct(hi);
    let r = 0, g = 0, bl = 0, n = 0;
    for (let i = 0; i < N; i++) {
      if (mask[i] < 0.99) continue;
      const L = luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2]);
      if (L >= a && L <= b) { r += photo.d[i * 4]; g += photo.d[i * 4 + 1]; bl += photo.d[i * 4 + 2]; n++; }
    }
    out[`${lo}-${hi}`] = n ? [Math.round(r / n), Math.round(g / n), Math.round(bl / n)] : null;
  }
  return out;
};
const skin = await regionOf('skin.region.png');
const hair = await regionOf('hair.region.png');
const cloth = await regionOf('cloth.region.png');
const lipU = classMask([CLS.lipUpper]), lipL = classMask([CLS.lipLower]), brow = classMask([CLS.browA, CLS.browB]), eye = classMask([CLS.eyeA, CLS.eyeB]), nose = classMask([CLS.nose]);
const palette = {
  skin: tones(skin, [[0.01, 0.06], [0.15, 0.3], [0.45, 0.7], [0.8, 0.93], [0.95, 1]]),
  hair: tones(hair, [[0.02, 0.12], [0.3, 0.55], [0.7, 0.85], [0.9, 0.96], [0.975, 1]]),
  cloth: tones(cloth, [[0.1, 0.5], [0.85, 0.99]]),
  lipUpper: tones(lipU, [[0.1, 0.9]]),
  lipLower: tones(lipL, [[0.1, 0.5], [0.5, 0.9], [0.93, 1]]),
  brow: tones(brow, [[0.02, 0.3], [0.4, 0.8], [0.9, 1]]),
  eye: tones(eye, [[0.02, 0.15], [0.3, 0.6], [0.8, 0.97]]),
  nose: tones(nose, [[0.02, 0.08], [0.3, 0.6], [0.8, 0.98]]),
};
console.log(JSON.stringify(palette, null, 1));
writeFileSync('demo/genesis-face/palette.json', JSON.stringify(palette, null, 1));
console.log('written demo/genesis-face/palette.json');
