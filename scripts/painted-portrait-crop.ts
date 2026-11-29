/**
 * One box of several pictures side by side at a zoom — to look at the same
 * place in the photo, the painting and a trial.
 *
 * Run, from the repo root:
 *   npx tsx scripts/painted-portrait-crop.ts <name> <x0,y0,x1,y1> <zoom> <image> [<image>...]
 * A bare name is the card's (`photo`, `deliverable`, `hand-made`); anything
 * else is a path from the repo root. Writes scratch/face/out/<name>.png
 * (a zoom under 1 is smoothed; a zoom of 1 or more shows the pixels).
 */
import { pair, rgba, resolveImage } from './painted-portrait-look.js';

const [name, boxText, zoomText, ...files] = process.argv.slice(2);
if (!name || !boxText || !zoomText || files.length === 0) {
  console.error('usage: npx tsx scripts/painted-portrait-crop.ts <name> <x0,y0,x1,y1> <zoom> <image> [<image>...]');
  process.exit(2);
}
const parts = boxText.split(',').map(Number);
if (parts.length !== 4 || parts.some((v) => !Number.isInteger(v))) {
  console.error('the box is four whole numbers: x0,y0,x1,y1');
  process.exit(2);
}
const pics = [];
for (const f of files) pics.push(await rgba(resolveImage(f)));
console.log(pair(name, pics, parts as [number, number, number, number], Number(zoomText)));
