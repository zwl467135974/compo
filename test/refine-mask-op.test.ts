/**
 * refineMask and the selection kernels — the agent surface's mask toolkit
 * (the iteration list's 3.3): the 选择并遮住 chain, expand / contract,
 * feather, the edge-aware feather and the magnetic boundary snap as ops
 * over a layer's mask, and face-parse classes as a mask source. The
 * kernels are checked against brute-force references; the editor's
 * Selection class runs the same functions.
 * Run: npx tsx test/refine-mask-op.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { expandContractMask, featherMask, guidedFeatherMask, snapMaskToEdges } from '../src/paint/selection-mods.js';
import { refineSelectionMask } from '../src/paint/refine-mask.js';
import { rleEncodeFaceParse } from '../src/paint/face-parse-core.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';
import { Selection } from '../editor/src/selection.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-refine-'));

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
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** deterministic pseudo-random masks */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ── brute-force references ───────────────────────────────────────────
function refMorph(mask: Uint8Array, W: number, H: number, r: number, grow: boolean): Uint8Array {
  const bin = Array.from(mask, (v) => (v >= 128 ? 1 : 0));
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let m = grow ? 0 : 1;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const v = bin[Math.min(H - 1, Math.max(0, y + dy)) * W + Math.min(W - 1, Math.max(0, x + dx))];
      m = grow ? Math.max(m, v) : Math.min(m, v);
    }
    out[y * W + x] = m ? 255 : 0;
  }
  return out;
}
function refFeather(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  let src = new Uint8Array(mask);
  const dst = new Uint8Array(W * H);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[y * W + Math.min(W - 1, Math.max(0, x + k))];
      dst[y * W + x] = Math.trunc(sum / (2 * r + 1));
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += dst[Math.min(H - 1, Math.max(0, y + k)) * W + x];
      src[y * W + x] = Math.trunc(sum / (2 * r + 1));
    }
  }
  return src;
}

await test('expand / contract and feather match brute-force references', () => {
  const W = 37, H = 29;
  const rand = rng(7);
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = rand() < 0.5 ? Math.floor(rand() * 256) : 0;
  const keep = new Uint8Array(mask);
  for (const d of [1, 3, -1, -2]) {
    assert(same(expandContractMask(mask, W, H, d), refMorph(mask, W, H, Math.abs(d), d > 0)), `expand/contract ${d}`);
  }
  assert(same(expandContractMask(mask, W, H, 0), mask), 'delta 0 is a copy');
  for (const r of [1, 2, 5]) {
    assert(same(featherMask(mask, W, H, r), refFeather(mask, W, H, r)), `feather ${r}`);
  }
  assert(same(featherMask(mask, W, H, 0.4), mask), 'a radius below 1 is a copy');
  assert(same(mask, keep), 'the kernels never modify their input');
});

await test("the editor's Selection runs the same kernels", () => {
  const W = 40, H = 30;
  const rand = rng(11);
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = rand() < 0.4 ? 255 : 0;
  for (const d of [2, -1, -6]) {
    const sel = new Selection(W, H);
    sel.setMask(new Uint8Array(mask));
    sel.modify(d);
    const want = expandContractMask(mask, W, H, d);
    // a sparse random mask contracted by 6 px may vanish — then the editor drops the selection
    const alive = want.some((v) => v > 0);
    assert(alive ? sel.mask && same(sel.mask, want) : sel.mask === null, `modify(${d})`);
  }
  const sel = new Selection(W, H);
  sel.setMask(new Uint8Array(mask));
  sel.feather(2);
  assert(same(sel.mask!, featherMask(mask, W, H, 2)), 'feather(2)');
  // contracted away → the editor drops the selection
  const dot = new Uint8Array(W * H);
  dot[5 * W + 5] = 255;
  const s2 = new Selection(W, H);
  s2.setMask(dot);
  s2.modify(-3);
  assert(s2.mask === null, 'a selection contracted away is no selection');
});

