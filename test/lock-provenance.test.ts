/**
 * Locks that bind and provenance (the iteration list's 3.5).
 * The lock used to be advisory on the agent's surface: thirteen brush-type
 * ops respected it and everything else walked through, and nothing recorded
 * whose work a layer held. Now every op that rewrites a locked layer
 * refuses unless the op says `force`, and a layer that is — or may be — the
 * owner's refuses to be rewritten whole; a layer with no record at all
 * (every layer of a document older than provenance) is protected too — the
 * guard fails closed. The record is additive: no stamp moves a version.
 * Run: npx tsx test/lock-provenance.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-lock-'));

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

const W = 32, H = 32;
function solid(file: string, colour: string): string {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = colour;
  cx.fillRect(0, 0, W, H);
  const path = join(TMP, file);
  writeFileSync(path, cv.toBuffer('image/png'));
  return path;
}
const RED = solid('red.png', '#ff0000');
const BLUE = solid('blue.png', '#0000ff');

function fresh(name: string, version = 8): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version, canvas: { width: W, height: H }, layers: [] }) + '\n');
  return proj;
}
const layerOf = (proj: string, id: string): Record<string, unknown> =>
  loadProject(proj).manifest.layers.find((l) => l.id === id) as unknown as Record<string, unknown>;

/** the op is refused, nothing changes, and the message says why and the two ways out */
async function refused(proj: string, op: Op, want: string): Promise<void> {
  const before = readFileSync(join(proj, 'manifest.json'), 'utf8');
  let msg = '';
  try {
    await applyOps(proj, [op]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes(want), `wanted "${want}", got "${msg}"`);
  assert(msg.includes('force: true'), `the way out is named: ${msg}`);
  assert(readFileSync(join(proj, 'manifest.json'), 'utf8') === before, 'a refused op changes nothing');
}

await test('a locked layer refuses every op that rewrites it — pixels, mask, existence, place', async () => {
  const proj = fresh('locked');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: BLUE },
    { op: 'addLayer', layer: { id: 'art', kind: 'image' }, imageSource: RED },
    { op: 'addLayer', layer: { id: 'lay', kind: 'image' }, imageSource: RED },
    { op: 'updateLayer', id: 'art', patch: { locked: true } },
  ]);
  for (const [op, want] of [
    [{ op: 'removeLayer', id: 'art' }, 'refuses being removed'],
    [{ op: 'replaceImage', id: 'art', fill: { width: 4, height: 4 } }, 'changes to its pixels'],
    [{ op: 'setMask', id: 'art', fill: [{ shape: 'rect', x: 0, y: 0, width: 8, height: 8 }] }, 'changes to its mask'],
    [{ op: 'clearMask', id: 'art' }, 'changes to its mask'],
    [{ op: 'refineMask', id: 'art', expand: 1 }, 'changes to its mask'],
    [{ op: 'setMaskSource', id: 'art', sourceLayerId: 'bg' }, 'changes to its mask'],
    [{ op: 'paintGradient', id: 'art', from: { x: 0, y: 0 }, to: { x: 8, y: 8 } }, 'changes to its pixels'],
    [{ op: 'updateLayer', id: 'art', patch: { mask: { file: 'images/lay.mask.png', enabled: true, linked: true } } }, 'changes to its mask'],
    [{ op: 'updateLayer', id: 'art', patch: { strokes: [] } }, 'changes to its pixels'],
    [{ op: 'alignLayers', ids: ['art', 'bg'], to: 'canvas', edge: 'left' }, 'being moved'],
  ] as Array<[Op, string]>) {
    await refused(proj, { ...op, ...(op.op === 'replaceImage' ? { source: undefined } : {}) } as Op, want);
  }
  // importImage over the file a locked layer sits on, and replaceImage of a file it shares
  await applyOps(proj, [{ op: 'setMask', id: 'art', fill: [{ shape: 'rect', x: 0, y: 0, width: 8, height: 8 }] , force: true }]);
  await refused(proj, { op: 'importImage', as: 'art', source: BLUE }, 'is locked');
  // properties stay free — opacity, blend, and its own lock
  await applyOps(proj, [{ op: 'updateLayer', id: 'art', patch: { opacity: 0.5, name: 'renamed' } }]);
  assert(layerOf(proj, 'art').opacity === 0.5 && layerOf(proj, 'art').name === 'renamed', 'opacity and name change on a locked layer');
  await applyOps(proj, [{ op: 'updateLayer', id: 'art', patch: { locked: null } }]);
  assert(!('locked' in layerOf(proj, 'art')), 'and so does the lock itself');
});

