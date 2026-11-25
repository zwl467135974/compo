/**
 * `setMask { subject }` — PS 选择主体 as an op: the u2net-family ML matte
 * (onnxruntime-node, the same engine probe --subject rides) becomes the
 * layer's reveal mask. Synthetic fixtures only assert sane dynamic range —
 * the model's exact subject judgment is its own property (ml-matte.test.ts).
 * Run: npx tsx test/subject-mask.test.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import assert from 'node:assert/strict';
import { applyOps, type Op } from '../src/ops.js';
import { probeProject } from '../src/probe.js';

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

const W = 200, H = 160;
/** a subject (a red disc) on a plain white field — u2net's bread and butter */
function canvas() {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.fillStyle = '#f2f2f2';
  x.fillRect(0, 0, W, H);
  x.fillStyle = '#d03030';
  x.beginPath();
  x.arc(W / 2, H / 2, 45, 0, Math.PI * 2);
  x.fill();
  return cv;
}

async function project(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'compo-subject-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), canvas().toBuffer('image/png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: W, height: H },
    layers: [{ id: 'a', name: 'A', kind: 'image', imageFile: 'images/a.png', transform: { x: 0, y: 0, width: W, height: H }, madeBy: 'agent' }],
  }) + '\n');
  return dir;
}

await test('setMask subject: the matte becomes the layer mask, and it selects', async () => {
  const dir = await project();
  await applyOps(dir, [{ op: 'setMask', id: 'a', subject: {} } as unknown as Op]);
  const maskPath = join(dir, 'images', 'a.mask.png');
  assert.ok(existsSync(maskPath), 'the mask PNG staged');
  // dynamic range: the matte is not flat (a subject vs its field)
  const img = await loadImage(maskPath);
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const px = x.getImageData(0, 0, img.width, img.height).data;
  let min = 255, max = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] < min) min = px[i];
    if (px[i] > max) max = px[i];
  }
  assert.ok(max - min > 60, `the mask carries range (min ${min}, max ${max})`);
  // the composite conceals more than it keeps: the subject (a 45r disc on a
  // 200×160 field) is ~20% of the frame — the mask must hide most of it
  const report = await probeProject(dir, { points: [{ x: W - 10, y: H - 10 }, { x: W / 2, y: H / 2 }] });
  const corners = report.points[0];
  assert.ok(corners, 'probe returned the corner');
  assert.ok(corners.a < 128, `the field side conceals (corner alpha ${corners.a})`);
});

await test('setMask subject: invert flips the reveal', async () => {
  const dir = await project();
  await applyOps(dir, [
    { op: 'setMask', id: 'a', subject: {} } as unknown as Op,
    { op: 'setMask', id: 'a', subject: {}, invert: true } as unknown as Op,
  ]);
  const img = await loadImage(join(dir, 'images', 'a.mask.png'));
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const px = x.getImageData(0, 0, img.width, img.height).data;
  // centre vs corner flipped: the centre (was subject/reveal) now conceals
  const centre = px[(Math.floor(H / 2) * W + Math.floor(W / 2)) * 4];
  const corner = px[(5 * W + 5) * 4];
  assert.ok(centre < 128, `the centre conceals after invert (${centre})`);
  assert.ok(corner > 128, `the corner reveals after invert (${corner})`);
});

await test('setMask subject: exactly-one-of still guards', async () => {
  const dir = await project();
  await assert.rejects(
    applyOps(dir, [{ op: 'setMask', id: 'a', subject: {}, fill: [{ shape: 'rect', x: 0, y: 0, width: 10, height: 10 }] } as unknown as Op]),
    /exactly one of/,
  );
});

await test('setMask subject session: add/subtract fold into the existing mask', async () => {
  const dir = await project();
  await applyOps(dir, [
    { op: 'setMask', id: 'a', subject: {} } as unknown as Op,
    { op: 'setMask', id: 'a', subject: { mode: 'subtract' } } as unknown as Op,
  ]);
  const report = await probeProject(dir, { points: [{ x: W / 2, y: H / 2 }] });
  const centre = report.points[0];
  assert.ok(centre.a < 20, `the subtracted subject conceals (centre alpha ${centre.a})`);
});

await test('setMask subject session: feather softens the matte edge', async () => {
  const dir = await project();
  await applyOps(dir, [
    { op: 'setMask', id: 'a', subject: {} } as unknown as Op,
    { op: 'setMask', id: 'a', subject: { feather: 30 } } as unknown as Op,
  ]);
  const img = await loadImage(join(dir, 'images', 'a.mask.png'));
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const px = x.getImageData(0, 0, img.width, img.height).data;
  // softening a bumpy matte grows the mid-tone population (the edge ramp widens)
  let mid = 0;
  for (let i = 0; i < px.length; i += 4) {
    const v = px[i];
    if (v > 40 && v < 215) mid++;
  }
  assert.ok(mid > 20, `the feathered edge carries mid-tones (${mid})`);
});

await test('setMask subject session: threshold binarizes the edge', async () => {
  const dir = await project();
  await applyOps(dir, [{ op: 'setMask', id: 'a', subject: { threshold: 0.6 } } as unknown as Op]);
  const img = await loadImage(join(dir, 'images', 'a.mask.png'));
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const px = x.getImageData(0, 0, img.width, img.height).data;
  for (let i = 0; i < px.length; i += 4) {
    assert.ok(px[i] === 0 || px[i] === 255, `binarized (found ${px[i]})`);
  }
});

await test('setMask subject session: add without a mask refuses', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-subject-x-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), canvas().toBuffer('image/png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: W, height: H },
    layers: [{ id: 'a', kind: 'image', imageFile: 'images/a.png', transform: { x: 0, y: 0, width: W, height: H }, madeBy: 'agent' }],
  }) + '\n');
  await assert.rejects(
    applyOps(dir, [{ op: 'setMask', id: 'a', subject: { mode: 'add' } } as unknown as Op]),
    /no mask to combine with/,
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
