/**
 * Merge Down (PS ⌘E): the pure half of the editor's `DocumentModel.mergeDown`
 * (src/merge-down.ts) run end to end under node — the plan, the subset the
 * pair is composited from, the record that replaces them and the references
 * that follow it. Every "the picture is unchanged" assertion renders the
 * whole document before and after through the same compositor the editor and
 * the CLI share.
 *
 * What the in-editor check of 2026-11-26 found, each pinned here: a layer
 * clipped to a merged one kept pointing at a removed id (the loader then
 * rejects the document, which autosave had already written); two clipped
 * layers merged into an unclipped one; the lower layer's blend mode was
 * dropped; two layers merged inside a group became one empty layer.
 * Run: npx tsx test/merge-down.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage, type Canvas, type Image } from '@napi-rs/canvas';
import { compose, type ComposePlatform } from '../src/compose.js';
import { applyMergeDown, mergeDownSubset, planMergeDown, type MergeDownPlan } from '../src/merge-down.js';
import { loadProject, validateProject } from '../src/loader.js';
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

// ---- fixtures -----------------------------------------------------------------
const W = 64, H = 64;
const TMP = mkdtempSync(join(tmpdir(), 'compo-merge-'));
const PROJ = join(TMP, 'proj');
mkdirSync(join(PROJ, 'images'), { recursive: true });

/** a ramp in every channel: nothing flat, so a wrong blend shows somewhere */
function photoPng(): Buffer {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  const im = x.createImageData(W, H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const o = (j * W + i) * 4;
    im.data[o] = i * 4; im.data[o + 1] = 255 - j * 4; im.data[o + 2] = (i + j) * 2; im.data[o + 3] = 255;
  }
  x.putImageData(im, 0, 0);
  return cv.toBuffer('image/png');
}
/** a disc round the middle: solid to r=20, a 6px ramp out to r=26, then nothing.
 *  `soft[i]` marks the ramp — where a gate applied to a whole merged layer is
 *  allowed to differ from the gate each layer had on its own */
const soft = new Uint8Array(W * H);
/** the mask's own value per pixel, for "where the base is solid" */
const maskLuma = new Uint8Array(W * H);
function maskPng(): Buffer {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  const im = x.createImageData(W, H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const d = Math.hypot(i - 32, j - 32);
    const v = Math.max(0, Math.min(1, (26 - d) / 6));
    if (v > 0 && v < 1) soft[j * W + i] = 1;
    const o = (j * W + i) * 4;
    im.data[o] = im.data[o + 1] = im.data[o + 2] = maskLuma[j * W + i] = Math.round(v * 255);
    im.data[o + 3] = 255;
  }
  x.putImageData(im, 0, 0);
  return cv.toBuffer('image/png');
}
/** a diagonal band over transparency (anti-aliased edges, so partial alpha) */
function strokePng(colour: string): Buffer {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.strokeStyle = colour;
  x.lineWidth = 7;
  x.lineCap = 'round';
  x.beginPath();
  x.moveTo(6, 54);
  x.bezierCurveTo(22, 6, 44, 60, 58, 10);
  x.stroke();
  return cv.toBuffer('image/png');
}

const assets = new Map<string, Image>();
const put = async (rel: string, png: Buffer): Promise<void> => {
  writeFileSync(join(PROJ, rel), png);
  assets.set(rel, await loadImage(png));
};
await put('images/photo.png', photoPng());
await put('images/mask.png', maskPng());
await put('images/green.png', strokePng('#20a060'));
await put('images/white.png', strokePng('#ffffff'));

const platform: ComposePlatform = { createCanvas };
const render = (m: Manifest): Uint8ClampedArray =>
  new Uint8ClampedArray((compose(m, assets, platform).getContext('2d').getImageData(0, 0, W, H).data));

interface Diff { max: number; differing: number; inSoft: number; outsideSoft: number; maxOutsideSoft: number }
function diff(a: Uint8ClampedArray, b: Uint8ClampedArray): Diff {
  const d: Diff = { max: 0, differing: 0, inSoft: 0, outsideSoft: 0, maxOutsideSoft: 0 };
  for (let p = 0; p < W * H; p++) {
    let worst = 0;
    for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[p * 4 + c] - b[p * 4 + c]));
    if (!worst) continue;
    d.differing++;
    d.max = Math.max(d.max, worst);
    if (soft[p]) d.inSoft++;
    else { d.outsideSoft++; d.maxOutsideSoft = Math.max(d.maxOutsideSoft, worst); }
  }
  return d;
}

