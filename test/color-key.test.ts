/**
 * setMask keyColor (F4, the agent-surface magic wand) — px within Chebyshev
 * tolerance of the key color conceal, everything else reveals; invert flips;
 * the uniform-bg one-click cutout.
 * Run: npx tsx test/color-key.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-key-'));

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
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 100, height: 100 }, layers: [] }) + '\n');
  const cv = createCanvas(100, 100);
  const x = cv.getContext('2d');
  x.fillStyle = '#808080'; x.fillRect(0, 0, 100, 100); // gray bg
  x.fillStyle = '#cc2222'; x.fillRect(20, 20, 60, 60); // red subject
  x.fillStyle = '#707070'; x.fillRect(0, 60, 30, 40); // mid-gray patch (16 from the key)
  // the import source lives OUTSIDE the project at an absolute path — the
  // loader resolves imageSource against the CWD (the tests run from the repo
  // root), and the path jail accepts it once resolved
  writeFileSync(join(TMP, name + '.png'), cv.toBuffer('image/png'));
  return proj;
}
async function addLayer(proj: string, name: string): Promise<void> {
  await applyOps(proj, [{
    op: 'addLayer', layer: { id: 'photo', kind: 'image' },
    imageSource: join(TMP, name + '.png'),
  }]);
}

await test('keyColor: the keyed bg conceals, the subject reveals', async () => {
  const proj = makeProject('key1');
  await addLayer(proj, "key1");
  await applyOps(proj, [{ op: 'setMask', id: 'photo', keyColor: [128, 128, 128], keyTolerance: 20 }]);
  const p = await probeProject(proj, { points: [{ x: 5, y: 5 }, { x: 50, y: 50 }] });
  assert(p.points[0].a === 0, `keyed bg concealed, got alpha ${p.points[0].a}`);
  assert(p.points[1].a === 255, `subject kept, got alpha ${p.points[1].a}`);
});

await test('keyColor invert: the keyed color reveals, the rest conceals', async () => {
  const proj = makeProject('key2');
  await addLayer(proj, "key2");
  await applyOps(proj, [{ op: 'setMask', id: 'photo', keyColor: [204, 34, 34], keyTolerance: 30, invert: true }]);
  const p = await probeProject(proj, { points: [{ x: 50, y: 50 }, { x: 5, y: 5 }] });
  assert(p.points[0].a === 255, `the keyed subject revealed on invert, got ${p.points[0].a}`);
  assert(p.points[1].a === 0, `the bg concealed on invert, got ${p.points[1].a}`);
});

await test('tolerance gates the key', async () => {
  const proj = makeProject('key3');
  await addLayer(proj, "key3");
  await applyOps(proj, [{ op: 'setMask', id: 'photo', keyColor: [128, 128, 128], keyTolerance: 1 }]);
  const keep = await probeProject(proj, { points: [{ x: 10, y: 80 }] });
  assert(keep.points[0].a === 255, `tol 1 keeps the dist-16 patch, got alpha ${keep.points[0].a}`);
  await applyOps(proj, [{ op: 'setMask', id: 'photo', keyColor: [128, 128, 128], keyTolerance: 20 }]);
  const keyed = await probeProject(proj, { points: [{ x: 10, y: 80 }] });
  assert(keyed.points[0].a === 0, `tol 20 keys the dist-16 patch, got alpha ${keyed.points[0].a}`);
});

await test('exactly-one-of rule extends to keyColor', async () => {
  const proj = makeProject('key4');
  await addLayer(proj, "key4");
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'setMask', id: 'photo', fill: [{ shape: 'rect', x: 0, y: 0, width: 10, height: 10, color: '#ffffff' }], keyColor: [128, 128, 128] }]);
  } catch { threw = true; }
  assert(threw, 'keyColor + fill together refused');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
