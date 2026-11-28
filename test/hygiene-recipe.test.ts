/**
 * Project hygiene and recipes (the iteration list's 3.10): which files a
 * manifest names and which it does not, the listing that is the command and
 * the deletion that is a second step, the snapshot index the agent reads —
 * and what made a layer: the recipe a baking op stamps, and the batch that
 * makes the layer again.
 * Run: npx tsx test/hygiene-recipe.test.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { referencedFiles, sameStamp, stampOf, unreferencedFrom } from '../src/hygiene.js';
import { deleteUnreferenced, listSnapshots, unreferencedFiles } from '../src/hygiene-node.js';
import { recipeOf, reopenable, rerunBatch, rerunIsExact } from '../src/recipe.js';
import { loadProject } from '../src/loader.js';
import type { Layer, Manifest } from '../src/types.js';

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

const png = (w: number, h: number, colour: string): Buffer => {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  x.fillStyle = colour;
  x.fillRect(0, 0, w, h);
  return cv.toBuffer('image/png');
};

// ---- which files a manifest names ---------------------------------------------
await test('every file a manifest names is referenced, whoever reads it', () => {
  const m = {
    layers: [
      // and the file a raster transform's recipe says it read (v26)
      { id: 'a', kind: 'image', imageFile: 'images/a.png', mask: { file: 'images/a.mask.png', enabled: false }, recipe: { op: 'warp', params: {}, input: { file: 'images/a.read.png', stamp: '1:1' } } },
      { id: 'b', kind: 'image', imageFile: 'images/b.png', smartSource: 'images/b.original.psd', effects: { patternOverlay: { patternFile: 'images/pat.png' } } },
      { id: 'c', kind: 'image', imageFile: 'images/c0.png', animation: { frames: [{ file: 'images/c0.png', delayMs: 100 }, { file: 'images/c1.png', delayMs: 100 }] } },
      { id: 's', kind: 'solid', solid: { color: [1, 2, 3] }, mask: { file: 'images\\s.mask.png' } },
    ],
    spotChannels: [{ name: 'spot', file: 'images/spot.png' }],
    revisions: [{ id: 'r-1', name: 'x', by: 'owner', at: 1, layer: 'a', overlay: 'images/revisions/r-1.png' }],
  } as unknown as Manifest;
  const refs = referencedFiles(m).sort();
  assert(JSON.stringify(refs) === JSON.stringify([
    'images/a.mask.png', 'images/a.png', 'images/a.read.png', 'images/b.original.psd', 'images/b.png', 'images/c0.png', 'images/c1.png',
    'images/pat.png', 'images/revisions/r-1.png', 'images/s.mask.png', 'images/spot.png',
  ]), `all eleven named: ${refs.join(' ')}`);
});

await test('the listing is the files the manifest does not name, largest first', () => {
  const listing: Array<[string, number, number]> = [['images/big.png', 900, 3], ['images/a.png', 100, 1], ['images/mid.png', 500, 2], ['images/b.png', 100, 2], ['images/small.png', 50, 9]];
  const got = unreferencedFrom(listing, ['images/a.png', 'images\\b.png']);
  assert(got.map((f) => f.rel).join(' ') === 'images/big.png images/mid.png images/small.png', `three not named, by size: ${got.map((f) => f.rel).join(' ')}`);
  assert(got[0].mtimeMs === 3, 'size and time ride along');
});

// ---- the project on disk -------------------------------------------------------
const TMP = mkdtempSync(join(tmpdir(), 'compo-hygiene-'));
const PROJ = join(TMP, 'proj');
mkdirSync(join(PROJ, 'images/revisions'), { recursive: true });
const W = 32, H = 32;
writeFileSync(join(PROJ, 'images/photo.png'), png(W, H, '#3a6ea5'));
writeFileSync(join(PROJ, 'images/leftover.png'), png(W, H, '#111111'));
writeFileSync(join(PROJ, 'images/stage-input.png'), png(W, H, '#eeeeee'));
writeFileSync(join(PROJ, 'images/revisions/r-1.png'), png(W, H, '#222222'));
writeFileSync(join(PROJ, 'notes.txt'), 'the owner\'s own file');
const BASE: Manifest = {
  format: 'compo-project', version: 2, canvas: { width: W, height: H },
  layers: [{ id: 'photo', kind: 'image', name: '照片', imageFile: 'images/photo.png', madeBy: 'agent' }],
};
writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify(BASE));
const manifestOf = (): Manifest => JSON.parse(readFileSync(join(PROJ, 'manifest.json'), 'utf8'));
const images = (): string[] => readdirSync(join(PROJ, 'images')).sort();

await test('the command lists what the manifest does not name, under images/ and nowhere else', () => {
  const got = unreferencedFiles(PROJ, manifestOf());
  assert(got.map((f) => f.rel).sort().join(' ') === 'images/leftover.png images/revisions/r-1.png images/stage-input.png', `listed: ${got.map((f) => f.rel).join(' ')}`);
  // a revision's overlay is named the moment a revision names it
  const withRev = { ...BASE, revisions: [{ id: 'r-1', name: '耳朵', by: 'owner', at: 1, layer: 'photo', overlay: 'images/revisions/r-1.png' }] } as Manifest;
  assert(!unreferencedFiles(PROJ, withRev).some((f) => f.rel.includes('revisions')), 'an overlay nobody names is listed; a named one is not');
  // the owner's own files beside the project are not assets
  assert(!got.some((f) => f.rel === 'notes.txt'), 'notes.txt is not the command\'s to judge');
});

await test('deleting is a second step, only inside images/, all or nothing', () => {
  const listed = unreferencedFiles(PROJ, manifestOf());
  let refused = '';
  try { deleteUnreferenced(PROJ, [...listed, { rel: '../notes.txt', size: 1, mtimeMs: 1 }, { rel: 'images/../../elsewhere.png', size: 1, mtimeMs: 1 }]); } catch (e) { refused = e instanceof Error ? e.message : String(e); }
  assert(/not a file inside images\/ — nothing was deleted/.test(refused), `a path that would climb out is refused by name: ${refused}`);
  assert(images().join(' ') === 'leftover.png photo.png revisions stage-input.png', `refused before anything was removed: ${images().join(' ')}`);
  deleteUnreferenced(PROJ, listed);
  assert(images().join(' ') === 'photo.png revisions', `only the listed ones went: ${images().join(' ')}`);
  // what the manifest names was never a candidate
  assert(readFileSync(join(PROJ, 'manifest.json'), 'utf8').length > 0, 'the manifest is untouched');
  // put them back for the snapshot test
  writeFileSync(join(PROJ, 'images/leftover.png'), png(W, H, '#111111'));
});

await test('the snapshot index lists what reads as a snapshot, newest first', () => {
  mkdirSync(join(PROJ, 'snapshots/a'), { recursive: true });
  mkdirSync(join(PROJ, 'snapshots/b'), { recursive: true });
  mkdirSync(join(PROJ, 'snapshots/interrupted'), { recursive: true });
  writeFileSync(join(PROJ, 'snapshots/a/snapshot.json'), JSON.stringify({ id: 'a', name: '第一次', at: 1000, label: '新建图层', files: {}, kept: [] }));
  writeFileSync(join(PROJ, 'snapshots/b/snapshot.json'), JSON.stringify({ id: 'b', name: '第二次', at: 2000, files: {}, kept: [] }));
  const got = listSnapshots(PROJ);
  assert(got.map((s) => s.id).join(' ') === 'b a', `newest first, and a folder without a record is not one: ${got.map((s) => s.id).join(' ')}`);
  assert(got[0].label === undefined && got[1].label === '新建图层', 'the history label rides along when there was one');
  // snapshots are the editor's: never assets
  assert(!unreferencedFiles(PROJ, manifestOf()).some((f) => f.rel.startsWith('snapshots/')), 'not in the hygiene listing');
});

// ---- recipes -------------------------------------------------------------------
await test('a baking op leaves its recipe on the layer it made; an op that only adds does not', async () => {
  await applyOps(PROJ, [{ op: 'updateLayer', id: 'photo', patch: { opacity: 0.9 } }]);
  assert(manifestOf().layers[0].recipe === undefined, 'a property patch is not a recipe');
  const op: Op = { op: 'replaceImage', id: 'photo', fill: { width: 40, height: 24, background: '#cc4444' } };
  await applyOps(PROJ, [op]);
  const layer = manifestOf().layers[0];
  assert(layer.recipe?.op === 'replaceImage' && layer.recipe.by === 'agent' && typeof layer.recipe.at === 'number', 'the op, who ran it, when');
  assert(JSON.stringify(layer.recipe.params) === JSON.stringify({ id: 'photo', fill: { width: 40, height: 24, background: '#cc4444' } }), `the op as it was given: ${JSON.stringify(layer.recipe.params)}`);
  // a later baking op is what made the layer now
  await applyOps(PROJ, [{ op: 'cleanMatte', id: 'photo', radius: 2, force: true }]);
  assert(manifestOf().layers[0].recipe?.op === 'cleanMatte', 'replaced by the last op that rewrote the layer');
  assert(!('force' in (manifestOf().layers[0].recipe!.params as object)), 'force is how a batch gets past the guard, not what made the pixels');
});

await test('an op that makes a layer beside the one it rewrote stamps both', async () => {
  await applyOps(PROJ, [{ op: 'addLayer', layer: { id: 'split-me', kind: 'image', name: '要分开的' }, imageSource: join(PROJ, 'images/photo.png'), above: 'photo' }]);
  await applyOps(PROJ, [{ op: 'frequencySeparate', id: 'split-me', radius: 4 }]);
  const m = manifestOf();
  const stamped = m.layers.filter((l) => l.recipe?.op === 'frequencySeparate');
  assert(stamped.length === 2, `the low (the layer itself, rewritten) and the new high copy both carry it (${stamped.length})`);
  assert(stamped.some((l) => l.id === 'split-me') && stamped.filter((l) => l.id !== 'split-me').length === 1, 'one new layer beside the one it rewrote');
  assert(stamped.every((l) => l.recipe!.part === undefined), 'a single new layer is not "a part of" anything');
  assert(stamped.every((l) => (l.recipe!.params as { radius: number }).radius === 4), 'and the parameters');
});

await test('the batch that makes a layer again: a new id, and only what the op takes', () => {
  const tone: Layer['recipe'] = { op: 'toneBands', part: 'base', by: 'agent', at: 1, params: { source: 'photo', id: 'tones', name: '肤色', bands: 5, levels: [20, 60, 120], blur: 4, clip: true, curve: [{ level: 20, color: [1, 2, 3] }] } };
  const batch = rerunBatch(tone, 'tones');
  assert(batch.length === 1 && batch[0].op === 'toneBands' && batch[0].id === 'tones-again', 'under a fresh id: the old one is taken by the layer itself');
  assert(!('curve' in batch[0]) && !('part' in batch[0]) && batch[0].bands === 5 && batch[0].clip === true, 'the curve it measured is a record, not an input; the op\'s own arguments stay');
  const strokes: Layer['recipe'] = { op: 'fieldStrokes', by: 'owner', at: 1, seed: 3, params: { source: 'photo', spacing: 5, palette: { bands: 4, stops: [{ level: 1, color: [0, 0, 0] }] } } };
  const sb = rerunBatch(strokes, 'hair')[0];
  assert(sb.id === 'hair-again' && sb.spacing === 5 && sb.seed === 3 && JSON.stringify(sb.palette) === JSON.stringify({ bands: 4 }), 'the palette as asked without the stops it measured, and the seed from the recipe');
  assert(rerunIsExact(tone) && rerunIsExact(strokes) && !rerunIsExact({ op: 'warp', params: {} }), 'which re-runs need nothing but the project');
  assert(reopenable(strokes) === 'fieldStrokes' && reopenable(tone) === 'toneBands' && reopenable({ op: 'warp', params: {} }) === null, 'which dialogs can open again from one');
  assert(reopenable({ op: 'fieldStrokes', params: { palette: { colors: [[1, 2, 3]] } } }) === null, 'a palette given as colours has no form in the stroke dialog');
  assert(recipeOf({ id: 'x', kind: 'image' } as Layer) === null, 'no recipe: made by hand, or by an operation that left no record');
});

await test('a recipe reads back as the batch that makes the same layer again', async () => {
  // restore a plain photo and bake strokes from it with a fixed seed
  rmSync(join(PROJ, 'manifest.json'));
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify(BASE));
  const stripes = createCanvas(W, H);
  const sx = stripes.getContext('2d');
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = Math.round(128 + 60 * Math.sin((2 * Math.PI * (x + y * 0.6)) / 6));
    sx.fillStyle = `rgb(${v},${v},${v})`;
    sx.fillRect(x, y, 1, 1);
  }
  writeFileSync(join(PROJ, 'images/photo.png'), stripes.toBuffer('image/png'));
  await applyOps(PROJ, [{ op: 'fieldStrokes', source: 'photo', id: 'strands', bake: true, spacing: 2, seed: 11 }]);
  const first = manifestOf().layers.find((l) => l.id === 'strands')!;
  const read = recipeOf(first)!;
  const batch = read.rerun as Array<Record<string, unknown>>;
  assert(Array.isArray(batch) && batch[0].id === 'strands-again' && batch[0].bake === true && batch[0].seed === 11, `the bake and the seed, under a new id: ${JSON.stringify(batch[0]).slice(0, 160)}`);
  await applyOps(PROJ, batch as unknown as Op[]);
  const again = manifestOf().layers.find((l) => l.id === 'strands-again')!;
  assert(again.recipe?.op === 'fieldStrokes' && again.recipe.seed === 11, 'the new layer carries the same recipe, seed included');
  assert(readFileSync(join(PROJ, first.imageFile!)).equals(readFileSync(join(PROJ, again.imageFile!))), 'and the same pixels, byte for byte');
  loadProject(PROJ);
  // tone bands record what a re-run needs too
  await applyOps(PROJ, [{ op: 'toneBands', source: 'photo', id: 'tones', bands: 4, name: '色阶' }]);
  const base = manifestOf().layers.find((l) => l.id === 'tones')!;
  const tp = base.recipe!.params as Record<string, unknown>;
  assert(tp.bands === 4 && tp.clip === true && tp.name === '色阶' && Array.isArray(tp.curve) && Array.isArray(tp.levels), `the op's arguments and the measured curve: ${JSON.stringify(tp).slice(0, 160)}`);
});

// ---- an agent's batch is copy-on-write for the snapshots ----------------------
/** a snapshot record as the editor writes one: the files its manifest names, stamped as they are now */
const takeSnapshotRecord = (dir: string, id: string, files: string[]): void => {
  mkdirSync(join(dir, 'snapshots', id), { recursive: true });
  const stamps: Record<string, string> = {};
  for (const rel of files) {
    const st = statSync(join(dir, rel));
    stamps[rel] = stampOf({ size: st.size, mtimeMs: st.mtimeMs });
  }
  writeFileSync(join(dir, 'snapshots', id, 'manifest.json'), readFileSync(join(dir, 'manifest.json')));
  writeFileSync(join(dir, 'snapshots', id, 'snapshot.json'), JSON.stringify({ id, name: id, at: 1, files: stamps, kept: [], lost: [] }));
};
const recordOf = (dir: string, id: string): { files: Record<string, string>; kept: string[]; lost: string[] } =>
  JSON.parse(readFileSync(join(dir, 'snapshots', id, 'snapshot.json'), 'utf8'));

