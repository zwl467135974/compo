/**
 * strokePath + paintGradient ops — the headless brush family. Every case runs
 * through applyOps on a real project and probes pixels: brush/eraser through
 * the shared density Stroke engine, the convolution tools through the same
 * kernels the interactive editor calls (src/paint/conv.ts), clone through the
 * editor stamp's coverage blend, and target:"mask" through the same engine
 * routed at the layer's mask raster (doc-space, brush/eraser only).
 * Run: npx tsx test/stroke-op.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';
import { decodeSelection, encodeSelection, type SelectionRle } from '../src/paint/stroke-context.js';

const TMP = mkdtempSync(join(tmpdir(), 'compo-stroke-'));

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
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function makeProject(name: string, pixel: 'white' | 'black' | 'split'): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 3, canvas: { width: 64, height: 64 }, layers: [] }) + '\n');
  const cv = createCanvas(64, 64);
  const c = cv.getContext('2d');
  if (pixel === 'white') { c.fillStyle = '#ffffff'; c.fillRect(0, 0, 64, 64); }
  else if (pixel === 'black') { c.fillStyle = '#000000'; c.fillRect(0, 0, 64, 64); }
  else { c.fillStyle = '#ffffff'; c.fillRect(0, 0, 32, 64); } // sharp left/right split
  const src = join(TMP, `${name}.png`);
  writeFileSync(src, cv.toBuffer('image/png'));
  return proj;
}
/** a w×h plane of bytes, `f` giving each pixel's value */
function plane(w: number, h: number, f: (x: number, y: number) => number): Uint8Array {
  const v = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) v[y * w + x] = f(x, y);
  return v;
}
async function addLayer(proj: string, name: string): Promise<void> {
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: join(TMP, `${name}.png`),
  }]);
}

await test('brush paints a dark line along the path; eraser clears it', async () => {
  const proj = makeProject('white', 'white');
  await addLayer(proj, 'white');
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'brush', size: 12, color: [255, 0, 0],
    points: [{ x: 4, y: 32 }, { x: 60, y: 32 }],
  }]);
  let p = await probeProject(proj, { points: [{ x: 32, y: 32 }, { x: 32, y: 4 }] });
  assert(p.points[0].r === 255 && p.points[0].g === 0, `on-line red (${p.points[0].r},${p.points[0].g})`);
  assert(p.points[1].r === 255 && p.points[1].g === 255, `off-line untouched (${p.points[1].r},${p.points[1].g})`);
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'eraser', size: 12,
    points: [{ x: 4, y: 32 }, { x: 60, y: 32 }],
  }]);
  p = await probeProject(proj, { points: [{ x: 32, y: 32 }] });
  assert(p.points[0].a === 0, `erased on-line (a=${p.points[0].a})`);
});

await test('blur softens the sharp split; dodge lightens, burn darkens', async () => {
  const proj = makeProject('split', 'split');
  await addLayer(proj, 'split');
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'blur', size: 24, strength: 1,
    points: [{ x: 32, y: 4 }, { x: 32, y: 60 }],
  }]);
  let p = await probeProject(proj, { points: [{ x: 30, y: 32 }, { x: 26, y: 32 }] });
  assert(p.points[0].r < 250 || p.points[1].r > 5, `edge softened (30:${p.points[0].r} 26:${p.points[1].r})`);

  const dark = makeProject('graydodge', 'white');
  {
    // mid-gray base: pure black maps to 0 under dodge's gamma (0^(1/1.6) = 0)
    // — the kernel lifts grays, exactly like the interactive tool
    const cv = createCanvas(64, 64);
    const c = cv.getContext('2d');
    c.fillStyle = '#808080';
    c.fillRect(0, 0, 64, 64);
    writeFileSync(join(TMP, 'graydodge2.png'), cv.toBuffer('image/png'));
  }
  await applyOps(dark, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: join(TMP, 'graydodge2.png'),
  }]);
  await applyOps(dark, [{ op: 'strokePath', id: 'l', tool: 'dodge', size: 16, strength: 1, points: [{ x: 32, y: 32 }] }]);
  p = await probeProject(dark, { points: [{ x: 32, y: 32 }] });
  assert(p.points[0].r > 140, `dodge lifted gray (${p.points[0].r})`);

  const bright = makeProject('grayburn', 'white');
  await applyOps(bright, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: 0, y: 0, width: 64, height: 64 } },
    imageSource: join(TMP, 'graydodge2.png'),
  }]);
  await applyOps(bright, [{ op: 'strokePath', id: 'l', tool: 'burn', size: 16, strength: 1, points: [{ x: 32, y: 32 }] }]);
  p = await probeProject(bright, { points: [{ x: 32, y: 32 }] });
  assert(p.points[0].r < 110, `burn pulled gray down (${p.points[0].r})`);
});

await test('warp drags pixels along the drag; smudge carries colour', async () => {
  const proj = makeProject('split', 'split');
  await addLayer(proj, 'split');
  // drag right along the split edge: white should bleed into the right half
  // (the tail falls off inside the brush — like the interactive finger push)
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'warp', size: 16, strength: 1,
    points: [{ x: 28, y: 32 }, { x: 40, y: 32 }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 39, y: 32 }, { x: 60, y: 32 }] });
  assert(p.points[0].r > 60, `warp dragged white right (39:${p.points[0].r})`);
  assert(p.points[1].r < 30, `far side untouched (60:${p.points[1].r})`);
});

await test('paintGradient writes the linear ramp and honours reverse', async () => {
  const proj = makeProject('blackg', 'black');
  await addLayer(proj, 'blackg');
  await applyOps(proj, [{
    op: 'paintGradient', id: 'l',
    from: { x: 0, y: 0 }, to: { x: 63, y: 0 },
    colors: [[0, 0, 0], [255, 255, 255]],
  }]);
  let p = await probeProject(proj, { points: [{ x: 1, y: 32 }, { x: 62, y: 32 }] });
  assert(p.points[0].r < 20, `left dark (${p.points[0].r})`);
  assert(p.points[1].r > 230, `right bright (${p.points[1].r})`);
  await applyOps(proj, [{
    op: 'paintGradient', id: 'l', reverse: true,
    from: { x: 0, y: 0 }, to: { x: 63, y: 0 },
    colors: [[0, 0, 0], [255, 255, 255]],
  }]);
  p = await probeProject(proj, { points: [{ x: 1, y: 32 }] });
  assert(p.points[0].r > 230, `reversed left bright (${p.points[0].r})`);
});

