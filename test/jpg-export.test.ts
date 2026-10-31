/**
 * RGB JPEG render export (-o out.jpg) — the 白底图 listing-deliverable
 * format: alpha composites over white, --quality carries through, the
 * result decodes as an 800×800 JPEG with white where the composite was
 * transparent and the subject colors intact.
 * Run: npx tsx test/jpg-export.test.ts
 */
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectJpg } from '../src/render.js';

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

const TMP = join(tmpdir(), `compo-jpg-test-${Date.now()}`);
mkdirSync(join(TMP, 'proj'), { recursive: true });
writeFileSync(join(TMP, 'proj', 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 3, canvas: { width: 800, height: 800 }, layers: [],
}));

async function pngBytes(w: number, h: number, draw: (x: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void): Promise<Buffer> {
  const c = createCanvas(w, h);
  const x = c.getContext('2d');
  draw(x);
  return Buffer.from(await c.encode('png'));
}

await test('jpg render: alpha flattens over white, quality respected', async () => {
  // raw "product": a red square with a transparent surround, 1200×800
  writeFileSync(join(TMP, 'raw.png'), await pngBytes(1200, 800, (x) => {
    x.fillStyle = '#c0392b';
    x.fillRect(200, 100, 500, 600);
  }));
  writeFileSync(join(TMP, 'proj', 'ops.json'), JSON.stringify([
    { op: 'addLayer', layer: { id: 'subject', kind: 'image' }, imageSource: join(TMP, 'raw.png') },
  ]));
  await applyOps(join(TMP, 'proj'), JSON.parse(readFileSync(join(TMP, 'proj', 'ops.json'), 'utf8')));
  const project = loadProject(join(TMP, 'proj'));

  const jpg = await renderProjectJpg(project, 95);
  assert(jpg[0] === 0xff && jpg[1] === 0xd8, 'output is a JPEG (magic FFD8)');

  const img = await loadImage(jpg);
  assert(img.width === 800 && img.height === 800, `decoded ${img.width}x${img.height}, want 800×800`);

  const c = createCanvas(img.width, img.height);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  const corner = x.getImageData(4, 4, 1, 1).data;   // was transparent
  assert(corner[0] >= 250 && corner[1] >= 250 && corner[2] >= 250,
    `transparent corner flattened to white, got ${corner[0]},${corner[1]},${corner[2]}`);
  const inSubject = x.getImageData(300, 300, 1, 1).data; // inside the red square
  assert(inSubject[0] > 140 && inSubject[1] < 100, `subject color survives, got ${inSubject[0]},${inSubject[1]},${inSubject[2]}`);
});

await test('lower quality yields a smaller file (quality knob works)', async () => {
  writeFileSync(join(TMP, 'raw.png'), await pngBytes(400, 400, (x) => {
    const g = x.createLinearGradient(0, 0, 400, 400);
    g.addColorStop(0, '#111111'); g.addColorStop(1, '#eeeeee');
    x.fillStyle = g; x.fillRect(0, 0, 400, 400);
  }));
  writeFileSync(join(TMP, 'proj2'), '');
  rmSync(join(TMP, 'proj2'));
  mkdirSync(join(TMP, 'proj2'), { recursive: true });
  writeFileSync(join(TMP, 'proj2', 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3, canvas: { width: 800, height: 800 }, layers: [],
  }));
  writeFileSync(join(TMP, 'proj2', 'ops.json'), JSON.stringify([
    { op: 'addLayer', layer: { id: 'subject', kind: 'image' }, imageSource: join(TMP, 'raw.png') },
  ]));
  await applyOps(join(TMP, 'proj2'), JSON.parse(readFileSync(join(TMP, 'proj2', 'ops.json'), 'utf8')));
  const project = loadProject(join(TMP, 'proj2'));
  const q95 = await renderProjectJpg(project, 95);
  const q40 = await renderProjectJpg(project, 40);
  assert(q40.byteLength < q95.byteLength, `q40 (${q40.byteLength}B) should be smaller than q95 (${q95.byteLength}B)`);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
rmSync(TMP, { recursive: true, force: true });
