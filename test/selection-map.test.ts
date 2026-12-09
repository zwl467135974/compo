/**
 * src/paint/selection-map.ts — a layer's raster placed into document space
 * once (flip, uniform scale, offset), and a selection walked through it: the
 * same bytes the per-pixel `localToDoc` loop it replaced produced, and a
 * raster that maps nowhere clips everything. Until 2026-12-09 that loop
 * looked the layer up for every pixel of the layer.
 * Run: npx tsx test/selection-map.test.ts
 */
import { localMappingOf, mapPoint, mapSelectionLocal } from '../src/paint/selection-map.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

type Place = { x?: number; y?: number; width?: number; height?: number; flipX?: boolean; flipY?: boolean };

/** What DocumentModel.localToDoc answered for a raster's pixel centres. */
function reference(t: Place | undefined, nw: number, nh: number, sel: Uint8Array, docW: number, docH: number, W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H);
  const sx = (t?.width ?? nw) / nw;
  const sy = (t?.height ?? nh) / nh;
  if (Math.abs(sx - sy) > 1e-6) return out;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const lx = x + 0.5, ly = y + 0.5;
      const dx = (t?.flipX ? nw - lx : lx) * sx + (t?.x ?? 0);
      const dy = (t?.flipY ? nh - ly : ly) * sy + (t?.y ?? 0);
      if (dx < 0 || dy < 0 || dx >= docW || dy >= docH) continue;
      out[y * W + x] = sel[(dy | 0) * docW + (dx | 0)];
    }
  }
  return out;
}

/** A selection plane whose value at (x, y) tells where it came from. */
function plane(docW: number, docH: number): Uint8Array {
  const sel = new Uint8Array(docW * docH);
  for (let y = 0; y < docH; y++) for (let x = 0; x < docW; x++) sel[y * docW + x] = 1 + ((x * 7 + y * 13) % 254);
  return sel;
}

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

function sameBytes(a: Uint8Array, b: Uint8Array, msg: string): void {
  assert(a.length === b.length, `${msg}: ${a.length} bytes against ${b.length}`);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      assert(false, `${msg}: byte ${i} is ${a[i]}, the per-pixel loop gave ${b[i]}`);
    }
  }
}

test('no transform: the selection is the local mask, byte for byte', () => {
  const sel = plane(8, 6);
  const out = mapSelectionLocal(sel, 8, 6, localMappingOf(undefined, 8, 6)!, 8, 6);
  sameBytes(out, sel, 'identity');
  sameBytes(out, reference(undefined, 8, 6, sel, 8, 6, 8, 6), 'identity against the loop');
});

test('a translated layer reads the plane where it was put; off the plane is 0', () => {
  const docW = 16, docH = 12;
  const sel = plane(docW, docH);
  for (const t of [{ x: 3, y: -2 }, { x: -7, y: 9 }, { x: 15, y: 11 }]) {
    const m = localMappingOf(t, 8, 6)!;
    const out = mapSelectionLocal(sel, docW, docH, m, 8, 6);
    sameBytes(out, reference(t, 8, 6, sel, docW, docH, 8, 6), `at ${JSON.stringify(t)}`);
    // the pixel at (0, 0) reads the plane at the layer's corner
    const want = t.x >= 0 && t.y >= 0 && t.x < docW && t.y < docH ? sel[t.y * docW + t.x] : 0;
    assert(out[0] === want, `at ${JSON.stringify(t)}: (0,0) is ${out[0]}, the plane there is ${want}`);
  }
});

test('a uniformly scaled layer samples the plane the way the loop did — down, up, and at an uneven ratio', () => {
  const docW = 40, docH = 20;
  const sel = plane(docW, docH);
  // 40×20 natural: at half, at double (the layer hangs off the plane), at 13/40
  for (const [width, height] of [[20, 10], [80, 40], [13, 6.5], [37, 18.5]]) {
    const t = { x: 4.25, y: -1.5, width, height };
    const m = localMappingOf(t, 40, 20);
    assert(m !== null, `${width}×${height} is uniform`);
    const out = mapSelectionLocal(sel, docW, docH, m, 40, 20);
    sameBytes(out, reference(t, 40, 20, sel, docW, docH, 40, 20), `${width}×${height}`);
  }
});

test('a flipped layer reads the plane mirrored, both axes and either alone', () => {
  const docW = 8, docH = 6;
  const sel = plane(docW, docH);
  for (const t of [{ flipX: true }, { flipY: true }, { flipX: true, flipY: true, x: 2, y: 1, width: 8, height: 6 }]) {
    const m = localMappingOf(t, 8, 6)!;
    const out = mapSelectionLocal(sel, docW, docH, m, 8, 6);
    sameBytes(out, reference(t, 8, 6, sel, docW, docH, 8, 6), JSON.stringify(t));
  }
  // flipX alone: the first local column reads the plane's last
  const m = localMappingOf({ flipX: true }, 8, 6)!;
  const out = mapSelectionLocal(sel, docW, docH, m, 8, 6);
  assert(out[0] === sel[7] && out[7] === sel[0], 'flipX mirrors the columns');
});

test('mapPoint is the loop\'s own point mapping', () => {
  const m = localMappingOf({ x: 10, y: -3, width: 20, height: 10, flipX: true }, 40, 20)!;
  const p = mapPoint(m, 4.25, 7.5);
  assert(p.x === (40 - 4.25) * 0.5 + 10 && p.y === 7.5 * 0.5 - 3, `${JSON.stringify(p)}`);
});

test('a layer scaled anisotropically maps nowhere', () => {
  assert(localMappingOf({ width: 20, height: 12 }, 40, 20) === null, '20×12 over 40×20');
  assert(localMappingOf({ width: 20.0000001, height: 10 }, 40, 20) !== null, 'inside the tolerance is uniform');
  // a layer with only one size given takes the other from the raster
  assert(localMappingOf({ width: 20 }, 40, 20) === null, 'a width alone scales the axes apart');
  assert(localMappingOf({ x: 3 }, 40, 20) !== null, 'a bare offset is uniform');
});

test('a local raster larger than the plane reads 0 outside it', () => {
  const docW = 4, docH = 4;
  const sel = new Uint8Array(docW * docH).fill(200);
  const out = mapSelectionLocal(sel, docW, docH, localMappingOf({ x: 1, y: 1 }, 6, 6)!, 6, 6);
  // local (0,0) is the plane's (1,1); the rows and columns past the plane are 0
  assert(out[0] === 200, 'inside');
  assert(out[5 * 6 + 5] === 0, 'past the plane');
  assert(out.filter((v) => v === 200).length === 9, '3×3 inside');
});

test('the walk does not depend on the raster being square or the plane being larger', () => {
  const sel = plane(5, 9);
  const t = { x: 1, y: 2, width: 30, height: 6, flipY: true };
  const m = localMappingOf(t, 10, 2)!;
  sameBytes(mapSelectionLocal(sel, 5, 9, m, 10, 2), reference(t, 10, 2, sel, 5, 9, 10, 2), '10×2 at 3×');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