// ---- what the editor does, minus the browser ------------------------------------
let seq = 0;
/** plan → subset → composite → PNG on disk → the manifest edit */
async function merge(m: Manifest, activeId: string): Promise<Layer> {
  const plan = planMergeDown(m.layers, activeId);
  assert(plan.ok, `merge ${activeId}: refused — ${JSON.stringify(plan)}`);
  const { below, active } = plan as Extract<MergeDownPlan, { ok: true }>;
  const flat = compose({ ...m, layers: mergeDownSubset(m.layers, below, active) }, assets, platform) as unknown as Canvas;
  const id = `merged-${++seq}`;
  await put(`images/${id}.png`, flat.toBuffer('image/png'));
  const merged = applyMergeDown(m, below.id, active.id, { id, imageFile: `images/${id}.png` });
  assert(merged, 'the pair was still neighbours');
  return merged;
}
/** the refusal's sentence, or null when the merge can run */
const refusal = (layers: Layer[], id: string): string | null => {
  const plan = planMergeDown(layers, id);
  return plan.ok ? null : plan.why;
};
const coverage = async (rel: string): Promise<number> => {
  const img = assets.get(rel)!;
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
  return n;
};

// ---- documents -------------------------------------------------------------------
const photo = (id = 'photo', extra: Partial<Layer> = {}): Layer => ({ id, kind: 'image', imageFile: 'images/photo.png', ...extra });
const tint = (id: string, extra: Partial<Layer> = {}): Layer => ({
  id, kind: 'solid', solid: { color: [255, 140, 40] }, opacity: 0.5, blendMode: 'multiply',
  mask: { file: 'images/mask.png', enabled: true, linked: true }, ...extra,
});
const stroke = (id: string, extra: Partial<Layer> = {}): Layer => ({ id, kind: 'image', imageFile: 'images/green.png', opacity: 0.85, ...extra });
const doc = (layers: Layer[]): Manifest => ({ format: 'compo-project', version: 25, canvas: { width: W, height: H }, layers });
/** base (a masked solid), a clipped solid, a clipped stroke — toneBands' shape */
const clipChain = (): Layer[] => [
  photo(),
  { id: 'base', kind: 'solid', solid: { color: [200, 120, 60] }, mask: { file: 'images/mask.png', enabled: true, linked: true } },
  { id: 'shade', kind: 'solid', solid: { color: [30, 40, 140] }, opacity: 0.6, clipTo: 'base' },
  stroke('paint', { clipTo: 'base' }),
];
const names = (m: Manifest) => m.layers.map((l) => l.id).join(' ');

// ---- the plan --------------------------------------------------------------------
await test('the plan: image or solid on either side; the refusals say why', () => {
  const m = doc([photo(), tint('tint'), stroke('paint'), { id: 'adj', name: '反相', kind: 'adjustment', adjustment: { type: 'invert' } }]);
  for (const id of ['tint', 'paint']) assert(refusal(m.layers, id) === null, `${id} (solid below / above) merges`);
  assert(refusal(m.layers, 'photo') === '', 'the bottom layer: nothing below, nothing to say');
  assert(refusal(m.layers, 'adj') === '', 'an adjustment carries no pixels: the grayed item says it');
  m.layers.push({ id: 'top', kind: 'solid', solid: { color: [1, 2, 3] } });
  assert(refusal(m.layers, 'top') === '无法向下合并：“反相”不是普通图像图层', 'over an adjustment: names it');
  m.layers.push({ id: 'G', kind: 'image', isGroup: true }, photo('g1', { parentId: 'G' }));
  assert(refusal(m.layers, 'G') === '', 'a group is not merged down');
  assert(refusal(m.layers, 'g1') === '无法向下合并：“未命名图层”不是普通图像图层', 'a group below: the first child of a group has the group under it — and a layer with no name is not “undefined”');
  m.layers.push(photo('g2', { parentId: 'G', name: '组内' }), photo('above', { name: '组外' }));
  assert(refusal(m.layers, 'above') === '无法向下合并：“组外”和“组内”不在同一组', 'a layer above a group does not merge into the group\'s last child');
  assert(refusal(m.layers, 'g2') === null, 'two children of one group merge');
  m.layers.push(photo('locked', { name: '锁定的', locked: true }));
  m.layers.push(photo('over'));
  assert(refusal(m.layers, 'locked') === '无法向下合并：“锁定的”已锁定', 'a locked active layer is not merged away');
  assert(refusal(m.layers, 'over') === '无法向下合并：“锁定的”已锁定', 'nor is a locked layer merged into');
});

