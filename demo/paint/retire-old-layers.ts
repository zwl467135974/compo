// Retire the first colouring attempt's layers — the rectangular-patch stack
// (body-paint, paint-base, hair-detail, neck-paint, face-zones, ear-paint)
// that demo/paint/* replaces. Removes the layers through ops, then deletes
// the image files that no layer references any more.
// Usage: npx tsx demo/paint/retire-old-layers.ts
import { applyOps } from '../../src/ops.js';
import { loadProject } from '../../src/loader.js';
import type { Op } from '../../src/ops.js';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { loadProject as _lp } from '../../src/loader.js';
const root = 'demo/portrait.compo';
const OLD = ['body-paint', 'paint-base', 'hair-detail', 'neck-paint', 'face-zones', 'ear-paint'];
const before = loadProject(root);
const have = before.manifest.layers.filter((l) => OLD.includes(l.id));
if (have.length) {
  const ops: Op[] = [
    ...have.map((l) => ({ op: 'removeLayer' as const, id: l.id })),
    { op: 'updateLayer', id: 'photo-ref', patch: { visible: false } },
    { op: 'updateLayer', id: 'line-art', patch: { visible: true } },
  ];
  await applyOps(root, ops);
  console.log('removed layers:', have.map((l) => l.id).join(', '));
} else console.log('no old layers left');
// which files are still referenced?
const m = JSON.parse(readFileSync(root + '/manifest.json', 'utf8')) as { layers: Array<Record<string, unknown>> };
const referenced = new Set<string>();
for (const l of m.layers) {
  if (typeof l.imageFile === 'string') referenced.add(l.imageFile.replace(/^images\//, ''));
  const mask = l.mask as { file?: string } | undefined;
  if (mask?.file) referenced.add(mask.file.replace(/^images\//, ''));
}
const candidates = ['body-paint.png', 'paint-base.png', 'paint-base.mask.png', 'hair-detail.png', 'neck-paint.png', 'face-zones.png', 'ear-paint.fill.png', 'ear-paint.mask.png', 'ear-paint.png'];
for (const f of candidates) {
  const p = `${root}/images/${f}`;
  if (!existsSync(p)) continue;
  if (referenced.has(f)) { console.log('kept (still referenced):', f); continue; }
  rmSync(p);
  console.log('deleted', f);
}
void readdirSync; void _lp;
console.log('layers now:', loadProject(root).manifest.layers.map((l) => l.id).join(' | '));
