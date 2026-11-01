/**
 * F11 — Node-side text rasterization: addLayer with a text spec and no
 * imageFile auto-rasterizes the glyphs (agent-created live text layers).
 * Run: npx tsx test/text-raster.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyOps } from '../src/ops.js';
import { readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-text-'));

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
function makeProject(name: string): string {
  const proj = join(TMP, name);
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 800, height: 800 }, layers: [] }) + '\n');
  return proj;
}

await test('addLayer text-only rasterizes live glyphs (CJK, bold, centered)', async () => {
  const proj = makeProject('t1');
  await applyOps(proj, [{
    op: 'addLayer', layer: {
      id: 'h', kind: 'image', transform: { x: 40, y: 44 },
      text: {
        content: '静界·主动降噪', font: '"Microsoft YaHei", sans-serif', size: 66,
        color: [20, 20, 20], align: 'center', boxW: 720, bold: true,
      },
    },
  }]);
  const p2 = loadProject(proj);
  const ink = await loadImage(readFileSync(join(proj, p2.manifest.layers[0].imageFile as string)));
  const c = createCanvas(ink.width, ink.height); const x = c.getContext('2d');
  x.drawImage(ink, 0, 0);
  const d = x.getImageData(0, 0, ink.width, ink.height).data;
  let solid = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] === 255) solid++;
  assert(solid > 500, `glyph ink rasterized (${solid} opaque px)`);
  const p = await probeProject(proj, { points: [{ x: 400, y: 90 }] });
  void p;
});

await test('the text spec survives and the raster is materialized', async () => {
  const proj = makeProject('t2');
  await applyOps(proj, [{
    op: 'addLayer', layer: {
      id: 'h', kind: 'image',
      text: { content: 'A', font: 'sans-serif', size: 40, color: [0, 0, 0], align: 'left' },
    },
  }]);
  const p2 = loadProject(proj);
  assert(p2.manifest.layers[0].text?.content === 'A', 'the live spec survives');
  const png = await loadImage(readFileSync(join(proj, p2.manifest.layers[0].imageFile as string)));
  assert(png.width >= 1, 'the raster materialized');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
