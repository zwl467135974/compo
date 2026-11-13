/**
 * Genesis north-star stages ①+② — the Loomis face-construction sheet
 * (construction + plane blocks) AND the value-render sheet (单光源明暗).
 * This script is the VISUAL ITERATION loop for the geometry and shading in
 * src/paint/facetemplate.ts — proportions, plane placement, light response
 * and occlusion are tuned by looking at these sheets.
 * Run: npx tsx scripts/genesis-face.ts
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import type { Op } from '../src/ops.js';

const DIR = resolve('demo', 'genesis-face');
// reset the project but KEEP the sibling artifacts (compare.png / overlay)
rmSync(join(DIR, 'images'), { recursive: true, force: true });
rmSync(join(DIR, 'manifest.json'), { force: true });
mkdirSync(join(DIR, 'images'), { recursive: true });
writeFileSync(join(DIR, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 10, canvas: { width: 1800, height: 1560 }, layers: [],
}));
const construction: Op[] = [
  { op: 'faceTemplate', x: 40, y: 80, w: 560, h: 620, turn: 0, lightDeg: 0, mode: 'both', name: '正面·左光' },
  { op: 'faceTemplate', x: 640, y: 80, w: 560, h: 620, turn: 0.55, lightDeg: 0, mode: 'both', name: '右转·左光' },
  { op: 'faceTemplate', x: 1240, y: 80, w: 560, h: 620, turn: -0.55, lightDeg: 200, mode: 'both', name: '左转·右光' },
];
await applyOps(DIR, construction);
const out = await renderProjectPng(loadProject(DIR));
writeFileSync(join(DIR, 'out-construction.png'), out);

// stage ② — the value render (单光源明暗): same heads, shaded
const shading: Op[] = [
  { op: 'faceTemplate', x: 40, y: 860, w: 560, h: 620, mode: 'render', lightDeg: 0, name: '渲染·左光' },
  { op: 'faceTemplate', x: 640, y: 860, w: 560, h: 620, mode: 'render', turn: 0.5, lightDeg: 0, name: '渲染·右转' },
  { op: 'faceTemplate', x: 1240, y: 860, w: 560, h: 620, mode: 'render', lightDeg: 200, elev: 55, name: '渲染·右高光' },
];
await applyOps(DIR, shading);
const page = await renderProjectPng(loadProject(DIR));
writeFileSync(join(DIR, 'out.png'), page);
console.log('shipped demo/genesis-face/out-construction.png + out.png', page.length, 'bytes');
