/**
 * Per-layer reconcile of one document open in two hands (the iteration
 * list's 3.6). The base is the manifest as last read from disk, `mine` the
 * owner's (unsaved edits included), `theirs` what an agent just wrote.
 * Run: npx tsx test/reconcile.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { reconcile } from '../editor/src/reconcile.js';
import { applyOps, type Op } from '../src/ops.js';
import type { Layer, Manifest } from '../src/types.js';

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

type L = Partial<Layer> & { id: string };
const doc = (layers: L[], extra: Record<string, unknown> = {}): Manifest =>
  ({ format: 'compo-project', version: 8, canvas: { width: 8, height: 8 }, layers, ...extra }) as unknown as Manifest;
const ids = (m: Manifest): string[] => m.layers.map((l) => l.id);
const layer = (m: Manifest, id: string): Layer => m.layers.find((l) => l.id === id)!;
const clone = (m: Manifest): Manifest => structuredClone(m);
/** the picture the base starts from: three plain layers, bottom to top */
const picture = (): Manifest => doc([
  { id: 'bg', kind: 'image', imageFile: 'images/bg.png', name: '底' },
  { id: 'face', kind: 'image', imageFile: 'images/face.png', name: '脸', opacity: 1 },
  { id: 'lines', kind: 'image', imageFile: 'images/lines.png', name: '线稿', visible: true },
]);
const has = (notes: string[], fragment: string, what: string): void =>
  assert(notes.some((n) => n.includes(fragment)), `${what}: ${JSON.stringify(notes)}`);

await test("the agent's layers apply, the owner's unsaved layers stay — in one document", () => {
  const base = picture();
  const mine = clone(base);
  mine.layers.push({ id: 'fix', kind: 'image', imageFile: 'images/fix.png', name: '修正' } as Layer);
  mine.layers.splice(1, 0, mine.layers.pop()!); // the owner put it right above the background
  const theirs = clone(base);
  theirs.layers.unshift({ id: 'agent-tone', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 0.4 } } as Layer);
  const r = reconcile(base, mine, theirs);
  assert(JSON.stringify(ids(r.manifest)) === JSON.stringify(['agent-tone', 'bg', 'fix', 'face', 'lines']), `order ${ids(r.manifest)}`);
  assert(r.conflicts.length === 0, `no conflict: ${JSON.stringify(r.conflicts)}`);
  has(r.applied, '新增图层「agent-tone」', 'the adoption is named');
  assert(!r.applied.some((n) => n.includes('修正')), 'the owner\'s own layer is not news');
});

await test('a layer only one hand changed takes that hand', () => {
  const base = picture();
  const mine = clone(base);
  layer(mine, 'face').opacity = 0.6;
  const theirs = clone(base);
  layer(theirs, 'lines').visible = false;
  layer(theirs, 'lines').name = '线稿·整理';
  const r = reconcile(base, mine, theirs);
  assert(layer(r.manifest, 'face').opacity === 0.6, 'the owner\'s opacity stays');
  assert(layer(r.manifest, 'lines').visible === false && layer(r.manifest, 'lines').name === '线稿·整理', 'the agent\'s rename and visibility land');
  has(r.applied, '采用 agent 对「线稿」的修改：名称、可见性', 'named with its fields');
});

await test('both hands on one layer, different fields: merged and named', () => {
  const base = picture();
  const mine = clone(base);
  layer(mine, 'face').opacity = 0.6;
  const theirs = clone(base);
  layer(theirs, 'face').mask = { file: 'images/face.mask.png', enabled: true, linked: true };
  const r = reconcile(base, mine, theirs);
  assert(layer(r.manifest, 'face').opacity === 0.6 && !!layer(r.manifest, 'face').mask, 'both edits survive');
  assert(r.conflicts.length === 0, JSON.stringify(r.conflicts));
  has(r.applied, '合并「脸」：你改了 不透明度，agent 改了 蒙版', 'the merge is named');
});