await test('refineSelectionMask: smooth kills speckles and closes holes; contrast sharpens', () => {
  const W = 32, H = 32;
  const m = new Uint8Array(W * H);
  m.fill(255, 8 * W + 8, 24 * W + 24); // a 16×16 block
  m[2 * W + 2] = 255; // a speckle
  m[4 * W + 5] = 255;
  m[15 * W + 15] = 0; // a hole
  const out = refineSelectionMask(m, W, H, { smooth: 2 });
  assert(out[2 * W + 2] === 0 && out[4 * W + 5] === 0, 'speckles gone');
  assert(out[15 * W + 15] === 255, 'hole closed');
  assert(out[8 * W + 8] === 255 && out[7 * W + 8] === 0, 'the block keeps its 16×16 size after open+close');
  const soft = new Uint8Array(W * H).fill(100);
  soft.fill(160, 0, W * H / 2);
  const sharp = refineSelectionMask(soft, W, H, { contrast: 4 });
  assert(sharp[0] === 255 && sharp[W * H - 1] === 16, `contrast: 160 → ${sharp[0]}, 100 → ${sharp[W * H - 1]}`);
});

/** a 64×64 image: dark left of a vertical step, light right of it */
function stepImage(W = 64, H = 64, split = 32): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const v = x < split ? 20 : 230;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  return d;
}
function leftMask(W: number, H: number, width: number): Uint8Array {
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) m.fill(255, y * W, y * W + width);
  return m;
}
const rowOf = (m: Uint8Array, W: number, y: number): number[] => Array.from(m.slice(y * W, (y + 1) * W));

await test('snap: an outline that overshoots the edge is pulled back, one that stops short is grown out', () => {
  const W = 64, H = 64;
  const img = stepImage(W, H, 32);
  // Sobel marks the pixels either side of the step: columns 31 and 32
  const over = snapMaskToEdges(leftMask(W, H, 40), img, W, H, 8, 120);
  let r = rowOf(over, W, 40);
  assert(r[31] === 255 && r[32] === 255 && r[33] === 0 && r[39] === 0, `overshoot: edge cols ${r.slice(28, 42).join(',')} (want …255,255,0…)`);
  const under = snapMaskToEdges(leftMask(W, H, 26), img, W, H, 8, 120);
  r = rowOf(under, W, 40);
  assert(r[25] === 255 && r[30] === 255 && r[31] === 255 && r[32] === 0 && r[33] === 0, `undershoot: ${r.slice(22, 36).join(',')} (want …255,255,0…)`);
  // on the edge already: nothing to do
  const on = leftMask(W, H, 32);
  assert(same(snapMaskToEdges(on, img, W, H, 8, 120), on), 'an outline on the edge does not move');
});

await test('snap: no edge in reach, no edge at all, an empty mask — the outline stays put', () => {
  const W = 64, H = 64;
  const flat = new Uint8ClampedArray(W * H * 4).fill(200);
  for (let i = 3; i < flat.length; i += 4) flat[i] = 255;
  const m = leftMask(W, H, 20);
  m[10 * W + 10] = 90; // a soft pixel inside
  assert(same(snapMaskToEdges(m, flat, W, H, 8, 120), m), 'a flat image: bit-identical');
  // an image whose only edge is far away
  const img = stepImage(W, H, 55);
  const out = snapMaskToEdges(m, img, W, H, 8, 120);
  assert(same(out, m), 'an edge 35 px away is out of reach');
  const empty = new Uint8Array(W * H);
  assert(same(snapMaskToEdges(empty, img, W, H, 8, 120), empty), 'an empty mask stays empty');
});

await test('snap: a threshold below the noise keeps stray edges from pulling the outline', () => {
  const W = 64, H = 64;
  const img = stepImage(W, H, 32);
  // a faint line 3 px outside an outline at 20: Sobel reads 4·(40−20) = 80,
  // under the 120 threshold — too weak to pull the outline out to it
  for (let y = 0; y < H; y++) for (let x = 23; x < 24; x++) {
    const i = (y * W + x) * 4;
    img[i] = img[i + 1] = img[i + 2] = 40;
  }
  const m = leftMask(W, H, 20);
  const out = snapMaskToEdges(m, img, W, H, 8, 120);
  const r = rowOf(out, W, 40);
  assert(r[19] === 255 && r[20] === 0 && r[23] === 0, `the faint line is ignored: ${r.slice(17, 26).join(',')}`);
});

