/**
 * Apply receipts, dry run and the null-clears patch — the agent surface's
 * "look before committing" (the iteration list's 3.4). A mutation's reply
 * carries the result: what changed, what was written, what each touched
 * layer looks like; a dry run answers the same from a scratch copy.
 * Run: npx tsx test/apply-receipt.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { asciiMap, stampTree } from '../src/receipt.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-receipt-'));
// scratch copies an interrupted earlier run left behind must not fail this one
for (const stale of readdirSync(tmpdir())) {
  if (stale.startsWith('compo-dryrun-')) rmSync(join(tmpdir(), stale), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
const approx = (v: number, want: number, tol = 0.01): boolean => Math.abs(v - want) <= tol;

const W = 64, H = 64;

/** a canvas-sized red layer in the top half, transparent below */
function halfRed(): Buffer {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#ff0000';
  cx.fillRect(0, 0, W, H / 2);
  return cv.toBuffer('image/png');
}
const SRC = join(TMP, 'half.png');
writeFileSync(SRC, halfRed());
/** a full opaque blue raster */
const BLUE = join(TMP, 'blue.png');
{
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#0000ff';
  cx.fillRect(0, 0, W, H);
  writeFileSync(BLUE, cv.toBuffer('image/png'));
}

function fresh(name: string): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 1, canvas: { width: W, height: H }, layers: [] }) + '\n');
  return proj;
}

/** every file under a project with its bytes — the "nothing changed" witness */
function snapshot(proj: string): Record<string, string> {
  const out: Record<string, string> = {};
  out['manifest.json'] = readFileSync(join(proj, 'manifest.json'), 'utf8');
  const images = join(proj, 'images');
  if (readdirSync(proj).includes('images')) {
    for (const f of readdirSync(images)) out[`images/${f}`] = readFileSync(join(images, f)).toString('base64');
  }
  return out;
}

await test('a null patch value clears its optional field — a clip can be released over JSON', async () => {
  const proj = fresh('clip');
  // clipping is a v2 field
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 2, canvas: { width: W, height: H }, layers: [] }) + '\n');
  await applyOps(proj, [
    // the base covers the left half only
    { op: 'addLayer', layer: { id: 'base', kind: 'image', transform: { x: 0, y: 0, width: W / 2, height: H } }, imageSource: SRC },
    { op: 'addLayer', layer: { id: 'top', kind: 'image', clipTo: 'base' }, imageSource: BLUE },
  ]);
  let m = loadProject(proj).manifest;
  assert(m.layers[1].clipTo === 'base', 'the clip is set');
  // while clipped, the blue layer shows over the base and nowhere else
  const clipped = await probeProject(proj, { points: [{ x: W - 4, y: 4 }] });
  assert(clipped.points[0].a === 0, `clipped: no blue right of the base (a=${clipped.points[0].a})`);

  const r = await applyOps(proj, [{ op: 'updateLayer', id: 'top', patch: { clipTo: null } }]);
  m = loadProject(proj).manifest;
  assert(!('clipTo' in m.layers[1]), 'clipTo is gone from the layer, not null');
  assert(r.touched.join() === 'top' && r.removed.length === 0, `touched=[${r.touched}]`);
  assert(r.written.length === 0, 'a property patch writes no file');
  const freed = await probeProject(proj, { points: [{ x: W - 4, y: 4 }] });
  assert(freed.points[0].a === 255 && freed.points[0].b === 255, `released: blue now covers the whole canvas (rgba=${JSON.stringify(freed.points[0])})`);

  // null on a field that is already absent is a no-op; null clears any optional field
  const again = await applyOps(proj, [
    { op: 'updateLayer', id: 'top', patch: { clipTo: null } },
    { op: 'updateLayer', id: 'top', patch: { opacity: 0.8 } },
  ]);
  assert(again.touched.join() === 'top', `touched=[${again.touched}]`);
  const last = await applyOps(proj, [{ op: 'updateLayer', id: 'top', patch: { locked: null, opacity: 0.5 } }]);
  assert(last.touched.join() === 'top', 'a patch with one null and one value still lands the value');
  const layer = loadProject(proj).manifest.layers[1];
  assert(!('locked' in layer) && layer.opacity === 0.5, 'locked cleared, opacity applied');
});