await test('both hands on one field: a conflict is named, and the owner answers', () => {
  const base = picture();
  const mine = clone(base);
  layer(mine, 'face').opacity = 0.6;
  const theirs = clone(base);
  layer(theirs, 'face').opacity = 0.2;
  const d = reconcile(base, mine, theirs);
  assert(d.conflicts.length === 1 && d.conflicts[0].kind === 'fields', JSON.stringify(d.conflicts));
  assert(d.conflicts[0].key === 'fields:face' && d.conflicts[0].layerId === 'face', 'the conflict has a stable key');
  assert(d.conflicts[0].what.includes('不透明度'), d.conflicts[0].what);
  assert(layer(d.manifest, 'face').opacity === 0.6, 'by default the owner\'s value stands');
  const a = reconcile(base, mine, theirs, { choices: { 'fields:face': 'theirs' } });
  assert(a.conflicts.length === 1 && layer(a.manifest, 'face').opacity === 0.2, 'answered "theirs": the agent\'s value');
  // the same edit by both hands is no argument
  layer(mine, 'face').opacity = 0.2;
  assert(reconcile(base, mine, theirs).conflicts.length === 0, 'the same value on both sides merges');
});

await test('removal: untouched layers go, a layer the other hand changed is named', () => {
  const base = picture();
  // the agent removed an untouched layer
  const theirs = clone(base);
  theirs.layers = theirs.layers.filter((l) => l.id !== 'lines');
  const a = reconcile(base, clone(base), theirs);
  assert(!ids(a.manifest).includes('lines'), 'removed');
  has(a.applied, 'agent 删除了图层「线稿」', 'the removal is named');
  // the agent removed a layer the owner just changed: kept, and named
  const mine = clone(base);
  layer(mine, 'lines').visible = false;
  const k = reconcile(base, mine, theirs);
  assert(ids(k.manifest).includes('lines') && layer(k.manifest, 'lines').visible === false, 'kept with the owner\'s edit');
  assert(k.conflicts.length === 1 && k.conflicts[0].key === 'removed:lines' && k.conflicts[0].what.includes('agent 删除了它'), JSON.stringify(k.conflicts));
  assert(!ids(reconcile(base, mine, theirs, { choices: { 'removed:lines': 'theirs' } }).manifest).includes('lines'), 'answered "theirs": it goes');
  // the owner removed a layer the agent just changed: stays removed unless they say otherwise
  const theirs2 = clone(base);
  layer(theirs2, 'face').opacity = 0.3;
  const mine2 = clone(base);
  mine2.layers = mine2.layers.filter((l) => l.id !== 'face');
  const o = reconcile(base, mine2, theirs2);
  assert(!ids(o.manifest).includes('face') && o.conflicts[0].key === 'removed:face' && o.conflicts[0].what.includes('你删除了它'), JSON.stringify(o.conflicts));
  assert(ids(reconcile(base, mine2, theirs2, { choices: { 'removed:face': 'theirs' } }).manifest).includes('face'), 'answered "theirs": back, in the agent\'s version');
});

await test('who wrote a layer is a set, never a fight', () => {
  const base = picture();
  const mine = clone(base);
  layer(mine, 'face').touchedBy = ['owner'];
  const theirs = clone(base);
  layer(theirs, 'face').touchedBy = ['agent'];
  const r = reconcile(base, mine, theirs);
  assert(r.conflicts.length === 0, JSON.stringify(r.conflicts));
  assert(JSON.stringify(layer(r.manifest, 'face').touchedBy) === JSON.stringify(['agent', 'owner']), JSON.stringify(layer(r.manifest, 'face').touchedBy));
});

await test('key order alone is not a change', () => {
  const base = picture();
  const mine = clone(base);
  // the editor writes `name` after `opacity`; the ops write it before
  mine.layers = mine.layers.map((l) => (l.id === 'face' ? { id: l.id, name: l.name, opacity: l.opacity, imageFile: l.imageFile, kind: l.kind } : l) as Layer);
  const r = reconcile(base, mine, clone(base));
  assert(r.applied.length === 0 && r.conflicts.length === 0, JSON.stringify(r));
});

await test('both hands reordered the same layers: named, the owner\'s order stands', () => {
  const base = picture();
  const mine = clone(base);
  [mine.layers[0], mine.layers[1]] = [mine.layers[1], mine.layers[0]]; // bg ↔ face
  const theirs = clone(base);
  theirs.layers.reverse();
  const r = reconcile(base, mine, theirs);
  assert(r.conflicts.some((c) => c.kind === 'order'), JSON.stringify(r.conflicts));
  assert(JSON.stringify(ids(r.manifest)) === JSON.stringify(['face', 'bg', 'lines']), `the owner's own order: ${ids(r.manifest)}`);
  assert(JSON.stringify(ids(reconcile(base, mine, theirs, { choices: { order: 'theirs' } }).manifest)) === JSON.stringify(['lines', 'face', 'bg']), 'answered "theirs"');
  // one hand's reorder is simply adopted
  const one = reconcile(base, clone(base), theirs);
  assert(one.conflicts.length === 0 && JSON.stringify(ids(one.manifest)) === JSON.stringify(['lines', 'face', 'bg']), JSON.stringify(ids(one.manifest)));
});

