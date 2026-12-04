/**
 * The clipping-stack rule: a clipped layer holds by id wherever it sits, but
 * `removeLayer` and `reorderLayer` keep stacks as the panel and Photoshop
 * read them — a clip whose base left is released, a layer dropped inside a
 * stack joins it, and a clip the move cut off from its base is released.
 * The pure rule first, then through `applyOps`; engine-rs/src/apply.rs
 * carries the mirror and scripts/rust-ops-parity.mjs (3i) holds the two
 * engines to one answer.
 * Run: npx tsx test/clip-stack.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { adoptClipping, heldClips, settleClipping } from '../src/clip-stack.js';
import { loadProject } from '../src/loader.js';
import type { Layer } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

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

/** a stack bottom first: each layer's id, and what it is clipped to */
const stack = (ids: Array<[id: string, to?: string]>): Layer[] => ids.map(([id, to]) => ({
  id, kind: 'image', ...(to ? { clipTo: to } : {}),
}));
/** each layer as `id` or `id>base`, bottom first */
const clips = (layers: Layer[]): string[] => layers.map((l) => (l.clipTo ? `${l.id}>${l.clipTo}` : l.id));

await test('settleClipping: a stack that holds is left alone, chain included', () => {
  const l = stack([['base'], ['c1', 'base'], ['c2', 'base'], ['x', 'c1'], ['plain']]);
  assert(settleClipping(l).length === 0, 'nothing released');
  assert(clips(l).join(',') === 'base,c1>base,c2>base,x>c1,plain', clips(l).join(','));
});

await test('settleClipping: the base removed, everything clipped to it is released', () => {
  const l = stack([['c1', 'base'], ['c2', 'base'], ['plain']]);
  assert(settleClipping(l).join(',') === 'c1,c2', 'both named');
  assert(clips(l).join(',') === 'c1,c2,plain', clips(l).join(','));
  // a clip whose base is simply missing reads the same
  const m = stack([['base'], ['c1', 'nowhere']]);
  assert(settleClipping(m).join(',') === 'c1' && clips(m).join(',') === 'base,c1', 'a missing base releases the clip');
});

await test('settleClipping: a clip cut off from its base is released', () => {
  // an unclipped layer between
  const a = stack([['base'], ['plain'], ['c1', 'base']]);
  assert(settleClipping(a).join(',') === 'c1' && clips(a).join(',') === 'base,plain,c1', clips(a).join(','));
  // the base moved below what it clipped
  const b = stack([['c1', 'base'], ['plain'], ['base']]);
  assert(settleClipping(b).join(',') === 'c1', 'released');
  // another base between
  const c = stack([['base'], ['other'], ['c1', 'base']]);
  assert(settleClipping(c).join(',') === 'c1', 'released');
  // a group between
  const d: Layer[] = [...stack([['base']]), { id: 'g', kind: 'image', isGroup: true }, ...stack([['c1', 'base']])];
  assert(settleClipping(d).join(',') === 'c1', 'a group cuts the clip');
  // what lies above a released layer is held by it
  const e = stack([['base'], ['plain'], ['c1', 'base'], ['c2', 'c1']]);
  assert(settleClipping(e).join(',') === 'c1', 'only the first is released: c2 holds to c1, now a base');
  assert(clips(e).join(',') === 'base,plain,c1,c2>c1', clips(e).join(','));
});

await test('settleClipping: a stack is read among siblings only', () => {
  const l: Layer[] = [stack([['base']])[0], { id: 'inner', kind: 'image', parentId: 'g', clipTo: 'base' }];
  assert(settleClipping(l).join(',') === 'inner', 'a clip to a layer under another parent does not hold');
  // and inside the folder the same rule reads its own stack
  const m: Layer[] = [
    { id: 'g', kind: 'image', isGroup: true },
    { id: 'fb', kind: 'image', parentId: 'g' },
    { id: 'fc', kind: 'image', parentId: 'g', clipTo: 'fb' },
  ];
  assert(settleClipping(m).length === 0 && clips(m).join(',') === 'g,fb,fc>fb', 'a stack inside a folder holds');
});

