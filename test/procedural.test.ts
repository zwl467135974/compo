/**
 * paintProcedural — the Genesis procedural asset op. The buffer math is
 * transcendental-free so the Rust mirror (engine-rs/src/procedural.rs) is
 * bit-identical by construction; the cross-engine gate itself is
 * scripts/rust-ops-parity.mjs (the batch now carries all six kinds + a
 * region fill). Here: the pure field semantics, seed sensitivity, the
 * paintGradient rounding convention, region isolation through applyOps, and
 * the paint-target guards. Run: npx tsx test/procedural.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { proceduralRgba, validateSpec, hash2 } from '../src/procedural.js';
import { applyOps } from '../src/ops.js';

test('hash2 — [0,1) range, deterministic, seed/channel sensitive', () => {
  for (let i = 0; i < 500; i++) {
    const v = hash2(i * 7 - 300, i * 13 - 900, i * 31 - 1200);
    assert.ok(v >= 0 && v < 1, `hash out of range at ${i}: ${v}`);
  }
  assert.equal(hash2(3, 5, 0), hash2(3, 5, 0));
  assert.notEqual(hash2(3, 5, 0), hash2(3, 5, 1));
  assert.notEqual(hash2(3, 5, 0), hash2(5, 3, 0));
});

test('checker — alternating cells, paintGradient rounding convention', () => {
  const { rgba } = proceduralRgba(64, 64, { kind: 'checker', scale: 16, colorA: [10, 20, 30], colorB: [200, 210, 220] });
  const at = (x: number, y: number) => {
    const i = (y * 64 + x) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
  };
  // cell (0,0) → field 0 → colorA; cell (1,0) → field 1 → colorB
  assert.deepEqual(at(2, 2), [10, 20, 30, 255]);
  assert.deepEqual(at(20, 2), [200, 210, 220, 255]);
  assert.deepEqual(at(20, 20), [10, 20, 30, 255]);
});

test('stripes — direction picks the band axis', () => {
  const ax = proceduralRgba(64, 8, { kind: 'stripes', scale: 8, direction: 'x', colorA: [255, 0, 0], colorB: [0, 0, 255] });
  const ay = proceduralRgba(8, 64, { kind: 'stripes', scale: 8, direction: 'y', colorA: [255, 0, 0], colorB: [0, 0, 255] });
  const px = (b: { rgba: Uint8ClampedArray }, w: number, x: number, y: number) => {
    const i = (y * w + x) * 4;
    return [b.rgba[i], b.rgba[i + 2]];
  };
  assert.deepEqual(px(ax, 64, 2, 3), [255, 0]); // x-band 0 red along any y
  assert.deepEqual(px(ax, 64, 10, 3), [0, 255]);
  assert.deepEqual(px(ay, 8, 3, 2), [255, 0]); // y-band 0 red along any x
  assert.deepEqual(px(ay, 8, 3, 10), [0, 255]);
});

test('dots — opaque disc inside the cell, feathered rim', () => {
  const { rgba } = proceduralRgba(48, 48, { kind: 'dots', scale: 48, colorA: [250, 120, 20], colorB: [255, 255, 255, 0] });
  const at = (x: number, y: number) => {
    const i = (y * 48 + x) * 4;
    return [rgba[i], rgba[i + 3]];
  };
  assert.deepEqual(at(23, 23), [250, 255]); // center: full colorA, opaque
  assert.equal(at(47, 23)[1], 0); // outside the 0.36·scale rim: gone
});

test('glow — monotonic falloff from the center', () => {
  const { rgba } = proceduralRgba(100, 100, { kind: 'glow', cx: 50, cy: 50, scale: 45, colorA: [255, 240, 200], colorB: [40, 10, 10, 0] });
  const red = (x: number, y: number) => rgba[(y * 100 + x) * 4];
  const c = red(50, 50);
  const mid = red(50, 20);
  const edge = red(50, 0);
  assert.ok(c > mid && mid > edge, `${c} > ${mid} > ${edge}`);
});

test('clouds — deterministic per seed, alpha ramp lerps (not jumps)', () => {
  const a = proceduralRgba(96, 96, { kind: 'clouds', seed: -3, scale: 48, octaves: 5 });
  const b = proceduralRgba(96, 96, { kind: 'clouds', seed: -3, scale: 48, octaves: 5 });
  assert.deepEqual(a.rgba, b.rgba);
  const c = proceduralRgba(96, 96, { kind: 'clouds', seed: 4, scale: 48, octaves: 5 });
  assert.notDeepEqual(a.rgba, c.rgba);
  // alpha ramp 0.2→0.8 must land strictly between the ends somewhere
  const g = proceduralRgba(64, 64, { kind: 'clouds', seed: 1, scale: 32, colorA: [0, 0, 0, 0.2], colorB: [255, 255, 255, 0.8] });
  let mid = false;
  for (let i = 3; i < g.rgba.length; i += 4) if (g.rgba[i] > 55 && g.rgba[i] < 199) mid = true;
  assert.ok(mid, 'alpha ramp should pass through intermediate values');
});

test('applyOps integration — region fill leaves the rest untouched, guards fire', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-proc-'));
  try {
    const cv = createCanvas(64, 64);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#123456';
    ctx.fillRect(0, 0, 64, 64);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 10, canvas: { width: 64, height: 64 }, layers: [] }));
    writeFileSync(join(dir, 'seed.png'), cv.toBuffer('image/png'));
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'l', kind: 'image' }, imageSource: join(dir, 'seed.png') },
      { op: 'paintProcedural', id: 'l', kind: 'grain', seed: 5, rect: { x: 0, y: 0, w: 64, h: 32 } },
    ]);
    const napi = await import('@napi-rs/canvas');
    const img = await napi.loadImage(join(dir, 'images', 'l.png'));
    const rc = napi.createCanvas(64, 64);
    const rctx = rc.getContext('2d');
    rctx.drawImage(img, 0, 0);
    const d = rctx.getImageData(0, 0, 64, 64).data;
    // bottom half untouched: exactly the #123456 fill
    assert.equal(d[(40 * 64 + 10) * 4], 0x12);
    assert.equal(d[(40 * 64 + 10) * 4 + 1], 0x34);
    assert.equal(d[(40 * 64 + 10) * 4 + 2], 0x56);
    assert.equal(d[(40 * 64 + 10) * 4 + 3], 255);
    // top half painted over (a uniform fill would fail this with seed 5)
    let varied = new Set<number>();
    for (let x = 0; x < 64; x++) varied.add(d[(5 * 64 + x) * 4]);
    assert.ok(varied.size > 8, `grain top half should vary (got ${varied.size} values)`);
    await assert.rejects(
      () => applyOps(dir, [{ op: 'paintProcedural', id: 'l', kind: 'plasma' } as never]),
      /kind must be one of/,
    );
    await assert.rejects(
      () => applyOps(dir, [{ op: 'paintProcedural', id: 'l', kind: 'grain', scale: 1 }]),
      /scale must be 2..4096/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateSpec — full-block coercion matches the op surface', () => {
  const s = validateSpec({ kind: 'clouds', seed: 2 ** 31 - 1, scale: 4096, octaves: 8, colorA: [1, 2, 3, 0.5] });
  assert.equal(s.seed, 2147483647);
  assert.equal(s.octaves, 8);
  assert.deepEqual(s.colorA, [1, 2, 3, 0.5]);
  assert.throws(() => validateSpec({ kind: 'grain', seed: 2 ** 31 }), /seed/);
  assert.throws(() => validateSpec({ kind: 'grain', colorB: [1, 2] }), /colorB/);
  assert.throws(() => validateSpec({ kind: 'grain', direction: 'z' }), /direction/);
});