await test('the agent wrote the file of a layer the owner painted this session: named, and answerable', () => {
  const base = picture();
  const mine = clone(base);
  const theirs = clone(base);
  const files = { changedFiles: ['images/face.png'], painted: ['face'] };
  const r = reconcile(base, mine, theirs, files);
  assert(r.conflicts.length === 1 && r.conflicts[0].key === 'pixels:face' && r.conflicts[0].what.includes('像素'), JSON.stringify(r.conflicts));
  assert(r.dropPaint.length === 0, 'not dropped by default — the owner\'s strokes are theirs');
  const a = reconcile(base, mine, theirs, { ...files, choices: { 'pixels:face': 'theirs' } });
  assert(a.conflicts.length === 0 && JSON.stringify(a.dropPaint) === JSON.stringify(['face']), 'answered "theirs": the session paint is given up');
  assert(reconcile(base, mine, theirs, { changedFiles: ['images/face.png'] }).conflicts.length === 0, 'a layer the owner did not paint is no conflict');
  assert(reconcile(base, mine, theirs, { painted: ['face'], changedFiles: ['images/bg.png'] }).conflicts.length === 0, 'another layer\'s file is no conflict');
});

await test('a group the agent deleted stays while it holds the owner\'s new layer', () => {
  const base = doc([
    { id: 'grp', kind: 'image', isGroup: true, name: '组' },
    { id: 'in', kind: 'image', imageFile: 'images/in.png', parentId: 'grp', name: '组内' },
    { id: 'top', kind: 'image', imageFile: 'images/top.png', name: '上面' },
  ]);
  const mine = clone(base);
  mine.layers.push({ id: 'new', kind: 'image', imageFile: 'images/new.png', parentId: 'grp', name: '新' } as Layer);
  const theirs = clone(base);
  theirs.layers = theirs.layers.filter((l) => l.id !== 'grp');
  const r = reconcile(base, mine, theirs);
  assert(ids(r.manifest).includes('grp') && layer(r.manifest, 'new').parentId === 'grp', `group kept: ${ids(r.manifest)}`);
  has(r.applied, '保留了组「组」', 'named');
  assert(!r.applied.some((n) => n.includes('删除了图层「组」')), `the deletion is no longer news: ${JSON.stringify(r.applied)}`);
  // with nothing of the owner's inside, the agent's deletion stands
  const bare = reconcile(base, clone(base), theirs);
  assert(!ids(bare.manifest).includes('grp'), 'an empty group goes');
});

await test('the document around the layers: the agent\'s when the owner left it, named when both', () => {
  const base = { ...picture(), paths: [{ id: 'p1', name: '一', subpaths: [] }] } as unknown as Manifest;
  const mine = clone(base);
  mine.paths = [...(mine.paths ?? []), { id: 'p2', name: '二', subpaths: [] }];
  mine.version = 12 as Manifest['version'];
  const theirs = clone(base);
  theirs.paths = [...(theirs.paths ?? []), { id: 'p3', name: '三', subpaths: [] }];
  (theirs as unknown as { swatches: unknown }).swatches = [{ name: '暖', colors: ['#f00'] }];
  (theirs as unknown as { guides: unknown }).guides = [{ axis: 'vertical', position: 4 }];
  const r = reconcile(base, mine, theirs);
  assert(JSON.stringify(r.manifest.paths?.map((p) => p.id)) === JSON.stringify(['p1', 'p3', 'p2']), JSON.stringify(r.manifest.paths));
  assert(r.manifest.version === 12 && Array.isArray((r.manifest as unknown as { swatches: unknown }).swatches), 'the owner\'s version, the agent\'s swatches');
  assert(r.conflicts.length === 0, JSON.stringify(r.conflicts));
  has(r.applied, '新增路径「p3」', 'the path is named');
  // the same document field changed by both: named
  const mine2 = clone(base);
  (mine2 as unknown as { guides: unknown }).guides = [{ axis: 'horizontal', position: 1 }];
  const c = reconcile(base, mine2, theirs);
  assert(c.conflicts.some((x) => x.key === 'doc:guides'), JSON.stringify(c.conflicts));
  // two new records with one reused id are named, rather than silently merged
  const mine3 = clone(base);
  const theirs3 = clone(base);
  mine3.paths = [{ id: 'new', name: 'owner', subpaths: [] }];
  theirs3.paths = [{ id: 'new', name: 'agent', subpaths: [] }];
  const reused = reconcile(base, mine3, theirs3);
  assert(reused.conflicts.some((x) => x.key === 'doc:路径:new'), JSON.stringify(reused.conflicts));
  // deletion versus a modification is also named; the default keeps the owner
  const mine4 = clone(base);
  mine4.paths = [];
  const theirs4 = clone(base);
  theirs4.paths = [{ id: 'p1', name: 'agent 改过', subpaths: [] }];
  const removed = reconcile(base, mine4, theirs4);
  assert(removed.conflicts.some((x) => x.key === 'doc:路径:p1') && removed.manifest.paths?.length === 0, JSON.stringify(removed));
  assert(reconcile(base, mine4, theirs4, { choices: { 'doc:路径:p1': 'theirs' } }).manifest.paths?.[0].name === 'agent 改过', 'answered document-list conflict');
});