await test('force: true on the op is the batch saying it meant it', async () => {
  const proj = fresh('force');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'art', kind: 'image', locked: true }, imageSource: RED },
    { op: 'setMask', id: 'art', fill: [{ shape: 'rect', x: 0, y: 0, width: 8, height: 8 }], force: true },
    { op: 'paintGradient', id: 'art', from: { x: 0, y: 0 }, to: { x: 8, y: 8 }, force: true },
    { op: 'removeLayer', id: 'art', force: true },
  ]);
  assert(loadProject(proj).manifest.layers.length === 0, 'the forced ops ran');
  // force is per op: the next op on a locked layer needs its own
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'two', kind: 'image', locked: true }, imageSource: RED }]);
  let msg = '';
  try {
    await applyOps(proj, [{ op: 'paintGradient', id: 'two', from: { x: 0, y: 0 }, to: { x: 4, y: 4 } }]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('is locked'), msg);
});

await test('provenance: ops stamp the layers they make and write, and the strokes they add', async () => {
  const proj = fresh('who', 3);
  const r = await applyOps(proj, [{ op: 'addLayer', layer: { id: 'art', kind: 'image' }, imageSource: RED }]);
  const m = loadProject(proj).manifest;
  assert(m.version === 3, `version ${m.version} — a stamp is additive and never moves the document's version`);
  assert(layerOf(proj, 'art').madeBy === 'agent' && layerOf(proj, 'art').touchedBy === undefined, JSON.stringify(layerOf(proj, 'art')));
  assert(r.receipts?.[0].madeBy === 'agent', 'the receipt carries it');
  await applyOps(proj, [{ op: 'paintGradient', id: 'art', from: { x: 0, y: 0 }, to: { x: 8, y: 8 } }]);
  assert(layerOf(proj, 'art').touchedBy === undefined, 'the agent writing to its own layer is no news');
  // the agent writing to a layer of the owner's is
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'theirs', kind: 'image', madeBy: 'owner' }, imageSource: BLUE },
    { op: 'paintGradient', id: 'theirs', from: { x: 0, y: 0 }, to: { x: 8, y: 8 } },
  ]);
  assert((layerOf(proj, 'theirs').touchedBy as string[]).join() === 'agent', 'written by the agent');
  // stroke records name who added them; a record that already says who keeps it
  const record = { brush: { size: 4, hardness: 0.5, spacing: 0.1 }, points: [{ x: 2, y: 2 }, { x: 6, y: 6 }], seed: 1 };
  await applyOps(proj, [
    { op: 'addStrokes', id: 'art', strokes: [record, { ...record, by: 'owner' }] },
  ]).catch((e: Error) => { throw new Error(`addStrokes: ${e.message}`); });
  const strokes = layerOf(proj, 'art').strokes as Array<Record<string, unknown>>;
  assert(strokes[0].by === 'agent' && strokes[1].by === 'owner', `records ${JSON.stringify(strokes.map((s) => s.by))}`);
});