await test('a batch that replaces a file keeps the bytes for every snapshot that names it', async () => {
  const dir = join(TMP, 'cow');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'img.png'), png(16, 16, '#ff0000'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: 16, height: 16 }, layers: [{ id: 'img', kind: 'image', imageFile: 'images/img.png', madeBy: 'agent' }] }));
  const red = readFileSync(join(dir, 'images', 'img.png'));
  takeSnapshotRecord(dir, 'before', ['images/img.png']);
  takeSnapshotRecord(dir, 'later', ['images/img.png']);
  await applyOps(dir, [{ op: 'replaceImage', id: 'img', fill: { width: 24, height: 24, background: '#0000ff' } }]);
  assert(!readFileSync(join(dir, 'images', 'img.png')).equals(red), 'the batch replaced the file');
  for (const id of ['before', 'later']) {
    assert(readFileSync(join(dir, 'snapshots', id, 'files', 'images', 'img.png')).equals(red), `${id}: the snapshot holds the bytes it saw`);
    const rec = recordOf(dir, id);
    assert(rec.kept.join() === 'images/img.png' && rec.lost.length === 0, `${id}: the record says so (${JSON.stringify(rec)})`);
  }
  // the second batch finds nothing to keep: one copy, not one per batch
  await applyOps(dir, [{ op: 'replaceImage', id: 'img', fill: { width: 24, height: 24, background: '#00ff00' } }]);
  assert(readFileSync(join(dir, 'snapshots', 'before', 'files', 'images', 'img.png')).equals(red), 'still the first bytes');
});

