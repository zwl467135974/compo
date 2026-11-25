/**
 * Render views — the agent's way to look (the iteration list's 3.1): a
 * rect at a scale equals the full render cropped (bit for bit when every
 * input is per-pixel, and through the full render when a kernel is in the
 * stack), a layer subset renders alone, a mask or an alpha channel comes
 * back as grey, and the image reply picks its codec.
 * Run: npx tsx test/render-view.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { renderViewCanvas } from '../src/render-view.js';
import { imageReply } from '../src/image-reply.js';
import { renderProjectCanvas } from '../src/render.js';
import { loadProject } from '../src/loader.js';
import { gridCompare } from '../src/paint/grid-compare.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-view-'));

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

const W = 96, H = 72;

/** a 48×48 raster: a red disc on transparency */
function discPng(): Buffer {
  const cv = createCanvas(48, 48);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#e03030';
  cx.beginPath();
  cx.arc(24, 24, 20, 0, Math.PI * 2);
  cx.fill();
  return cv.toBuffer('image/png');
}
/** a 96×72 opaque blue raster */
function bluePng(): Buffer {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#2040c0';
  cx.fillRect(0, 0, W, H);
  return cv.toBuffer('image/png');
}
const DISC = join(TMP, 'disc.png');
const BLUE = join(TMP, 'blue.png');
writeFileSync(DISC, discPng());
writeFileSync(BLUE, bluePng());

function fresh(name: string): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 2, canvas: { width: W, height: H }, layers: [] }) + '\n');
  return proj;
}
type Cv = Canvas;
const at2 = (d: Uint8ClampedArray, x: number, y: number, w = W): number[] => Array.from(d.slice((y * w + x) * 4, (y * w + x) * 4 + 4));
const pixels = (cv: Cv): Uint8ClampedArray => cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
const crop = (src: Cv, x: number, y: number, w: number, h: number): Cv => {
  const cv = createCanvas(w, h);
  cv.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);
  return cv;
};
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

await test('a rect view is the full render cropped, bit for bit (region path)', async () => {
  const proj = fresh('region');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: BLUE },
    { op: 'addLayer', layer: { id: 'disc', kind: 'image', transform: { x: 30, y: 12, width: 60, height: 50 }, opacity: 0.8 } , imageSource: DISC },
    { op: 'setMask', id: 'disc', fill: [{ shape: 'rect', x: 40, y: 0, width: 30, height: H, color: '#ffffff' }] },
    { op: 'addLayer', layer: { id: 'shade', kind: 'image', clipTo: 'bg', transform: { x: 10, y: 40, width: 50, height: 30 } }, imageSource: DISC },
  ]);
  const p = loadProject(proj);
  const full = await renderProjectCanvas(p);
  for (const rect of [{ x: 0, y: 0, w: W, h: H }, { x: 35, y: 20, w: 40, h: 30 }, { x: 91, y: 67, w: 20, h: 20 }, { x: 37.6, y: 9.2, w: 11.1, h: 50.7 }]) {
    const v = await renderViewCanvas(p, { rect });
    const { x, y, w, h } = v.rect;
    assert(v.path === 'region', `path ${v.path}`);
    assert(v.canvas.width === w && v.canvas.height === h, `${v.canvas.width}×${v.canvas.height} for a ${w}×${h} rect`);
    assert(same(pixels(v.canvas), pixels(crop(full, x, y, w, h))), `rect ${JSON.stringify(rect)} differs from the cropped full render`);
  }
  // a rect partly outside is clamped; one wholly outside is refused
  const edge = await renderViewCanvas(p, { rect: { x: -10, y: 60, w: 30, h: 40 } });
  assert(edge.rect.x === 0 && edge.rect.y === 60 && edge.rect.h === 12, `clamped ${JSON.stringify(edge.rect)}`);
  let msg = '';
  try {
    await renderViewCanvas(p, { rect: { x: 200, y: 0, w: 10, h: 10 } });
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('lies outside'), msg);
});

