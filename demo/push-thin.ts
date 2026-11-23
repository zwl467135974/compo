import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { writeFileSync } from 'node:fs';
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: 'demo/genesis-face/line-art-thin.png' }]);
const png = await renderProjectPng(loadProject('demo/portrait.compo'));
writeFileSync('demo/genesis-face/coloring-thin-full.png', png);
console.log('thinned line art pushed + rendered');
