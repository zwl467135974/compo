import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
await applyOps(root, [
  { op: 'updateLayer', id: 'line-art', patch: { opacity: 0.5, name: '线稿 L1（代码稿·参考）' } },
  { op: 'addLayer', layer: { id: 'owner-fixes', kind: 'image', name: '自由修正（在这层画）' } },
]);
writeFileSync(root + '/render.png', await renderProjectPng(loadProject(root)));
console.log('layers:', loadProject(root).manifest.layers.map((l) => l.id + '(' + (l.opacity ?? 1) + ')').join(' '));