// ---- the record ------------------------------------------------------------------
await test('the result keeps the lower layer\'s name, blend mode, clip and locks; nothing that described the old pixels', async () => {
  const m = doc([
    { id: 'gate', kind: 'solid', solid: { color: [255, 255, 255] } },
    tint('tint', { name: '纯色·乘50%', fillOpacity: 0.9, lockAlpha: true, clipTo: 'gate', recipe: { op: 'toneBands', part: 'tone 2', params: {} } }),
    stroke('paint', { strokes: [{ brush: { size: 7 }, points: [{ x: 1, y: 1 }] }], blendMode: 'screen' }),
  ]);
  const merged = await merge(m, 'paint');
  assert(m.layers.length === 2 && m.layers[0].id === 'gate' && m.layers[1] === merged, 'the result sits where the pair was');
  assert(merged.kind === 'image' && merged.imageFile!.startsWith('images/merged-'), 'a pixel layer over the file just written');
  assert(merged.name === '纯色·乘50%', 'the lower layer\'s name');
  assert(merged.blendMode === 'multiply', 'the lower layer\'s blend mode — Photoshop keeps it');
  assert(merged.clipTo === 'gate', 'the lower layer\'s own clip base stays live');
  assert(merged.lockAlpha === true, 'the lower layer\'s transparency lock');
  assert(merged.opacity === undefined && merged.fillOpacity === undefined, 'opacity is in the pixels');
  for (const key of ['solid', 'mask', 'strokes', 'recipe', 'parentId', 'maskSourceId', 'effects', 'text', 'locked'] as const) {
    assert(!(key in merged), `${key} does not survive a merge`);
  }
  assert(JSON.stringify(merged.transform) === JSON.stringify({ x: 0, y: 0, width: W, height: H }), 'a full-canvas image');
});

await test('a pair that was hidden stays hidden; anything that showed still shows', async () => {
  const m = doc([photo(), tint('a', { visible: false }), stroke('p1', { visible: false }), stroke('p2'), stroke('p3')]);
  assert((await merge(m, 'p1')).visible === false, 'both hidden → hidden');
  assert((await merge(m, 'p3')).visible === undefined, 'a visible pair shows');
});

// ---- the picture -----------------------------------------------------------------
await test('root pair, normal below: the picture does not change', async () => {
  const m = doc([photo(), tint('tint')]);
  const before = render(m);
  await merge(m, 'tint');
  const d = diff(before, render(m));
  assert(d.differing === 0, `bit-identical, got max ${d.max} on ${d.differing} px`);
});

await test('the lower layer\'s blend mode is kept: everything outside the upper layer\'s pixels is as it was', async () => {
  const m = doc([photo(), tint('tint'), stroke('paint')]);
  const before = render(m);
  const merged = await merge(m, 'paint');
  assert(merged.blendMode === 'multiply', 'the merged layer is still a multiply layer');
  const img = assets.get('images/green.png')!;
  const cv = createCanvas(W, H); const x = cv.getContext('2d'); x.drawImage(img, 0, 0);
  const alpha = x.getImageData(0, 0, W, H).data;
  const after = render(m);
  let maxAway = 0;
  for (let p = 0; p < W * H; p++) {
    if (alpha[p * 4 + 3] > 0) continue;
    for (let c = 0; c < 4; c++) maxAway = Math.max(maxAway, Math.abs(before[p * 4 + c] - after[p * 4 + c]));
  }
  // the merged layer's colour makes a round trip through straight-alpha PNG
  // at the tint's half opacity: a level or two of un-premultiplying
  assert(maxAway <= 2, `away from the stroke: as it was (max ${maxAway})`);
});

await test('what the editor used to do to that pair: a multiply layer became a plain wash', async () => {
  const m = doc([photo(), tint('tint'), stroke('paint')]);
  const before = render(m);
  await merge(m, 'paint');
  delete m.layers[1].blendMode;
  assert(diff(before, render(m)).max > 40, 'without the kept mode the disc changes by far more than rounding');
});