await test('clone stamps the source through the whole stroke (aligned offset)', async () => {
  const proj = makeProject('clone', 'split');
  await addLayer(proj, 'split');
  // source (8,8) sits in the white half; the path runs through black — the
  // aligned offset samples white under every stamp
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'clone', size: 16,
    source: { x: 8, y: 8 },
    points: [{ x: 48, y: 32 }, { x: 56, y: 32 }],
  }]);
  const p = await probeProject(proj, { points: [{ x: 52, y: 32 }, { x: 60, y: 4 }] });
  assert(p.points[0].r > 240, `cloned white onto black (${p.points[0].r})`);
  assert(p.points[1].r < 10, `outside the path untouched (${p.points[1].r})`);
  // without a source the op refuses (PS's "no sampling point picked")
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'strokePath', id: 'l', tool: 'clone', points: [{ x: 8, y: 8 }] }]);
  } catch (e) {
    threw = String(e).includes('source');
  }
  assert(threw, 'clone without source refused');
});

await test('target:mask paints the mask raster — and creates it full-white when missing', async () => {
  const proj = makeProject('maskt', 'white');
  await addLayer(proj, 'maskt');
  // half-revealing mask: white rect over black base
  await applyOps(proj, [{
    op: 'setMask', id: 'l',
    fill: [{ shape: 'rect', x: 0, y: 0, width: 32, height: 64, color: '#ffffff' }],
  }]);
  let p = await probeProject(proj, { points: [{ x: 16, y: 32 }, { x: 48, y: 32 }] });
  assert(p.points[0].a === 255 && p.points[1].a === 0, `half mask hides right (${p.points[0].a}/${p.points[1].a})`);
  // brush white on the mask reveals a strip in the hidden half
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', target: 'mask', tool: 'brush', size: 12,
    color: [255, 255, 255],
    points: [{ x: 48, y: 32 }, { x: 60, y: 32 }],
  }]);
  p = await probeProject(proj, { points: [{ x: 54, y: 32 }, { x: 48, y: 4 }] });
  assert(p.points[0].a === 255, `strip revealed (a=${p.points[0].a})`);
  assert(p.points[1].a === 0, `above strip still hidden (a=${p.points[1].a})`);
  // eraser on the mask conceals again (luma fades to black premultiplied)
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', target: 'mask', tool: 'eraser', size: 12,
    points: [{ x: 48, y: 32 }, { x: 60, y: 32 }],
  }]);
  p = await probeProject(proj, { points: [{ x: 54, y: 32 }] });
  assert(p.points[0].a === 0, `erased strip concealed (a=${p.points[0].a})`);

  // no mask yet: the stroke attaches a full-white one first (editor contract)
  const proj2 = makeProject('masknew', 'white');
  await addLayer(proj2, 'masknew');
  await applyOps(proj2, [{
    op: 'strokePath', id: 'l', target: 'mask', tool: 'brush', size: 12,
    color: [0, 0, 0],
    // a short path, not a single dab: the density engine saturates through
    // stamp overlap (one stamp tops out at coverage 1−e⁻¹, like a click)
    points: [{ x: 24, y: 32 }, { x: 40, y: 32 }],
  }]);
  p = await probeProject(proj2, { points: [{ x: 32, y: 32 }, { x: 4, y: 4 }] });
  assert(p.points[0].a === 0, `black dab conceals (a=${p.points[0].a})`);
  assert(p.points[1].a === 255, `auto-created mask reveals elsewhere (a=${p.points[1].a})`);
  // the mask target accepts brush/eraser only — the editor's own routing
  let threw = false;
  try {
    await applyOps(proj2, [{ op: 'strokePath', id: 'l', target: 'mask', tool: 'blur', points: [{ x: 32, y: 32 }] }]);
  } catch (e) {
    threw = String(e).includes('mask');
  }
  assert(threw, 'conv tool on mask refused');
});

await test('selection rect clips every stroke family to its window', async () => {
  // brush: horizontal stroke across the canvas, clip = left half
  const proj = makeProject('sel1', 'white');
  await addLayer(proj, 'sel1');
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'brush', size: 12, color: [255, 0, 0],
    selection: { x: 0, y: 0, w: 32, h: 64 },
    points: [{ x: 4, y: 32 }, { x: 60, y: 32 }],
  }]);
  let p = await probeProject(proj, { points: [{ x: 16, y: 32 }, { x: 48, y: 32 }] });
  assert(p.points[0].g === 0, `inside selection painted (${p.points[0].r},${p.points[0].g})`);
  assert(p.points[1].g === 255, `outside selection untouched (${p.points[1].r},${p.points[1].g})`);

  // blur: clip = right half — the split edge only softens inside it
  const proj2 = makeProject('sel2', 'split');
  await addLayer(proj2, 'sel2');
  await applyOps(proj2, [{
    op: 'strokePath', id: 'l', tool: 'blur', size: 24, strength: 1,
    selection: { x: 32, y: 0, w: 32, h: 64 },
    points: [{ x: 32, y: 4 }, { x: 32, y: 60 }],
  }]);
  p = await probeProject(proj2, { points: [{ x: 26, y: 32 }, { x: 38, y: 32 }] });
  assert(p.points[0].r > 250, `left of the edge (outside clip) stays sharp (${p.points[0].r})`);
  assert(p.points[1].r > 5, `right of the edge (inside clip) softened (${p.points[1].r})`);

  // clone: clip nowhere near the path → nothing lands
  const proj3 = makeProject('sel3', 'split');
  await addLayer(proj3, 'sel3');
  await applyOps(proj3, [{
    op: 'strokePath', id: 'l', tool: 'clone', size: 16,
    source: { x: 8, y: 8 },
    selection: { x: 0, y: 0, w: 8, h: 8 },
    points: [{ x: 48, y: 32 }, { x: 56, y: 32 }],
  }]);
  p = await probeProject(proj3, { points: [{ x: 52, y: 32 }] });
  assert(p.points[0].r < 10, `clone fully clipped (${p.points[0].r})`);

  // mask target: the reveal is clipped in doc space
  const proj4 = makeProject('sel4', 'white');
  await addLayer(proj4, 'sel4');
  await applyOps(proj4, [{
    op: 'setMask', id: 'l',
    fill: [{ shape: 'rect', x: 0, y: 0, width: 32, height: 64, color: '#ffffff' }],
  }]);
  await applyOps(proj4, [{
    op: 'strokePath', id: 'l', target: 'mask', tool: 'brush', size: 12,
    color: [255, 255, 255],
    selection: { x: 32, y: 0, w: 8, h: 64 },
    points: [{ x: 36, y: 26 }, { x: 36, y: 38 }],
  }]);
  p = await probeProject(proj4, { points: [{ x: 36, y: 32 }, { x: 50, y: 32 }] });
  assert(p.points[0].a === 255, `inside clip revealed (a=${p.points[0].a})`);
  assert(p.points[1].a === 0, `outside clip still hidden (a=${p.points[1].a})`);

  // an invalid rect refuses and changes nothing
  let threw = false;
  try {
    await applyOps(proj4, [{
      op: 'strokePath', id: 'l', tool: 'brush',
      selection: { x: 0, y: 0, w: -3, h: 8 },
      points: [{ x: 4, y: 4 }],
    }]);
  } catch (e) {
    threw = String(e).includes('selection');
  }
  assert(threw, 'bad selection rect refused');
  const after = await probeProject(proj4, { points: [{ x: 4, y: 4 }] });
  assert(after.points[0].r === 255, 'refusal changed nothing');
});

