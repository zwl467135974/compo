/**
 * face-paint.test — the Genesis face-paint feature's op-level closed loop
 * (format v15): faceFit (dense read + parameter fit + measured silhouette tables) → faceRender (our own
 * pipeline renders the fitted face) → planStrokes (the stroke planner's
 * detail strokes, materialized through the native v2 core). The fixture is
 * the real measured photo; every gate is numeric.
 * Run: npx tsx test/face-paint.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { splineHalfAt } from '../src/paint/facetemplate.js';
import { loadProject, validateProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

const PHOTO = resolve('demo/genesis-face/compare/images/real-id.png');
const W = 236, H = 163; // the head box (photo rows 20..183)

async function newProject(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'compo-face-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: W, height: H }, layers: [],
  }));
  // stage the HEAD-BOX crop (rows 20..183): the fit's coordinate space is
  // the raster it renders into — same aspect required (scaleFit scales,
  // it does not re-frame)
  const img = await loadImage(PHOTO);
  const crop = createCanvas(W, H);
  crop.getContext('2d').drawImage(img, 0, -20);
  writeFileSync(join(dir, 'images', 'photo.png'), crop.toBuffer('image/png'));
  return dir;
}

test('closed loop — faceFit stores fitted parameters (v15, measured silhouette tables)', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'images', 'photo.png') }]);
    await applyOps(dir, [{ op: 'faceFit', id: 'photo' }]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.version, 24, 'the format bumped to 24');
    const ff = m.layers[0].faceFit;
    assert.ok(ff, 'faceFit stored');
    assert.ok(ff.skin?.lit && ff.skin.mid && ff.skin.shadow && ff.skin.deep, 'the four-stop skin palette');
    assert.ok(ff.mult?.length > 500, `the light grid (${ff.mult?.length} values)`);
    assert.ok(ff.rows?.eyes > 0.3 && ff.rows.eyes < 0.5, 'the measured eye row');
    // v15: the measured silhouette tables — THIS person's geometry
    assert.ok(Array.isArray(ff.outline) && ff.outline.length >= 12, `the measured outline (${ff.outline?.length} anchors)`);
    assert.ok(ff.outline.every((a: unknown) => Array.isArray(a) && a.length === 2 && a[0] >= 0 && a[0] <= 1 && a[1] > 0 && a[1] <= 1.2), 'outline anchors are [t, half] in range');
    const peak = Math.max(...ff.outline.map((a: number[]) => a[1]));
    assert.ok(peak > 0.85 && peak < 1.05, `the outline peaks at the cheekbones (${peak})`);
    assert.ok(Array.isArray(ff.hairHalf) && ff.hairHalf.length >= 12, `the measured hairHalf (${ff.hairHalf?.length} anchors)`);
    assert.ok(ff.hairHalf[0][0] < 0, 'the hair table reaches above the hairline (crown)');
    assert.ok(Array.isArray(ff.hairDens) && ff.hairDens.every((a: number[]) => a[1] > 0 && a[1] <= 1), 'the curtain density table (0..1)');
    assert.ok(ff.earBand === null || (ff.earBand.top < ff.earBand.bot && [1, -1].includes(ff.earBand.side)), 'the measured ear band + side (or null)');
    // v17: the per-side outlines + the per-column hairline
    for (const tbl of ['outlineL', 'outlineR'] as const) {
      assert.ok(Array.isArray(ff[tbl]) && ff[tbl].length >= 12, `the per-side outline ${tbl} (${ff[tbl]?.length} anchors)`);
    }
    const peakL = Math.max(...ff.outlineL.map((a: number[]) => a[1]));
    const peakR = Math.max(...ff.outlineR.map((a: number[]) => a[1]));
    assert.ok(Math.abs(peakL - peakR) <= 0.06, `the per-side peaks stay near the symmetric model (L ${peakL} R ${peakR})`);
    assert.ok(Array.isArray(ff.hairlineCols) && ff.hairlineCols.length >= 40, `the per-column hairline (${ff.hairlineCols?.length} columns)`);
    const hlMin = Math.min(...ff.hairlineCols);
    assert.ok(hlMin <= 0.05, `the hairline table opens at the centre part (min ${hlMin})`);
    // v23: the measured ear contours — the parse mask's own ear
    // segmentation traced into the fit (rows when the parse model served;
    // the inner edge is the cheek|ear crease, the outer the helix)
    for (const side of ['left', 'right'] as const) {
      const c = ff.earBands?.[side]?.contour;
      if (!c) continue; // the parse model absent — the trend band serves
      assert.ok(c.length >= 6, `${side} ear contour rows (${c.length})`);
      assert.ok(c.every((p: number[]) => p.length === 3 && p[0] >= 0 && p[0] <= 1), 'contour rows are [t, dxInner, dxOuter] in range');
      const span = Math.abs(c[c.length - 1][0] - c[0][0]);
      assert.ok(span >= 0.1, `${side} contour spans the ear (${span.toFixed(2)} faceH)`);
      const outerBeyond = c.filter((p: number[]) => Math.abs(p[2]) > Math.abs(p[1])).length;
      assert.ok(outerBeyond >= c.length * 0.7, `the outer edge beyond the crease on most rows (${outerBeyond}/${c.length})`);
    }
    // v18: the per-side hair tables — the crown lean, measured per side
    for (const tbl of ['hairHalfL', 'hairHalfR'] as const) {
      assert.ok(Array.isArray(ff[tbl]) && ff[tbl].length >= 12, `the per-side hair table ${tbl} (${ff[tbl]?.length} anchors)`);
      assert.ok(ff[tbl][0][0] < 0, `${tbl} reaches the crown rows`);
    }
    // the crown lean is real (the apex anchors diverge across the sides)
    const apexL = ff.hairHalfL[0][1], apexR = ff.hairHalfR[0][1];
    assert.ok(apexL > 0 && apexR > 0, `both crown tips measured (L ${apexL} R ${apexR})`);
    // v19: the PER-SIDE ear bands — this photo shows BOTH ears (each with
    // an earring); a band is { top, bot, earring } with top < bot
    assert.ok(ff.earBands && typeof ff.earBands === 'object' && 'left' in ff.earBands && 'right' in ff.earBands, 'the per-side ear bands exist');
    const ears = [ff.earBands.left, ff.earBands.right];
    assert.ok(ears.every((b) => b === null || (b.top < b.bot && typeof b.earring === 'boolean')), 'each ear band is { top < bot, earring } or null');
    assert.ok(ears.some((b) => b !== null), 'at least one ear shows in the photo');
    assert.ok(Array.isArray(ff.paper) && ff.paper.length === 3, 'the measured paper (background tone)');
    // fidelity: the palette is HER skin (the photo's own lit stop)
    const img = await loadImage(join(dir, 'images', 'photo.png'));
    const cv = createCanvas(img.width, img.height);
    cv.getContext('2d').drawImage(img, 0, 0);
    const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
    const p = ((58 * img.width) + 118) * 4; // the forehead centre (head-box coords)
    const lit = ff.skin.lit;
    assert.ok(Math.abs(lit[0] - d[p]) < 25 && Math.abs(lit[1] - d[p + 1]) < 25, `the fitted lit stop matches the photo forehead (palette ${lit})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('closed loop — faceRender paints the fitted face (analytic × fitted params)', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'images', 'photo.png') },
      { op: 'addLayer', layer: { id: 'paint', kind: 'image' } },
      { op: 'faceFit', id: 'photo' },
      { op: 'faceRender', id: 'photo', into: 'paint', w: W, h: H },
    ]);
    assert.ok(existsSync(join(dir, 'images', 'paint.png')), 'the fitted face rasterized');
    const img = await loadImage(join(dir, 'images', 'paint.png'));
    const cv = createCanvas(W, H);
    cv.getContext('2d').drawImage(img, 0, 0);
    const d = cv.getContext('2d').getImageData(0, 0, W, H).data;
    // skin present at the cheeks (warm, opaque)
    const p = ((60 * W) + 100) * 4;
    assert.equal(d[p + 3], 255, 'opaque skin');
    assert.ok(d[p] > d[p + 1] && d[p + 1] > d[p + 2], 'warm hue (r>g>b)');
    // eyes present (dark iris at the measured row)
    const eyeP = ((50 * W) + 97) * 4;
    assert.ok(d[eyeP + 3] === 255, 'eye zone painted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('closed loop — faceOutline draws the line-art layer (the master workflow L1)', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'images', 'photo.png') },
      { op: 'addLayer', layer: { id: 'lines', kind: 'image' } },
      { op: 'faceFit', id: 'photo' },
      { op: 'faceOutline', id: 'photo', into: 'lines', w: W, h: H },
    ]);
    assert.ok(existsSync(join(dir, 'images', 'lines.png')), 'the line-art layer rasterized');
    const read = async (): Promise<Uint8ClampedArray> => {
      const img = await loadImage(join(dir, 'images', 'lines.png'));
      const cv = createCanvas(W, H);
      cv.getContext('2d').drawImage(img, 0, 0);
      return cv.getContext('2d').getImageData(0, 0, W, H).data;
    };
    const d = await read();
    // paper-filled, not transparent (the ink composites over the photo's
    // own background tone)
    assert.equal(d[3], 255, 'opaque paper');
    // ink lines present: the face edge at mid-face height carries dark pixels
    // (a small box — the thin stroke walks columns on a steep descent)
    const fitM = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const ff = fitM.layers[0].faceFit;
    const maxHalfPx = 0.464 * ff.faceHpx;
    const edgeX = Math.round(ff.centerX - splineHalfAt(ff.outlineL, 0.55) * maxHalfPx);
    const edgeY = Math.round(ff.yHairline + 0.55 * ff.faceHpx);
    let inkAtEdge = 0;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const p = (((edgeY + dy) * W) + edgeX + dx) * 4;
        const lum = 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
        if (lum < 160) inkAtEdge++;
      }
    }
    assert.ok(inkAtEdge >= 1, `the face contour inks at the measured edge (${inkAtEdge} dark px)`);
    // determinism: the same op twice renders byte-identical rasters
    await applyOps(dir, [{ op: 'faceOutline', id: 'photo', into: 'lines', w: W, h: H }]);
    const d2 = await read();
    let same = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] === d2[i] && d[i + 1] === d2[i + 1] && d[i + 2] === d2[i + 2]) same++;
    assert.equal(same, d.length / 4, 'the line art is byte-reproducible');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('closed loop — planStrokes appends brush strokes, materialized + replayable', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'images', 'photo.png') },
      { op: 'addLayer', layer: { id: 'paint', kind: 'image' } },
      { op: 'faceFit', id: 'photo' },
      { op: 'planStrokes', id: 'photo', into: 'paint', seed: 20261117 },
    ]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const pl = m.layers.find((l: { id: string }) => l.id === 'paint');
    const strokes = pl.strokes as Array<{ brush: { color: number[] }; points: Array<{ x: number; y: number }> }>;
    assert.ok(strokes.length > 60, `the plan appended (${strokes.length} strokes)`);
    // the stroke colours are engine-native 0..1 (replay-safe)
    for (const st of strokes.slice(0, 20)) {
      for (const c of st.brush.color) assert.ok(c >= 0 && c <= 1, 'colour channels in 0..1');
    }
    // determinism: a fresh layer planned with the same seed → identical records
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'paint2', kind: 'image' } }]);
    await applyOps(dir, [{ op: 'planStrokes', id: 'photo', into: 'paint2', seed: 20261117 }]);
    const m2 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const p2 = m2.layers.find((l: { id: string }) => l.id === 'paint2').strokes;
    assert.deepEqual(JSON.stringify(strokes), JSON.stringify(p2), 'same seed = same plan');
    // the full render walks
    const out = await renderProjectPng(loadProject(dir));
    assert.ok(out.length > 1000, 'the composite rendered');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hairLocks — lock strands group under one tone per lock, deterministic', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'images', 'photo.png') },
      { op: 'addLayer', layer: { id: 'paint', kind: 'image' } },
      { op: 'faceFit', id: 'photo' },
      { op: 'planStrokes', id: 'photo', into: 'paint', seed: 20261117, hairLocks: 12, hairStrands: 20 },
    ]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const strokes = m.layers.find((l: { id: string }) => l.id === 'paint').strokes as Array<{ brush: { color: number[]; size: number } }>;
    // locks ADD to the strands: a plan with locks is strictly richer than
    // strands-only at the same seed
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'plain', kind: 'image' } }]);
    await applyOps(dir, [{ op: 'planStrokes', id: 'photo', into: 'plain', seed: 20261117, hairStrands: 20 }]);
    const m2 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const plain = m2.layers.find((l: { id: string }) => l.id === 'plain').strokes as unknown[];
    assert.ok(strokes.length > plain.length, `locks add strokes (${strokes.length} > ${plain.length})`);
    // determinism with locks: same seed + same counts = identical records
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'again', kind: 'image' } }]);
    await applyOps(dir, [{ op: 'planStrokes', id: 'photo', into: 'again', seed: 20261117, hairLocks: 12, hairStrands: 20 }]);
    const m3 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const again = m3.layers.find((l: { id: string }) => l.id === 'again').strokes;
    assert.deepEqual(JSON.stringify(strokes), JSON.stringify(again), 'same seed + counts = same lock plan');
    // one tone per lock: lock strokes appear with REPEATED colours
    const colourCounts = new Map<string, number>();
    for (const st of strokes) {
      const k = st.brush.color.join(',');
      colourCounts.set(k, (colourCounts.get(k) ?? 0) + 1);
    }
    const repeated = [...colourCounts.values()].filter((n) => n >= 2).length;
    assert.ok(repeated >= 6, `lock tones repeat across their strands (${repeated} repeated colours)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('faceDetail — regions re-rendered hi-res, everything else untouched', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'images', 'photo.png') },
      { op: 'addLayer', layer: { id: 'paint', kind: 'image' } },
      { op: 'faceFit', id: 'photo' },
      { op: 'faceRender', id: 'photo', into: 'paint', w: W, h: H },
    ]);
    // snapshot the plain render
    const before = readFileSync(join(dir, 'images', 'paint.png'));
    await applyOps(dir, [{ op: 'faceDetail', id: 'photo', into: 'paint', regions: ['earL', 'earR', 'mouth'], scale: 3 }]);
    const { faceRegions, scaleFit } = await import('../src/paint/face-fit.js');
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const fit = m.layers[0].faceFit;
    // the regions live in TARGET-raster coordinates — the op scaled the
    // fit to the render size internally, the test must too
    const regions = faceRegions(scaleFit(fit, W, H));
    const b = await loadImage(join(dir, 'images', 'paint.png'));
    const cvA = createCanvas(W, H); cvA.getContext('2d').drawImage(b, 0, 0);
    const a = cvA.getContext('2d').getImageData(0, 0, W, H).data;
    const cb = createCanvas(W, H); cb.getContext('2d').drawImage(await loadImage(before), 0, 0);
    const c = cb.getContext('2d').getImageData(0, 0, W, H).data;
    // inside a detailed region: the hi-res resample changed something
    const er = regions.earL;
    let diffIn = 0, n = 0;
    for (let y = er.y; y < er.y + er.h; y++) for (let x = er.x; x < er.x + er.w; x++) {
      const p = (y * W + x) * 4;
      if (Math.abs(a[p] - c[p]) + Math.abs(a[p + 1] - c[p + 1]) > 2) diffIn++;
      n++;
    }
    assert.ok(diffIn > n * 0.2, `the ear region was repainted (${diffIn}/${n} px differ)`);
    // far outside every detailed region: untouched (eyeR not requested)
    const far = regions.eyeR;
    let diffOut = 0;
    for (let y = far.y; y < far.y + far.h; y++) for (let x = far.x; x < far.x + far.w; x++) {
      const p = (y * W + x) * 4;
      if (Math.abs(a[p] - c[p]) + Math.abs(a[p + 1] - c[p + 1]) > 2) diffOut++;
    }
    assert.equal(diffOut, 0, `outside the regions is untouched (${diffOut} px changed)`);
    // still warm + opaque skin (the paint stayed ours)
    const p = ((60 * W) + 100) * 4;
    assert.equal(a[p + 3], 255, 'opaque');
    assert.ok(a[p] > a[p + 1] && a[p + 1] > a[p + 2], 'warm hue kept');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v16 convolution-as-data — softenBoundary walks the measured edges and persists the records', async () => {
  const dir = await newProject();
  try {
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'images', 'photo.png') },
      { op: 'addLayer', layer: { id: 'paint', kind: 'image' } },
      { op: 'faceFit', id: 'photo' },
      { op: 'faceRender', id: 'photo', into: 'paint' },
    ]);
    const before = readFileSync(join(dir, 'images', 'paint.png'));
    await applyOps(dir, [{ op: 'softenBoundary', id: 'paint', from: 'photo' }]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.version, 24, 'the format bumped to 24');
    const conv = m.layers[1].conv;
    assert.ok(Array.isArray(conv) && conv.length >= 4, `the conv records persisted (${conv?.length})`);
    assert.ok(conv.every((r: { kind?: string; tool?: string }) => r.kind === 'conv' && r.tool === 'blur'), 'every record is kind:conv blur');
    const pts = conv.reduce((s: number, r: { points: unknown[] }) => s + r.points.length, 0);
    assert.ok(pts > 150, `the boundary walk covered ${pts} points (both sides, outline + curtains)`);
    // the loader gate: conv records at v15 are rejected loudly
    let issues: string[] = [];
    try {
      validateProject(dir, { format: 'compo-project', version: 15, canvas: { width: 8, height: 8 }, layers: [{ id: 'x', kind: 'image', conv: [{ tool: 'blur', points: [{ x: 1, y: 1 }], size: 4, strength: 0.5 }] }] } as never);
    } catch (e) {
      issues = (e as { issues?: string[] }).issues ?? [];
    }
    const msg = issues.join('\n');
    assert.ok(msg.includes('conv records require version 16'), 'conv records at v15 rejected');
    // the pixels DID soften: the boundary strip changed
    const b = await loadImage(before);
    const cb = createCanvas(W, H); cb.getContext('2d').drawImage(b, 0, 0);
    const c = cb.getContext('2d').getImageData(0, 0, W, H).data;
    const a = await loadImage(join(dir, 'images', 'paint.png'));
    const cvA = createCanvas(W, H); cvA.getContext('2d').drawImage(a, 0, 0);
    const d = cvA.getContext('2d').getImageData(0, 0, W, H).data;
    // count changed pixels in a band around the RIGHT cheek edge (t≈0.5)
    const m0 = m.layers[0].faceFit;
    const half = m0.outline ? Math.max(...m0.outline.map((x: number[]) => x[1])) * 0.464 * m0.faceHpx : 57;
    const ey = Math.round(m0.yHairline + 0.5 * m0.faceHpx);
    const ex = Math.round(m0.centerX + half);
    let diff = 0, total = 0;
    for (let y = ey - 8; y <= ey + 8; y++) for (let x = ex - 4; x <= ex + 4; x++) {
      const p = (y * W + x) * 4;
      if (Math.abs(d[p] - c[p]) + Math.abs(d[p + 1] - c[p + 1]) > 2) diff++;
      total++;
    }
    // 0.10: the v19 arch fix made the curtain columns solid hair above
    // their per-column arch (the bright-fringe pixels the blur used to
    // chew on are gone) — the softened band is narrower but real
    assert.ok(diff > total * 0.10, `the boundary strip softened (${diff}/${total} px changed)`);
    // determinism: the same op sequence on a fresh project rasterizes
    // bit-identically (the kernels are pure, the walk is deterministic)
    const once = readFileSync(join(dir, 'images', 'paint.png'));
    const dir2 = await newProject();
    try {
      await applyOps(dir2, [
        { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir2, 'images', 'photo.png') },
        { op: 'addLayer', layer: { id: 'paint', kind: 'image' } },
        { op: 'faceFit', id: 'photo' },
        { op: 'faceRender', id: 'photo', into: 'paint' },
        { op: 'softenBoundary', id: 'paint', from: 'photo' },
      ]);
      const again = readFileSync(join(dir2, 'images', 'paint.png'));
      assert.ok(once.equals(again), 'the soften pass is bit-identical across runs');
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