await test('adoptClipping: a layer dropped inside a stack joins it', () => {
  const a = stack([['base'], ['plain', 'elsewhere'], ['c1', 'base']]);
  assert(adoptClipping(a, 'plain') === true && clips(a).join(',') === 'base,plain>base,c1>base', 'right above the base, whatever it was clipped to');
  const b = stack([['base'], ['c1', 'base'], ['plain'], ['c2', 'base']]);
  assert(adoptClipping(b, 'plain') === true && clips(b).join(',') === 'base,c1>base,plain>base,c2>base', 'between two layers of one stack');
  const c = stack([['base'], ['c1', 'base'], ['plain']]);
  assert(adoptClipping(c, 'plain') === false && clips(c).join(',') === 'base,c1>base,plain', 'above the stack top it stays unclipped');
  const d = stack([['base'], ['c1', 'base'], ['other'], ['plain'], ['c2', 'base']]);
  assert(adoptClipping(d, 'plain') === false, 'with an unclipped layer right below it, it does not join');
  const e: Layer[] = [stack([['base']])[0], { id: 'g', kind: 'image', isGroup: true }, ...stack([['c1', 'base']])];
  assert(adoptClipping(e, 'g') === false && e[1].clipTo === undefined, 'a group never joins');
  const f = stack([['base'], ['c1', 'base']]);
  assert(adoptClipping(f, 'nowhere') === false, 'a layer that is not there');
});

const TMP = mkdtempSync(join(tmpdir(), 'compo-clip-stack-'));
{
  const cv = createCanvas(16, 16);
  const x = cv.getContext('2d');
  x.fillStyle = '#cc2222';
  x.fillRect(0, 0, 16, 16);
  writeFileSync(join(TMP, 'a.png'), cv.toBuffer('image/png'));
}

/** a project holding `layers` (every layer on the same pixels, the agent's own) */
function project(name: string, ids: Array<[id: string, to?: string]>): string {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), readFileSync(join(TMP, 'a.png')));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 28, canvas: { width: 16, height: 16 },
    layers: stack(ids).map((l) => ({ ...l, imageFile: 'images/a.png', madeBy: 'agent' })),
  }) + '\n');
  return dir;
}
const read = (dir: string): string[] => {
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { layers: Layer[] };
  return clips(m.layers);
};
const BASE_STACK: Array<[string, string?]> = [['base'], ['c1', 'base'], ['c2', 'base'], ['plain']];

await test('removeLayer: the base of a stack can be removed — what was clipped to it is released', async () => {
  const dir = project('remove-base', BASE_STACK);
  const r = await applyOps(dir, [{ op: 'removeLayer', id: 'base' }]);
  assert(read(dir).join(',') === 'c1,c2,plain', read(dir).join(','));
  assert(r.removed.join(',') === 'base', `removed: ${r.removed.join(',')}`);
  assert(['c1', 'c2'].every((id) => r.touched.includes(id)), `the receipt names the released layers: ${r.touched.join(',')}`);
  loadProject(dir); // still a valid project
});

await test('removeLayer: a layer out of the middle of a stack leaves the rest clipped', async () => {
  const dir = project('remove-mid', BASE_STACK);
  await applyOps(dir, [{ op: 'removeLayer', id: 'c1' }]);
  assert(read(dir).join(',') === 'base,c2>base,plain', read(dir).join(','));
});

await test('reorderLayer: a clipped layer moved off its base is released', async () => {
  const a = project('reorder-away', BASE_STACK);
  await applyOps(a, [{ op: 'reorderLayer', id: 'c1', above: 'plain' }]);
  assert(read(a).join(',') === 'base,c2>base,plain,c1', read(a).join(','));
  const b = project('reorder-below', BASE_STACK);
  await applyOps(b, [{ op: 'reorderLayer', id: 'c2', above: null }]);
  assert(read(b).join(',') === 'c2,base,c1>base,plain', read(b).join(','));
});

