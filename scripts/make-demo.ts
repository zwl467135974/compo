/**
 * Builds demos/sunset.compo end-to-end through the engine's public surface —
 * the same calls an agent makes: write assets → ops batch → render → probe.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { FORMAT_ID, FORMAT_VERSION, type Manifest } from '../src/types.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const assets = resolve(root, 'demo', '_assets');
const projectDir = resolve(root, 'demo', 'sunset.compo');
mkdirSync(assets, { recursive: true });

async function savePng(name: string, draw: (ctx: SKRSContext2D, w: number, h: number) => void, w: number, h: number): Promise<string> {
  const cv = createCanvas(w, h);
  draw(cv.getContext('2d'), w, h);
  const file = resolve(assets, name);
  writeFileSync(file, await cv.encode('png'));
  console.log(`asset ${name} (${w}×${h})`);
  return file;
}

// ---- 1. generate source assets (the "new information" an agent starts from) ----
const skyPng = await savePng('sky.png', (ctx, w, h) => {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#20335c');
  g.addColorStop(0.62, '#7a5a8c');
  g.addColorStop(1, '#f2a65a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}, 512, 512);

const sunPng = await savePng('sun.png', (ctx, w, h) => {
  const g = ctx.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.25, '#ffd98a');
  g.addColorStop(0.6, 'rgba(255,177,97,0.45)');
  g.addColorStop(1, 'rgba(255,177,97,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}, 160, 160);

const mountainsPng = await savePng('mountains.png', (ctx, w, h) => {
  ctx.fillStyle = '#3a3550';
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(0, h * 0.55);
  ctx.lineTo(w * 0.18, h * 0.12);
  ctx.lineTo(w * 0.34, h * 0.5);
  ctx.lineTo(w * 0.52, h * 0.05);
  ctx.lineTo(w * 0.72, h * 0.55);
  ctx.lineTo(w, h * 0.25);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#1c1a2e';
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(0, h * 0.8);
  ctx.lineTo(w * 0.22, h * 0.38);
  ctx.lineTo(w * 0.45, h * 0.85);
  ctx.lineTo(w * 0.63, h * 0.45);
  ctx.lineTo(w * 0.85, h * 0.9);
  ctx.lineTo(w, h * 0.65);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
}, 512, 256);

// mask semantics: white = adjustment applies. Vignette = darken EDGES, so
// black center (protect) → white rim (apply).
const vignettePng = await savePng('vignette.png', (ctx, w, h) => {
  const g = ctx.createRadialGradient(w / 2, h / 2, w * 0.2, w / 2, h / 2, w * 0.74);
  g.addColorStop(0, '#000000');
  g.addColorStop(0.5, '#404040');
  g.addColorStop(1, '#ffffff');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}, 512, 512);

// ---- 2. scaffold project ----
mkdirSync(resolve(projectDir, 'images'), { recursive: true });
const manifest: Manifest = {
  format: FORMAT_ID, version: FORMAT_VERSION,
  canvas: { width: 512, height: 512 }, layers: [],
};
writeFileSync(resolve(projectDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

// ---- 3. the agent script: one ops batch builds the whole composite ----
const ops: Op[] = [
  { op: 'addLayer', imageSource: skyPng, layer: { id: 'sky', name: 'Sky gradient', kind: 'image', transform: { x: 0, y: 0, width: 512, height: 512 } } },
  { op: 'addLayer', imageSource: sunPng, layer: { id: 'sun', name: 'Sun glow', kind: 'image', blendMode: 'screen', transform: { x: 176, y: 96, width: 160, height: 160 } } },
  { op: 'addLayer', imageSource: mountainsPng, layer: { id: 'mountains', name: 'Ridges', kind: 'image', transform: { x: 0, y: 256, width: 512, height: 256 } } },
  { op: 'addLayer', layer: { id: 'contrast', name: 'S-curve', kind: 'adjustment', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 64, y: 44 }, { x: 192, y: 192 }, { x: 255, y: 255 }] } } },
  { op: 'addLayer', layer: { id: 'vignette', name: 'Edge darkening', kind: 'adjustment', opacity: 0.85, adjustment: { type: 'exposure', exposure: -1.4 } } },
  { op: 'setMask', id: 'vignette', source: vignettePng },
];
writeFileSync(resolve(root, 'demo', 'ops.json'), JSON.stringify(ops, null, 2) + '\n', 'utf8'); // keep the script as an artifact
console.log('\napply ops:', JSON.stringify(applyOps(projectDir, ops)));

// ---- 4. render + probe (objective verification, no vision model) ----
const project = loadProject(projectDir);
const png = await renderProjectPng(project);
writeFileSync(resolve(root, 'demo', 'sunset.png'), png);
console.log(`render demo/sunset.png (${png.byteLength} bytes)`);

const probed = await probeProject(projectDir, {
  points: [{ x: 256, y: 90 }, { x: 20, y: 20 }],
  regions: [{ x: 0, y: 0, w: 512, h: 512 }],
});
console.log('probe:', JSON.stringify(probed, null, 2));