// ---- clipping: the document the loader used to reject ------------------------------
await test('a clip base merged: what was clipped to it follows the result, and the loader accepts the document', async () => {
  const m = doc(clipChain());
  const before = render(m);
  const merged = await merge(m, 'shade');
  assert(m.layers.length === 3 && m.layers[1] === merged && m.layers[2].id === 'paint', 'one layer where the pair was');
  assert(merged.id !== 'base' && m.layers[2].clipTo === merged.id, 'the stroke is clipped to the result');
  const d = diff(before, render(m));
  assert(d.outsideSoft === 0, `outside the mask's ramp: identical (max ${d.maxOutsideSoft})`);
  assert(d.max <= 64, `inside the ramp the whole merged layer takes the base's gate once (max ${d.max})`);
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify(m));
  validateProject(PROJ, m);
  loadProject(PROJ);
  // the shape the old record left behind
  const old = JSON.parse(JSON.stringify(m)) as Manifest;
  old.layers[2].clipTo = 'base';
  let rejected = false;
  try { validateProject(PROJ, old); } catch { rejected = true; }
  assert(rejected, 'a clipTo that names a removed layer is what the loader rejects');
});

await test('two clipped layers merge into a layer still clipped to the same base', async () => {
  const m = doc(clipChain());
  const before = render(m);
  const merged = await merge(m, 'paint');
  assert(merged.clipTo === 'base', 'still clipped');
  const d = diff(before, render(m));
  assert(d.maxOutsideSoft <= 2, `outside the ramp: as it was (max ${d.maxOutsideSoft} — a partly transparent layer makes a round trip through straight-alpha PNG)`);
  const ungated = diff(before, render({ ...m, layers: m.layers.map((l) => ({ ...l, clipTo: undefined })) }));
  assert(ungated.max > 100, 'and without the clip the picture is another one');
});

await test('the upper layer\'s own gate from outside the pair is baked; the lower layer\'s stays live', async () => {
  // non-adjacent clip: the stroke is clipped to `base`, not to the layer right under it
  const m = doc([photo(), tint('base'), photo('other'), stroke('paint', { clipTo: 'base' })]);
  const before = render(m);
  const merged = await merge(m, 'paint');
  assert(merged.clipTo === undefined, 'nothing to stay clipped to');
  assert(diff(before, render(m)).differing === 0, 'the clip came along into the pixels');
  // a live mask from outside the pair
  const l = doc([photo(), stroke('L', { imageFile: 'images/white.png' }), photo('other'), tint('a', { maskSourceId: 'L', opacity: 1 })]);
  const lb = render(l);
  await merge(l, 'a');
  assert(diff(lb, render(l)).differing === 0, 'the live mask came along into the pixels');
  // the lower layer's clip base is not in the composite: it stays on the
  // result, which is the lower layer's place — so what came in from above
  // now takes the base's gate too (where the base is solid, nothing changes)
  const opaqueBase: Layer = { id: 'base', kind: 'solid', solid: { color: [200, 120, 60] }, mask: { file: 'images/mask.png', enabled: true, linked: true } };
  const c = doc([photo(), opaqueBase, { id: 'low', kind: 'solid', solid: { color: [90, 60, 150] }, clipTo: 'base' }, stroke('over')]);
  const cb = render(c);
  const cm = await merge(c, 'over');
  assert(cm.clipTo === 'base', 'still clipped to its own base');
  const ca = render(c);
  let maxWhereBaseIsSolid = 0;
  for (let p = 0; p < W * H; p++) {
    if (maskLuma[p] !== 255) continue;
    for (let ch = 0; ch < 4; ch++) maxWhereBaseIsSolid = Math.max(maxWhereBaseIsSolid, Math.abs(cb[p * 4 + ch] - ca[p * 4 + ch]));
  }
  assert(maxWhereBaseIsSolid <= 2, `where the base is solid: as it was (max ${maxWhereBaseIsSolid})`);
  const hidden = diff(cb, render({ ...c, layers: c.layers.filter((l) => l.id !== 'over') }));
  const cd = diff(cb, ca);
  assert(cd.differing > 0 && cd.differing <= hidden.differing, 'outside it the stroke now takes the base\'s gate: it was merged into a clipped layer');
});

