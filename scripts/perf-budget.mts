/** P3.3 budget probe (paint-direction): an 8K canvas + a 300px v2 brush —
 *  the headless rasterization cost of the worst common case. Run:
 *  npx tsx scripts/perf-budget.mts */
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'compo-perf-'));
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: 8192, height: 8192 }, layers: [] }));
mkdirSync(join(dir, 'images'), { recursive: true });
const t0 = performance.now();
await applyOps(dir, [{ op: 'addLayer', layer: { id: 'l', kind: 'image' } }]);
const t1 = performance.now();
await applyOps(dir, [{
  op: 'strokePath', id: 'l', seed: 5,
  brush: { size: 300, hardness: 0.8, color: [40, 40, 40], spacing: 0.05 },
  points: [{ x: 500, y: 4096 }, { x: 7600, y: 4096 }],
}] as never);
const t2 = performance.now();
console.log(`8K blank layer: ${(t1 - t0).toFixed(0)} ms`);
console.log(`300px brush across 7100px: ${(t2 - t1).toFixed(0)} ms (${((t2 - t1)).toFixed(0)} ms headless)`);
rmSync(dir, { recursive: true, force: true });