await test('the report names the touched and removed layers and the files written', async () => {
  const proj = fresh('touched');
  const a = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'a', kind: 'image' }, imageSource: SRC },
    { op: 'addLayer', layer: { id: 'b', kind: 'image', name: 'copy', imageFile: 'images/a.png' } },
  ]);
  assert(a.touched.join() === 'a,b', `touched=[${a.touched}]`);
  assert(a.written.join() === 'images/a.png', `written=[${a.written}] (one file: b shares it)`);
  assert(a.removed.length === 0, 'nothing removed');

  const b = await applyOps(proj, [{ op: 'updateLayer', id: 'b', patch: { opacity: 0.5 } }]);
  assert(b.touched.join() === 'b', `touched=[${b.touched}] — a is untouched`);

  // a patch that changes nothing touches nothing
  const same = await applyOps(proj, [{ op: 'updateLayer', id: 'b', patch: { opacity: 0.5 } }]);
  assert(same.touched.length === 0 && same.receipts?.length === 0, 'an identical patch is not a change');

  const c = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'gone', kind: 'image' }, imageSource: SRC },
    { op: 'removeLayer', id: 'gone' },
  ]);
  assert(c.removed.length === 0, `removed=[${c.removed}] — added and removed inside one batch is neither`);
  assert(c.touched.length === 0, 'a layer added and removed inside one batch is not touched');
  assert(c.receipts?.length === 0, 'and gets no receipt');

  const d = await applyOps(proj, [{ op: 'removeLayer', id: 'a' }]);
  assert(d.removed.join() === 'a', `removed=[${d.removed}]`);
  assert(d.touched.length === 0 && d.receipts?.length === 0, 'a removal gets no receipt');
  assert(!d.layerIds.includes('a'), 'the stack no longer has it');
});

await test('receipts: bounds, coverage, mean colour, mask reveal, ASCII map, thumbnail', async () => {
  const proj = fresh('receipts');
  const r = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'px', kind: 'image', name: 'red' }, imageSource: SRC },
    { op: 'setMask', id: 'px', fill: [
      { shape: 'rect', x: 0, y: 0, width: W, height: H, color: '#000000' },
      { shape: 'rect', x: 0, y: 0, width: W / 2, height: H / 2, color: '#ffffff' },
    ] },
  ]);
  const rec = r.receipts?.[0];
  assert(rec && rec.id === 'px' && rec.name === 'red', `receipt ${JSON.stringify(rec)?.slice(0, 200)}`);
  assert(rec.width === W && rec.height === H, 'raster size');
  assert(rec.bbox?.x === 0 && rec.bbox.y === 0 && rec.bbox.w === W && rec.bbox.h === H / 2, `bbox ${JSON.stringify(rec.bbox)}`);
  assert(approx(rec.coverage ?? 0, 0.5), `coverage ${rec.coverage} — half the raster is opaque`);
  assert(rec.mean?.[0] === 255 && rec.mean?.[1] === 0 && rec.mean?.[2] === 0, `mean ${rec.mean}`);
  assert(rec.doc?.h === H / 2, 'the doc box mirrors the raster box at the identity transform');
  assert(r.written.sort().join() === 'images/px.mask.png,images/px.png', `written=[${r.written}]`);

  const mask = rec.mask;
  assert(mask, 'the receipt carries the mask');
  assert(mask.space === 'layer' && mask.width === W && mask.height === H, 'mask size');
  assert(approx(mask.reveal, 0.25), `reveal ${mask.reveal} — a quarter of the raster is white`);
  assert(mask.bbox?.w === W / 2 && mask.bbox.h === H / 2, `mask bbox ${JSON.stringify(mask.bbox)}`);
  // the map: the top-left quarter dense, the rest clear
  assert(mask.ascii && mask.ascii.length === Math.round((32 * H) / W / 2), `${mask.ascii?.length} rows`);
  assert(mask.ascii![0].startsWith('@@@@@@@@') && mask.ascii![0].endsWith('        '), `row 0 "${mask.ascii![0]}"`);
  assert(mask.ascii![mask.ascii!.length - 1].trim() === '', 'the bottom row is clear');
  assert(rec.thumb, 'a written layer gets a thumbnail');
  const thumb = await loadImage(Buffer.from(rec.thumb!, 'base64'));
  assert(thumb.width === 128 && thumb.height === 128, `thumb ${thumb.width}×${thumb.height}`);
  assert(rec.thumb!.length < 20000, `thumb is small (${rec.thumb!.length} base64 chars)`);

  // an adjustment layer: its kind, no raster
  const adj = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 1 } } },
  ]);
  assert(adj.receipts?.[0].kind === 'adjustment' && adj.receipts[0].adjustment === 'exposure', 'adjustment receipt');
  assert(adj.receipts[0].bbox === undefined && !adj.receipts[0].thumb, 'no raster, no thumbnail');
  assert(adj.written.length === 0, 'an adjustment layer writes no file');
});

