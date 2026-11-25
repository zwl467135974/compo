/**
 * The cone preview (the iteration list's 3.4, the half it left open). The
 * editor recomputes only what an edit can change; the agent's `preview` used
 * to compose the whole document every time. `preview: 'cone'` renders the
 * touched layers and what their look depends on — their groups, clip bases,
 * live-mask sources, and what is clipped to or masked by them — and nothing
 * else, decoding only their files.
 * Run: npx tsx test/cone-preview.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { dependencyCone } from '../src/dependents.js';
import type { Manifest } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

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
const TMP = mkdtempSync(join(tmpdir(), 'compo-cone-'));
const PROJ = join(TMP, 'proj');
mkdirSync(join(PROJ, 'images'), { recursive: true });
/** an opaque fill over the top half, transparent below, or the whole canvas */
function paint(name: string, colour: string, half: boolean): string {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = colour;
  cx.fillRect(0, 0, W, half ? H / 2 : H);
  writeFileSync(join(PROJ, 'images', name), cv.toBuffer('image/png'));
  return `images/${name}`;
}
const BLUE = paint('blue.png', '#0000ff', false);
const HALF_RED = paint('half-red.png', '#ff0000', true);
const GREEN = paint('green.png', '#00ff00', false);

const L = (id: string, imageFile: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, kind: 'image', imageFile, ...extra });

await test('the cone holds the touched layers, their clip bases, and what is clipped to them', () => {
  const m = { layers: [L('base', BLUE), L('mid', HALF_RED, { clipTo: 'base' }), L('top', GREEN, { clipTo: 'mid' }), L('far', HALF_RED)] } as unknown as Manifest;
  assert(JSON.stringify(dependencyCone(m, ['mid'])) === JSON.stringify(['base', 'mid', 'top']), 'the clip base is in, and the layer clipped to it; a layer with nothing to do with it is out');
  assert(JSON.stringify(dependencyCone(m, ['base'])) === JSON.stringify(['base', 'mid', 'top']), 'what borrows from the cone is in, and what borrows from that');
  assert(JSON.stringify(dependencyCone(m, ['top'])) === JSON.stringify(['base', 'mid', 'top']), 'a chain of clips reaches all the way down');
  assert(JSON.stringify(dependencyCone(m, ['far'])) === JSON.stringify(['far']), 'a layer on its own is a cone of one');
});

await test('groups and live-mask sources are in; the answer is in stack order; unknown ids are ignored', () => {
  const m = {
    layers: [
      { id: 'g', kind: 'image', isGroup: true },
      L('src', BLUE),
      L('c', GREEN, { parentId: 'g', maskSourceId: 'src' }),
      L('far', HALF_RED),
    ],
  } as unknown as Manifest;
  assert(JSON.stringify(dependencyCone(m, ['c'])) === JSON.stringify(['g', 'src', 'c']), `group + live-mask source + the layer, got ${JSON.stringify(dependencyCone(m, ['c']))}`);
  assert(JSON.stringify(dependencyCone(m, ['far', 'nope'])) === JSON.stringify(['far']), 'an unknown id adds nothing');
  // named out of stack order, the cone still comes back in stack order
  assert(JSON.stringify(dependencyCone(m, ['c', 'far'])) === JSON.stringify(['g', 'src', 'c', 'far']), 'stack order whatever the order asked');
});

await test("preview: 'cone' leaves the rest of the document out of the picture", async () => {
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 1, canvas: { width: W, height: H },
    layers: [L('base', BLUE), L('mid', HALF_RED), L('top', GREEN, { visible: false })],
  }) + '\n');
  const pixel = async (data: string, mimeType: string, x: number, y: number): Promise<number[]> => {
    const img = await loadImage(Buffer.from(data, 'base64'));
    assert(img.width === W && img.height === H, `${mimeType} ${img.width}×${img.height}`);
    const cv = createCanvas(W, H);
    const cx = cv.getContext('2d');
    cx.drawImage(img, 0, 0);
    return [...cx.getImageData(x, y, 1, 1).data];
  };
  const cone = await applyOps(PROJ, [{ op: 'updateLayer', id: 'mid', patch: { opacity: 0.5 } }], { preview: 'cone' });
  assert(cone.preview, 'a preview came back');
  assert(cone.preview!.scope === 'cone', `scope cone, got ${cone.preview!.scope}`);
  assert(JSON.stringify(cone.preview!.layers) === JSON.stringify(['mid']), `only the touched layer, got ${JSON.stringify(cone.preview!.layers)}`);
  assert(cone.preview!.mimeType === 'image/png', 'the lower half shows nothing through, so PNG');
  const above = await pixel(cone.preview!.data, cone.preview!.mimeType, 32, 8);
  const below = await pixel(cone.preview!.data, cone.preview!.mimeType, 32, 48);
  assert(above[3] === 128 && above[0] === 255, `the half layer at half opacity, got ${above}`);
  assert(below[3] === 0, `nothing below it was rendered, got ${below}`);

  const whole = await applyOps(PROJ, [{ op: 'updateLayer', id: 'mid', patch: { opacity: 1 } }], { preview: true });
  assert(whole.preview && whole.preview.scope === undefined, 'preview: true is the document');
  const doc = await pixel(whole.preview!.data, whole.preview!.mimeType, 32, 48);
  // an opaque document answers as JPEG: the blue lands a code off 255
  assert(doc[3] === 255 && doc[2] > 240, `the base shows through in the document preview, got ${doc}`);
});

await test('a pixel-only write to an agent-made layer is in the cone too', async () => {
  // a layer already recorded as the agent's does not change its record when
  // its file is rewritten — the seed must come from the written files
  writeFileSync(join(PROJ, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 13, canvas: { width: W, height: H },
    layers: [L('base', BLUE), L('ink', 'images/ink.png', { madeBy: 'agent' }), L('far', HALF_RED, { visible: false })],
  }) + '\n');
  writeFileSync(join(PROJ, 'images', 'ink.png'), createCanvas(W, H).toBuffer('image/png'));
  const r = await applyOps(PROJ, [{ op: 'addStrokes', id: 'ink', strokes: [
    { brush: { size: 12, hardness: 1, spacing: 0.05, color: [0, 0, 0, 1] }, points: [{ x: 16, y: 32 }, { x: 48, y: 32 }], seed: 3 },
  ] }], { preview: 'cone' });
  assert(r.preview?.scope === 'cone', `a cone preview, got ${JSON.stringify(r.preview && { scope: r.preview.scope, error: r.previewError })}`);
  assert(JSON.stringify(r.preview!.layers) === JSON.stringify(['ink']), `the painted layer alone, got ${JSON.stringify(r.preview!.layers)}`);
});

rmSync(TMP, { recursive: true, force: true });
const results = `${passed} passed, ${failed} failed`;
console.log(`cone-preview: ${results}`);
if (failed > 0) process.exit(1);
