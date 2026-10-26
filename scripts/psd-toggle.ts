/** Toggle-test: hide one layer, re-render the kept project, sample deltas.
 *  npx tsx scratch/d1-toggle.mts <project-dir> <layerId>... [--px x,y ...] */
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

const dir = process.argv[2];
const ids = process.argv.slice(3).filter((a) => !a.startsWith('--'));
const pxArg = process.argv.includes('--px') ? process.argv[process.argv.indexOf('--px') + 1] : '576,321,625,321,624,339';
const pts: Array<[number, number]> = [];
pxArg.split(',').map(Number).forEach((v, i, arr) => { if (i % 2 === 0) pts.push([v, arr[i + 1]]); });

const manifest0 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
copyFileSync(join(dir, 'render.png'), join(dir, 'render-base.png'));

const sample = async (png: Buffer | string): Promise<number[][]> => {
  const img = await loadImage(png);
  const cv = createCanvas(img.width, img.height).getContext('2d');
  cv.drawImage(img, 0, 0);
  return pts.map(([x, y]) => { const d = cv.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2], d[3]]; });
};

const base = await sample(await renderProjectPng(loadProject(dir)));
console.log('base       ', base.map((p) => p.join(',')).join('  '));

for (const id of ids) {
  const m = JSON.parse(JSON.stringify(manifest0));
  const layer = m.layers.find((l: { id: string }) => l.id === id);
  if (!layer) { console.log(id, 'not found'); continue; }
  layer.visible = false;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
  const s = await sample(await renderProjectPng(loadProject(dir)));
  const moved = s.some((p, i) => Math.max(Math.abs(p[0] - base[i][0]), Math.abs(p[1] - base[i][1]), Math.abs(p[2] - base[i][2])) > 4);
  console.log(`hide ${id}`.padEnd(12), s.map((p) => p.join(',')).join('  '), moved ? ' ← MOVES THE HOT PIXELS' : '');
}
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest0, null, 2));
