/**
 * Genesis stage ①+② vs a REAL front-facing ID photo — the honest
 * side-by-side the owner asked for. The real photo (证件照式, symmetric,
 * even studio lighting, 瓜子脸) goes in slot 1; slot 2 is the construction
 * (①); slot 3 is the value render (②). All three at the same head box so
 * every proportion/feature/value difference is directly comparable.
 * Run: npx tsx scripts/genesis-face-compare.ts
 */
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

const DIR = resolve('demo', 'genesis-face');
const BW = 236;
const BH = 299;
const CW = BW * 3 + 80;
const CH = BH + 140;

rmSync(join(DIR, 'compare'), { recursive: true, force: true });
mkdirSync(join(DIR, 'compare', 'images'), { recursive: true });
// stage the real ID photo into the project's images/
const realSrc = 'C:/Users/GA/.zcode/cli/image-cache/sess_d4c7da6b-61c4-4600-869b-72589d5ca64a/image-43247172e44389dd1272639c0f764277.png';
writeFileSync(join(DIR, 'compare', 'images', 'real-id.png'), readFileSync(realSrc));
const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));
const dt = reading.derivedTemplate;
writeFileSync(join(DIR, 'compare', 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 10, canvas: { width: CW, height: CH }, layers: [],
}));
await applyOps(join(DIR, 'compare'), [
  { op: 'addLayer', layer: { id: 'real', kind: 'image', name: '真人 ID 照', transform: { x: 30, y: 80 } }, imageSource: join(DIR, 'compare', 'images', 'real-id.png') },
  { op: 'faceTemplate', x: 40 + BW, y: 80, w: BW, h: BH, turn: 0, lightDeg: 0, mode: 'both', name: '①构造', maxHalfRatio: dt.maxHalfRatio, rowRatios: dt.rows, outlineAnchors: dt.outlineAnchors },
  { op: 'faceTemplate', x: 50 + BW * 2, y: 80, w: BW, h: BH, turn: 0, lightDeg: 90, elev: 40, ambient: 0.62, mode: 'render', name: '②明暗', maxHalfRatio: dt.maxHalfRatio, rowRatios: dt.rows, outlineAnchors: dt.outlineAnchors },
  { op: 'addLayer', layer: { id: 'cap', kind: 'image', name: '标注',
      text: { content: '真人 ID  |  ① Loomis 构造  |  ② 明暗渲染    —  同比例对照', font: '"Microsoft YaHei", sans-serif', size: 18, color: [90, 82, 70], align: 'center' } } },
  { op: 'alignLayers', ids: ['cap'], to: 'canvas', edge: 'hcenter' },
  { op: 'updateLayer', id: 'cap', patch: { transform: { y: BH + 100 } } },
]);
const out = await renderProjectPng(loadProject(join(DIR, 'compare')));
writeFileSync(join(DIR, 'compare.png'), out);
console.log('shipped demo/genesis-face/compare.png', out.length, 'bytes');
