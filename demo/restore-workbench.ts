import { applyOps } from '../src/ops.js';
await applyOps('demo/portrait.compo', [
  { op: 'updateLayer', id: 'photo-ref', patch: { visible: false } },
  { op: 'updateLayer', id: 'line-art', patch: { visible: true } },
]);
console.log('workbench state restored');