await test('paintGradient stops: multi-stop colours + per-stop alpha', async () => {
  const proj = makeProject('stops', 'black');
  await addLayer(proj, 'stops');
  await applyOps(proj, [{
    op: 'paintGradient', id: 'l',
    from: { x: 0, y: 0 }, to: { x: 63, y: 0 },
    stops: [
      { pos: 0, color: [0, 0, 0] },
      { pos: 0.5, color: [255, 255, 255] },
      { pos: 1, color: [0, 0, 0] },
    ],
  }]);
  let p = await probeProject(proj, { points: [{ x: 16, y: 32 }, { x: 32, y: 32 }, { x: 47, y: 32 }] });
  assert(p.points[0].r > 60 && p.points[0].r < 140, `quarter is mid-gray (${p.points[0].r})`);
  assert(p.points[1].r > 240, `middle stop is white (${p.points[1].r})`);
  assert(Math.abs(p.points[2].r - p.points[0].r) < 12, `ramp symmetric around the middle (${p.points[2].r} vs ${p.points[0].r})`);

  // transparency: red opaque → red transparent; alpha follows the ramp
  await applyOps(proj, [{
    op: 'paintGradient', id: 'l',
    from: { x: 0, y: 0 }, to: { x: 63, y: 0 },
    stops: [
      { pos: 0, color: [255, 0, 0], alpha: 1 },
      { pos: 1, color: [255, 0, 0], alpha: 0 },
    ],
  }]);
  p = await probeProject(proj, { points: [{ x: 1, y: 32 }, { x: 62, y: 32 }] });
  assert(p.points[0].a > 240, `near end opaque (a=${p.points[0].a})`);
  assert(p.points[1].a < 15, `far end transparent (a=${p.points[1].a})`);
  // bad pos/alpha refuse atomically
  let threw = false;
  try {
    await applyOps(proj, [{
      op: 'paintGradient', id: 'l', from: { x: 0, y: 0 }, to: { x: 8, y: 0 },
      stops: [{ pos: 1.5, color: [0, 0, 0] }],
    }]);
  } catch (e) {
    threw = String(e).includes('pos');
  }
  assert(threw, 'out-of-range pos refused');
});

await test('guards: locked layer and anisotropic transform are refused atomically', async () => {
  const proj = makeProject('guard', 'white');
  await addLayer(proj, 'guard');
  await applyOps(proj, [{ op: 'updateLayer', id: 'l', patch: { locked: true } }]);
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'strokePath', id: 'l', tool: 'brush', points: [{ x: 8, y: 8 }] }]);
  } catch (e) {
    threw = String(e).includes('locked');
  }
  assert(threw, 'locked layer refused');
  const p = await probeProject(proj, { points: [{ x: 8, y: 8 }] });
  assert(p.points[0].r === 255, 'refusal changed nothing');
  const aniso = makeProject('aniso', 'white');
  await applyOps(aniso, [{
    op: 'addLayer',
    layer: { id: 'a', kind: 'image', transform: { x: 0, y: 0, width: 128, height: 64 } },
    imageSource: join(TMP, 'aniso.png'),
  }]);
  threw = false;
  try {
    await applyOps(aniso, [{ op: 'strokePath', id: 'a', tool: 'brush', points: [{ x: 8, y: 8 }] }]);
  } catch (e) {
    threw = String(e).includes('anisotropic');
  }
  assert(threw, 'anisotropic refused');
});

await test('target:"mask" on a native-size mask maps doc strokes through the layer transform', async () => {
  // source 128×128, canvas 64×64, transform shifts by (−32,−32): doc(32,32)
  // is mask px (64,64) — the linked mask stretches with the layer, so the
  // stroke maps like a pixel stroke (corpus run #1: cut-subject produces
  // source-sized masks; hole cleanup paints them in place)
  const proj = makeProject('nmask', 'white');
  const big = createCanvas(128, 128);
  const bc = big.getContext('2d');
  bc.fillStyle = '#000000'; bc.fillRect(0, 0, 128, 128);
  writeFileSync(join(TMP, 'nmask-big.png'), big.toBuffer('image/png'));
  await applyOps(proj, [{
    op: 'addLayer',
    layer: { id: 'l', kind: 'image', transform: { x: -32, y: -32, width: 128, height: 128 } },
    imageSource: join(TMP, 'nmask-big.png'),
  }]);
  // the addLayer import created no mask — write one at source size
  const mask = createCanvas(128, 128);
  const mc = mask.getContext('2d');
  mc.fillStyle = '#ffffff'; mc.fillRect(0, 0, 128, 128);
  writeFileSync(join(proj, 'images', 'l.mask.png'), mask.toBuffer('image/png'));
  await applyOps(proj, [{ op: 'setMask', id: 'l', file: 'images/l.mask.png' }]);
  await applyOps(proj, [{ op: 'strokePath', id: 'l', tool: 'brush', target: 'mask', points: [{ x: 32, y: 32 }], size: 8, color: [0, 0, 0], hardness: 1 }]);
  const { loadImage } = await import('@napi-rs/canvas');
  const m = await loadImage(readFileSync(join(proj, 'images', 'l.mask.png')));
  const mc2 = createCanvas(m.width, m.height);
  const mx = mc2.getContext('2d');
  mx.drawImage(m, 0, 0);
  const md = mx.getImageData(0, 0, m.width, m.height).data;
  const at = (x: number, y: number): number => md[(y * m.width + x) * 4];
  assert(at(64, 64) < 250, `mapped center (64,64) dark, got ${at(64, 64)}`);
  assert(at(80, 64) === 255, `outside the stamp (80,64) untouched, got ${at(80, 64)}`);
});