await test('with a spatial kernel in the stack the view goes through the full render', async () => {
  const proj = fresh('kernel');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: BLUE },
    { op: 'addLayer', layer: { id: 'blur', kind: 'adjustment', adjustment: { type: 'gaussian-blur', radius: 6 } } },
  ]);
  const p = loadProject(proj);
  const v = await renderViewCanvas(p, { rect: { x: 20, y: 10, w: 30, h: 30 } });
  assert(v.path === 'full', `path ${v.path}`);
  assert(same(pixels(v.canvas), pixels(crop(await renderProjectCanvas(p), 20, 10, 30, 30))), 'equals the cropped full render');
  // the kernel-free subset takes the region path again
  const solo = await renderViewCanvas(p, { layers: ['bg'], rect: { x: 20, y: 10, w: 30, h: 30 } });
  assert(solo.path === 'region', `solo path ${solo.path}`);
});

await test('a layer subset renders alone: solo clips, groups bring their children', async () => {
  const proj = fresh('subset');
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: BLUE },
    { op: 'addLayer', layer: { id: 'disc', kind: 'image' }, imageSource: DISC },
    { op: 'addLayer', layer: { id: 'clipped', kind: 'image', clipTo: 'bg', opacity: 0.5 }, imageSource: DISC },
    { op: 'addLayer', layer: { id: 'g', kind: 'image', isGroup: true, opacity: 0.5 } },
    { op: 'addLayer', layer: { id: 'child', kind: 'image', parentId: 'g', transform: { x: 48, y: 24, width: 48, height: 48 } }, imageSource: DISC, above: 'g' },
  ]);
  const p = loadProject(proj);
  assert(p.manifest.layers.length === 5, `5 layers (${p.manifest.layers.map((l) => l.id).join()})`);
  // the disc alone: opaque red in its middle, the checkerboard elsewhere
  const solo = await renderViewCanvas(p, { layers: ['disc'] });
  assert(solo.layers.join() === 'disc' && solo.path === 'region', `${solo.layers} ${solo.path}`);
  assert(solo.backdrop === 'checker', `backdrop ${solo.backdrop}`);
  const d = pixels(solo.canvas);
  const at = (x: number, y: number): number[] => Array.from(d.slice((y * W + x) * 4, (y * W + x) * 4 + 4));
  assert(at(24, 24).join() === '224,48,48,255', `centre ${at(24, 24)} (opaque pixels exact)`);
  const grey = at(80, 60);
  assert(grey[3] === 255 && grey[0] === grey[1] && grey[1] === grey[2] && (grey[0] === 110 || grey[0] === 150), `checker elsewhere ${grey}`);
  // raw pixels on request
  const raw = await renderViewCanvas(p, { layers: ['disc'], backdrop: 'none' });
  assert(raw.backdrop === 'none' && at2(pixels(raw.canvas), 80, 60).join() === '0,0,0,0', 'backdrop none keeps the alpha');
  // solo: the clip base outside the set is not applied — the clipped disc shows at half opacity
  const unclipped = pixels((await renderViewCanvas(p, { layers: ['clipped'], backdrop: 'none' })).canvas);
  const half = Array.from(unclipped.slice((24 * W + 24) * 4, (24 * W + 24) * 4 + 4));
  assert(half[3] === 128 && half[0] >= 222, `solo clipped layer ${half}`);
  // with the base in the set the clip holds (the disc lies on the base everywhere here)
  const both = pixels((await renderViewCanvas(p, { layers: ['bg', 'clipped'] })).canvas);
  const over = Array.from(both.slice((24 * W + 24) * 4, (24 * W + 24) * 4 + 4));
  assert(over[3] === 255 && over[0] > 100 && over[0] < 130, `half-opacity red over blue ${over}`);
  // a named group brings its child; the group's own opacity applies
  const grouped = await renderViewCanvas(p, { layers: ['g'], backdrop: 'black' });
  assert(grouped.layers.join() === 'g,child', grouped.layers.join());
  assert(grouped.backdrop === 'black', `flat backdrop ${grouped.backdrop}`);
  const gd = pixels(grouped.canvas);
  const gpx = Array.from(gd.slice((48 * W + 72) * 4, (48 * W + 72) * 4 + 4));
  assert(gpx[3] === 255 && gpx[0] >= 111 && gpx[0] <= 113 && gpx[1] <= 25, `group opacity over black ${gpx}`);
  let msg = '';
  try {
    await renderViewCanvas(p, { layers: ['nope'] });
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('no layer with id "nope"'), msg);
  // a HIDDEN layer that is named is shown: "look at this layer" is the
  // request, and a hidden reference photo under a painting is the usual case
  const wholeBefore = at2(pixels((await renderViewCanvas(loadProject(proj))).canvas), 24, 24);
  await applyOps(proj, [{ op: 'updateLayer', id: 'disc', patch: { visible: false } }]);
  assert(at2(pixels((await renderViewCanvas(loadProject(proj))).canvas), 24, 24).join() !== wholeBefore.join(), 'hidden in the whole-stack view: the layers below show');
  const shown = pixels((await renderViewCanvas(loadProject(proj), { layers: ['disc'], backdrop: 'none' })).canvas);
  assert(at2(shown, 24, 24).join() === '224,48,48,255', `a named hidden layer renders: ${at2(shown, 24, 24)}`);
});

