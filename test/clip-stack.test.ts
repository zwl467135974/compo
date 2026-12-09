/**
 * The clipping-stack rule: a clipped layer holds by id wherever it sits, but
 * `removeLayer` and `reorderLayer` keep stacks as the panel and Photoshop
 * read them — a clip whose base left is released, a layer dropped inside a
 * stack joins it, and a clip the move cut off from its base is released.
 * The pure rule first, then through `applyOps`; engine-rs/src/apply.rs
 * carries the mirror and scripts/rust-ops-parity.mjs (3i) holds the two
 * engines to one answer. The Layers panel's drop, delete, Option-click and
 * copy run the same file; its reading of a gap is here too.
 * Run: npx tsx test/clip-stack.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { adoptClipping, dropLayers, heldClips, relinkCopiedClipping, removalClosure, removeLayers, settleClipping, stackUnder, toggleClip } from '../src/clip-stack.js';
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

const group = (id: string): Layer => ({ id, kind: 'image', isGroup: true });

await test('stackUnder: a gap over the top of a stack has two sides, one inside it has one', () => {
  const l = stack([['plain'], ['base'], ['c1', 'base'], ['c2', 'base'], ['top']]);
  const gap = (anchor: string) => JSON.stringify(stackUnder(l, anchor));
  assert(gap('c2') === '{"base":"base","inside":false}', 'over the top: ' + gap('c2'));
  assert(gap('c1') === '{"base":"base","inside":true}', 'between two of its layers: ' + gap('c1'));
  assert(gap('base') === '{"base":"base","inside":true}', 'right above the base: ' + gap('base'));
  assert(gap('plain') === 'null' && gap('top') === 'null' && stackUnder(l, 'nowhere') === null, 'off the stack');
  // a chain: the gap over its top is the base's, and so is the one inside it
  const chain = stack([['base'], ['c1', 'base'], ['c2', 'c1'], ['plain']]);
  assert(JSON.stringify(stackUnder(chain, 'c2')) === '{"base":"base","inside":false}', 'over a chain');
  assert(JSON.stringify(stackUnder(chain, 'c1')) === '{"base":"base","inside":true}', 'inside a chain');
  // a folder is never a base, and a clip out of another folder holds nothing
  assert(stackUnder([group('g'), ...stack([['base'], ['c1', 'base']])], 'g') === null, 'a folder row');
  const foreign = [...stack([['base']]), { id: 'inner', kind: 'image' as const, parentId: 'g', clipTo: 'base' }];
  assert(stackUnder(foreign, 'base') === null, 'a clip out of its folder is no stack');
});

await test('dropLayers: a layer dropped over the top of a stack joins it or stays above it, as the side says', () => {
  const make = () => stack([['plain'], ['base'], ['c1', 'base'], ['drag']]);
  const join = make();
  dropLayers(join, ['drag'], 'c1', 'join');
  assert(clips(join).join(',') === 'plain,base,c1>base,drag>base', clips(join).join(','));
  const above = make();
  dropLayers(above, ['drag'], 'c1', 'above');
  assert(clips(above).join(',') === 'plain,base,c1>base,drag', clips(above).join(','));
  // dragged out of a stack into an ordinary gap: the move cut its clip
  const cut = stack([['base'], ['drag', 'base'], ['c1', 'base'], ['top']]);
  dropLayers(cut, ['drag'], 'top', null);
  assert(clips(cut).join(',') === 'base,c1>base,top,drag', clips(cut).join(','));
  // a member dragged to the unclipped side of the gap over its own stack is unclipped there
  const own = stack([['base'], ['drag', 'base'], ['c1', 'base']]);
  dropLayers(own, ['drag'], 'c1', 'above');
  assert(clips(own).join(',') === 'base,c1>base,drag', clips(own).join(','));
});

await test('dropLayers: the base itself over its own stack stays the base, and a folder never joins', () => {
  const l = stack([['base'], ['c1', 'base'], ['x']]);
  dropLayers(l, ['base'], 'c1', 'join');
  assert(clips(l).join(',') === 'c1,base,x', clips(l).join(','));
  const g = [...stack([['base'], ['c1', 'base']]), group('g')];
  dropLayers(g, ['g'], 'c1', 'join');
  assert(clips(g).join(',') === 'base,c1>base,g', clips(g).join(','));
  // a layer of another folder dropped over the stack keeps to its own folder's rule
  const f = [...stack([['base'], ['c1', 'base']]), { id: 'inner', kind: 'image' as const, parentId: 'g' }];
  dropLayers(f, ['inner'], 'c1', 'join');
  assert(clips(f).join(',') === 'base,c1>base,inner', clips(f).join(','));
});

await test('dropLayers: layers dragged together keep their order, and land together or at the bottom', () => {
  const l = stack([['base'], ['a'], ['b'], ['c'], ['top']]);
  dropLayers(l, ['c', 'a'], 'top', null);
  assert(clips(l).join(',') === 'base,b,top,a,c', clips(l).join(','));
  dropLayers(l, ['c', 'a'], null, null);
  assert(clips(l).join(',') === 'a,c,base,b,top', clips(l).join(','));
  dropLayers(l, ['nowhere'], 'base', null);
  assert(clips(l).join(',') === 'a,c,base,b,top', 'an unknown layer changes nothing');
});

await test('removeLayers: one call takes several, and releases what they held up', () => {
  const l = stack([['base'], ['c1', 'base'], ['c2', 'base'], ['plain']]);
  removeLayers(l, ['plain', 'base']);
  assert(clips(l).join(',') === 'c1,c2', clips(l).join(','));
  const kept = stack([['base'], ['c1', 'base'], ['plain']]);
  removeLayers(kept, ['plain']);
  assert(clips(kept).join(',') === 'base,c1>base', 'what still holds is left alone');
});

await test('removeLayers: an id that names no layer throws, and nothing is taken', () => {
  const l = stack([['base'], ['c1', 'base']]);
  let message = '';
  try {
    removeLayers(l, ['c1', 'nowhere']);
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  assert(message === 'op failed: no layer with id "nowhere"', message);
  assert(clips(l).join(',') === 'base,c1>base', 'nothing was taken before it threw');
});

await test('removeLayer: of a layer that is not there fails the batch loudly, and the project is as it was', async () => {
  const dir = join(TMP, 'no-such-layer');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), readFileSync(join(TMP, 'a.png')));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 28, canvas: { width: 16, height: 16 },
    layers: [
      { id: 'base', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent' },
      { id: 'c1', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent', clipTo: 'base' },
    ],
  }) + '\n');
  for (const dryRun of [true, false]) {
    let message = '';
    try {
      await applyOps(dir, [{ op: 'removeLayer', id: 'no-such-layer' }], { dryRun });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    assert(message.includes('no layer with id "no-such-layer"'), `dryRun ${dryRun}: ${message}`);
    assert(read(dir).join(',') === 'base,c1>base', `dryRun ${dryRun}: the project is as it was`);
  }
});

await test('removalClosure: a folder is itself and everything under it, at any depth — a leaf is itself', () => {
  const layers: Layer[] = [
    stack([['base']])[0],
    { id: 'g', kind: 'image', isGroup: true },
    { id: 'in', kind: 'image', parentId: 'g' },
    { id: 'g2', kind: 'image', isGroup: true, parentId: 'g' },
    { id: 'deep', kind: 'image', parentId: 'g2' },
    { id: 'deeper', kind: 'image', parentId: 'deep' },
    // stranded before this change: a parent that names no layer is nobody's child
    { id: 'out', kind: 'image', parentId: 'nowhere' },
    stack([['plain']])[0],
  ];
  const of = (ids: string[]): string => removalClosure(layers, ids).join(',');
  assert(of(['g']) === 'g,in,g2,deep,deeper', of(['g']));
  assert(of(['g2']) === 'g2,deep,deeper', 'an inner folder');
  assert(of(['deep']) === 'deep,deeper', 'a layer that is a parent itself');
  assert(of(['in']) === 'in', 'a layer with nothing under it');
  assert(of(['plain']) === 'plain' && of(['out']) === 'out', 'a leaf, stranded or not');
  assert(of(['g', 'g2']) === 'g,g2,in,deep,deeper' && of(['g2', 'g']) === 'g2,g,in,deep,deeper', 'the ids given come first, in their order');
  // a ring of parents never spins the walk
  const ring: Layer[] = [{ id: 'a', kind: 'image', parentId: 'b' }, { id: 'b', kind: 'image', parentId: 'a' }];
  assert(removalClosure(ring, ['a']).join(',') === 'a,b', 'one taken, its ring follows once');
  assert(removalClosure(ring, ['zz']).join(',') === 'zz', 'a ring nobody names is left');
  assert(removalClosure([{ id: 's', kind: 'image', parentId: 's' }], ['x']).join(',') === 'x', 'a layer its own parent');
});

await test('removeLayers: a folder takes everything under it — a child named directly goes with its own, and no further', () => {
  const l: Layer[] = [
    stack([['base']])[0],
    { id: 'g', kind: 'image', isGroup: true },
    { id: 'fb', kind: 'image', parentId: 'g' },
    { id: 'fc', kind: 'image', parentId: 'g', clipTo: 'fb' },
    ...stack([['c', 'base'], ['plain']]),
  ];
  removeLayers(l, ['g']);
  assert(clips(l).join(',') === 'base,c>base,plain', clips(l).join(','));
  const m: Layer[] = [
    { id: 'g', kind: 'image', isGroup: true },
    { id: 'fb', kind: 'image', parentId: 'g' },
    { id: 'fc', kind: 'image', parentId: 'g', clipTo: 'fb' },
    stack([['top']])[0],
  ];
  removeLayers(m, ['fb']);
  assert(clips(m).join(',') === 'g,fc,top', clips(m).join(','));
});

await test('removeLayer: a folder goes with everything under it, and what is left validates', async () => {
  const dir = join(TMP, 'folder-removal');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), readFileSync(join(TMP, 'a.png')));
  const layer = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ id, kind: 'image', imageFile: 'images/a.png', madeBy: 'agent', ...more });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 28, canvas: { width: 16, height: 16 },
    layers: [
      layer('base'),
      // a folder carries no raster
      layer('g', { isGroup: true, imageFile: undefined }),
      layer('in', { parentId: 'g' }),
      layer('g2', { isGroup: true, parentId: 'g', imageFile: undefined }),
      layer('deep', { parentId: 'g2', clipTo: 'base' }),
      layer('plain'),
    ],
  }) + '\n');
  const report = await applyOps(dir, [{ op: 'removeLayer', id: 'g' }]);
  assert(read(dir).join(',') === 'base,plain', read(dir).join(','));
  // the report names every layer that left, the folder with its contents
  assert([...report.removed].sort().join() === 'deep,g,g2,in', `removed=[${report.removed}]`);
  assert(report.layerIds.join() === 'base,plain', `layerIds=[${report.layerIds}]`);
  loadProject(dir); // a valid project: no parentId is left naming a layer that is gone
  // what the removal used to leave — the folder's children behind, on a parent
  // that names no layer — is exactly what does not load
  const stranded = join(TMP, 'folder-removal-stranded');
  mkdirSync(join(stranded, 'images'), { recursive: true });
  writeFileSync(join(stranded, 'images', 'a.png'), readFileSync(join(TMP, 'a.png')));
  const old = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  old.layers.splice(1, 0, layer('in', { parentId: 'g' }));
  writeFileSync(join(stranded, 'manifest.json'), JSON.stringify(old) + '\n');
  let refused = '';
  try {
    loadProject(stranded);
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  assert(/parentId|parent/.test(refused), `a stranded child refuses to load: ${refused}`);
});

await test('toggleClip: clips to the layer directly below, sharing its base when that one is clipped', () => {
  const l = stack([['base'], ['c1', 'base'], ['c2'], ['top']]);
  assert(toggleClip(l, 'c2') === 'base', 'over a clipped layer: its base');
  assert(toggleClip(l, 'top') === 'base', 'over the layer just clipped: the same base');
  assert(clips(l).join(',') === 'base,c1>base,c2>base,top>base', clips(l).join(','));
  assert(toggleClip(l, 'top') === null && clips(l)[3] === 'top', 'a clipped layer is released');
  const pair = stack([['base'], ['x']]);
  assert(toggleClip(pair, 'x') === 'base' && pair[1].clipTo === 'base', 'over a pixel layer: that layer');
  assert(toggleClip(pair, 'base') === null && pair[0].clipTo === undefined, 'nothing under it');
});

await test('toggleClip: an adjustment or a folder under it is no base, a solid is', () => {
  const l: Layer[] = [{ id: 'adj', kind: 'adjustment', adjustment: { type: 'brightness' } as never }, { id: 'x', kind: 'image' }];
  assert(toggleClip(l, 'x') === null && l[1].clipTo === undefined, 'over an adjustment');
  const s: Layer[] = [{ id: 's', kind: 'solid', solid: { color: [1, 0, 0] } }, { id: 'y', kind: 'image' }];
  assert(toggleClip(s, 'y') === 's', 'over a solid');
  // a root layer over a folder's rows: the folder is the sibling below, and not a base
  const f: Layer[] = [group('g'), { id: 'in', kind: 'image', parentId: 'g' }, { id: 'out', kind: 'image' }];
  assert(toggleClip(f, 'out') === null && f[2].clipTo === undefined, 'over a folder');
  assert(toggleClip(f, 'in') === null, 'the first layer in a folder has nothing under it');
  const f2: Layer[] = [group('g'), { id: 'fb', kind: 'image', parentId: 'g' }, { id: 'fx', kind: 'image', parentId: 'g' }];
  assert(toggleClip(f2, 'fx') === 'fb', 'inside a folder the sibling below is the base');
});

await test('relinkCopiedClipping: copies of a stack stay a stack', () => {
  const l = stack([['base'], ['c1', 'base'], ['c2', 'c1'], ['base2'], ['c1b', 'base'], ['c2b', 'c1'], ['k', 'base']]);
  relinkCopiedClipping(l, new Map([['base', 'base2'], ['c1', 'c1b'], ['c2', 'c2b']]));
  assert(clips(l).join(',') === 'base,c1>base,c2>c1,base2,c1b>base2,c2b>c1b,k>base', clips(l).join(','));
  const one = stack([['base'], ['c1', 'base'], ['copy', 'base']]);
  relinkCopiedClipping(one, new Map([['c1', 'copy']]));
  assert(clips(one).join(',') === 'base,c1>base,copy>base', 'one copy keeps the clip it was given');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