await test('a file the other hand replaced first is lost, and the record says so', async () => {
  const dir = join(TMP, 'cow-lost');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'img.png'), png(16, 16, '#ff0000'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: 16, height: 16 }, layers: [{ id: 'img', kind: 'image', imageFile: 'images/img.png', madeBy: 'agent' }] }));
  takeSnapshotRecord(dir, 's', ['images/img.png']);
  // something outside the op channel rewrites the file before any batch touched it
  writeFileSync(join(dir, 'images', 'img.png'), png(20, 20, '#888888'));
  await applyOps(dir, [{ op: 'replaceImage', id: 'img', fill: { width: 24, height: 24, background: '#0000ff' } }]);
  const rec = recordOf(dir, 's');
  assert(rec.lost.join() === 'images/img.png' && rec.kept.length === 0, `lost, not kept: ${JSON.stringify(rec)}`);
  assert(!existsSync(join(dir, 'snapshots', 's', 'files', 'images', 'img.png')), 'no copy was made of bytes that are not the snapshot\'s');
});

await test('a file that did not exist when the snapshot was taken is marked, so a restore removes it', async () => {
  const dir = join(TMP, 'cow-new');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'img.png'), png(16, 16, '#ff0000'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: 16, height: 16 }, layers: [{ id: 'img', kind: 'image', imageFile: 'images/img.png', madeBy: 'agent' }] }));
  mkdirSync(join(dir, 'snapshots', 's'), { recursive: true });
  writeFileSync(join(dir, 'snapshots', 's', 'snapshot.json'), JSON.stringify({ id: 's', name: 's', at: 1, files: { 'images/img.mask.png': 'missing' }, kept: [], lost: [] }));
  await applyOps(dir, [{ op: 'setMask', id: 'img', source: (() => {
    const p = join(TMP, 'cow-mask.png');
    writeFileSync(p, png(16, 16, '#ffffff'));
    return p;
  })() }]);
  assert(recordOf(dir, 's').kept.join() === 'images/img.mask.png', 'marked kept with nothing under it');
  assert(!existsSync(join(dir, 'snapshots', 's', 'files')), 'nothing to hold: a restore removes the file');
});