await test('guided feather: flat boundaries soften, a boundary on a strong edge stays hard', () => {
  const W = 64, H = 64;
  const img = stepImage(W, H, 40);
  // a bar from x=20 to the step at 40: its left edge sits in a flat area, its right edge on the step
  const m = leftMask(W, H, 40);
  for (let y = 0; y < H; y++) m.fill(0, y * W, y * W + 20);
  const out = guidedFeatherMask(m, img, W, H, 3, 120);
  const r = rowOf(out, W, 40);
  assert(r[19] > 0 && r[19] < 255 && r[20] < 255, `flat edge softened: 19→${r[19]}, 20→${r[20]}`);
  assert(r[39] === 255 && r[40] === 0, `edge on the step stays hard: 39→${r[39]}, 40→${r[40]}`);
});

// ── the ops ──────────────────────────────────────────────────────────
const W = 64, H = 64;

function png(draw: (cx: CanvasRenderingContext2D) => void, name: string): string {
  const cv = createCanvas(W, H);
  draw(cv.getContext('2d') as unknown as CanvasRenderingContext2D);
  const file = join(TMP, name);
  writeFileSync(file, cv.toBuffer('image/png'));
  return file;
}
/** an opaque 40×40 square at (12,12) on transparency */
const SQUARE = png((cx) => {
  cx.fillStyle = '#c08040';
  cx.fillRect(12, 12, 40, 40);
}, 'square.png');
/** the step image as a file: dark left of x=32, light right of it */
const STEP = png((cx) => {
  cx.fillStyle = '#141414';
  cx.fillRect(0, 0, 32, H);
  cx.fillStyle = '#e6e6e6';
  cx.fillRect(32, 0, 32, H);
}, 'step.png');

function fresh(name: string): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 20, canvas: { width: W, height: H }, layers: [] }) + '\n');
  return proj;
}
async function readMask(proj: string, id: string): Promise<{ w: number; h: number; data: Uint8Array }> {
  const layer = loadProject(proj).manifest.layers.find((l) => l.id === id)!;
  const file = layer.mask?.file;
  if (!file) throw new Error(`layer ${id} has no mask`);
  const img = await loadImage(join(proj, file));
  const cv = createCanvas(img.width, img.height);
  const cx = cv.getContext('2d');
  cx.drawImage(img, 0, 0);
  const d = cx.getImageData(0, 0, img.width, img.height).data;
  const out = new Uint8Array(img.width * img.height);
  for (let i = 0, q = 0; i < d.length; i += 4, q++) out[q] = d[i];
  return { w: img.width, h: img.height, data: out };
}

await test('refineMask with no mask starts from the layer\'s transparency; expand/contract/feather match the references', async () => {
  const proj = fresh('alpha');
  const r = await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'sq', kind: 'image' }, imageSource: SQUARE },
    { op: 'refineMask', id: 'sq', expand: 3 },
  ]);
  const alpha = new Uint8Array(W * H);
  for (let y = 12; y < 52; y++) alpha.fill(255, y * W + 12, y * W + 52);
  let m = await readMask(proj, 'sq');
  assert(m.w === W && m.h === H, `mask ${m.w}×${m.h}`);
  assert(same(m.data, refMorph(alpha, W, H, 3, true)), 'expand 3 from the alpha');
  const rec = r.receipts?.find((x) => x.id === 'sq');
  assert(rec?.mask && Math.abs(rec.mask.reveal - ((46 * 46) / (W * H))) < 0.01, `receipt reveal ${rec?.mask?.reveal} (40 + 2·3 = 46 px square)`);
  assert(r.written.includes('images/sq.mask.png'), `written=${r.written}`);

  // in place now: contract 4 with a feather — the file is reused
  const r2 = await applyOps(proj, [{ op: 'refineMask', id: 'sq', expand: -4, feather: 2 }]);
  m = await readMask(proj, 'sq');
  assert(same(m.data, refFeather(refMorph(refMorph(alpha, W, H, 3, true), W, H, 4, false), W, H, 2)), 'contract 4 then feather 2, chained on the stored mask');
  assert(r2.written.join() === 'images/sq.mask.png', `written=${r2.written}`);
});