await test('nothing of the owner\'s in the way: the result is exactly what is on disk', () => {
  const base = picture();
  const theirs = clone(base);
  theirs.layers.push({ id: 'extra', kind: 'image', imageFile: 'images/extra.png' } as Layer);
  layer(theirs, 'face').opacity = 0.5;
  const r = reconcile(base, clone(base), theirs);
  assert(JSON.stringify(r.manifest) === JSON.stringify(theirs), 'byte for byte the agent\'s document');
});

// ---- the agent's half: the batch commits by compare ------------------------
await test('applyOps: a save that lands under a running batch is not dropped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-cas-'));
  try {
    mkdirSync(join(dir, 'images'));
    const first = doc([
      { id: 'bg', kind: 'adjustment', adjustment: { type: 'invert' }, name: '底' },
      { id: 'fx', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 0 } },
    ]);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(first));
    // the owner's save while the batch is busy: the first op decodes a RAW
    // file through wasm, which takes far longer than this
    const saved = clone(first);
    layer(saved, 'bg').opacity = 0.5;
    let savedAt = 0;
    const timer = setTimeout(() => {
      savedAt = Date.now();
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify(saved));
    }, 30);
    await applyOps(dir, [
      { op: 'importImage', as: 'cam', source: resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'lossy.dng') },
      { op: 'updateLayer', id: 'fx', patch: { name: 'renamed' } },
    ]);
    clearTimeout(timer);
    const after = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
    assert(savedAt > 0, 'the save really landed inside the batch');
    assert(layer(after, 'bg').opacity === 0.5, 'the owner\'s save survived the batch');
    assert(layer(after, 'fx').name === 'renamed', 'and the batch landed on top of it');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


await test('marks and revisions merge item by item — the two hands on one review list', () => {
  const base = picture();
  base.marks = [{ id: 'm1', rect: [0, 0, 4, 4], text: '耳朵', by: 'owner', at: 1 }];
  base.revisions = [{ id: 'r1', name: '下颌', by: 'owner', at: 1, layer: 'lines', strokes: [], overlay: 'images/revisions/r1.png', marks: ['m1'] }];
  const mine = clone(base);
  mine.marks!.push({ id: 'k-2', rect: [1, 1, 4, 4], text: '新标记', by: 'owner', at: 5 }); // the owner added one in the editor
  const theirs = clone(base);
  theirs.marks![0].resolved = { by: 'agent', at: 6, note: '已接上' }; // the agent answered
  theirs.marks!.push({ id: 'm-abcd', rect: [2, 2, 4, 4], text: 'agent 的问题', by: 'agent', at: 7 });
  theirs.revisions![0].read = { by: 'agent', at: 8 };
  const r = reconcile(base, mine, theirs);
  assert(r.conflicts.length === 0, `no conflict: ${JSON.stringify(r.conflicts)}`);
  const marks = r.manifest.marks!;
  assert(JSON.stringify(marks.map((k) => k.id)) === JSON.stringify(['m1', 'm-abcd', 'k-2']), `all three marks, in a stable order: ${JSON.stringify(marks.map((k) => k.id))}`);
  assert(marks[0].resolved?.note === '已接上', "the agent's answer is adopted");
  assert(r.manifest.revisions![0].read?.by === 'agent', 'the read stamp is adopted');
  has(r.applied, '审阅标记「m1」', 'the answer is named');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
