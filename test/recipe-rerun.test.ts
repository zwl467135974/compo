/**
 * A raster transform's recipe, re-run in place (2026-11-28): the op records
 * what it read (`recipe.input`), the shared step (`src/raster-transforms.ts`)
 * turns those pixels into the layer again — the op's own pixels, byte for
 * byte — and the lookup finds them where they are: still on disk when the op
 * wrote a new file, kept by a snapshot when it rewrote its own. With the
 * parameters edited, the re-run is the op run with those parameters.
 * Run: npx tsx test/recipe-rerun.test.ts
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { parseSnapshotRecord, stampOf } from '../src/hygiene.js';
import { findRecipeInput, rerunInPlace } from '../src/recipe.js';
import { RASTER_TRANSFORM_OPS, runRasterTransform, type RasterTransformOp } from '../src/raster-transforms.js';
import type { Layer, Manifest, RecipeInput } from '../src/types.js';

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

// ---- the fixture ---------------------------------------------------------------
const W = 200, H = 150;
const TMP = mkdtempSync(join(tmpdir(), 'compo-recipe-rerun-'));
const BASE = join(TMP, 'base');
mkdirSync(join(BASE, 'images'), { recursive: true });
/** a picture from a function of its pixels */
const png = (at: (x: number, y: number) => [number, number, number, number?]): Buffer => {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  const d = x.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) {
    const o = (y * W + i) * 4;
    const [r, g, b, a] = at(i, y);
    d.data[o] = r; d.data[o + 1] = g; d.data[o + 2] = b; d.data[o + 3] = a ?? 255;
  }
  x.putImageData(d, 0, 0);
  return cv.toBuffer('image/png');
};
const hash = (x: number, y: number): number => {
  let h = (x * 374761393 + y * 668265263 + 982451653) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const scene = (x: number, y: number): [number, number, number] => {
  const v = 128 + 50 * Math.sin(x * 0.07 + y * 0.03) + 40 * Math.cos(x * 0.03 - y * 0.09) + (hash(x, y) - 0.5) * 20;
  return [v + 30, v, 255 - v];
};
const scenePng = png((x, y) => scene(x, y));
// a cut-out with a dark, desaturated halo: cleanMatte's work
writeFileSync(join(BASE, 'images', 'cut.png'), png((x, y) => {
  const r = Math.hypot(x - 100, y - 75);
  if (r < 50) return [...scene(x, y), 255];
  if (r < 75) return [60, 58, 56, Math.round(((75 - r) / 25) * 150)];
  return [0, 0, 0, 0];
}));
// an opaque blob on transparency: the puppet mesh needs one
writeFileSync(join(BASE, 'images', 'blob.png'), png((x, y) => (Math.hypot((x - 100) / 70, (y - 75) / 50) < 1 ? [...scene(x, y), 255] : [0, 0, 0, 0])));
for (const id of ['one', 'two', 'three', 'four', 'five']) writeFileSync(join(BASE, 'images', `${id}.png`), scenePng);
writeFileSync(join(BASE, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 25, canvas: { width: W, height: H },
  layers: [
    { id: 'cut', kind: 'image', name: 'cut', imageFile: 'images/cut.png', madeBy: 'agent' },
    { id: 'blob', kind: 'image', name: 'blob', imageFile: 'images/blob.png', madeBy: 'agent' },
    { id: 'one', kind: 'image', name: 'one', imageFile: 'images/one.png', madeBy: 'agent' },
    { id: 'two', kind: 'image', name: 'two', imageFile: 'images/two.png', madeBy: 'agent' },
    { id: 'three', kind: 'image', name: 'three', imageFile: 'images/three.png', madeBy: 'agent', transform: { x: 10, y: 5, width: W, height: H } },
    { id: 'four', kind: 'image', name: 'four', imageFile: 'images/four.png', madeBy: 'agent' },
    { id: 'five', kind: 'image', name: 'five', imageFile: 'images/five.png', madeBy: 'agent' },
  ],
} satisfies Manifest));

/** the six, each over the layer that suits it */
const RUNS: Array<[RasterTransformOp, Record<string, unknown>, string]> = [
  ['cleanMatte', { radius: 4 }, 'cut'],
  ['puppetWarp', { pins: [{ src: [60, 50], dst: [85, 45] }, { src: [120, 100], dst: [110, 125] }], mode: 'normal' }, 'blob'],
  ['contentAwareMove', { region: { x: 20, y: 20, w: 50, h: 40 }, to: { x: 110, y: 70 }, seed: 7 }, 'one'],
  ['contentAwareScale', { width: 150, height: 110 }, 'two'],
  ['warp', { corners: [{ x: 15, y: 0 }, { x: 215, y: 10 }, { x: 200, y: 160 }, { x: 0, y: 150 }] }, 'three'],
  ['applyLensProfile', { model: 'EF-M 18-55', focal: 18 }, 'four'],
];
/** an op writes its own file again, or a new one beside it */
const REWRITES_OWN = new Set(['cleanMatte', 'puppetWarp', 'applyLensProfile']);
type Run = (typeof RUNS)[number];
const REWRITERS = RUNS.filter((r): r is Run => REWRITES_OWN.has(r[0]));
const NEW_FILE = RUNS.filter((r): r is Run => !REWRITES_OWN.has(r[0]));