await test('what the owner made is protected by default: whole rewrites refuse, painting does not', async () => {
  const proj = fresh('owner', 24);
  await applyOps(proj, [
    // the owner's layer, as the editor saves it
    { op: 'addLayer', layer: { id: 'mine', kind: 'image', madeBy: 'owner' }, imageSource: RED },
    // an agent layer the owner has painted on
    { op: 'addLayer', layer: { id: 'shared', kind: 'image', touchedBy: ['owner'] }, imageSource: RED },
    // an agent layer holding a stroke of the owner's
    { op: 'addLayer', layer: { id: 'strokes', kind: 'image' }, imageSource: RED },
    // a layer with no record at all — the state of every layer that predates the record
    { op: 'addLayer', layer: { id: 'old', kind: 'image' }, imageSource: RED, force: true },
    { op: 'updateLayer', id: 'old', patch: { madeBy: null } },
    // one stroke of the owner's, imported as a record that says so
    { op: 'addStrokes', id: 'strokes', strokes: [{ brush: { size: 4, hardness: 0.5, spacing: 0.1 }, points: [{ x: 2, y: 2 }, { x: 6, y: 6 }], seed: 3, by: 'owner' }] },
  ]);
  await applyOps(proj, [{ op: 'addPath', path: { id: 'box', name: 'box', subpaths: [
    { op: 'combine', points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }] },
  ] } }]);
  for (const id of ['mine', 'shared', 'strokes', 'old']) {
    await refused(proj, { op: 'removeLayer', id }, `layer "${id}"`);
    await refused(proj, { op: 'replaceImage', id, fill: { width: 4, height: 4 } }, 'would rewrite it whole');
    await refused(proj, { op: 'importImage', as: id, source: BLUE }, 'would rewrite it whole');
    await refused(proj, { op: 'setMask', id, fill: [{ shape: 'rect', x: 0, y: 0, width: 8, height: 8 }] }, 'would rewrite it whole');
    await refused(proj, { op: 'pathToMask', pathId: 'box', layerId: id }, 'would rewrite it whole');
    await refused(proj, { op: 'updateLayer', id, patch: { strokes: [] } }, 'would rewrite it whole');
    // the record is what protects it: re-attributing the layer is how protection would be lost
    await refused(proj, { op: 'updateLayer', id, patch: { madeBy: 'agent' } }, 'changing who it is recorded as');
    // painting onto it is the point of a shared layer — a stroke, a blur tool, a heal
    await applyOps(proj, [
      { op: 'paintGradient', id, from: { x: 0, y: 0 }, to: { x: 8, y: 8 } },
      { op: 'convStrokes', id, strokes: [{ tool: 'blur', points: [{ x: 2, y: 2 }, { x: 6, y: 6 }], size: 4, strength: 0.5 }] },
      { op: 'heal', id, region: { x: 0, y: 0, w: 4, h: 4 } },
    ]);
  }
  assert(loadProject(proj).manifest.layers.some((l) => l.id === 'mine'), 'still there');
  // the message says why
  let msg = '';
  try {
    await applyOps(proj, [{ op: 'removeLayer', id: 'shared' }]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('painted on by the owner'), msg);
  try {
    await applyOps(proj, [{ op: 'removeLayer', id: 'mine' }]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('made by the owner'), msg);
  try {
    await applyOps(proj, [{ op: 'setMask', id: 'strokes', fill: [{ shape: 'rect', x: 0, y: 0, width: 8, height: 8 }] }]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('holds strokes by the owner'), msg);
  try {
    await applyOps(proj, [{ op: 'removeLayer', id: 'old' }]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('carries no record of who made it') && msg.includes('compo_render'), `an unrecorded layer: ${msg}`);
  // a layer that is really the agent's is released by saying so once — with force, like every release
  await applyOps(proj, [{ op: 'updateLayer', id: 'old', patch: { madeBy: 'agent' }, force: true }]);
  await applyOps(proj, [{ op: 'removeLayer', id: 'old' }]);
  assert(!loadProject(proj).manifest.layers.some((l) => l.id === 'old'), "a layer recorded as the agent's is removed without force");
  // and the batch can still mean it
  await applyOps(proj, [{ op: 'removeLayer', id: 'strokes', force: true }]);
  assert(!loadProject(proj).manifest.layers.some((l) => l.id === 'strokes'), 'forced');
});

await test('the loader refuses a provenance it cannot read, and reads it at any version', async () => {
  const proj = fresh('bad');
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'art', kind: 'image' }, imageSource: RED }]);
  const file = join(proj, 'manifest.json');
  const good = JSON.parse(readFileSync(file, 'utf8'));
  const tries: Array<(m: typeof good) => void> = [
    (m) => { m.layers[0].madeBy = 'robot'; },
    (m) => { m.layers[0].touchedBy = ['owner', 'someone']; },
    (m) => { m.layers[0].touchedBy = 'owner'; },
    (m) => { m.layers[0].strokes = [{ brush: { size: 4 }, points: [{ x: 1, y: 1 }], seed: 1, by: 'bot' }]; },
  ];
  for (const [i, spoil] of tries.entries()) {
    const m = structuredClone(good);
    spoil(m);
    writeFileSync(file, JSON.stringify(m) + '\n');
    let threw = false;
    try {
      loadProject(proj);
    } catch {
      threw = true;
    }
    assert(threw, `case ${i} should not load`);
  }
  writeFileSync(file, JSON.stringify(good) + '\n');
  loadProject(proj);
  // additive: the same record is valid in a v1 document as in the newest one
  for (const version of [1, 13, 24]) {
    const m = structuredClone(good);
    m.version = version;
    m.layers[0].madeBy = 'owner';
    writeFileSync(file, JSON.stringify(m) + '\n');
    assert(loadProject(proj).manifest.layers[0].madeBy === 'owner', `a record loads at v${version}`);
  }
});