await test('scale: a zoom keeps pixels crisp, a reduction averages', async () => {
  const proj = fresh('scale');
  // a 2-pixel image: black | white
  const cv = createCanvas(2, 1);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#000';
  cx.fillRect(0, 0, 1, 1);
  cx.fillStyle = '#fff';
  cx.fillRect(1, 0, 1, 1);
  const src = join(TMP, 'bw.png');
  writeFileSync(src, cv.toBuffer('image/png'));
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'bw', kind: 'image', transform: { x: 10, y: 10, width: 2, height: 1 } }, imageSource: src }]);
  const p = loadProject(proj);
  const zoom = await renderViewCanvas(p, { rect: { x: 10, y: 10, w: 2, h: 1 }, scale: 4 });
  assert(zoom.canvas.width === 8 && zoom.canvas.height === 4, `${zoom.canvas.width}×${zoom.canvas.height}`);
  const z = pixels(zoom.canvas);
  const row = Array.from({ length: 8 }, (_, x) => z[x * 4]);
  assert(row.join() === '0,0,0,0,255,255,255,255', `crisp blocks: ${row}`);
  // a 0.5 reduction of a bigger raster averages (a checker becomes mid-grey)
  const big = createCanvas(64, 64);
  const bx = big.getContext('2d');
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    bx.fillStyle = (x + y) % 2 ? '#000' : '#fff';
    bx.fillRect(x, y, 1, 1);
  }
  const chk = join(TMP, 'checker.png');
  writeFileSync(chk, big.toBuffer('image/png'));
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'chk', kind: 'image' }, imageSource: chk }]);
  const small = await renderViewCanvas(loadProject(proj), { rect: { x: 0, y: 0, w: 64, h: 64 }, scale: 0.5, layers: ['chk'] });
  assert(small.canvas.width === 32 && small.canvas.height === 32, `${small.canvas.width}×${small.canvas.height}`);
  const sd = pixels(small.canvas);
  const first = Array.from(sd.slice(0, 4));
  assert(first[0] > 118 && first[0] < 138 && first[3] === 255, `averaged ${first}`);
  let msg = '';
  try {
    await renderViewCanvas(loadProject(proj), { scale: 17 });
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('at most 16'), msg);
});

await test('channel views: a mask and an alpha as grey, placed as the compositor places them', async () => {
  const proj = fresh('channel');
  await applyOps(proj, [
    // the disc scaled onto (10,6)-(82,62); a mask showing its left half only
    { op: 'addLayer', layer: { id: 'disc', kind: 'image', transform: { x: 10, y: 6, width: 72, height: 56 } }, imageSource: DISC },
    { op: 'setMask', id: 'disc', fill: [{ shape: 'rect', x: 0, y: 0, width: 46, height: H, color: '#ffffff' }] },
  ]);
  const p = loadProject(proj);
  const mask = pixels((await renderViewCanvas(p, { layers: ['disc'], channel: 'mask', scale: 1 })).canvas);
  assert(mask[3] === 255 && mask[(30 * W + 30) * 4] === 255 && mask[(30 * W + 60) * 4] === 0, `mask: white left of x=46, black right (${mask[(30 * W + 30) * 4]}, ${mask[(30 * W + 60) * 4]})`);
  assert(mask[0] === 0 && mask[1] === 0 && mask[2] === 0, 'grey: R = G = B');
  const alpha = pixels((await renderViewCanvas(p, { layers: ['disc'], channel: 'alpha' })).canvas);
  // the disc's own transparency: opaque at its centre (10 + 36, 6 + 28), clear at its corners
  assert(alpha[((6 + 28) * W + (10 + 36)) * 4] === 255 && alpha[((6 + 28) * W + (10 + 36)) * 4 + 1] === 255, 'centre opaque');
  assert(alpha[(8 * W + 12) * 4] === 0 && alpha[(8 * W + 12) * 4 + 3] === 255, 'corner clear, on an opaque plane');
  assert(alpha[(30 * W + 60) * 4] === 255, 'the alpha view ignores the mask');
  // an unlinked mask lies on its placement
  await applyOps(proj, [{ op: 'setMask', id: 'disc', fill: [{ shape: 'rect', x: 0, y: 0, width: W, height: H, color: '#ffffff' }], maskPlacement: { x: 60, y: 30, width: 20, height: 20 } }]);
  const placed = pixels((await renderViewCanvas(loadProject(proj), { layers: ['disc'], channel: 'mask' })).canvas);
  assert(placed[(40 * W + 70) * 4] === 255 && placed[(40 * W + 30) * 4] === 0 && placed[(20 * W + 70) * 4] === 0, 'white inside the placement, black outside');
  let msg = '';
  try {
    await renderViewCanvas(p, { layers: ['disc', 'disc'], channel: 'mask' });
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('exactly one layer'), msg);
  msg = '';
  try {
    await renderViewCanvas(p, { layers: ['canvas'], channel: 'alpha' });
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.includes('no layer with id'), msg);
});