await test('a layer fed by either one as a live mask follows the result', async () => {
  const m = doc([photo('L'), stroke('a', { imageFile: 'images/white.png' }), stroke('b', { imageFile: 'images/white.png' }), tint('fed', { maskSourceId: 'b', opacity: 1 })]);
  const merged = await merge(m, 'b');
  assert(m.layers.at(-1)!.maskSourceId === merged.id, 'the fed layer now reads the merged layer');
  validateProject(PROJ, m);
});

// ---- groups ------------------------------------------------------------------------
// a flat colour underneath: the group's child is the photo, so the group's
// opacity shows as how much of the cyan is left
const inGroup = (opacity: number, extra: Partial<Layer> = {}): Manifest =>
  doc([{ id: 'bg', kind: 'solid', solid: { color: [10, 200, 230] } }, { id: 'G', kind: 'image', isGroup: true, opacity, ...extra }, photo('g-photo', { parentId: 'G' }), tint('g-tint', { parentId: 'G' })]);

await test('two layers inside a group merge into a layer inside that group — not an empty one', async () => {
  const m = inGroup(1);
  const before = render(m);
  const merged = await merge(m, 'g-tint');
  assert(names(m) === `bg G ${merged.id}`, 'in place, after its group');
  assert(merged.parentId === 'G', 'still a child of the group');
  assert(await coverage(merged.imageFile!) > W * H * 0.9, 'the composite holds the pixels (the walk only reaches a child through its group)');
  const d = diff(before, render(m));
  assert(d.differing === 0, `identical (max ${d.max} on ${d.differing} px)`);
  // a group at 60%: the result stays inside and takes the opacity there —
  // not baked (twice), not dropped. Where the tint has no pixels nothing
  // changes; in its disc the picture differs by compo's own limit (the
  // module's header): the group scales each child on its own, and one merged
  // layer cannot stand for that
  const h = inGroup(0.6);
  const hb = render(h);
  await merge(h, 'g-tint');
  const ha = render(h);
  let outsideTint = 0, inTint = 0;
  for (let p = 0; p < W * H; p++) {
    let differs = false;
    for (let ch = 0; ch < 4; ch++) if (hb[p * 4 + ch] !== ha[p * 4 + ch]) differs = true;
    if (!differs) continue;
    if (maskLuma[p] === 0) outsideTint++; else inTint++;
  }
  const hd = diff(hb, ha);
  assert(outsideTint === 0, `where the upper layer had no pixels: unchanged (${outsideTint} differ)`);
  assert(inTint > 0 && hd.max <= 64, `in its disc: the scaled-vs-merged difference, bounded (max ${hd.max} on ${inTint} px)`);
  const hoisted = { ...h, layers: h.layers.map((l) => { const c = { ...l }; delete c.parentId; return c; }) };
  assert(diff(hb, render(hoisted)).max > 20, 'pulled out of the group the result would be another picture: the opacity acts in the document');
  const double = { ...h, layers: h.layers.map((l) => (l.parentId === 'G' ? { ...l, opacity: 0.6 } : l)) };
  assert(diff(hb, render(double)).max > 20, 'baked in as well, the opacity would count twice');
});

await test('a masked group: its mask is not baked — the result is still inside and takes it', async () => {
  const m = inGroup(1, { mask: { file: 'images/mask.png', enabled: true, linked: true } });
  const before = render(m);
  const merged = await merge(m, 'g-tint');
  assert(merged.parentId === 'G' && m.layers[1].mask?.file === 'images/mask.png', 'the group keeps its mask');
  const d = diff(before, render(m));
  assert(d.differing === 0, `identical (max ${d.max} on ${d.differing} px)`);
});

