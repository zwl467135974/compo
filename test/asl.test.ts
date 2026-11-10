/**
 * The .asl style-library reader, validated against Adobe's shipped
 * Abstract Styles.asl (test/fixtures/asl — the acceptance instrument that
 * traveled from the PS machine; Adobe proprietary, private repo only).
 */
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parseAsl, resolveStyleEffects, writeAsl } from '../src/asl.js';
import type { LayerEffects } from '../src/types.js';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import assert from 'node:assert/strict';

const test = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  try { await fn(); console.log('  ok  ' + name); }
  catch (e) { console.error('FAIL ' + name); console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }
};

const FIXTURE = resolve('test/fixtures/asl/Abstract Styles.asl');

async function pixels(png: Uint8Array): Promise<Uint8ClampedArray> {
  const img = await loadImage(png);
  const cv = createCanvas(img.width, img.height);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, img.width, img.height).data;
}

await test('asl: Adobe\u2019s shipped library parses, maps and applies', async () => {
  const lib = parseAsl(new Uint8Array(readFileSync(FIXTURE)));
  assert.ok(lib.styles.length === 6, `6 styles (got ${lib.styles.length})`);
  assert.ok(lib.patterns.length === 6, `6 patterns with pixels (got ${lib.patterns.length})`);
  const named = lib.styles.map((s) => (s.name.includes('=') ? s.name.split('=').pop() : s.name));
  assert.ok(named.includes('White Grid on Orange'), `display names survive (${named[0]})`);
  const withEffects = lib.styles.filter((s) => Object.keys(s.effects).length > 0);
  assert.ok(withEffects.length === 6, 'every style maps to compo effects');
  assert.ok(withEffects.every((s) => s.effects.bevelEmboss), 'the Abstract set is bevel+pattern driven');
  const uses = lib.styles.flatMap((s) => s.patterns);
  assert.ok(uses.length >= 6, 'every style carries a pattern use');
  assert.ok(uses.every((u) => lib.patterns.some((p) => p.id === u.patternId)), 'every use resolves to a library pattern');
  const grid = lib.styles.find((s) => s.name.endsWith('=White Grid on Orange'))!;
  assert.ok(grid.effects.patternOverlay?.patternFile === `asl-pattern:${grid.patterns[0].patternId}`, 'the placeholder contract');
  // resolveStyleEffects flips the rows and returns the staged path
  const staged: string[] = [];
  const resolved = resolveStyleEffects(grid, lib.patterns, (p) => {
    staged.push(p.id);
    return `images/staged.png`;
  });
  assert.deepStrictEqual(resolved.patternOverlay?.patternFile, 'images/staged.png');
  assert.strictEqual(staged[0], grid.patterns[0].patternId);
});

await test('asl: setLayerStyle applies a real Adobe style end-to-end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-asl-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  const blank = createCanvas(120, 120);
  blank.getContext('2d').fillStyle = '#4060a0';
  blank.getContext('2d').fillRect(0, 0, 120, 120);
  writeFileSync(join(dir, 'images', 'sq.png'), blank.toBuffer('image/png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: 160, height: 160 },
    layers: [{ id: 'sq', kind: 'image', imageFile: 'images/sq.png', transform: { x: 20, y: 20 } }],
  }) + '\n');

  const plain = await renderProjectPng(await loadProject(dir), 8);
  const ops: Op[] = [{ op: 'setLayerStyle', id: 'sq', file: FIXTURE, style: 'White Grid on Orange' }];
  const report = await applyOps(dir, ops);
  assert.ok(!JSON.stringify(report).includes('FAILED'), `apply succeeds (${JSON.stringify(report).slice(0, 200)})`);
  const p = await loadProject(dir);
  const styled = p.manifest.layers[0];
  assert.ok(styled.effects?.patternOverlay, 'the pattern overlay landed');
  assert.ok(styled.effects?.bevelEmboss, 'the bevel landed');
  assert.ok(styled.effects.patternOverlay.patternFile.startsWith('images/'), `pattern staged (${styled.effects.patternOverlay.patternFile})`);
  assert.ok(!styled.effects.patternOverlay.patternFile.includes('asl-pattern:'), 'the placeholder is gone');
  const styledPng = await renderProjectPng(p, 8);
  const a = await pixels(plain);
  const b = await pixels(styledPng);
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 6 || Math.abs(a[i + 1] - b[i + 1]) > 6 || Math.abs(a[i + 2] - b[i + 2]) > 6) diff++;
  }
  assert.ok(diff > 200, `the style visibly changes the render (diff px ${diff})`);
});