await test('malformed points (array pairs, not {x,y}) are refused loudly, not NaN-silently', async () => {
  const proj = makeProject('badpts', 'white');
  await addLayer(proj, 'badpts');
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'strokePath', id: 'l', tool: 'brush', points: [[8, 8]] as never }]);
  } catch (e) {
    threw = String(e).includes('non-finite');
  }
  assert(threw, 'array-points refused with the shape hint');
  const p = await probeProject(proj, { points: [{ x: 8, y: 8 }] });
  assert(p.points[0].r === 255, 'refusal changed nothing');
});

// the drag-brush semantics (Track B decision 2026-11-12): segments
// interpolate at the tool's spacing, `discrete` opts out
await test('strokePath interpolates along segments (drag-brush semantics)', async () => {
  const proj = makeProject('interp', 'white');
  await addLayer(proj, 'interp');
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'brush', size: 10, color: [0, 0, 0],
    points: [{ x: 8, y: 32 }, { x: 56, y: 32 }],
  }]);
  const mid = await probeProject(proj, { points: [{ x: 32, y: 32 }] });
  assert(mid.points[0].r < 128, `the mid-segment pixel is stamped (${mid.points[0].r})`);
});

await test('strokePath discrete stamps only at the points', async () => {
  const proj = makeProject('discrete', 'white');
  await addLayer(proj, 'discrete');
  await applyOps(proj, [{
    op: 'strokePath', id: 'l', tool: 'brush', size: 10, color: [0, 0, 0], discrete: true,
    points: [{ x: 8, y: 32 }, { x: 56, y: 32 }],
  }]);
  const rep = await probeProject(proj, { points: [{ x: 32, y: 32 }, { x: 8, y: 32 }] });
  assert(rep.points[0].r > 200, `the mid-segment stays untouched (${rep.points[0].r})`);
  assert(rep.points[1].r < 128, `the point itself is stamped (${rep.points[1].r})`);
});

await test('strokePath v2 (brush spec) forwards to the native engine headless (P0.2)', async () => {
  const dir = join(TMP, 'v2-refusal');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 100, height: 100 },
      layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png' }] }) + '\n');
  // a white 100×100 layer PNG
  const cv = createCanvas(100, 100);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#fff';
  cx.fillRect(0, 0, 100, 100);
  writeFileSync(join(dir, 'images', 'l.png'), cv.toBuffer('image/png'));
  const op = { op: 'strokePath', id: 'l', tool: 'brush',
    brush: { size: 20, hardness: 1, color: [0, 0, 0] }, points: [{ x: 10, y: 50 }, { x: 90, y: 50 }] } as unknown as never;
  // the op now RUNS headless — the native paint-stroke rasterizer (P0.2)
  await applyOps(dir, [op]);
  const { loadImage } = await import('@napi-rs/canvas');
  const img2 = await loadImage(join(dir, 'images', 'l.png'));
  const cv2 = createCanvas(100, 100);
  cv2.getContext('2d').drawImage(img2, 0, 0);
  const ink = cv2.getContext('2d').getImageData(0, 0, 100, 100).data;
  assert(ink[(50 * 100 + 50) * 4] < 128, `the stroke ink landed headless (${ink[(50 * 100 + 50) * 4]})`);
  // loadProject accepts the v13 manifest with strokes (reader-side validation)
  const withStrokes = { format: 'compo-project', version: 13, canvas: { width: 100, height: 100 },
    layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png',
      strokes: [{ brush: { size: 20 }, points: [{ x: 1, y: 2, pressure: 0.5 }], seed: 7 }] }] };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(withStrokes) + '\n');
  const m = await loadProject(dir);
  assert(m.manifest.version === 13, 'v13 manifests load');
  // a bad strokes record reports
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { ...withStrokes, layers: [{ ...withStrokes.layers[0], strokes: [{ brush: {}, points: [] }] }] }) + '\n');
  let badMessage = '';
  try {
    await loadProject(dir);
  } catch (e) {
    badMessage = e instanceof Error ? e.message : String(e);
  }
  assert(badMessage.includes('strokes'), `a bad strokes record reports: ${badMessage}`);
});

await test('strokePath v2 with a selection lands inside it only, and its record carries the selection and v27', async () => {
  const dir = join(TMP, 'v2-selection');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 100, height: 100 },
      layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png' }] }) + '\n');
  writeFileSync(join(dir, 'images', 'l.png'), createCanvas(100, 100).toBuffer('image/png'));
  const op = { op: 'strokePath', id: 'l', tool: 'brush', brush: { size: 20, hardness: 1, color: [255, 255, 255] },
    points: [{ x: 10, y: 50 }, { x: 90, y: 50 }], seed: 5, selection: { x: 0, y: 0, w: 50, h: 100 }, record: true } as unknown as never;
  await applyOps(dir, [op]);
  const { loadImage } = await import('@napi-rs/canvas');
  const out = createCanvas(100, 100);
  out.getContext('2d').drawImage(await loadImage(join(dir, 'images', 'l.png')), 0, 0);
  const d = out.getContext('2d').getImageData(0, 0, 100, 100).data;
  const alpha = (x: number): number => d[(50 * 100 + x) * 4 + 3];
  assert(alpha(25) > 200 && alpha(75) === 0, `inside painted, outside untouched (${alpha(25)} / ${alpha(75)})`);
  const m = loadProject(dir).manifest;
  const rec = m.layers.find((l) => l.id === 'l')!.strokes![0]! as Record<string, unknown>;
  const sel = rec.selection as SelectionRle;
  assert(sel && sel.enc === 'delta1' && sel.w === 100 && sel.h === 100, `the record carries the selection: ${JSON.stringify(sel).slice(0, 80)}`);
  const back = decodeSelection(sel, 100, 100);
  assert(back && Buffer.from(back).equals(Buffer.from(plane(100, 100, (x) => (x < 50 ? 255 : 0)))), 'the plane reads back as the left half');
  assert(m.version === 27, `a record with a context takes the document to 27 (${m.version})`);
});

