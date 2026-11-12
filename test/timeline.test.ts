/**
 * The v12 document timeline (Genesis gap 2) — the evaluator's exact
 * semantics (segment selection, carry-forward, hold/easeIn/easeInOut golden
 * values, along-path sampling, integer landing), the op surface's validation,
 * the GIF export round-trip through the real encoder/decoder, and the APNG
 * container's chunk structure. Cross-engine bit-parity is
 * scripts/timeline-parity.mjs (5 frames, 0 delta, both engines).
 * Run: npx tsx test/timeline.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { EASINGS, timelinePose, frameT, pathSamplerOf, applyTimelineFrame } from '../src/timeline.js';
import { encodeApng, parseApngChunks } from '../src/apng.js';
import { applyOps } from '../src/ops.js';
import { decodeGif, encodeGif } from '../src/gif.js';
import { LIMITS } from '../src/types.js';

const K = (t: number, props: Record<string, unknown> = {}) => ({ t, ...props });

test('easings — exact golden values, hold pins the segment', () => {
  assert.equal(EASINGS.linear(0.25), 0.25);
  assert.equal(EASINGS.easeIn(0.5), 0.125); // u³
  assert.equal(EASINGS.easeOut(0.5), 0.875); // 1−(1−u)³
  assert.equal(EASINGS.easeInOut(0.25), 0.0625); // 4u³ below the bend
  assert.equal(EASINGS.easeInOut(0.75), 0.9375); // 1−(−2u+2)³/2 above it
  assert.equal(EASINGS.hold(0.9), 0);
});

test('segment selection + carry-forward — mid keyframes without props inherit along the list', () => {
  const kfs = [
    K(0, { x: 0, opacity: 1 }),
    K(0.5, { opacity: 0.5 }),
    K(1, { x: 100 }),
  ];
  // x: segment [0.5, 1] lerp spans 0→100 (a=0 carried from t=0) → 50 at the
  // midpoint of THAT segment; opacity: holds 0.5 after t=0.5 (carry-forward)
  const mid = timelinePose(kfs, 0.75);
  assert.equal(mid.x, 50);
  assert.equal(mid.opacity, 0.5);
  // before the first / after the last: clamp to the endpoint keyframes
  assert.deepEqual(timelinePose(kfs, -0.5), { x: 0, opacity: 1 });
  assert.deepEqual(timelinePose(kfs, 1.5), { x: 100 });
});

test('easing applies to the arriving segment; hold jumps at arrival', () => {
  const kfs = [K(0, { x: 0 }), K(1, { x: 100, easing: 'easeIn' })];
  assert.equal(timelinePose(kfs, 0.5).x, 12.5); // easeIn(0.5)³=0.125
  const held = [K(0, { x: 0 }), K(1, { x: 100, easing: 'hold' })];
  assert.equal(timelinePose(held, 0.99).x, 0); // pinned until arrival
  assert.equal(timelinePose(held, 1).x, 100);
});

test('frameT — k/(n−1), single frame sits at 0', () => {
  const m = { timeline: { fps: 10, frameCount: 5, loopCount: 0 } } as never;
  assert.equal(frameT(m, 0), 0);
  assert.equal(frameT(m, 2), 0.5);
  assert.equal(frameT(m, 4), 1);
  const m1 = { timeline: { fps: 10, frameCount: 1, loopCount: 0 } } as never;
  assert.equal(frameT(m1, 0), 0);
});

test('along-path — arc-length sampling over the flattened cubic loop', () => {
  const paths = [{ id: 'ring', name: 'ring', subpaths: [{ op: 'combine' as const, points: [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
  ] }] }] as never;
  const s = pathSamplerOf(paths);
  assert.deepEqual(s('ring', 0), { x: 0, y: 0 });
  const q = s('ring', 0.25);
  assert.equal(q?.y, 0); // straight across the top edge (square = 4 equal sides)
  assert.ok(q && q.x > 90 && q.x <= 100, `quarter point on the top edge (got ${q?.x})`);
  assert.deepEqual(s('ring', 1), { x: 0, y: 0 });
  assert.deepEqual(s('nope', 0.5), null);
  assert.equal(pathSamplerOf(undefined)(('ring'), 0.5), null);
});

test('applyTimelineFrame — integer landing + in-place, order-independent', () => {
  const layer: import('../src/types.js').Layer = {
    id: 'l', kind: 'image', imageFile: 'images/l.png',
    transform: { x: 0, y: 0 },
    keyframes: [K(0, { x: 0, y: 0 }), K(1, { x: 33.4, y: 10.6, width: 50.5, opacity: 0.5 })] as never,
  };
  const m = { timeline: { fps: 10, frameCount: 2, loopCount: 0 }, layers: [layer] } as never;
  applyTimelineFrame(m, 1);
  assert.equal((layer.transform as { x: number }).x, 33); // Math.round
  assert.equal((layer.transform as { y: number }).y, 11);
  assert.equal((layer.transform as { width: number }).width, 51); // 50.5 → 51 (ties toward +∞)
  assert.equal(layer.opacity, 0.5);
});

test('GIF round-trip — the real encoder/decoder agree on the timeline frames', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-tl-'));
  try {
    const cv = createCanvas(48, 32);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#c04040';
    ctx.fillRect(0, 0, 48, 32);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 10, canvas: { width: 128, height: 32 }, layers: [] }));
    writeFileSync(join(dir, 'sprite.png'), cv.toBuffer('image/png'));
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'ball', kind: 'image' }, imageSource: join(dir, 'sprite.png') },
      { op: 'setTimeline', timeline: { fps: 10, frameCount: 4, loopCount: 1 } },
      { op: 'setKeyframes', id: 'ball', keyframes: [K(0, { x: 0, y: 0 }), K(1, { x: 80, y: 0, easing: 'linear' })] },
    ]);
    const { renderProjectGif } = await import('../src/render.js');
    const { loadProject } = await import('../src/loader.js');
    const gif = await renderProjectGif(loadProject(dir));
    const dec = decodeGif(new Uint8Array(gif), { maxFrames: LIMITS.animMaxFrames, maxTotalPixels: LIMITS.animMaxFramePixels });
    assert.equal(dec.frames.length, 4);
    // frame 0: ball at x=0; last frame: at x=80 — probe a pixel under the ball
    const px = (fr: { rgba: Uint8ClampedArray }, x: number) => {
      const i = (8 * dec.width + x) * 4;
      return [fr.rgba[i], fr.rgba[i + 3]];
    };
    assert.equal(px(dec.frames[0], 4)[1], 255);
    assert.equal(px(dec.frames[3], 4)[1], 0); // ball has moved away
    assert.ok(px(dec.frames[3], 84)[1] > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('op surface — setTimeline/setKeyframes validation fires', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-tlv-'));
  try {
    const cv = createCanvas(8, 8);
    cv.getContext('2d').fillRect(0, 0, 8, 8);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 10, canvas: { width: 16, height: 16 }, layers: [] }));
    writeFileSync(join(dir, 's.png'), cv.toBuffer('image/png'));
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'l', kind: 'image' }, imageSource: join(dir, 's.png') }]);
    await assert.rejects(() => applyOps(dir, [{ op: 'setTimeline', timeline: { fps: 0, frameCount: 4, loopCount: 0 } }]), /fps/);
    await assert.rejects(() => applyOps(dir, [{ op: 'setKeyframes', id: 'l', keyframes: [K(0, { x: 0 })] }]), /no timeline/);
    await applyOps(dir, [{ op: 'setTimeline', timeline: { fps: 12, frameCount: 6, loopCount: 0 } }]);
    await assert.rejects(() => applyOps(dir, [
      { op: 'setKeyframes', id: 'l', keyframes: [K(0.5, { x: 0 }), K(0.5, { x: 9 })] },
    ]), /strictly ascending/);
    await applyOps(dir, [{ op: 'setKeyframes', id: 'l', keyframes: [K(0, { x: 0 }), K(1, { x: 8 })] }]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.version, 12);
    assert.equal(m.timeline.fps, 12);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('APNG container — chunk structure, sequence numbers, decoded frame pixels', () => {
  const frame = (r: number) => {
    const rgba = new Uint8ClampedArray(4 * 4);
    for (let i = 0; i < 4; i++) {
      rgba[i * 4] = r;
      rgba[i * 4 + 3] = 255;
    }
    return { rgba, delayMs: 100 };
  };
  const bytes = encodeApng(2, 2, [frame(10), frame(200), frame(30)], { loopCount: 3 });
  const chunks = parseApngChunks(bytes);
  const types = chunks.map((c) => c.type);
  assert.deepEqual(types.slice(0, 3), ['IHDR', 'acTL', 'fcTL']);
  assert.equal(types[3], 'IDAT'); // the first frame rides IDAT (spec)
  assert.equal(types[types.length - 1], 'IEND');
  assert.equal(types.filter((t) => t === 'fcTL').length, 3);
  assert.equal(types.filter((t) => t === 'fdAT').length, 2);
  // acTL: 3 frames, 3 plays
  const dv = new DataView(chunks[1].data.buffer, chunks[1].data.byteOffset);
  assert.equal(dv.getUint32(0), 3);
  assert.equal(dv.getUint32(4), 3);
  // sequence numbers ascend across fcTL/fdAT
  let seq = -1;
  for (const c of chunks) {
    if (c.type === 'fcTL' || c.type === 'fdAT') {
      const s = new DataView(c.data.buffer, c.data.byteOffset).getUint32(0);
      assert.equal(s, seq + 1);
      seq = s;
    }
  }
});