// ---- the writer (D3 stage ③) ---------------------------------------------

const flip = (data: Uint8Array, w: number, h: number): Uint8Array => {
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++) out.set(data.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
  return out;
};

await test('asl write: the Adobe library round-trips through the writer', async () => {
  const lib = parseAsl(new Uint8Array(readFileSync(FIXTURE)));
  // the parsed styles reference `asl-pattern:<id>` placeholders; the writer's
  // loader gets TOP-DOWN pixels (compo's storage convention), so flip back
  const bytes = writeAsl(
    lib.styles.map((s) => ({ name: s.name, id: s.id, effects: s.effects })),
    (file) => {
      const id = file.slice('asl-pattern:'.length);
      const p = lib.patterns.find((x) => x.id === id)!;
      return { name: p.name, data: flip(p.data, p.width, p.height), width: p.width, height: p.height };
    },
  );
  const rt = parseAsl(bytes);
  assert.equal(rt.styles.length, lib.styles.length, 'style count survives');
  rt.styles.forEach((s, i) => {
    assert.equal(s.name, lib.styles[i].name, `name ${i}`);
    assert.ok(s.effects.bevelEmboss, `bevel survives on "${s.name}"`);
    const before = lib.styles[i].effects.patternOverlay;
    const after = s.effects.patternOverlay;
    assert.equal(!!after, !!before, `patternOverlay survives on "${s.name}"`);
    if (before && after) {
      assert.equal(after.scale, before.scale, `pattern scale on "${s.name}"`);
      assert.equal(after.opacity, before.opacity, `pattern opacity on "${s.name}"`);
    }
  });
  assert.equal(rt.patterns.length, lib.patterns.length, 'pattern count survives');
});