await test('an opaque view is never given a backdrop', async () => {
  const proj = fresh('opaqueview');
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'bg', kind: 'image' }, imageSource: BLUE }]);
  const v = await renderViewCanvas(loadProject(proj), { rect: { x: 0, y: 0, w: 20, h: 20 } });
  assert(v.backdrop === 'none', v.backdrop);
  assert(at2(pixels(v.canvas), 5, 5, 20).join() === '32,64,192,255', at2(pixels(v.canvas), 5, 5, 20).join());
});

await test('the image reply: JPEG when opaque, PNG when anything shows through, never over the side limit', async () => {
  const opaque = createCanvas(3000, 1000);
  opaque.getContext('2d').fillStyle = '#336699';
  opaque.getContext('2d').fillRect(0, 0, 3000, 1000);
  const a = await imageReply(opaque, 1024);
  assert(a.mimeType === 'image/jpeg' && a.width === 1024 && a.height === 341, `${a.mimeType} ${a.width}×${a.height}`);
  const clear = createCanvas(3000, 1000);
  const b = await imageReply(clear, 1024);
  assert(b.mimeType === 'image/png' && b.width === 1024 && b.height === 341, `${b.mimeType} ${b.width}×${b.height}`);
  const c = await imageReply(opaque, 4000, { pngOnly: true });
  assert(c.mimeType === 'image/png' && c.width === 3000, `png only, ${c.width}`);
  const img = await loadImage(Buffer.from(a.data, 'base64'));
  assert(img.width === 1024, 'the bytes decode');
});

await test('gridCompare with a mask: only the selected pixels count, the rest leave the rankings', () => {
  const w = 8, h = 8;
  // a: light everywhere; b: dark on the left half, light on the right
  const a = new Uint8ClampedArray(w * h * 4).fill(255);
  const b = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < 4; x++) b.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
  // the selection: the right half only — where the two agree
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) mask.fill(255, y * w + 4, (y + 1) * w);
  const open = gridCompare(a, b, w, h, 2, 2);
  // the two left cells differ by 255 on every channel (441 capped to a 9 in the heat)
  assert(open.meanDE === 220.8 && open.heat.join('/') === '90/90', `unmasked ${open.meanDE} ${open.heat}`);
  const limited = gridCompare(a, b, w, h, 2, 2, mask);
  assert(limited.meanDE === 0 && limited.maxDE === 0, `masked ${limited.meanDE} ${limited.maxDE}`);
  assert(limited.heat.join('/') === ' 0/ 0', `heat outside the mask is a space: ${limited.heat}`);
  const left = limited.cells[0], right = limited.cells[1];
  assert(left.dE === -1 && left.coverage === 0 && right.dE === 0 && right.coverage === 1, `cells ${JSON.stringify([left.dE, left.coverage, right.dE, right.coverage])}`);
  assert(limited.worst.every((k) => k.dE >= 0) && limited.worst.length === 2, 'the worst list holds the compared cells only');
});

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
