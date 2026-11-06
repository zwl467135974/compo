/**
 * The .asl style-library reader, validated against Adobe's shipped
 * Abstract Styles.asl (test/fixtures/asl — the acceptance instrument that
 * traveled from the PS machine; Adobe proprietary, private repo only).
 */
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parseAsl, resolveStyleEffects } from '../src/asl.js';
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