await test('asl write: the full compo vocabulary round-trips field-for-field', async () => {
  const effects: LayerEffects = {
    shadow: { angle: 135, distance: 8, blur: 6, color: [10, 20, 30], opacity: 0.75 },
    innerShadow: { angle: 90, distance: 4, blur: 5, color: [0, 0, 0], opacity: 0.6 },
    stroke: { size: 5, color: [255, 0, 255], opacity: 1, inside: false, position: 'center' },
    colorOverlay: { color: [255, 255, 0], opacity: 0.5 },
    gradientOverlay: {
      angle: 45,
      stops: [{ pos: 0, color: [255, 0, 0] }, { pos: 1, color: [0, 0, 255], a: 0.4 }],
      opacity: 0.9,
    },
    outerGlow: {
      size: 14, color: [255, 220, 120], opacity: 0.8, technique: 'precise',
      spread: 0.3, range: 0.7,
      contour: [{ x: 0, y: 0 }, { x: 128, y: 255 }, { x: 255, y: 0 }],
      gradient: { stops: [{ pos: 0, color: [255, 255, 255] }, { pos: 1, color: [255, 220, 120] }] },
      blend: 'screen',
    },
    innerGlow: { size: 6, color: [180, 220, 255], opacity: 0.7, source: 'center' },
    satin: { color: [0, 0, 0], opacity: 0.5, angle: 19, distance: 11, blur: 10, invert: true, blend: 'screen' },
    bevelEmboss: {
      style: 'pillow', size: 8, depth: 500, angle: 120, altitude: 45,
      technique: 'chiselSoft', direction: 'down', soften: 2,
      contour: [{ x: 0, y: 128 }, { x: 255, y: 255 }],
      contourRange: 0.7,
      glossContour: [{ x: 0, y: 0 }, { x: 64, y: 255 }, { x: 255, y: 0 }],
      highlightColor: [255, 240, 200], shadowColor: [20, 20, 60],
      opacity: 1, highlightBlend: 'overlay', shadowBlend: 'multiply',
      highlightOpacity: 0.8, shadowOpacity: 0.9,
    },
  };
  const bytes = writeAsl([{ name: 'Full', effects }], () => { throw new Error('no patterns'); });
  const rt = parseAsl(bytes).styles[0]!.effects;
  // families that carry no read-side normalization compare deepEqual; the
  // others normalize exactly like the corpus-verified import path does
  assert.deepEqual(rt.shadow, effects.shadow);
  assert.deepEqual(rt.innerShadow, effects.innerShadow);
  assert.deepEqual(rt.stroke, { ...effects.stroke });
  assert.deepEqual(rt.colorOverlay, effects.colorOverlay);
  // the per-stop opacity ramp reconstructs a sample at EVERY stop (stop 0
  // gains an explicit a:1) — the same values the render reads
  const rtGo = rt.gradientOverlay!;
  assert.equal(rtGo.angle, effects.gradientOverlay!.angle);
  assert.equal(rtGo.opacity, effects.gradientOverlay!.opacity);
  assert.deepEqual(rtGo.stops.map((x) => ({ pos: x.pos, color: x.color, a: x.a ?? 1 })),
    effects.gradientOverlay!.stops.map((x) => ({ pos: x.pos, color: x.color, a: x.a ?? 1 })));
  const og = rt.outerGlow!;
  assert.equal(og.size, 14);
  assert.equal(og.technique, 'precise');
  assert.equal(og.spread, 0.3);
  assert.equal(og.range, 0.7);
  assert.deepEqual(og.contour, effects.outerGlow!.contour);
  assert.deepEqual(og.gradient?.stops, effects.outerGlow!.gradient!.stops);
  const ig = rt.innerGlow!;
  assert.equal(ig.size, 6);
  assert.deepEqual(ig.color, effects.innerGlow!.color);
  assert.equal(ig.source, 'center');
  // the import materializes contour:undefined on satin — JSON-normalize it away
  assert.deepEqual(JSON.parse(JSON.stringify(rt.satin)), effects.satin);
  const b = rt.bevelEmboss!;
  assert.equal(b.style, 'pillow');
  assert.equal(b.technique, 'chiselSoft');
  assert.equal(b.depth, 500);
  assert.equal(b.altitude, 45);
  assert.equal(b.direction, 'down');
  assert.equal(b.soften, 2);
  // with BOTH curves present the descriptor carries TrnS + MpgS (asserted
  // below) — ag-psd's parse keeps the last key, so our read path surfaces the
  // gloss curve as `contour`; the descriptor is what Photoshop consumes
  assert.deepEqual(b.contour, effects.bevelEmboss!.glossContour);
  assert.equal(b.contourRange, 0.7);
  assert.equal(b.highlightBlend, 'overlay');
  assert.equal(b.highlightOpacity, 0.8);
  assert.equal(b.shadowOpacity, 0.9);
  // opacity = max(sides) once the per-side values are present — the import's
  // own fallback rule
  assert.equal(b.opacity, 0.9);
  // ag-psd's parse folds the two bevel curves into one — read the descriptor
  // directly and assert the record carries BOTH curves (what Photoshop reads)
  const { readVersionAndDescriptor } = await import('ag-psd/dist/descriptor.js');
  const { createReader } = await import('ag-psd/dist/psdReader.js');
    // empty pattern section: header 12 bytes + u32 count → the record starts at 16
  const len = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
  const body = bytes.subarray(20, 20 + len);
  const r = createReader(body.buffer, body.byteOffset, body.byteLength);
  const identity = readVersionAndDescriptor(r);
  const style = readVersionAndDescriptor(r);
  assert.equal(identity['Nm  '], 'Full');
  const ebbl = (style['Lefx'] as Record<string, unknown>)['ebbl'] as Record<string, unknown>;
  assert.ok(ebbl['TrnS'], 'height contour (TrnS) present');
  assert.ok(ebbl['MpgS'], 'gloss contour (MpgS) present');
  assert.equal(ebbl['bvlS'], 'BESl.PlEb'); // pillow emboss (readVersionAndDescriptor's dotted enum form)
});

