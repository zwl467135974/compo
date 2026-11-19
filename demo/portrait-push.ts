import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
await applyOps(root, [{ op: 'replaceImage', id: 'line-art', source: 'demo/genesis-face/outline-solo.png' }]);
writeFileSync(root + '/render.png', await renderProjectPng(loadProject(root)));
console.log('pushed');