const pixelsOf = async (file: string | Buffer): Promise<{ data: Uint8ClampedArray; width: number; height: number }> => {
  const img = await loadImage(typeof file === 'string' ? readFileSync(file) : file);
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  return { data: x.getImageData(0, 0, img.width, img.height).data, width: img.width, height: img.height };
};
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
/** what the editor's backend statts: every file under images/ */
const statsOf = (dir: string): Record<string, { size: number; mtimeMs: number }> => {
  const out: Record<string, { size: number; mtimeMs: number }> = {};
  for (const f of readdirSync(join(dir, 'images'))) {
    const st = statSync(join(dir, 'images', f));
    out[`images/${f}`] = { size: st.size, mtimeMs: st.mtimeMs };
  }
  return out;
};
const snapshotsOf = (dir: string) => (readdirSync(join(dir, 'snapshots'), { recursive: true }) as string[])
  .filter((f) => f.endsWith('snapshot.json'))
  .map((f) => parseSnapshotRecord(readFileSync(join(dir, 'snapshots', f), 'utf8'))!)
  .filter((s) => s);
/** a snapshot record as the editor writes one, before the op runs */
const takeSnapshotRecord = (dir: string, id: string, files: string[]): void => {
  mkdirSync(join(dir, 'snapshots', id), { recursive: true });
  const stamps: Record<string, string> = {};
  for (const rel of files) stamps[rel] = stampOf(statSync(join(dir, rel)));
  writeFileSync(join(dir, 'snapshots', id, 'manifest.json'), readFileSync(join(dir, 'manifest.json')));
  writeFileSync(join(dir, 'snapshots', id, 'snapshot.json'), JSON.stringify({ id, name: id, at: 1, files: stamps, kept: [], lost: [] }));
};
/** the op channel's write: the step's pixels through a canvas — a premultiplied
 *  store, read straight again — which moves the RGB under a low alpha */