await test('nested groups, a clip chain inside, a hidden group', async () => {
  const inner: Layer[] = [
    { id: 'g-base', kind: 'solid', solid: { color: [200, 120, 60] }, parentId: 'Gi', mask: { file: 'images/mask.png', enabled: true, linked: true } },
    { id: 'g-shade', kind: 'solid', solid: { color: [30, 40, 140] }, opacity: 0.6, parentId: 'Gi', clipTo: 'g-base' },
    stroke('g-paint', { parentId: 'Gi', clipTo: 'g-base' }),
  ];
  const m = doc([photo(), { id: 'Go', kind: 'image', isGroup: true }, { id: 'Gi', kind: 'image', isGroup: true, parentId: 'Go' }, ...inner]);
  const before = render(m);
  const merged = await merge(m, 'g-paint');
  assert(merged.parentId === 'Gi' && merged.clipTo === 'g-base', 'inside the inner group, still clipped');
  const d = diff(before, render(m));
  assert(d.maxOutsideSoft <= 2, `outside the ramp: as it was (max ${d.maxOutsideSoft}); in the ramp the merged layer takes the base's gate once (max ${d.max})`);
  const h = doc([photo(), { id: 'G', kind: 'image', isGroup: true, visible: false }, photo('a', { parentId: 'G' }), photo('b', { parentId: 'G' })]);
  const hb = render(h);
  const hm = await merge(h, 'b');
  assert(await coverage(hm.imageFile!) === W * H, 'a hidden group\'s children still carry their pixels');
  assert(diff(hb, render(h)).differing === 0, 'and the group is still hidden');
  validateProject(PROJ, h);
});

// ---- the subset ----------------------------------------------------------------------
await test('the subset: the groups as pass-through stand-ins, the pair, then hidden gate stand-ins', () => {
  const m = doc([
    photo(),
    { id: 'G', kind: 'image', isGroup: true, opacity: 0.6, mask: { file: 'images/mask.png', enabled: true, linked: true } },
    tint('base', { parentId: 'G', clipTo: 'far' }),
    photo('far', { parentId: 'G' }),
    photo('other', { parentId: 'G' }),
    stroke('paint', { parentId: 'G', clipTo: 'base' }),
  ]);
  const plan = planMergeDown(m.layers, 'paint');
  assert(plan.ok, 'merges');
  const { below, active } = plan as Extract<MergeDownPlan, { ok: true }>;
  const subset = mergeDownSubset(m.layers, below, active);
  assert(subset.map((l) => l.id).join(' ') === 'G other paint merge-gate:base merge-gate:far', 'the group, the pair, the clip base, then what gates it');
  assert(subset[0] !== m.layers[1] && subset[0].mask === undefined && subset[0].opacity === 1 && subset[0].visible === true, 'the group stand-in: no mask, full opacity, never hidden');
  assert(m.layers[1].mask !== undefined && m.layers[1].opacity === 0.6, 'the document\'s group keeps both');
  assert(subset[1] === below, 'the lower layer itself');
  assert(subset[2] !== active && subset[2].clipTo === 'merge-gate:base' && subset[2].parentId === 'G' && subset[2].imageFile === active.imageFile, 'a copy of the upper layer, its clip re-addressed, everything else as it was');
  assert(!active.clipTo?.startsWith('merge-gate:'), 'the document\'s layer is untouched');
  for (const s of subset.slice(3)) assert(s.visible === false && s.parentId === undefined, `${s.id}: hidden, hoisted`);
  assert(subset[3].clipTo === 'merge-gate:far', 'a stand-in\'s own gate is a stand-in too');
  // the lower layer is clipped to the same base as the upper: only the upper
  // finds a stand-in, so the lower is not gated in the composite
  const chain = clipChain();
  const chainSubset = mergeDownSubset(chain, chain[2], chain[3]);
  assert(chainSubset.map((l) => l.id).join(' ') === 'shade paint merge-gate:base', 'the base is in for the stroke\'s clip');
  assert(chainSubset[0] === chain[2] && chainSubset[0].clipTo === 'base', 'the shade keeps its reference to the base that is not there: ungated here');
  // the upper clipped to the lower itself needs no stand-in
  const toLower = doc([photo('base'), stroke('child', { clipTo: 'base' })]).layers;
  assert(mergeDownSubset(toLower, toLower[0], toLower[1]).map((l) => l.id).join(' ') === 'base child', 'the base is the lower layer');
  const plain = doc([photo(), tint('tint'), stroke('stroke')]).layers;
  assert(mergeDownSubset(plain, plain[1], plain[2]).map((l) => l.id).join(' ') === 'tint stroke', 'no group, no outside gate: just the pair');
});

await test('the stack moved under the merge: nothing is changed', () => {
  const m = doc(clipChain());
  const snapshot = JSON.stringify(m);
  assert(applyMergeDown(m, 'base', 'paint', { id: 'x', imageFile: 'images/x.png' }) === null, 'not neighbours');
  assert(applyMergeDown(m, 'nope', 'paint', { id: 'x', imageFile: 'images/x.png' }) === null, 'not there');
  assert(JSON.stringify(m) === snapshot, 'the document is as it was');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
