// Print photo RGB along a row / column — the "what is really there" reader.
// Usage: npx tsx demo/paint/dump-px.ts row|xcol x|y from to
import { loadRgba, DOC_W, ROOT, luma } from './lib.js';
const [mode, a, from, to] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4]), Number(process.argv[5])];
const photo = await loadRgba(ROOT + '/images/photo-base.png');
for (let v = from; v <= to; v++) {
  const x = mode === 'row' ? v : a, y = mode === 'row' ? a : v;
  const i = (y * DOC_W + x) * 4;
  const r = photo.d[i], g = photo.d[i + 1], b = photo.d[i + 2];
  console.log(String(v).padStart(5), String(r).padStart(4), String(g).padStart(4), String(b).padStart(4), 'L', luma(r, g, b).toFixed(0).padStart(4), 'R-B', String(r - b).padStart(4));
}