await test('a transform moves the doc box; caps turn maps and thumbnails off', async () => {
  const proj = fresh('docbox');
  const r = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'px', kind: 'image', transform: { x: 10, y: 20, width: W * 2, height: H * 2 } }, imageSource: SRC },
  ]);
  const rec = r.receipts![0];
  assert(rec.doc?.x === 10 && rec.doc?.y === 20 && rec.doc?.w === W * 2 && rec.doc?.h === H, `doc ${JSON.stringify(rec.doc)} — the bbox scales with the layer`);
  const none = await applyOps(proj, [
    { op: 'removeLayer', id: 'px' },
    { op: 'addLayer', layer: { id: 'q', kind: 'image' }, imageSource: SRC },
  ], { maps: 0, thumbs: 0 });
  assert(!none.receipts?.find((x) => x.id === 'q')?.thumb, 'thumbs: 0 → none');
  // an opaque composite previews as JPEG
  const flat = await applyOps(proj, [{ op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: BLUE }], { preview: true });
  assert(flat.preview?.mimeType === 'image/jpeg', `opaque preview ${flat.preview?.mimeType}`);
});

await test('dry run: the report describes the result and the project does not move', async () => {
  const proj = fresh('dry');
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'px', kind: 'image' }, imageSource: SRC }]);
  const before = snapshot(proj);
  const stamps = stampTree(join(proj, 'images'), 'images');

  const dry = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'new', kind: 'image' }, imageSource: SRC },
    { op: 'setMask', id: 'px', fill: [{ shape: 'rect', x: 0, y: 0, width: W / 2, height: H, color: '#ffffff' }] },
    { op: 'updateLayer', id: 'px', patch: { opacity: 0.25 } },
  ], { dryRun: true, preview: true });
  assert(dry.dryRun === true, 'the report says it was a dry run');
  assert(dry.root === loadProject(proj).root, 'the report names the real project');
  assert(dry.touched.join() === 'px,new', `touched=[${dry.touched}]`);
  assert(dry.written.sort().join() === 'images/new.png,images/px.mask.png', `written=[${dry.written}]`);
  assert(approx(dry.receipts!.find((x) => x.id === 'px')!.mask!.reveal, 0.5), 'the scratch mask was measured');
  assert(dry.layerIds.includes('new'), 'the draft stack includes the new layer');
  assert(dry.preview?.data && dry.preview.mimeType === 'image/png' && dry.preview.width === W, `preview ${dry.preview?.mimeType} (transparent halves stay PNG)`);
  const shot = await loadImage(Buffer.from(dry.preview!.data, 'base64'));
  assert(shot.width === W && shot.height === H, 'preview size');

  assert(JSON.stringify(snapshot(proj)) === JSON.stringify(before), 'manifest and every image byte are unchanged');
  const m = loadProject(proj).manifest;
  assert(m.layers.length === 1 && m.layers[0].id === 'px' && !m.layers[0].mask && m.layers[0].opacity === undefined, 'the saved project never saw the batch');
  assert([...stampTree(join(proj, 'images'), 'images').keys()].join() === [...stamps.keys()].join(), 'no file was left behind in images/');
  const leftovers = readdirSync(tmpdir()).filter((n) => n.startsWith('compo-dryrun-'));
  assert(leftovers.length === 0, `scratch copies left in the temp dir: ${leftovers.join()}`);

  // the same batch for real now lands
  const real = await applyOps(proj, [{ op: 'addLayer', layer: { id: 'new', kind: 'image' }, imageSource: SRC }]);
  assert(real.dryRun === undefined && real.touched.join() === 'new', 'a real apply');
});