await test('strokePath v2 under the transparency lock records the lock, lands no ink on transparent pixels, and takes the document to 27', async () => {
  const dir = join(TMP, 'v2-lock');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 26, canvas: { width: 100, height: 100 },
      layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png', lockAlpha: true }] }) + '\n');
  // the left half opaque, the right half transparent
  const cv = createCanvas(100, 100);
  cv.getContext('2d').fillStyle = '#808080';
  cv.getContext('2d').fillRect(0, 0, 50, 100);
  writeFileSync(join(dir, 'images', 'l.png'), cv.toBuffer('image/png'));
  const op = { op: 'strokePath', id: 'l', tool: 'brush', brush: { size: 20, hardness: 1, color: [255, 255, 255] },
    points: [{ x: 10, y: 50 }, { x: 90, y: 50 }], seed: 5, record: true } as unknown as never;
  await applyOps(dir, [op]);
  const { loadImage } = await import('@napi-rs/canvas');
  const out = createCanvas(100, 100);
  out.getContext('2d').drawImage(await loadImage(join(dir, 'images', 'l.png')), 0, 0);
  const d = out.getContext('2d').getImageData(0, 0, 100, 100).data;
  const alpha = (x: number): number => d[(50 * 100 + x) * 4 + 3];
  assert(alpha(25) === 255 && alpha(75) === 0, `the lock keeps the transparent half empty (${alpha(25)} / ${alpha(75)})`);
  const m = loadProject(dir).manifest;
  const rec = m.layers.find((l) => l.id === 'l')!.strokes![0]! as Record<string, unknown>;
  assert(rec.lockAlpha === true && rec.selection === undefined, `the record carries the lock and no selection: ${JSON.stringify(rec).slice(0, 80)}`);
  assert(m.version === 27, `a record with a context takes the document to 27 (${m.version})`);
});

await test('setStrokes stores + bumps v13; null strips; exportStrokes refuses in TS', async () => {
  const dir = join(TMP, 'set-strokes');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 100, height: 100 },
      layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png', madeBy: 'agent' }] }) + String.fromCharCode(10));
  const cv = createCanvas(100, 100);
  cv.getContext('2d').fillStyle = '#fff';
  cv.getContext('2d').fillRect(0, 0, 100, 100);
  writeFileSync(join(dir, 'images', 'l.png'), cv.toBuffer('image/png'));
  const strokes = [{ brush: { size: 20, hardness: 1 }, points: [{ x: 10, y: 50, pressure: 0.4 }, { x: 90, y: 50 }], seed: 42 }];
  await applyOps(dir, [{ op: 'setStrokes', id: 'l', strokes } as unknown as never]);
  const raw = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  assert(raw.version === 13, 'the write bumps/keeps v13');
  assert(Array.isArray(raw.layers[0].strokes) && raw.layers[0].strokes[0].seed === 42, 'the records store');
  await applyOps(dir, [{ op: 'setStrokes', id: 'l', strokes: null } as unknown as never]);
  const raw2 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  assert(raw2.layers[0].strokes === undefined, 'null strips the list');
  await applyOps(dir, [{ op: 'setStrokes', id: 'l', strokes } as unknown as never]);
  let message = '';
  try {
    await applyOps(dir, [{ op: 'exportStrokes', id: 'l', out: 'strokes.json' } as unknown as never]);
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  assert(message.includes('native CLI/MCP'), 'exportStrokes names the native surface: ' + message);
});

await test('the stroke library carries a context too: addStrokes takes a v13 document to 27 and loads back; a malformed record is refused naming the field', async () => {
  const dir = join(TMP, 'library-context');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 100, height: 100 },
      layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png', madeBy: 'agent' }] }) + String.fromCharCode(10));
  const cv = createCanvas(100, 100);
  cv.getContext('2d').fillStyle = '#fff';
  cv.getContext('2d').fillRect(0, 0, 100, 100);
  writeFileSync(join(dir, 'images', 'l.png'), cv.toBuffer('image/png'));
  const left = plane(100, 100, (x) => (x < 50 ? 255 : 0));
  const locked = { brush: { size: 20, hardness: 1 }, points: [{ x: 10, y: 50 }, { x: 90, y: 50 }], seed: 42, lockAlpha: true };
  const selected = { brush: locked.brush, points: locked.points, seed: 42, selection: encodeSelection(left, 100, 100) };
  // a malformed one is refused before anything is written, naming the op's field
  for (const [bad, pattern] of [
    [{ ...locked, lockAlpha: false }, /addStrokes: strokes\[0\]\.lockAlpha must be true/],
    [{ ...selected, selection: { w: 4, h: 4, enc: 'delta1', data: '!!!!' } }, /addStrokes: strokes\[0\]\.selection\.data is not a delta1 plane/],
  ] as const) {
    let message = '';
    try {
      await applyOps(dir, [{ op: 'addStrokes', id: 'l', strokes: [bad] } as unknown as never]);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    assert(pattern.test(message), `refused naming the field, got: ${message}`);
  }
  assert(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version === 13, 'a refused batch leaves the document as it was');
  await applyOps(dir, [{ op: 'addStrokes', id: 'l', strokes: [locked] } as unknown as never]);
  await applyOps(dir, [{ op: 'addStrokes', id: 'l', strokes: [selected] } as unknown as never]);
  const m = loadProject(dir).manifest;
  const recs = m.layers.find((l) => l.id === 'l')!.strokes! as Array<Record<string, unknown>>;
  assert(m.version === 27, `a record with a context takes the document to 27 (${m.version})`);
  assert(recs.length === 2 && recs[0].lockAlpha === true, `both records stored, the first carrying the lock: ${JSON.stringify(recs.map((r) => Object.keys(r)))}`);
  const sel = decodeSelection(recs[1].selection as SelectionRle, 100, 100)!;
  assert(sel[99 * 100 + 49] === 255 && sel[99 * 100 + 50] === 0, 'the appended record keeps its selection, and the project loads');
});

/** the RGBA of one pixel of a project file */
async function rgbaAt(proj: string, rel: string, x: number, y: number): Promise<number[]> {
  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(join(proj, rel));
  const out = createCanvas(img.width, img.height);
  out.getContext('2d').drawImage(img, 0, 0);
  return [...out.getContext('2d').getImageData(x, y, 1, 1).data];
}

/** a 100×100 project with one blue layer and no mask (v13) */
function maskProject(name: string): string {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 100, height: 100 },
      layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png', madeBy: 'agent' }] }) + String.fromCharCode(10));
  const cv = createCanvas(100, 100);
  cv.getContext('2d').fillStyle = '#336699';
  cv.getContext('2d').fillRect(0, 0, 100, 100);
  writeFileSync(join(dir, 'images', 'l.png'), cv.toBuffer('image/png'));
  return dir;
}

