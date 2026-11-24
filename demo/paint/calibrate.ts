// Colour calibration read-out: render vs photo, per region — the mean signed
// RGB difference and the mean absolute difference, on the region's interior
// (4px in) and, for the skin, with the features excluded (they are painted
// shapes, not tone). The tone-curve layers should print near zero.
// Usage: npx tsx demo/paint/calibrate.ts [render.png]
import { loadRgba, DOC_W, DOC_H, ROOT, luma, labelsAtDoc, CLS, erode } from './lib.js';
const file = process.argv[2] ?? 'demo/genesis-face/live-look-full.png';
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const render = await loadRgba(file);
const labels = await labelsAtDoc();
const N = DOC_W * DOC_H;
const regionOf = async (f: string): Promise<Float32Array> => { const m = await loadRgba(ROOT + '/images/' + f); const v = new Float32Array(N); for (let i = 0; i < N; i++) v[i] = m.d[i * 4] / 255; return v; };
const skins = await regionOf('skin.region.png'), hairs = await regionOf('hair.region.png'), cloths = await regionOf('cloth.region.png');
const inside = (m: Float32Array, r: number): Uint8Array => { const b = new Float32Array(N); for (let i = 0; i < N; i++) b[i] = m[i] >= 0.5 ? 1 : 0; const e = erode(b, DOC_W, DOC_H, r); const u = new Uint8Array(N); for (let i = 0; i < N; i++) u[i] = e[i] > 0.5 ? 1 : 0; return u; };
const feat = new Set<number>([CLS.browA, CLS.browB, CLS.eyeA, CLS.eyeB, CLS.nose, CLS.lipUpper, CLS.lipLower]);
const report = (name: string, u: Uint8Array, skipFeatures: boolean): void => {
  const d = [0, 0, 0], a = [0, 0, 0], pr = [0, 0, 0], rr = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < N; i++) {
    if (!u[i]) continue;
    if (skipFeatures && feat.has(labels[i])) continue;
    if (photo.d[i * 4 + 3] < 250) continue;
    for (let c = 0; c < 3; c++) { const p = photo.d[i * 4 + c], r = render.d[i * 4 + c]; d[c] += r - p; a[c] += Math.abs(r - p); pr[c] += p; rr[c] += r; }
    n++;
  }
  const f = (v: number[]): string => v.map((x) => (x / n).toFixed(1)).join(',');
  console.log(`${name.padEnd(5)} n=${String(n).padStart(7)}  photo(${f(pr)})  render(${f(rr)})  signed Δ ${f(d)}  |Δ| ${f(a)}`);
};
report('skin', inside(skins, 3), true);
report('hair', inside(hairs, 4), false);
report('cloth', inside(cloths, 3), false);
void luma;
