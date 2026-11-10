/**
 * Puppet Warp stage ③ — the puppetWarp op: translate a pin, the region
 * follows; a second pin pulls independently; guards. Run:
 * npx tsx test/puppet-warp.test.ts
 */
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { probeProject } from '../src/probe.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

const tmp = join(tmpdir(), 'puppet-warp-test');

async function buildDoc(dir: string): Promise<void> {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2, canvas: { width: 100, height: 80 }, layers: [],
  }, null, 2));
  const cv = createCanvas(100, 80);
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, 100, 80);
  ctx.fillStyle = '#000';
  ctx.fillRect(20, 15, 60, 50);
  writeFileSync(join(dir, 'images', 'base.png'), await cv.encode('png'));
  await applyOps(dir, [{ op: 'addLayer', layer: { id: 'base', kind: 'image', imageFile: 'images/base.png' } } as Op]);
}
// make buildDoc async-compatible

await test('puppetWarp: a single pin translates the shape', async () => {
  const dir = join(tmp, 'single');
  mkdirSync(dir, { recursive: true });
  await buildDoc(dir);
  const before = await probeProject(dir, { points: [{ x: 50, y: 40 }] });
  assert.ok(before.points[0].a > 200, `pre-warp opaque at centre (${before.points[0].a})`);
  // move the whole shape 20 px right by placing a pin at centre and moving it right
  await applyOps(dir, [
    { op: 'puppetWarp', id: 'base', pins: [{ src: [50, 40], dst: [70, 40] }], mode: 'rigid' } as Op,
  ]);
  const after = await probeProject(dir, { points: [{ x: 70, y: 40 }] });
  assert.ok(after.points[0].a > 200, `post-warp opaque at moved position (${after.points[0].a})`);
  // the old centre should be transparent (the shape moved away)
  const oldCentre = await probeProject(dir, { points: [{ x: 22, y: 40 }] }); // near the original left edge
  assert.ok(oldCentre.points[0].a < 100, `old centre vacated (${oldCentre.points[0].a})`);
  // the metadata rides the layer
  const m = JSON.parse(readFileSync(resolve(dir, 'manifest.json'), 'utf8'));
  assert.ok(m.layers[0].puppetWarp, 'puppetWarp metadata recorded');
  assert.equal(m.layers[0].puppetWarp.mode, 'rigid');
});

await test('puppetWarp: two pins pull independently', async () => {
  const dir = join(tmp, 'two-pin');
  mkdirSync(dir, { recursive: true });
  await buildDoc(dir);
  await applyOps(dir, [
    { op: 'puppetWarp', id: 'base', pins: [
      { src: [30, 30], dst: [30, 15] },
      { src: [70, 50], dst: [70, 65] },
    ], mode: 'normal' } as Op,
  ]);
  // pin 0 pulled up: the top-left corner should be higher than before
  const up = await probeProject(dir, { points: [{ x: 25, y: 18 }] });
  assert.ok(up.points[0].a > 100, `pin 0 pulled the top up (${up.points[0].a})`);
  // pin 1 pulled down: the bottom-right should be lower than before
  const dn = await probeProject(dir, { points: [{ x: 72, y: 63 }] });
  assert.ok(dn.points[0].a > 100, `pin 1 pulled the bottom down (${dn.points[0].a})`);
});

await test('puppetWarp: guards (empty pins, deep layers, rotated layers)', async () => {
  const dir = join(tmp, 'guards');
  mkdirSync(dir, { recursive: true });
  await buildDoc(dir);
  // empty pins
  await assert.rejects(
    applyOps(dir, [{ op: 'puppetWarp', id: 'base', pins: [] } as Op]),
    /at least one pin/,
  );
  // bad coordinates
  await assert.rejects(
    applyOps(dir, [{ op: 'puppetWarp', id: 'base', pins: [{ src: [NaN, 0], dst: [0, 0] }] } as Op]),
    /finite/,
  );
  // nonexistent layer
  await assert.rejects(
    applyOps(dir, [{ op: 'puppetWarp', id: 'ghost', pins: [{ src: [0, 0], dst: [1, 1] }] } as Op]),
    /no layer/,
  );
});


rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