await test('strokePath v2 on a mask (format v28): the colour is its luma, the mask is created full-white, and the layer\'s pixels and the version do not move', async () => {
  const dir = maskProject('mask-v2');
  const before = readFileSync(join(dir, 'images', 'l.png'));
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', target: 'mask', brush: { size: 20, hardness: 1, spacing: 0.02, color: [220, 40, 90], seed: 5 },
    points: [{ x: 10, y: 50 }, { x: 90, y: 50 }],
  } as unknown as never]);
  const m = loadProject(dir).manifest;
  const layer = m.layers.find((l) => l.id === 'l')!;
  assert(layer.mask?.file === 'images/l.mask.png' && layer.mask.enabled === true, `the mask is attached: ${JSON.stringify(layer.mask)}`);
  assert(m.version === 13, `a mask stroke does not move the version (${m.version})`);
  // 0.2126·220 + 0.7152·40 + 0.0722·90 = 82: the colour's luma, gray and opaque — not the colour.
  // The engine quantises each dab its own way: one pixel of the line reads 81 where its
  // neighbours read 82, on every base (measured), so the line is checked to within one
  const on = await rgbaAt(dir, layer.mask.file, 50, 50);
  const off = await rgbaAt(dir, layer.mask.file, 50, 10);
  assert(on[0] === on[1] && on[1] === on[2] && on[0]! >= 81 && on[0]! <= 82 && on[3] === 255, `the stroke's luma on the mask: ${on.join()}`);
  assert(off.join() === '255,255,255,255', `the rest reveals: ${off.join()}`);
  assert(Buffer.from(readFileSync(join(dir, 'images', 'l.png'))).equals(before), 'the layer\'s pixels are as they were');
});

await test('on a mask the eraser is a black brush, record: true writes target "mask" into layer.strokes (v28), and the stroke library materializes pixels and mask per target (3.16)', async () => {
  const dir = maskProject('mask-v2-eraser');
  const pxBefore = Buffer.from(readFileSync(join(dir, 'images', 'l.png')));
  // eraser on mask with record: true → records black brush with target "mask" and bumps to v28
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', target: 'mask', record: true, brush: { size: 20, hardness: 1, spacing: 0.02, color: [255, 255, 255], erase: true, seed: 5 },
    points: [{ x: 10, y: 30 }, { x: 90, y: 30 }],
  } as unknown as never]);
  const at = await rgbaAt(dir, 'images/l.mask.png', 50, 30);
  assert(at.join() === '0,0,0,255', `the eraser paints black on a mask: ${at.join()}`);
  const m1 = loadProject(dir).manifest;
  assert(m1.version === 28, `record: true on mask bumps to 28, got ${m1.version}`);
  assert(m1.layers[0].strokes?.length === 1 && (m1.layers[0].strokes[0] as Record<string, unknown>).target === 'mask', `recorded mask stroke in layer.strokes: ${JSON.stringify(m1.layers[0].strokes)}`);
  assert(Buffer.from(readFileSync(join(dir, 'images', 'l.png'))).equals(pxBefore), 'layer pixels untouched by mask stroke');

  // addStrokes with a mask record appends and replays onto the mask only
  const maskGray = { brush: { size: 20, hardness: 1, spacing: 0.02, color: [220, 40, 90] }, points: [{ x: 10, y: 70 }, { x: 90, y: 70 }], seed: 6, target: 'mask' };
  await applyOps(dir, [{ op: 'addStrokes', id: 'l', strokes: [maskGray] } as unknown as never]);
  const g = await rgbaAt(dir, 'images/l.mask.png', 50, 70);
  assert(g[0] === g[1] && g[1] === g[2] && Math.abs(g[0]! - 82) <= 1 && g[3] === 255, `addStrokes mask painted luma ~82: ${g.join()}`);
  assert((await rgbaAt(dir, 'images/l.mask.png', 50, 30)).join() === '0,0,0,255', 'earlier eraser stroke stayed on mask');
  assert(Buffer.from(readFileSync(join(dir, 'images', 'l.png'))).equals(pxBefore), 'layer pixels still untouched');

  // setStrokes with mixed pixel + mask records clears pixels to transparent & mask to full-white and replays each onto its own raster
  const pixelStroke = { brush: { size: 20, hardness: 1, spacing: 0.02, color: [255, 0, 0] }, points: [{ x: 10, y: 50 }, { x: 90, y: 50 }], seed: 7 };
  await applyOps(dir, [{ op: 'setStrokes', id: 'l', strokes: [pixelStroke, maskGray] } as unknown as never]);
  const pOn = await rgbaAt(dir, 'images/l.png', 50, 50);
  const pOff = await rgbaAt(dir, 'images/l.png', 50, 10);
  assert(pOn[0]! > 200 && pOn[3] === 255 && pOff[3] === 0, `setStrokes materialized pixel stroke on transparent base: on=${pOn.join()} off=${pOff.join()}`);
  assert((await rgbaAt(dir, 'images/l.mask.png', 50, 30)).join() === '255,255,255,255', 'setStrokes reset mask to white before replaying mask records');
  const mg = await rgbaAt(dir, 'images/l.mask.png', 50, 70);
  assert(Math.abs(mg[0]! - 82) <= 1 && mg[3] === 255, `setStrokes replayed mask record: ${mg.join()}`);

  // below v28, a mask record in layer.strokes is refused by the loader
  const raw = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  raw.version = 27;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(raw) + String.fromCharCode(10));
  let refused = '';
  try {
    loadProject(dir);
  } catch (e) {
    refused = (e as { issues?: string[] }).issues?.join('\n') ?? String(e);
  }
  assert(/needs version 28/.test(refused), `below v28 the loader refuses it: ${refused}`);
});

