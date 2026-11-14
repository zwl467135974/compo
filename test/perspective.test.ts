/**
 * 透视助手 (T13): the setPerspective op round-trips on a real project
 * (validation refuses wrong VP counts / non-finite coords, null strips),
 * the snap math projects onto the nearest VP ray, and the overlay geometry
 * emits the horizon plus corner rays.
 * Run: npx tsx test/perspective.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { snapToAssistant, assistantRays } from '../editor/src/perspective.js';
import type { PerspectiveAssist } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const TMP = mkdtempSync(join(tmpdir(), 'compo-persp-'));
const proj = join(TMP, 'p');
mkdirSync(join(proj, 'images'), { recursive: true });
writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
  { format: 'compo-project', version: 13, canvas: { width: 400, height: 300 }, layers: [{ id: 'bg', kind: 'image', imageFile: 'images/bg.png' }] }) + '\n');
writeFileSync(join(proj, 'images', 'bg.png'), Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAQMAAAD+wSzOAAAABlBMVEX///+/v7+jQaYgAAAADUlEQVQImWNgYPh/YAAEEgE/6QKpSAAAAABJRU5ErkJggg==', 'base64'));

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

await test('setPerspective round-trips and null strips', async () => {
  const assist: PerspectiveAssist = {
    mode: 'two',
    horizon: 150,
    vanishingPoints: [{ x: 100, y: 150 }, { x: 300, y: 150 }],
  };
  await applyOps(proj, [{ op: 'setPerspective', perspective: assist }]);
  const m = JSON.parse(readFileSync(join(proj, 'manifest.json'), 'utf8'));
  assert(m.perspective && m.perspective.mode === 'two' && m.perspective.vanishingPoints.length === 2, 'perspective persisted');
  assert(m.version === 13, 'additive aid: no version bump');
  // the loader accepts it
  const loaded = await loadProject(proj);
  assert(loaded.manifest.perspective?.horizon === 150, 'loader keeps the field');
  await applyOps(proj, [{ op: 'setPerspective', perspective: null }]);
  const m2 = JSON.parse(readFileSync(join(proj, 'manifest.json'), 'utf8'));
  assert(m2.perspective === undefined, 'null strips');
});

await test('setPerspective validation refuses bad configs', async () => {
  const oneVPforTwo: PerspectiveAssist = { mode: 'two', horizon: 0, vanishingPoints: [{ x: 1, y: 1 }] };
  await assertRejects([{ op: 'setPerspective', perspective: oneVPforTwo }], 'needs exactly 2');
  const nonFinite: PerspectiveAssist = { mode: 'one', horizon: Number.NaN, vanishingPoints: [{ x: 5, y: 5 }] };
  await assertRejects([{ op: 'setPerspective', perspective: nonFinite }], 'finite');
  const tooFar: PerspectiveAssist = { mode: 'one', horizon: 0, vanishingPoints: [{ x: 2e6, y: 0 }] };
  await assertRejects([{ op: 'setPerspective', perspective: tooFar }], '±1e6');
});
async function assertRejects(ops: unknown[], msgPart: string): Promise<void> {
  let threw: string | null = null;
  try {
    await applyOps(proj, ops as Parameters<typeof applyOps>[1]);
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(threw && threw.includes(msgPart), `expected rejection containing "${msgPart}", got: ${threw ?? 'nothing'}`);
}

await test('snap projects onto the nearest VP ray through prev', () => {
  // two-point: VPs on the horizon; prev near the left VP's ray
  const assist: PerspectiveAssist = {
    mode: 'two',
    horizon: 100,
    vanishingPoints: [{ x: -400, y: 100 }, { x: 800, y: 100 }],
  };
  const prev = { x: 100, y: 140 };
  // a raw pointer point off the left ray — snapping pulls it ONTO it
  const p = { x: 120, y: 146 };
  const s = snapToAssistant(p, prev, assist);
  // the left VP ray through prev has direction (500, 40); the projection
  // removes the perpendicular error, so s sits on the VP→prev line
  const cross = (s.x - (-400)) * (prev.y - 100) - (s.y - 100) * (prev.x - (-400));
  assert(Math.abs(cross) < 1e-6, 'snapped point lies on the VP→prev line');
  assert(Math.hypot(p.x - s.x, p.y - s.y) < 10, 'snap moved the point only slightly');
  // no assist = identity
  const id = snapToAssistant(p, prev, null);
  assert(id.x === p.x && id.y === p.y, 'identity without an assist');
  // degenerate: pointer exactly on the VP — untouched
  const onVP = snapToAssistant({ x: -400, y: 100 }, { x: 0, y: 0 }, assist);
  assert(onVP.x === -400 && onVP.y === 100, 'degenerate ray leaves the point');
});

await test('overlay rays: horizon + four corner rays per VP', () => {
  const assist: PerspectiveAssist = {
    mode: 'three',
    horizon: 50,
    vanishingPoints: [{ x: 0, y: 50 }, { x: 200, y: 50 }, { x: 100, y: -80 }],
  };
  const rays = assistantRays(assist, 200, 100);
  assert(rays.length === 1 + 4 * 3, 'horizon + 4 rays per VP');
  // the horizon is the first segment at y=50
  assert(rays[0][0][1] === 50 && rays[0][1][1] === 50, 'horizon first');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`perspective: ${results}`);
if (failed > 0) process.exit(1);
rmSync(TMP, { recursive: true, force: true });