await test('dry run: a bad batch fails loudly and touches nothing; the selective copy path works', async () => {
  const proj = fresh('drybad');
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'px', kind: 'image' }, imageSource: SRC }]);
  const before = snapshot(proj);
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'removeLayer', id: 'no-such-layer' }], { dryRun: true });
  } catch {
    threw = true;
  }
  assert(threw, 'a failing op throws');
  assert(JSON.stringify(snapshot(proj)) === JSON.stringify(before), 'the project is intact after a failed dry run');

  // past the size cap the scratch copy holds only what the batch can read
  const prev = process.env.COMPO_DRY_RUN_FULL_COPY;
  process.env.COMPO_DRY_RUN_FULL_COPY = '1';
  try {
    const r = await applyOps(proj, [
      { op: 'setMask', id: 'px', fill: [{ shape: 'rect', x: 0, y: 0, width: W, height: H, color: '#ffffff' }] },
    ], { dryRun: true });
    assert(r.receipts?.[0].mask?.reveal === 1, 'the layer was readable in the selective copy');
  } finally {
    if (prev === undefined) delete process.env.COMPO_DRY_RUN_FULL_COPY;
    else process.env.COMPO_DRY_RUN_FULL_COPY = prev;
  }
  assert(JSON.stringify(snapshot(proj)) === JSON.stringify(before), 'still untouched');
});

await test('asciiMap: block means, the ramp, and aspect', () => {
  // cells are about twice as tall as wide, so the rows are cols·h/w/2:
  // an 8×4 field at 8 columns prints 2 rows
  const rows = asciiMap((i) => (i % 8 < 4 ? 1 : 0), 8, 4, 8);
  assert(rows.length === 2 && rows[0] === '@@@@    ' && rows[1] === '@@@@    ', JSON.stringify(rows));
  const flat = asciiMap(() => 0.5, 8, 8, 8);
  assert(flat.length === 4 && flat[0] === '++++++++', JSON.stringify(flat));
});

await test('a group layer and a blank layer get receipts without pixels', async () => {
  const proj = fresh('group');
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 4, canvas: { width: W, height: H }, layers: [] }) + '\n');
  const r = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'g', kind: 'image', isGroup: true, name: 'bag' } },
    { op: 'addLayer', layer: { id: 'c', kind: 'image', parentId: 'g' }, above: 'g' },
  ]);
  const g = r.receipts?.find((x) => x.id === 'g');
  assert(g?.kind === 'group' && g.children === 1, `group receipt ${JSON.stringify(g)}`);
  const c = r.receipts?.find((x) => x.id === 'c');
  assert(c?.kind === 'image' && c.bbox === null && c.coverage === 0 && !c.thumb, `blank layer ${JSON.stringify(c)}`);
});

await test('a clip whose base has no pixel where you look still clips (compositor regression)', async () => {
  const proj = fresh('clipoff');
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 4, canvas: { width: W, height: H }, layers: [] }) + '\n');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'base', kind: 'image', transform: { x: 0, y: 0, width: W / 2, height: H } }, imageSource: SRC },
    { op: 'addLayer', layer: { id: 'top', kind: 'image', clipTo: 'base' }, imageSource: BLUE },
    { op: 'addLayer', layer: { id: 'live', kind: 'image', imageFile: 'images/top.png', maskSourceId: 'base', transform: { x: 0, y: 0, width: W, height: H } } },
  ]);
  // one-point probes: the sparse region does not contain the base, so the
  // base has no unit there — the gate used to be skipped and these read 255
  const beside = await probeProject(proj, { points: [{ x: W - 4, y: 4 }, { x: W - 4, y: 60 }] });
  assert(beside.points[0].a === 0, `clipped, right of the base: a=${beside.points[0].a}`);
  assert(beside.points[1].a === 0, `live-masked by the same base: a=${beside.points[1].a}`);
  const over = await probeProject(proj, { points: [{ x: 4, y: 4 }] });
  assert(over.points[0].b === 255 && over.points[0].a === 255, `over the base both show (${JSON.stringify(over.points[0])})`);

  // a base wholly off-canvas reveals nothing anywhere — in the full render too
  await applyOps(proj, [{ op: 'updateLayer', id: 'base', patch: { transform: { x: W + 8, y: 0, width: W / 2, height: H } } }]);
  const gone = await probeProject(proj, { points: [{ x: 4, y: 4 }, { x: 40, y: 60 }] });
  assert(gone.points.every((pt) => pt.a === 0), `off-canvas base: ${JSON.stringify(gone.points)}`);
  const { renderProjectPng } = await import('../src/render.js');
  const img = await loadImage(await renderProjectPng(loadProject(proj)));
  const cv = createCanvas(img.width, img.height);
  const cx = cv.getContext('2d');
  cx.drawImage(img, 0, 0);
  const d = cx.getImageData(0, 0, img.width, img.height).data;
  let alpha = 0;
  for (let i = 3; i < d.length; i += 4) alpha += d[i];
  assert(alpha === 0, `the full render is empty (alpha sum ${alpha})`);
});

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