const throughCanvas = (pixels: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray => {
  const x = createCanvas(width, height).getContext('2d')!;
  const id = x.createImageData(width, height);
  id.data.set(pixels);
  x.putImageData(id, 0, 0);
  return x.getImageData(0, 0, width, height).data;
};
let runs = 0;
/** a fresh copy of the fixture with one op applied through the TS channel */
const run = async (name: string, params: Record<string, unknown>, layerId: string, snapshot = false) => {
  const dir = join(TMP, `run-${++runs}-${name}`);
  cpSync(BASE, dir, { recursive: true });
  const before = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const layerBefore = before.layers.find((l) => l.id === layerId)!;
  const st = statSync(join(dir, layerBefore.imageFile!));
  const stamp = stampOf({ size: st.size, mtimeMs: st.mtimeMs });
  const inputPixels = await pixelsOf(join(dir, layerBefore.imageFile!));
  if (snapshot) takeSnapshotRecord(dir, 'before', [layerBefore.imageFile!]);
  await applyOps(dir, [{ op: name, id: layerId, ...params, force: true } as Op]);
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const layer = m.layers.find((l) => l.id === layerId)!;
  return { dir, m, layer, layerBefore, stamp, inputPixels };
};

await test('every raster transform records what it read: the file, its stamp, the placement — and v26', async () => {
  assert(JSON.stringify(RASTER_TRANSFORM_OPS) === JSON.stringify(['warp', 'contentAwareScale', 'contentAwareMove', 'puppetWarp', 'cleanMatte', 'applyLensProfile']), 'the six');
  for (const [name, params, layerId] of RUNS) {
    const { m, layer, layerBefore, stamp } = await run(name, params, layerId);
    assert(m.version === 26, `${name}: the document is v26 (${m.version})`);
    const input = layer.recipe?.input;
    assert(input && input.file === layerBefore.imageFile && input.stamp === stamp, `${name}: the file and its stamp as the op read them (${JSON.stringify(input)} vs ${layerBefore.imageFile} ${stamp})`);
    assert(JSON.stringify(input.transform) === JSON.stringify(layerBefore.transform), `${name}: the placement as it read it (${JSON.stringify(input.transform)} vs ${JSON.stringify(layerBefore.transform)})`);
    assert(rerunInPlace(layer.recipe!), `${name}: its recipe re-runs in place`);
    // the params are the op as it was given, without its name and `force`
    const p = layer.recipe!.params as Record<string, unknown>;
    assert(p.op === undefined && p.force === undefined && p.model === (params as Record<string, unknown>).model && JSON.stringify(p.corners ?? p.region ?? p.pins ?? p.radius) === JSON.stringify((params as Record<string, unknown>).corners ?? (params as Record<string, unknown>).region ?? (params as Record<string, unknown>).pins ?? (params as Record<string, unknown>).radius), `${name}: the parameters as given`);
  }
});

await test('the op is the shared step over what it read: its file, pixel for pixel', async () => {
  for (const [name, params, layerId] of RUNS) {
    const { dir, layer, layerBefore, inputPixels } = await run(name, params, layerId);
    const out = await runRasterTransform(name, { pixels: new Uint8ClampedArray(inputPixels.data), width: inputPixels.width, height: inputPixels.height, transform: layerBefore.transform }, layer.recipe!.params);
    const wrote = await pixelsOf(join(dir, layer.imageFile!));
    assert(out.width === wrote.width && out.height === wrote.height, `${name}: ${out.width}×${out.height} as written ${wrote.width}×${wrote.height}`);
    assert(same(throughCanvas(out.pixels, out.width, out.height), wrote.data), `${name}: the step's pixels, through the op channel's canvas, are the file's`);
    assert(JSON.stringify(out.transform) === JSON.stringify(layer.transform), `${name}: the placement as written (${JSON.stringify(out.transform)} vs ${JSON.stringify(layer.transform)})`);
    assert(JSON.stringify(out.puppetWarp) === JSON.stringify(layer.puppetWarp), `${name}: the metadata as written`);
    assert(out.file === 'same' ? layer.imageFile === layerBefore.imageFile : layer.imageFile === layerBefore.imageFile!.replace(/\.png$/i, out.file.suffix), `${name}: the file it wrote (${out.file})`);
  }
});

await test('found on disk: an op that wrote a new file left what it read where it was', async () => {
  for (const [name, params, layerId] of NEW_FILE) {
    const { dir, layer, inputPixels, layerBefore } = await run(name, params, layerId);
    const found = findRecipeInput(layer.recipe!.input!, statsOf(dir), []);
    assert(found && found.rel === layerBefore.imageFile && found.snapshot === null, `${name}: the file itself (${JSON.stringify(found)})`);
    const again = await pixelsOf(join(dir, found!.rel));
    assert(same(again.data, inputPixels.data), `${name}: the bytes the op read`);
  }
});

await test('found by a snapshot: an op that rewrote its file left the old bytes only there', async () => {
  for (const [name, params, layerId] of REWRITERS) {
    // without a snapshot taken before it, the pixels it read are gone
    const bare = await run(name, params, layerId);
    assert(findRecipeInput(bare.layer.recipe!.input!, statsOf(bare.dir), []) === null, `${name}: nothing holds them`);
    // with one, the batch kept them, and the re-run over them is the layer again
    const { dir, layer, layerBefore, inputPixels } = await run(name, params, layerId, true);
    const found = findRecipeInput(layer.recipe!.input!, statsOf(dir), snapshotsOf(dir));
    assert(found && found.rel === `snapshots/before/files/${layerBefore.imageFile}` && found.snapshot?.id === 'before', `${name}: the snapshot's copy (${JSON.stringify(found)})`);
    const kept = await pixelsOf(join(dir, found!.rel));
    assert(same(kept.data, inputPixels.data), `${name}: the copy is what the op read`);
    const out = await runRasterTransform(name, { pixels: new Uint8ClampedArray(kept.data), width: kept.width, height: kept.height, transform: layerBefore.transform }, layer.recipe!.params);
    const wrote = await pixelsOf(join(dir, layer.imageFile!));
    assert(same(throughCanvas(out.pixels, out.width, out.height), wrote.data), `${name}: the re-run is the layer, pixel for pixel`);
  }
});

await test('with other parameters the re-run is the op with those parameters', async () => {
  const asked = { width: 120, height: 90 };
  const a = await run('contentAwareScale', asked, 'five');
  const b = await run('contentAwareScale', { width: 150, height: 110 }, 'five');
  const out = await runRasterTransform('contentAwareScale', { pixels: new Uint8ClampedArray(b.inputPixels.data), width: W, height: H, transform: b.layerBefore.transform }, { ...asked });
  const fresh = await pixelsOf(join(a.dir, a.layer.imageFile!));
  assert(out.width === 120 && out.height === 90 && same(throughCanvas(out.pixels, out.width, out.height), fresh.data), 'the step over what the first op read, asked 120×90, is an op asked 120×90');
});

await test('the lookup counts a file by the stamp the recipe recorded and nothing else', async () => {
  const input: RecipeInput = { file: 'images/x.png', stamp: '120:1700000000123.4' };
  assert(findRecipeInput(input, { 'images/x.png': { size: 120, mtimeMs: 1700000000123 } }, [])?.rel === 'images/x.png', 'the shell statts whole milliseconds: the same state');
  assert(findRecipeInput(input, { 'images/x.png': { size: 120, mtimeMs: 1700000000124.6 } }, []) === null, 'written since');
  assert(findRecipeInput(input, { 'images/x.png': { size: 121, mtimeMs: 1700000000123.4 } }, []) === null, 'another size');
  assert(findRecipeInput(input, {}, []) === null, 'gone');
  assert(findRecipeInput({ ...input, stamp: 'missing' }, {}, []) === null, 'a missing file is nobody\'s input');
  const record = (files: Record<string, string>, kept: string[], lost: string[] = []) => ({ id: 's', name: '快照', at: 1, files, kept, lost });
  assert(findRecipeInput(input, {}, [record({ 'images/x.png': '120:1700000000123' }, ['images/x.png'])])?.rel === 'snapshots/s/files/images/x.png', 'a snapshot that holds that state and kept the file');
  assert(findRecipeInput(input, {}, [record({ 'images/x.png': '120:1700000000123' }, [])]) === null, 'the state, but nothing kept');
  assert(findRecipeInput(input, {}, [record({ 'images/x.png': '118:1700000000000.1' }, ['images/x.png'])]) === null, 'kept, but another state');
  assert(findRecipeInput(input, {}, [record({ 'images/x.png': '120:1700000000123' }, ['images/x.png'], ['images/x.png'])]) === null, 'kept and then lost');
  // the newest snapshot that holds it answers
  const two = [record({ 'images/x.png': '118:1700000000000.1' }, ['images/x.png']), { ...record({ 'images/x.png': '120:1700000000123' }, ['images/x.png']), id: 'newer', at: 2 }];
  assert(findRecipeInput(input, {}, two)?.snapshot?.id === 'newer', 'newest first');
  // a snapshot record the shell wrote (truncated) and a recipe the agent wrote (fractional,
  // past the half of the millisecond — and past the last tenth, where the double rounds up)
  const byHand = (stamp: string) => findRecipeInput({ ...input, stamp }, {}, [record({ 'images/x.png': '120:1700000000123' }, ['images/x.png'])])?.rel;
  assert(byHand('120:1700000000123.9012') === 'snapshots/s/files/images/x.png' && byHand('120:1700000000124') === 'snapshots/s/files/images/x.png', 'the two hands\' stamps of one state');
});

await test("what is not a raster transform's recipe carries no input, and says so", async () => {
  const dir = join(TMP, 'split');
  cpSync(BASE, dir, { recursive: true });
  await applyOps(dir, [{ op: 'frequencySeparate', id: 'five', radius: 4, force: true }]);
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const low = m.layers.find((l) => l.id === 'five')!;
  assert(low.recipe?.op === 'frequencySeparate' && low.recipe.input === undefined && m.version === 25, 'a split is two layers, not a raster rewritten: no input, no version bump');
  assert(!rerunInPlace(low.recipe!) && rerunInPlace({ op: 'cleanMatte', params: {} }), 'which recipes re-run in place');
});

await test('the step refuses what the op refuses, in its words', async () => {
  const blank = { pixels: new Uint8ClampedArray(16 * 16 * 4), width: 16, height: 16 };
  const says = async (name: string, params: Record<string, unknown>): Promise<string> => {
    try { await runRasterTransform(name as never, blank, params); return 'nothing'; } catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  assert(await says('contentAwareMove', { region: { x: 0, y: 0, w: 1.5, h: 2 }, to: { x: 0, y: 0 } }) === 'contentAwareMove: region.w must be an integer (got 1.5)', 'a fractional region');
  assert((await says('contentAwareMove', { region: { x: 10, y: 10, w: 20, h: 20 }, to: { x: 0, y: 0 } })).includes('must sit fully inside the 16×16 raster'), 'a region past the raster');
  assert(await says('contentAwareScale', { width: 1, height: 8 }) === 'contentAwareScale: width must be an integer in [2, 30000]', 'a width under 2');
  assert(await says('warp', { corners: [{ x: 0, y: 0 }] }) === 'warp: needs exactly 4 corners (TL, TR, BR, BL)', 'one corner');
  assert(await says('puppetWarp', { pins: [] }) === 'puppetWarp: needs at least one pin', 'no pin');
  assert(await says('applyLensProfile', { model: 'zzz-no-such-lens' }) === 'applyLensProfile: no calibrated lens matches "zzz-no-such-lens"', 'no such lens');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
