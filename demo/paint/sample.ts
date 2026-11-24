// Sample any PNG's RGB along a row / a column (default step 1).
// Usage: npx tsx demo/paint/sample.ts <png> row|xcol <at> <from> <to> [step]
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
const [file, mode, at, from, to, step] = process.argv.slice(2);
const img = await loadImage(readFileSync(file));
const c = createCanvas(img.width, img.height);
const g = c.getContext('2d');
g.drawImage(img, 0, 0);
const out: string[] = [];
for (let v = Number(from); v <= Number(to); v += Number(step ?? 1)) {
  const x = mode === 'row' ? v : Number(at), y = mode === 'row' ? Number(at) : v;
  const d = g.getImageData(x, y, 1, 1).data;
  out.push(`${v}:${d[0]},${d[1]},${d[2]}`);
}
console.log(out.join('  '));