await test('reorderLayer: a base moved out from under its stack releases it', async () => {
  const dir = project('reorder-base', BASE_STACK);
  await applyOps(dir, [{ op: 'reorderLayer', id: 'base', above: 'plain' }]);
  assert(read(dir).join(',') === 'c1,c2,plain,base', read(dir).join(','));
});

await test('reorderLayer: a layer dropped inside a stack joins it', async () => {
  const a = project('join-base', BASE_STACK);
  await applyOps(a, [{ op: 'reorderLayer', id: 'plain', above: 'base' }]);
  assert(read(a).join(',') === 'base,plain>base,c1>base,c2>base', read(a).join(','));
  const b = project('join-mid', BASE_STACK);
  await applyOps(b, [{ op: 'reorderLayer', id: 'plain', above: 'c1' }]);
  assert(read(b).join(',') === 'base,c1>base,plain>base,c2>base', read(b).join(','));
  // above the stack's top it stays unclipped, and the stack below it is untouched
  const c = project('join-top', BASE_STACK);
  await applyOps(c, [{ op: 'reorderLayer', id: 'base', above: 'c2' }, { op: 'reorderLayer', id: 'plain', above: 'c2' }]);
  assert(read(c).join(',') === 'c1,c2,plain,base', read(c).join(','));
});

await test('reorderLayer: a clipped layer moved within its own stack stays clipped', async () => {
  const dir = project('reorder-within', BASE_STACK);
  await applyOps(dir, [{ op: 'reorderLayer', id: 'c2', above: 'base' }]);
  assert(read(dir).join(',') === 'base,c2>base,c1>base,plain', read(dir).join(','));
});

await test('heldClips: the layers whose clip holds — a base and an unclipped layer hold none', () => {
  const l = stack([['base'], ['c1', 'base'], ['c2', 'base'], ['x', 'c1'], ['plain']]);
  assert([...heldClips(l)].sort().join(',') === 'c1,c2,x', [...heldClips(l)].join(','));
  // a clip across an unclipped layer, or to a base under another parent, holds nothing
  const m: Layer[] = [stack([['base']])[0], stack([['plain']])[0], stack([['c1', 'base']])[0], { id: 'inner', kind: 'image', parentId: 'g', clipTo: 'base' }];
  assert(heldClips(m).size === 0, 'nothing holds');
});

await test('reorderLayer: a clip already off its base before the move is left as written', async () => {
  // c1 sits across plain — written that way, it holds nothing, and a move elsewhere is not its business
  const dir = project('left-alone', [['base'], ['plain'], ['c1', 'base'], ['x']]);
  await applyOps(dir, [{ op: 'reorderLayer', id: 'x', above: 'plain' }]);
  assert(read(dir).join(',') === 'base,plain,x,c1>base', read(dir).join(','));
});

await test('reorderLayer: what is clipped to a layer just released is held by it', async () => {
  // c2 is clipped to c1, c1 to the base; the base leaves and c1 is released — c2 keeps c1 as its base
  const dir = project('chain-release', [['base'], ['c1', 'base'], ['c2', 'c1'], ['plain']]);
  await applyOps(dir, [{ op: 'reorderLayer', id: 'base', above: 'plain' }]);
  assert(read(dir).join(',') === 'c1,c2>c1,plain,base', read(dir).join(','));
});

await test('removeLayer: a clip pointing out of its folder is released once its base is gone, and the batch lands', async () => {
  // valid at rest, holding nothing while its base exists; with the base gone it would not load
  const dir = join(TMP, 'cross-parent');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), readFileSync(join(TMP, 'a.png')));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 28, canvas: { width: 16, height: 16 },
    layers: [
      { id: 'base', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent' },
      { id: 'g', kind: 'image', isGroup: true },
      { id: 'inner', kind: 'image', parentId: 'g', imageFile: 'images/a.png', madeBy: 'agent', clipTo: 'base' },
    ],
  }) + '\n');
  await applyOps(dir, [{ op: 'removeLayer', id: 'base' }]);
  assert(read(dir).join(',') === 'g,inner', read(dir).join(','));
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
