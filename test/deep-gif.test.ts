/**
 * Deep-document GIF export (renderProjectGif): a project with a 16-bit PNG
 * layer UNDER an animated 2-frame layer exports through the float walk —
 * each frame's cloned manifest pins every animated layer to its picked
 * frame's file, composites deep, and dithers to the frame's 8-bit view.
 * The old path refused deep documents outright.
 * Run: npx tsx test/deep-gif.test.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import assert from 'node:assert/strict';
import { renderProjectGif } from '../src/render.js';
import { loadProject } from '../src/loader.js';
import { encodePng16 } from '../src/png16.js';
import { decodeGif } from '../src/gif.js';
import { planeToUint16 } from '../src/deepcompose.js';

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

const W = 64, H = 64;

await test('deep gif: a deep layer under an animated layer exports both', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-deepgif-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  // the deep background: a 16-bit gradient (left dark → right bright, over 1.0 at the far right)
  const plane = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = 0.2 + (x / (W - 1)) * 1.3; // HDR tail: >1 clips to white in the 8-bit view
      const i = (y * W + x) * 4;
      plane[i] = v; plane[i + 1] = v; plane[i + 2] = v; plane[i + 3] = 1;
    }
  }
  writeFileSync(join(dir, 'images', 'bg.png'), await encodePng16(planeToUint16(plane), W, H));
  // the animated layer: two solid colours (red / blue), full-frame
  const frameCv = (color: string): Buffer => {
    const cv = createCanvas(W, H);
    const x = cv.getContext('2d');
    x.fillStyle = color;
    x.fillRect(0, 0, W, H);
    return cv.toBuffer('image/png');
  };
  writeFileSync(join(dir, 'images', 'f0.png'), frameCv('#ff0000'));
  writeFileSync(join(dir, 'images', 'f1.png'), frameCv('#0000ff'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 7,
    canvas: { width: W, height: H },
    layers: [
      { id: 'bg', kind: 'image', imageFile: 'images/bg.png', transform: { x: 0, y: 0, width: W, height: H } },
      {
        id: 'anim', kind: 'image', imageFile: 'images/f0.png', transform: { x: 0, y: 0, width: W, height: H },
        animation: { loopCount: 0, frames: [{ file: 'images/f0.png', delayMs: 100 }, { file: 'images/f1.png', delayMs: 100 }] },
      },
    ],
  }) + '\n');

  const p = await loadProject(dir);
  const gif = await renderProjectGif(p);
  const dec = decodeGif(new Uint8Array(gif), { maxFrames: 8, maxTotalPixels: 1e6 });
  assert.equal(dec.frames.length, 2, 'two frames');
  // frame 0 is red over the deep bg (the anim layer is opaque full-frame),
  // frame 1 is blue — the animation actually animated through the deep walk
  const q = (Math.floor(H / 2) * W + Math.floor(W / 2)) * 4;
  const f0 = dec.frames[0].rgba;
  const f1 = dec.frames[1].rgba;
  assert.ok(f0[q] > 200 && f0[q + 1] < 60, `frame 0 reads red (r=${f0[q]}, g=${f0[q + 1]})`);
  assert.ok(f1[q + 2] > 200 && f1[q] < 60, `frame 1 reads blue (r=${f1[q]}, b=${f1[q + 2]})`);
  // the pick override honours other layers' playheads: pin the anim layer to
  // frame 1 → both exported frames read blue
  const gifPinned = await renderProjectGif(p, new Map([['anim', 1]]));
  const dec2 = decodeGif(new Uint8Array(gifPinned), { maxFrames: 8, maxTotalPixels: 1e6 });
  assert.equal(dec2.frames.length, 2);
  const g0 = dec2.frames[0].rgba;
  assert.ok(g0[q + 2] > 200 && g0[q] < 60, 'the pinned playhead holds on every frame');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