await test('refineMask: the 选择并遮住 chain, the edge-aware feather, the snap and invert as ops', async () => {
  const proj = fresh('chain');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'img', kind: 'image' }, imageSource: STEP },
    // a mask that overshoots the step by 8 px
    { op: 'setMask', id: 'img', fill: [{ shape: 'rect', x: 0, y: 0, width: 40, height: H, color: '#ffffff' }] },
  ]);
  await applyOps(proj, [{ op: 'refineMask', id: 'img', snap: { radius: 8 } }]);
  let m = await readMask(proj, 'img');
  let row = Array.from(m.data.slice(40 * W, 41 * W));
  assert(row[32] === 255 && row[33] === 0 && row[39] === 0, `snap pulled the outline back to the step: ${row.slice(28, 42).join(',')}`);

  // a hard mask feathered, then sharpened: a straight edge keeps few soft values
  await applyOps(proj, [
    { op: 'setMask', id: 'img', fill: [{ shape: 'rect', x: 0, y: 0, width: 40, height: H, color: '#ffffff' }] },
    { op: 'refineMask', id: 'img', feather: 4 },
  ]);
  const soft = (await readMask(proj, 'img')).data.slice(40 * W, 41 * W);
  const softCount = soft.filter((v) => v > 0 && v < 255).length;
  await applyOps(proj, [{ op: 'refineMask', id: 'img', contrast: 6 }]);
  m = await readMask(proj, 'img');
  row = Array.from(m.data.slice(40 * W, 41 * W));
  assert(softCount >= 4 && row.filter((v) => v > 0 && v < 255).length < softCount, `contrast ${softCount} → ${row.filter((v) => v > 0 && v < 255).length} soft values`);

  // invert flips every value
  await applyOps(proj, [{ op: 'refineMask', id: 'img', invert: true }]);
  const inv = (await readMask(proj, 'img')).data;
  assert(inv.every((v, i) => v === 255 - m.data[i]), 'invert flips every value');

  // the edge-aware feather keeps a boundary that sits on the step (x=32) hard
  // and softens one in the flat area (x=12)
  await applyOps(proj, [
    { op: 'setMask', id: 'img', fill: [{ shape: 'rect', x: 12, y: 0, width: 20, height: H, color: '#ffffff' }] },
    { op: 'refineMask', id: 'img', guided: { radius: 3 } },
  ]);
  m = await readMask(proj, 'img');
  row = Array.from(m.data.slice(40 * W, 41 * W));
  assert(row[11] > 0 && row[11] < 255, `flat edge softened (11 → ${row[11]})`);
  assert(row[31] === 255 && row[32] === 0, `edge on the step hard (31 → ${row[31]}, 32 → ${row[32]})`);
});

await test('refineMask refuses what it cannot do, and changes nothing when it does', async () => {
  const proj = fresh('refuse');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'sq', kind: 'image' }, imageSource: SQUARE },
    { op: 'addLayer', layer: { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 0.5 } } },
    { op: 'addLayer', layer: { id: 'g', kind: 'image', isGroup: true } },
  ]);
  const before = readFileSync(join(proj, 'manifest.json'), 'utf8');
  const fails = async (ops: Parameters<typeof applyOps>[1], want: string): Promise<void> => {
    let msg = '';
    try {
      await applyOps(proj, ops);
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    assert(msg.includes(want), `expected "${want}", got "${msg}"`);
  };
  await fails([{ op: 'refineMask', id: 'sq' }], 'nothing to do');
  await fails([{ op: 'refineMask', id: 'sq', expand: 9999 }], 'expected -500..500');
  // a pass that reads the image needs its radius: without one it ran on NaN and wrote an empty mask
  // (the type asks for it; a JSON batch from an agent is not typed)
  await fails([{ op: 'refineMask', id: 'sq', guided: {} as { radius: number } }], 'guided.radius: expected 1..200');
  await fails([{ op: 'refineMask', id: 'sq', snap: { edgeThreshold: 90 } as unknown as { radius: number } }], 'snap.radius: expected 1..100');
  await fails([{ op: 'refineMask', id: 'adj', expand: 2 }], 'nothing to refine');
  await fails([{ op: 'refineMask', id: 'g', expand: 2 }], 'a group carries no raster');
  await fails([{ op: 'refineMask', id: 'adj', snap: { radius: 4 } }], 'nothing to refine');
  assert(readFileSync(join(proj, 'manifest.json'), 'utf8') === before, 'a refused batch changes nothing');
});

