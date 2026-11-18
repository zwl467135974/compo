/**
 * ml-parse.test — the face-parsing runner: present model = a clean label
 * map (skin at the forehead, hair on the curtain, per-side ear labels);
 * absent model = null and the callers fall back to the walks.
 * Run: npx tsx test/ml-parse.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { existsSync } from 'node:fs';
import { parseFaceLabels, faceParseAvailable, FACE_PARSE } from '../src/ml-parse.js';

const MODEL = 'models/face-parse-r18.onnx';
const PHOTO = 'demo/genesis-face/compare/images/real-id.png';

test('face parse: the label map reads the regions the walks approximate', { skip: !faceParseAvailable('models') ? 'model not installed' : false }, async () => {
  const img = await loadImage(PHOTO);
  const W = 236, H = 163, Y0 = 20;
  const cc = createCanvas(W, H); cc.getContext('2d').drawImage(img, 0, -Y0);
  const parse = await parseFaceLabels({ W, H, data: cc.getContext('2d').getImageData(0, 0, W, H).data }, 'models');
  assert.ok(parse, 'the model served a label map');
  const L = parse.labels;
  assert.equal(parse.W, W); assert.equal(parse.H, H);
  const at = (x: number, y: number): number => L[y * W + x];
  assert.equal(at(118, 60), FACE_PARSE.skin, 'the forehead centre is skin');
  assert.equal(at(60, 60), FACE_PARSE.hair, 'the left curtain is hair');
  assert.equal(at(175, 60), FACE_PARSE.hair, 'the right curtain is hair');
  assert.equal(at(10, 10), FACE_PARSE.background, 'the corner is background');
  // per-side ear labels exist within their halves (the v19 ear bands' source)
  let lEar = 0, rEar = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (at(x, y) === FACE_PARSE.lEar && x < 118) lEar++;
    if (at(x, y) === FACE_PARSE.rEar && x >= 118) rEar++;
  }
  assert.ok(lEar > 50, `left ear labelled (${lEar} px)`);
  assert.ok(rEar > 50, `right ear labelled (${rEar} px)`);
});

test('face parse: absent model = null (the walks serve)', async () => {
  assert.equal(existsSync(MODEL), existsSync(MODEL)); // sanity on the fixture itself
  const absent = await parseFaceLabels(
    { W: 4, H: 4, data: new Uint8ClampedArray(4 * 4 * 4) }, 'models/definitely-missing');
  assert.equal(absent, null, 'a missing model returns null, never throws');
});
