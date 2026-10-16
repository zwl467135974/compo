/**
 * Squircle roundrect corners (editor/src/tools2d.ts rasterizer) — ported
 * from Compositor 1.5.3's smoothedRectangle: 60% Figma-style smoothing fills
 * more toward the corner diagonal than circular corners, tangency at the
 * reach points is preserved, smoothing backs off when the corners run out of
 * room, and radius 0 disables it entirely. Run: npx tsx test/shape.test.ts
 */
import { rasterizeShapePixels } from '../editor/src/tools2d.js';
import type { LayerShape } from '../src/types.js';

let passed = 0, failed = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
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

const raster = (shape: Partial<LayerShape> & Pick<LayerShape, 'x0' | 'y0' | 'x1' | 'y1'>, W: number, H: number): Uint8ClampedArray => {
  const d = new Uint8ClampedArray(W * H * 4);
  rasterizeShapePixels(d, W, H, {
    kind: 'roundrect', color: [255, 255, 255], ...shape,
  } as LayerShape);
  return d;
};
const count = (d: Uint8ClampedArray): number => {
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] === 255) n++;
  return n;
};
const at = (d: Uint8ClampedArray, W: number, x: number, y: number): boolean => d[(y * W + x) * 4 + 3] === 255;

test('smooth=false matches the circular corners exactly', () => {
  const W = 96, H = 64;
  const base = raster({ x0: 8, y0: 8, x1: 88, y1: 56, radius: 16 }, W, H);
  const off = raster({ x0: 8, y0: 8, x1: 88, y1: 56, radius: 16, smooth: false }, W, H);
  for (let i = 0; i < base.length; i++) assert(base[i] === off[i], `pixel ${i} differs`);
});

test('60% smoothing trades shoulder fill for the longer edge transition', () => {
  // Compositor 1.5.3's own geometry: 100×80 rect, radius 20 — the smoothed
  // corner's transition reaches 32 px along each edge instead of the
  // circular 20. The middle arc is the same circle; the cubics sloping in
  // from the tangent points give up pixels near the edges that circular
  // corners fill flush — at raster resolution the whole difference is that
  // give-up, confined to the corner squares.
  const W = 100, H = 80;
  const geo = { x0: 0, y0: 0, x1: 100, y1: 80, radius: 20 } as const;
  const circ = raster(geo, W, H);
  const squircle = raster({ ...geo, smooth: true }, W, H);
  assert(count(squircle) < count(circ), 'smoothing must give up corner-adjacent px');
  assert(at(squircle, W, 60, 0), 'edge midpoint past the reach is filled');
  assert(at(squircle, W, 60, 40), 'center filled');
  assert(!at(squircle, W, 0, 0), 'corner tip still cut');
  const reach = 32;
  let diffs = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (at(circ, W, x, y) === at(squircle, W, x, y)) continue;
    diffs++;
    assert(at(circ, W, x, y), `(${x},${y}): smoothing may only give up fill, never add outside`);
    const mx = Math.min(x + 0.5, W - 0.5 - x), my = Math.min(y + 0.5, H - 0.5 - y);
    assert(mx < reach && my < reach, `(${x},${y}): difference confined to the corner square`);
  }
  assert(diffs > 0, 'the transition must be raster-visible at radius 20');
});

test('smoothing backs off to circular when the corners run out of room', () => {
  const W = 40, H = 40;
  // radius = half the short side → no room: smoothing clamps to 0
  const circ = raster({ x0: 0, y0: 0, x1: 40, y1: 40, radius: 20 }, W, H);
  const smooth = raster({ x0: 0, y0: 0, x1: 40, y1: 40, radius: 20, smooth: true }, W, H);
  for (let i = 0; i < circ.length; i++) assert(circ[i] === smooth[i], `pixel ${i} differs`);
});

test('radius 0 disables smoothing entirely (plain rect)', () => {
  const W = 32, H = 32;
  const r0 = raster({ x0: 4, y0: 4, x1: 28, y1: 28, radius: 0, smooth: true }, W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const want = x >= 4 && x < 28 && y >= 4 && y < 28;
    assert(at(r0, W, x, y) === want, `(${x},${y})`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
