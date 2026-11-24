// Probe masks along a row / a column: the photo RGB and, per mask file, the
// reveal value — the "which layer covers this pixel" reader.
// Usage: npx tsx demo/paint/probe.ts row|xcol <at> <from> <to> [step=2] <mask.png...>
import { loadRgba, DOC_W, DOC_H, ROOT } from './lib.js';
const [mode, at, from, to, step, ...files] = process.argv.slice(2);
const A = Number(at), F = Number(from), T = Number(to), S = Number(step ?? 2);
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const masks = await Promise.all(files.map(async (f) => {
  const m = await loadRgba(ROOT + '/images/' + f);
  return { name: f.replace('.png', ''), v: new Float32Array(DOC_W * DOC_H).map((_, i) => m.d[i * 4] / 255) };
}));
console.log('photo rgb | ' + masks.map((m) => m.name.slice(0, 6)).join(' | '));
for (let v = F; v <= T; v += S) {
  const x = mode === 'row' ? v : A, y = mode === 'row' ? A : v;
  const i = y * DOC_W + x;
  console.log(`${String(v).padStart(5)}  ${photo.d[i * 4]},${photo.d[i * 4 + 1]},${photo.d[i * 4 + 2]}  ` + masks.map((m) => m.v[i].toFixed(2).padStart(6)).join(' '));
}
void DOC_H;
