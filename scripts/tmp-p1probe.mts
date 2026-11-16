import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'p1probe-'));
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: 300, height: 200 }, layers: [] }));
mkdirSync(join(dir, 'images'), { recursive: true });
await applyOps(dir, [{ op: 'addLayer', layer: { id: 'w', kind: 'image' } }]);
await applyOps(dir, [{ op: 'addLayer', layer: { id: 't', kind: 'image' } }]);
await applyOps(dir, [{ op: 'strokePath', id: 'w', seed: 5,
  brush: { size: 44, hardness: 1, color: [60, 60, 200], spacing: 0.05, wetEdges: true },
  points: [{ x: 60, y: 100 }, { x: 240, y: 100 }] }] as never);
await applyOps(dir, [{ op: 'strokePath', id: 't', seed: 5,
  brush: { size: 60, hardness: 0.6, color: [90, 90, 90], spacing: 0.05,
    texture: { enabled: true, depth: 0.6, pattern: { procedural: { style: 'noise', size: 64, seed: 3 } } } },
  points: [{ x: 60, y: 100 }, { x: 240, y: 100 }] }] as never);
for (const id of ['w', 't']) {
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const layer = m.layers.find((l: any) => l.id === id);
  const img = await (await import('@napi-rs/canvas')).loadImage(join(dir, layer.imageFile));
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
  console.log(`--- ${id} column x=150 (y:alpha r g b):`);
  for (let y = 70; y <= 130; y += 4) {
    const p = (y * img.width + 150) * 4;
    console.log(`  y${y}: a=${d[p + 3]} rgb=${d[p]},${d[p + 1]},${d[p + 2]}`);
  }
}
rmSync(dir, { recursive: true, force: true });
