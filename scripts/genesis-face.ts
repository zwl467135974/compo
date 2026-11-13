/**
 * Genesis north-star stage ① — the Loomis face-construction template, drawn
 * as a construction sheet: front / turned right / turned left, plus a light
 * flip on the last one. This script is the VISUAL ITERATION loop for the
 * geometry in src/paint/facetemplate.ts — proportions, plane placement and
 * construction lines are tuned by looking at this sheet.
 * Run: npx tsx scripts/genesis-face.ts
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import type { Op } from '../src/ops.js';

const DIR = resolve('demo', 'genesis-face');
rmSync(DIR, { recursive: true, force: true });
mkdirSync(join(DIR, 'images'), { recursive: true });
writeFileSync(join(DIR, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 10, canvas: { width: 1740, height: 780 }, layers: [],
}));
const specs: Array<{ x: number; y: number; w: number; h: number; turn: number; lightDeg: number; mode: 'both'; name: string }> = [
  { x: 60, y: 80, w: 460, h: 620, turn: 0, lightDeg: 0, mode: 'both', name: '正面·左光' },
  { x: 640, y: 80, w: 460, h: 620, turn: 0.55, lightDeg: 0, mode: 'both', name: '右转·左光' },
  { x: 1220, y: 80, w: 460, h: 620, turn: -0.55, lightDeg: 200, mode: 'both', name: '左转·右光' },
];
await applyOps(DIR, specs.map((s) => ({ op: 'faceTemplate' as const, ...s })));
const out = await renderProjectPng(loadProject(DIR));
writeFileSync(join(DIR, 'out.png'), out);
console.log('shipped demo/genesis-face/out.png', out.length, 'bytes');
void readFileSync;
