/**
 * 笔画库 (T22): the addStrokes op appends stroke records through applyOps
 * (validation + the 10 000 combined cap + version bump), and the appended
 * records RENDER through the native engine — the round trip (append → native
 * apply of the same records as strokePath → pixel equality with a direct
 * render) is the strokes-as-data gate.
 * Run: npx tsx test/addstrokes.test.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const TMP = mkdtempSync(join(tmpdir(), 'compo-addstr-'));
const PROJ = join(TMP, 'proj');
const NATIVE = join(process.cwd(), 'engine-rs', 'target', 'release', 'compo-rs.exe');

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

function makeProject(): void {
  mkdirSync(join(PROJ, 'images'), { recursive: true });
  const cv = createCanvas(64, 64);
  const blank = cv.toBuffer('image/png');
  writeFileSync(join(PROJ, 'images', 'l.png'), blank);
  writeFileSync(join(PROJ, 'images', 'b.png'), blank);
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 13, canvas: { width: 64, height: 64 },
    layers: [
      { id: 'l', kind: 'image', name: 'paint', imageFile: 'images/l.png' },
      { id: 'b', kind: 'image', name: 'b', imageFile: 'images/b.png' },
    ],
  }) + '\n');
}

const run = (ops: unknown[]): void => {
  const opsPath = join(TMP, `ops-${Math.random()}.json`);
  writeFileSync(opsPath, JSON.stringify(ops));
  const r = spawnSync(NATIVE, ['apply', PROJ, opsPath], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`native apply failed: ${r.stderr || r.stdout}`);
};

const strokes = [
  { brush: { size: 20, hardness: 1, spacing: 0.05, color: [0, 0, 0, 1] }, points: [{ x: 10, y: 32 }, { x: 22, y: 32 }, { x: 34, y: 32 }], seed: 7 },
  { brush: { size: 12, hardness: 1, spacing: 0.05, color: [255, 0, 0, 1] }, points: [{ x: 40, y: 32 }, { x: 52, y: 32 }], seed: 9 },
];

await test('addStrokes appends through applyOps (validation + cap)', async () => {
  makeProject();
  await applyOps(PROJ, [{ op: 'addStrokes', id: 'l', strokes }]);
  const m = JSON.parse(readFileSync(join(PROJ, 'manifest.json'), 'utf8'));
  assert(m.layers[0].strokes.length === 2, 'two records appended');
  assert(m.version === 13, 'version stays 13');
  // the combined cap: pre-fill 9998 then append 3 more → refused
  const fill = Array.from({ length: 9998 }, (_, i) => ({ brush: strokes[0].brush, points: strokes[0].points, seed: i }));
  let threw = '';
  try {
    await applyOps(PROJ, [{ op: 'addStrokes', id: 'l', strokes: [...fill, ...strokes] }]);
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(threw.includes('10_000'), `combined cap enforced, got: ${threw}`);
  // bad records refused
  threw = '';
  try {
    await applyOps(PROJ, [{ op: 'addStrokes', id: 'l', strokes: [{ points: [{ x: 1, y: 1 }] }] }]);
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(threw.includes('brush'), 'missing brush refused');
});

await test('appended records render through the native engine (replay parity)', async () => {
  makeProject();
  // A: addStrokes (data op) then render the same records via strokePath
  await applyOps(PROJ, [{ op: 'addStrokes', id: 'l', strokes }]);
  run(strokes.map((st) => ({ op: 'strokePath', id: 'l', brush: st.brush, points: st.points, seed: st.seed })));
  assert(existsSync(join(PROJ, 'images', 'l.png')), 'raster written');
  // B: the second layer (fresh raster) painted DIRECTLY with the same
  // strokePath ops
  const cvb = createCanvas(64, 64);
  writeFileSync(join(PROJ, 'images', 'b.png'), cvb.toBuffer('image/png'));
  run(strokes.map((st) => ({ op: 'strokePath', id: 'b', brush: st.brush, points: st.points, seed: st.seed })));
  const a = readFileSync(join(PROJ, 'images', 'l.png'));
  const b = readFileSync(join(PROJ, 'images', 'b.png'));
  assert(a.equals(b), 'append+replay raster == direct raster (strokes-as-data holds)');
  void NATIVE;
});

const results = `${passed} passed, ${failed} failed`;
console.log(`addstrokes: ${results}`);
if (failed > 0) process.exit(1);
rmSync(TMP, { recursive: true, force: true });