await test('asl write: pattern pixels round-trip with row order preserved', () => {
  // 4×2 pattern with distinct rows — top-down storage flips at the writer,
  // the library stores bottom-up, the reader hands them back mirrored, and
  // compo's staging flips once at the asset: the composition is identity
  const W = 4, H = 2;
  const data = new Uint8Array(W * H * 4);
  for (let x = 0; x < W; x++) {
    // patterns ride RGB + a forced-alpha RLE path — keep them fully opaque
    data[(0 * W + x) * 4 + 0] = 255; // row 0: red
    data[(0 * W + x) * 4 + 3] = 255;
    data[(1 * W + x) * 4 + 2] = 255; // row 1: blue
    data[(1 * W + x) * 4 + 3] = 255;
  }
  const bytes = writeAsl(
    [{ name: 'P', effects: { patternOverlay: { patternFile: 'images/pat.png', scale: 100, opacity: 1 } } }],
    () => ({ name: 'pat', data, width: W, height: H }),
  );
  const lib = parseAsl(bytes);
  assert.equal(lib.patterns.length, 1);
  const p = lib.patterns[0];
  // parseAsl's data is in FILE order (bottom-up) — flip back and compare
  const topDown = flip(p.data, W, H);
  assert.deepEqual(Array.from(topDown), Array.from(data), 'pixels identical after the two flips');
  const po = lib.styles[0].effects.patternOverlay!;
  assert.equal(po.scale, 100);
  assert.equal(po.opacity, 1);
});

await test('asl write: exportStyles writes a library a layer can re-apply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-aslx-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  const sq = createCanvas(64, 64);
  sq.getContext('2d').fillStyle = '#804020';
  sq.getContext('2d').fillRect(0, 0, 64, 64);
  writeFileSync(join(dir, 'images', 'sq.png'), sq.toBuffer('image/png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: 96, height: 96 },
    layers: [{ id: 'a', name: 'Source', kind: 'image', imageFile: 'images/sq.png', transform: { x: 16, y: 16 } }],
  }) + '\n');
  const out = join(dir, 'export.asl');
  await applyOps(dir, [
    { op: 'setLayerStyle', id: 'a', file: FIXTURE, style: 'White Grid on Orange' },
    { op: 'exportStyles', file: out },
  ]);
  const lib = parseAsl(new Uint8Array(readFileSync(out)));
  assert.equal(lib.styles.length, 1);
  assert.equal(lib.styles[0].name, 'Source');
  assert.ok(lib.styles[0].effects.bevelEmboss, 'the exported style keeps the bevel');
  assert.ok(lib.styles[0].effects.patternOverlay, 'the exported style keeps the pattern');
  // the exported library applies onto a fresh layer (the closed loop)
  writeFileSync(join(dir, 'images', 'b.png'), sq.toBuffer('image/png'));
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'b', name: 'B', kind: 'image', imageFile: 'images/b.png', transform: { x: 16, y: 16 } } },
    { op: 'setLayerStyle', id: 'b', file: out, style: 0 },
  ]);
  const p = await loadProject(dir);
  assert.ok(p.manifest.layers[1].effects?.bevelEmboss, 'the exported .asl re-applies');
});