await test('a native-size mask on a transformed layer takes doc strokes through the transform — the legacy tools\' rule', async () => {
  const dir = join(TMP, 'mask-v2-native');
  mkdirSync(join(dir, 'images'), { recursive: true });
  // a 50×40 layer at 2× over a 100×80 canvas, with a 50×40 mask of its own
  for (const [file, colour] of [['l.png', '#336699'], ['l.mask.png', '#ffffff']] as const) {
    const cv = createCanvas(50, 40);
    cv.getContext('2d').fillStyle = colour;
    cv.getContext('2d').fillRect(0, 0, 50, 40);
    writeFileSync(join(dir, 'images', file), cv.toBuffer('image/png'));
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(
    { format: 'compo-project', version: 13, canvas: { width: 100, height: 80 },
      layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png', mask: { file: 'images/l.mask.png', enabled: true, linked: true }, transform: { x: 20, y: 10, width: 100, height: 80 }, madeBy: 'agent' }] }) + String.fromCharCode(10));
  await applyOps(dir, [{
    op: 'strokePath', id: 'l', target: 'mask', brush: { size: 20, hardness: 1, spacing: 0.02, color: [0, 0, 0], seed: 5 },
    points: [{ x: 30, y: 20 }, { x: 110, y: 60 }],
  } as unknown as never]);
  // doc (30,20)→(110,60) is mask-local (5,5)→(45,25): the line passes (25,15); a 20-doc-px tip is 10 mask px
  const on = await rgbaAt(dir, 'images/l.mask.png', 25, 15);
  const off = await rgbaAt(dir, 'images/l.mask.png', 25, 2);
  assert(on[0]! < 128 && off[0] === 255, `the stroke lands along the mapped line: ${on.join()} / ${off.join()}`);
});

await test('a mask stroke\'s record replays onto the mask it was painted on, to the same bytes — and is refused on the layer\'s pixels by name', async () => {
  const exe = resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  const dir = maskProject('mask-v2-replay');
  // a mask that is not a clean gray plane: colour in its channels, half of it transparent
  const mc = createCanvas(100, 100);
  const id = mc.getContext('2d').createImageData(100, 100);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) { const i = (y * 100 + x) * 4; id.data[i] = 128; id.data[i + 1] = 200; id.data[i + 2] = 40; id.data[i + 3] = x < 50 ? 128 : 255; }
  mc.getContext('2d').putImageData(id, 0, 0);
  const original = mc.toBuffer('image/png');
  const mask = join(dir, 'images', 'l.mask.png');
  writeFileSync(mask, original);
  const run = (args: string[]) => spawnSync(exe, args, { encoding: 'utf8' });
  const writeOp = (name: string, op: unknown): string => { const p = join(dir, name); writeFileSync(p, JSON.stringify(op)); return p; };
  const brush = { size: 20, hardness: 1, spacing: 0.02, color: [220 / 255, 40 / 255, 90 / 255, 1], seed: 5 };
  const a = run(['paint-stroke', mask, writeOp('a.json', { brush, points: [{ x: 10, y: 40 }, { x: 90, y: 40 }] }), '--mask', '--record']);
  const b = run(['paint-stroke', mask, writeOp('b.json', { brush: { ...brush, color: [1, 1, 1, 1], erase: true }, points: [{ x: 10, y: 60 }, { x: 90, y: 60 }] }), '--mask', '--record']);
  assert(a.status === 0 && b.status === 0, `two mask strokes: ${a.stderr}${b.stderr}`);
  const recA = JSON.parse(a.stdout).record as { target?: string; brush: { erase?: boolean } };
  assert(recA.target === 'mask' && recA.brush.erase !== true, 'the record says it painted a mask, with a brush');
  const painted = readFileSync(mask);
  const records = writeOp('records.json', [recA, JSON.parse(b.stdout).record]);
  // from the original mask, the two records replay to the same bytes
  const again = join(dir, 'again.png');
  writeFileSync(again, original);
  const replay = run(['paint-strokes', again, records, '--mask']);
  assert(replay.status === 0 && readFileSync(again).equals(painted), `the replay is the strokes: ${replay.stderr}`);
  // and neither lands on the layer's pixels by silence
  const wrong = run(['paint-strokes', join(dir, 'images', 'l.png'), records]);
  assert(wrong.status !== 0 && /replay it with --mask/.test(wrong.stderr ?? ''), `refused by name: ${wrong.stderr}`);
});

/** the canvas grain these tests paint with — the engine's own tests use the same one */
const GRAIN = { style: 'canvas', size: 64, seed: 3, depth: 1 };
/** one row of a project file as plain numbers, channel by channel */
async function rgbaRow(proj: string, rel: string, y: number): Promise<number[]> {
  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(join(proj, rel));
  const out = createCanvas(img.width, img.height);
  out.getContext('2d').drawImage(img, 0, 0);
  return [...out.getContext('2d').getImageData(0, y, img.width, 1).data];
}
const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);

await test('strokePath v2 with grain (format v30): only the ink is textured, the eraser removes by it, the record carries it to 30 — and the stroke library replays it to the same bytes', async () => {
  // an opaque white 100×100 layer, v13 — black ink over white, so the red channel is how much ink landed — and its twin for the replay
  const white = createCanvas(100, 100);
  white.getContext('2d').fillStyle = '#fff';
  white.getContext('2d').fillRect(0, 0, 100, 100);
  const manifest = { format: 'compo-project', version: 13, canvas: { width: 100, height: 100 }, layers: [{ id: 'l', kind: 'image', imageFile: 'images/l.png', madeBy: 'agent' }] };
  const dir = join(TMP, 'grain-pixels');
  const twin = join(TMP, 'grain-pixels-twin');
  for (const d of [dir, twin]) {
    mkdirSync(join(d, 'images'), { recursive: true });
    writeFileSync(join(d, 'images', 'l.png'), white.toBuffer('image/png'));
    writeFileSync(join(d, 'manifest.json'), JSON.stringify(manifest) + '\n');
  }
  const brush = { size: 20, hardness: 1, spacing: 0.02, color: [0, 0, 0], seed: 5 };
  const line = (y: number): Array<{ x: number; y: number }> => [{ x: 10, y }, { x: 90, y }];
  await applyOps(dir, [
    { op: 'strokePath', id: 'l', brush, points: line(20) },
    { op: 'strokePath', id: 'l', brush, points: line(50), grain: GRAIN, record: true },
    { op: 'strokePath', id: 'l', brush: { ...brush, erase: true }, points: line(80), grain: GRAIN, record: true },
  ] as unknown as never);
  const [plain, grained, erased] = await Promise.all([20, 50, 80].map((y) => rgbaRow(dir, 'images/l.png', y)));
  const channel = (row: number[], x: number, c: number): number => row[x * 4 + c]!;
  const along = [30, 40, 50, 60, 70];
  assert(along.every((x) => channel(plain, x, 0) === 0), `without the grain the stroke's centreline is black (${along.map((x) => channel(plain, x, 0)).join()})`);
  assert(spread(along.map((x) => channel(grained, x, 0))) > 20, `with it the ink varies along the centreline, where the dabs overlap (${along.map((x) => channel(grained, x, 0)).join()})`);
  assert(spread(along.map((x) => channel(erased, x, 3))) > 20, `the eraser removes by the same factor (${along.map((x) => channel(erased, x, 3)).join()})`);
  for (const y of [5, 35, 65, 95]) {
    const row = await rgbaRow(dir, 'images/l.png', y);
    assert([5, 50].every((x) => channel(row, x, 0) === 255 && channel(row, x, 3) === 255), `between and beyond the strokes the layer is as it was (row ${y}: ${row.slice(5 * 4, 5 * 4 + 4).join()} / ${row.slice(50 * 4, 50 * 4 + 4).join()})`);
  }
  const m = loadProject(dir).manifest;
  const recs = m.layers[0].strokes as Array<Record<string, unknown>>;
  assert(m.version === 30, `a record with grain takes the document to 30 (${m.version})`);
  assert(recs.length === 2 && recs.every((r) => JSON.stringify(r.grain) === JSON.stringify(GRAIN)), `both records carry the grain as the ops gave it: ${JSON.stringify(recs.map((r) => Object.keys(r)))}`);
  assert((recs[1].brush as { erase?: boolean }).erase === true, 'the eraser stays an eraser');
  // the stroke library: the same records, appended onto the same layer, are the same pixels — byte for byte
  await applyOps(twin, [
    { op: 'strokePath', id: 'l', brush, points: line(20) },
    { op: 'addStrokes', id: 'l', strokes: recs },
  ] as unknown as never);
  assert(readFileSync(join(twin, 'images', 'l.png')).equals(readFileSync(join(dir, 'images', 'l.png'))), 'a replay of the grain records is the painted layer');
  assert(loadProject(twin).manifest.version === 30, 'and the library takes a v13 document to 30 for it');
  // a malformed one is refused before anything is written, naming the op's field
  let message = '';
  try {
    await applyOps(twin, [{ op: 'addStrokes', id: 'l', strokes: [{ ...recs[0], grain: { style: 'silk', depth: 1 } }] } as unknown as never]);
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  assert(/addStrokes: strokes\[0\]\.grain\.style must be noise, canvas, paper or dots/.test(message), `refused naming the field, got: ${message}`);
  // below v30, a grain record in layer.strokes is refused by the loader
  const raw = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  raw.version = 29;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(raw) + String.fromCharCode(10));
  let refused = '';
  try {
    loadProject(dir);
  } catch (e) {
    refused = (e as { issues?: string[] }).issues?.join('\n') ?? String(e);
  }
  assert(/grain on a stroke record needs version 30/.test(refused), `below v30 the loader refuses it: ${refused}`);
});

await test('strokePath refuses a grain it cannot paint, and one offered to the density tools', async () => {
  const dir = maskProject('grain-refused');
  const before = readFileSync(join(dir, 'manifest.json'));
  const good = { size: 20, hardness: 1, color: [0, 0, 0] };
  const points = [{ x: 10, y: 50 }, { x: 90, y: 50 }];
  for (const [op, pattern] of [
    [{ op: 'strokePath', id: 'l', brush: good, points, grain: { style: 'silk', depth: 0.5 } }, /^strokePath: grain\.style must be noise, canvas, paper or dots$/],
    [{ op: 'strokePath', id: 'l', brush: good, points, grain: { style: 'paper' } }, /^strokePath: grain\.depth must be a number in 0\.\.1$/],
    [{ op: 'strokePath', id: 'l', brush: good, points, grain: { depth: 0.5, size: 64.5 } }, /^strokePath: grain\.size must be a non-negative integer$/],
    [{ op: 'strokePath', id: 'l', brush: good, points, grain: 'canvas' }, /^strokePath: grain must be an object \{ style\?, size\?, seed\?, depth \}$/],
    [{ op: 'strokePath', id: 'l', tool: 'brush', size: 20, points, grain: GRAIN }, /strokePath: grain goes with the `brush` spec/],
  ] as const) {
    let message = '';
    try {
      await applyOps(dir, [op as unknown as never]);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    assert(pattern.test(message), `refused by name, got: ${message}`);
  }
  assert(readFileSync(join(dir, 'manifest.json')).equals(before), 'a refused batch leaves the document as it was');
  assert((await rgbaRow(dir, 'images/l.png', 50)).slice(50 * 4, 50 * 4 + 4).join() === '51,102,153,255', 'and the layer');
});

await test('on a mask the grain shows as luma, its record carries target "mask" and the grain — and the mixer paints as the plain brush', async () => {
  // (a) the grain on a mask, recorded: the document goes to 30 for it
  const dir = maskProject('grain-mask');
  const brush = { size: 20, hardness: 1, spacing: 0.02, color: [0, 0, 0], seed: 5 };
  const line = (y: number) => [{ x: 10, y }, { x: 90, y }];
  await applyOps(dir, [
    { op: 'strokePath', id: 'l', target: 'mask', brush, points: line(20) },
    { op: 'strokePath', id: 'l', target: 'mask', brush, points: line(50), grain: GRAIN, record: true },
  ] as unknown as never);
  const [plain, grained] = await Promise.all([20, 50].map((y) => rgbaRow(dir, 'images/l.mask.png', y)));
  const luma = (row: number[], x: number): number => row[x * 4]!;
  const along = [30, 40, 50, 60, 70];
  assert(along.every((x) => luma(plain, x) === 0), `without the grain the stroke's centreline is black on the mask (${along.map((x) => luma(plain, x)).join()})`);
  assert(spread(along.map((x) => luma(grained, x))) > 20, `with it the mask's luma varies along the centreline (${along.map((x) => luma(grained, x)).join()})`);
  assert(along.every((x) => grained[x * 4 + 1] === luma(grained, x) && grained[x * 4 + 3] === 255), 'gray and opaque: the texture is luma, not alpha');
  const m = loadProject(dir).manifest;
  const rec = m.layers[0].strokes![0] as Record<string, unknown>;
  assert(m.version === 30 && rec.target === 'mask' && JSON.stringify(rec.grain) === JSON.stringify(GRAIN), `the record says mask and carries the grain, at v${m.version}: ${JSON.stringify(rec).slice(0, 120)}`);
  // (b) the mixer is no mask tool: with it enabled the mask stroke is the plain stroke, and its record says the mixer is off
  const mixed = maskProject('grain-mask-mixer');
  await applyOps(mixed, [
    { op: 'strokePath', id: 'l', target: 'mask', record: true, brush: { ...brush, mixer: { enabled: true, wet: 0.6, mix: 0.5, flow: 0.8 } }, points: line(50) },
  ] as unknown as never);
  const mixedRec = loadProject(mixed).manifest.layers[0].strokes![0] as { target?: string; brush: { mixer?: { enabled?: boolean } } };
  assert(mixedRec.target === 'mask' && mixedRec.brush.mixer?.enabled === false, `the record's brush carries no mixer: ${JSON.stringify(mixedRec.brush.mixer)}`);
  assert((await rgbaRow(mixed, 'images/l.mask.png', 50)).slice(30 * 4, 70 * 4).join() === plain.slice(30 * 4, 70 * 4).join(), 'on a mask the mixer strokes as the plain brush does');
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
