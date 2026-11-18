/**
 * face-parse-core.test — the shared stored representation: RLE roundtrip,
 * the decode validator's rejections, the census. Model-free (the INFERENCE
 * lives behind ml-parse.ts / ml-parse-web.ts and needs the optional model).
 * Run: npx tsx test/face-parse-core.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, copyFileSync } from 'node:fs';
import { validateProject, CompoValidationError } from '../src/loader.js';
import { rleEncodeFaceParse, rleDecodeFaceParse, faceParseCensus } from '../src/paint/face-parse-core.js';

test('rle roundtrip: encode → decode is the identity', () => {
  const W = 236, H = 163;
  const labels = new Uint8Array(W * H);
  // a chunky synthetic scene: background, a skin blob, a hair ring
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - 118, dy = y - 80;
    labels[y * W + x] = dx * dx + dy * dy < 900 ? 1 : 17;
  }
  labels[0] = 0;
  const rle = rleEncodeFaceParse(labels);
  assert.equal(rle.length % 2, 0, 'pairs');
  const back = rleDecodeFaceParse(rle, W, H);
  assert.ok(back, 'decodes');
  assert.deepEqual(Array.from(back), Array.from(labels), 'the decode is the identity');
});

test('decode rejects: odd pairs, bad class, count mismatch', () => {
  assert.equal(rleDecodeFaceParse([5], 5, 1), null, 'odd length');
  assert.equal(rleDecodeFaceParse([2, 1, 3, 19], 5, 1), null, 'class > 18');
  assert.equal(rleDecodeFaceParse([2, 1, 2, 1], 5, 1), null, 'counts 4 ≠ 5');
  assert.ok(rleDecodeFaceParse([5, 1], 5, 1), 'a sane map decodes');
});

test('census: percentages sum to ~100 and rank by share', () => {
  const labels = new Uint8Array(100);
  labels.fill(17);
  for (let i = 0; i < 20; i++) labels[i] = 1;
  const c = faceParseCensus(labels);
  assert.equal(c[0].cls, 17);
  assert.equal(c[0].pct, 80);
  assert.equal(c[1].cls, 1);
  assert.equal(c[1].pct, 20);
});

test('loader: faceParse accepted at v20 (shape checked), rejected at v19', () => {
  const dir = 'tmp/face-parse-loader';
  mkdirSync(dir + '/images', { recursive: true });
  copyFileSync('demo/genesis-face/images/face-1.png', dir + '/images/photo.png');
  const mkManifest = (version: number, faceParse: unknown): Record<string, unknown> => ({
    format: 'compo-project', version,
    canvas: { width: 8, height: 8 },
    layers: [{ id: 'photo', kind: 'image', imageFile: 'images/photo.png', faceParse }],
  });
  const good = mkManifest(20, { W: 4, H: 2, rle: [5, 1, 3, 0] });
  assert.doesNotThrow(() => validateProject(dir, good), 'a sane faceParse validates at v20');
  const issues: string[] = [];
  try {
    validateProject(dir, mkManifest(19, { W: 4, H: 2, rle: [5, 1, 3, 0] }));
  } catch (e) {
    if (e instanceof CompoValidationError) issues.push(...e.issues);
  }
  assert.ok(issues.join('\n').includes('faceParse requires version 20'), 'v19 rejects loudly');
  const bad: string[] = [];
  try {
    validateProject(dir, mkManifest(20, { W: 4, H: 2, rle: [5, 1, 2, 0] }));
  } catch (e) {
    if (e instanceof CompoValidationError) bad.push(...e.issues);
  }
  assert.ok(bad.join('\n').includes('must sum to W*H'), 'a count mismatch is loud');
});