await test('setMask faceParse: classes of a label map become the mask, on the parsed layer or another', async () => {
  const proj = fresh('parse');
  // a label map: hair left of x=32, skin right, a 6×6 ear patch at (40,10)
  const labels = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    labels.fill(17, y * W, y * W + 32);
    labels.fill(1, y * W + 32, (y + 1) * W);
  }
  for (let y = 10; y < 16; y++) labels.fill(7, y * W + 40, y * W + 46);
  const rle = rleEncodeFaceParse(labels);
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: STEP },
    { op: 'updateLayer', id: 'photo', patch: { faceParse: { W, H, rle } } },
    { op: 'addLayer', layer: { id: 'tint', kind: 'image', imageFile: 'images/photo.png', transform: { x: 0, y: 0, width: W, height: H } } },
    { op: 'addLayer', layer: { id: 'shift', kind: 'image', imageFile: 'images/photo.png', transform: { x: -32, y: 0, width: W, height: H } } },
  ]);
  const a = await applyOps(proj, [{ op: 'setMask', id: 'photo', faceParse: { classes: ['hair', 'earR'] } }]);
  let m = await readMask(proj, 'photo');
  const want = new Uint8Array(W * H);
  for (let i = 0; i < labels.length; i++) want[i] = labels[i] === 17 || labels[i] === 7 ? 255 : 0;
  assert(same(m.data, want), 'hair + right ear by name');
  assert(Math.abs(a.receipts![0].mask!.reveal - ((32 * 64 + 36) / (64 * 64))) < 0.01, `reveal ${a.receipts![0].mask?.reveal}`);

  // another layer over the same document rect sees the same mask
  await applyOps(proj, [{ op: 'setMask', id: 'tint', faceParse: { from: 'photo', classes: ['hair'] } }]);
  m = await readMask(proj, 'tint');
  assert(m.w === W && same(m.data.slice(0, 32), want.slice(0, 32)) && m.data[32] === 0, 'the same classes on another layer');

  // a layer placed 32 px left of the label map's frame: the hair lands in its right half
  await applyOps(proj, [{ op: 'setMask', id: 'shift', faceParse: { from: 'photo', classes: [17] } }]);
  m = await readMask(proj, 'shift');
  const row = Array.from(m.data.slice(40 * W, 41 * W));
  assert(row[31] === 0 && row[32] === 255 && row[63] === 255, `resampled through document space: ${row.slice(29, 35).join(',')}…`);
  // and it gates what shows (the topmost layer, so the probe reads it)
  const p = await probeProject(proj, { points: [{ x: 4, y: 40 }, { x: 60, y: 40 }] });
  assert(p.points[0].a === 255 && p.points[1].a === 0, `shift shows only its right half (${JSON.stringify(p.points.map((q) => q.a))})`);
  // an adjustment layer gets a canvas-sized mask
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 0.5 } } },
    { op: 'setMask', id: 'adj', faceParse: { from: 'photo', classes: ['skin'] } },
  ]);
  m = await readMask(proj, 'adj');
  assert(m.w === W && m.h === H && m.data[40 * W + 4] === 0 && m.data[40 * W + 60] === 255, 'canvas-sized for a layer without pixels');
});

await test('setMask faceParse refuses unknown classes and layers without a parse', async () => {
  const proj = fresh('parsebad');
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: STEP }]);
  const fails = async (ops: Parameters<typeof applyOps>[1], want: string): Promise<void> => {
    let msg = '';
    try {
      await applyOps(proj, ops);
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    assert(msg.includes(want), `expected "${want}", got "${msg}"`);
  };
  await fails([{ op: 'setMask', id: 'photo', faceParse: { classes: ['hair'] } }], 'carries no faceParse');
  const rle = rleEncodeFaceParse(new Uint8Array(W * H));
  await applyOps(proj, [{ op: 'updateLayer', id: 'photo', patch: { faceParse: { W, H, rle } } }]);
  await fails([{ op: 'setMask', id: 'photo', faceParse: { classes: ['smile'] } }], 'unknown class');
  await fails([{ op: 'setMask', id: 'photo', faceParse: { classes: [99] } }], 'unknown class');
  await fails([{ op: 'setMask', id: 'photo', faceParse: { classes: [] } }], 'classes is empty');
  await fails([{ op: 'setMask', id: 'photo', faceParse: { classes: ['hair'] }, fill: [{ shape: 'rect', x: 0, y: 0, width: 2, height: 2 }] }], 'exactly one of');
  // aliases and raw numbers name the same class
  await applyOps(proj, [{ op: 'setMask', id: 'photo', faceParse: { classes: ['EarL', 3] } }]);
  assert((await readMask(proj, 'photo')).data.every((v) => v === 0), 'a label map of background gives an empty mask for any class');
});

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