await test('a folder is removed with everything under it: a locked layer anywhere inside refuses the removal, and so does the owner\'s', async () => {
  // the guard reads the same closure the removal takes — until 2026-12-09 it
  // saw the folder's row alone, and a folder took its contents with it unseen
  const locked = fresh('folder-locked');
  await applyOps(locked, [
    { op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: BLUE },
    { op: 'addLayer', layer: { id: 'g', kind: 'image', isGroup: true } },
    { op: 'addLayer', layer: { id: 'in', kind: 'image', parentId: 'g' }, imageSource: RED },
    { op: 'addLayer', layer: { id: 'deep', kind: 'image', parentId: 'g', locked: true }, imageSource: RED },
  ]);
  await refused(locked, { op: 'removeLayer', id: 'g' }, 'layer "deep" is locked and refuses being removed');
  assert(loadProject(locked).manifest.layers.length === 4, 'the folder, its contents and the rest are as they were');
  await applyOps(locked, [{ op: 'removeLayer', id: 'g', force: true }]);
  assert(loadProject(locked).manifest.layers.map((l) => l.id).join() === 'bg', 'forced: the folder with everything under it');

  const owners = fresh('folder-owners');
  await applyOps(owners, [
    { op: 'addLayer', layer: { id: 'g', kind: 'image', isGroup: true } },
    { op: 'addLayer', layer: { id: 'in', kind: 'image', parentId: 'g' }, imageSource: RED, force: true },
    { op: 'updateLayer', id: 'in', patch: { madeBy: null } },
  ]);
  await refused(owners, { op: 'removeLayer', id: 'g' }, 'layer "in" carries no record of who made it');
  // an inner folder's contents are reached too, and the way in is the same
  await applyOps(owners, [{ op: 'updateLayer', id: 'in', patch: { madeBy: 'agent' }, force: true }]);
  await applyOps(owners, [{ op: 'removeLayer', id: 'g' }]);
  assert(loadProject(owners).manifest.layers.length === 0, "released, the folder goes with its contents, without force");
});

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
