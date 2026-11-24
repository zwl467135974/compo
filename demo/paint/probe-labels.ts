// Probe single points: the photo's RGB + alpha, the parser's class name, and
// the three region masks' reveal values — "what is this pixel, and who
// paints it".
// Usage: npx tsx demo/paint/probe-labels.ts x,y x,y ...
import { loadRgba, DOC_W, DOC_H, ROOT, labelsAtDoc, CLS } from './lib.js';
const labels = await labelsAtDoc();
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const reg: Record<string, Float32Array> = {};
for (const f of ['skin.region.png', 'hair.region.png', 'cloth.region.png']) {
  const m = await loadRgba(ROOT + '/images/' + f);
  const v = new Float32Array(DOC_W * DOC_H);
  for (let i = 0; i < v.length; i++) v[i] = m.d[i * 4] / 255;
  reg[f.split('.')[0]] = v;
}
const name = (c: number): string => (Object.keys(CLS) as Array<keyof typeof CLS>).find((k) => CLS[k] === c) ?? String(c);
for (const arg of process.argv.slice(2)) {
  const [x, y] = arg.split(',').map(Number);
  const i = y * DOC_W + x;
  console.log(`(${x},${y}) photo ${photo.d[i * 4]},${photo.d[i * 4 + 1]},${photo.d[i * 4 + 2]} a${photo.d[i * 4 + 3]} label ${name(labels[i])} | skin ${reg.skin[i].toFixed(2)} hair ${reg.hair[i].toFixed(2)} cloth ${reg.cloth[i].toFixed(2)}`);
}