await test('prune keeps for the snapshots too: a file the project no longer names may be a snapshot\'s', () => {
  const dir = join(TMP, 'cow-prune');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'img.png'), png(16, 16, '#ff0000'));
  writeFileSync(join(dir, 'images', 'old.png'), png(12, 12, '#00ff00'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 13, canvas: { width: 16, height: 16 }, layers: [{ id: 'img', kind: 'image', imageFile: 'images/img.png', madeBy: 'agent' }] }));
  takeSnapshotRecord(dir, 's', ['images/img.png', 'images/old.png']);
  const old = readFileSync(join(dir, 'images', 'old.png'));
  deleteUnreferenced(dir, unreferencedFiles(dir, JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))));
  assert(!existsSync(join(dir, 'images', 'old.png')), 'the listing was deleted');
  assert(readFileSync(join(dir, 'snapshots', 's', 'files', 'images', 'old.png')).equals(old), 'the snapshot holds what the deletion replaced');
});

await test('the stamps of the two hands read the same state as the same', () => {
  // the shell reports whole milliseconds, Node fractional ones
  assert(sameStamp('120:1700000000123', '120:1700000000123.4001') && sameStamp('120:1700000000123', '120:1700000000123'), 'same size and millisecond');
  // the shell truncates to whole milliseconds: its "…123" and Node's "…123.9" are one state all through
  // the millisecond — and so is Node's "…124" when the double rounded .9999 up to it
  assert(sameStamp('120:1700000000123', '120:1700000000123.9') && sameStamp('120:1700000000123.9', '120:1700000000123'), 'a truncated stamp and a fractional one name the same state all through the millisecond');
  assert(sameStamp('120:1700000000123', '120:1700000000124') && sameStamp('120:1700000000123', '120:1700000000124.0002'), 'the last tenth of a millisecond reads as the next whole one in a double');
  assert(!sameStamp('120:1700000000123', '120:1700000000124.0005') && !sameStamp('120:1700000000123.4', '120:1700000000124.4'), 'but a reading past that is another state');
  assert(!sameStamp('120:1700000000123', '121:1700000000123.4001') && !sameStamp('120:1700000000123', '120:1700000000124.6'), 'another size or another millisecond');
  assert(!sameStamp('missing', '120:1700000000123') && !sameStamp(null, '120:1700000000123') && sameStamp('missing', 'missing'), 'missing is its own state');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
