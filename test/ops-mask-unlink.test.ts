/**
 * setMask unlink (maskPlacement) — the op-side surface of the v3 unlinked
 * mask: presence of a placement rect unlinks, the mask keeps its own
 * document-space window, and a v2 file is bumped so old readers reject it
 * loudly instead of stretching the mask back into the layer box.
 * Run: npx tsx test/ops-mask-unlink.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-unlink-'));

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

await test('setMask with maskPlacement unlinks, bumps v3, and gates by the placement window', async () => {
  const proj = join(TMP, 'proj');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 1, canvas: { width: 32, height: 32 }, layers: [] }) + '\n');

  const cv = createCanvas(32, 32);
  cv.getContext('2d').fillStyle = '#ff0000';
  cv.getContext('2d').fillRect(0, 0, 32, 32);
  const src = join(TMP, 'red.png');
  writeFileSync(src, cv.toBuffer('image/png'));

  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'px', kind: 'image' }, imageSource: src }]);
  await applyOps(proj, [{
    op: 'setMask', id: 'px',
    fill: [{ shape: 'rect', x: 0, y: 0, width: 32, height: 32, color: '#ffffff' }],
    maskPlacement: { x: 4, y: 4, width: 16, height: 16 },
  }]);

  const p = loadProject(proj);
  const mask = p.manifest.layers[0].mask!;
  assert(mask.linked === true, 'linked stays the v1 literal');
  assert(mask.maskLinked === false, 'maskLinked false records the unlink');
  assert(mask.maskPlacement?.x === 4 && mask.maskPlacement?.width === 16, 'placement persisted');
  assert(p.manifest.version >= 3, `version bumped to ${p.manifest.version} (v2 readers reject loudly)`);

  // the full-canvas white mask squeezed into the 16×16 window reveals exactly
  // that window of the red layer — the unlink's whole point
  const probe = await probeProject(proj, { points: [{ x: 2, y: 2 }, { x: 12, y: 12 }, { x: 30, y: 30 }] });
  assert(probe.points[0].a === 0, `outside window hidden (a=${probe.points[0].a})`);
  assert(probe.points[1].r === 255 && probe.points[1].g === 0, `inside window red (${probe.points[1].r},${probe.points[1].g})`);
  assert(probe.points[2].a === 0, `far corner hidden (a=${probe.points[2].a})`);
});

await test('plain setMask stays linked; bad placement throws and changes nothing', async () => {
  const proj = join(TMP, 'linked');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 16, height: 16 }, layers: [] }) + '\n');

  const cv = createCanvas(16, 16);
  cv.getContext('2d').fillStyle = '#00ff00';
  cv.getContext('2d').fillRect(0, 0, 16, 16);
  const src = join(TMP, 'green.png');
  writeFileSync(src, cv.toBuffer('image/png'));

  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'g', kind: 'image' }, imageSource: src }]);
  await applyOps(proj, [{
    op: 'setMask', id: 'g',
    fill: [{ shape: 'ellipse', x: 0, y: 0, width: 16, height: 16, color: '#ffffff' }],
  }]);
  let mask = loadProject(proj).manifest.layers[0].mask!;
  assert(mask.maskLinked === undefined && mask.maskPlacement === undefined, 'no unlink fields without maskPlacement');

  let threw = false;
  try {
    await applyOps(proj, [{
      op: 'setMask', id: 'g',
      fill: [{ shape: 'rect', x: 0, y: 0, width: 16, height: 16, color: '#ffffff' }],
      maskPlacement: { x: 0, y: 0, width: 0, height: 16 },
    }]);
  } catch {
    threw = true;
  }
  assert(threw, 'zero-width placement rejected');
  mask = loadProject(proj).manifest.layers[0].mask!;
  assert(mask.maskLinked === undefined, 'atomicity: the failed batch left the mask linked');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
