/**
 * src/paint/selection-map.ts — a layer's raster placed into document space
 * once (flip, uniform scale, offset), a selection walked through it: the
 * same bytes the per-pixel `localToDoc` loop it replaced produced, and a
 * raster that maps nowhere clips everything (until 2026-12-09 that loop
 * looked the layer up for every pixel of the layer) — and a rect of the
 * raster mapped to the document rect that holds it (`mapRectLocal`): the
 * block the editor repaints after a stroke's tiles change. Until 2026-12-09
 * the raster's own bounds went to the compositor as they were, and a stroke
 * on a placed layer repainted the wrong block.
 * Run: npx tsx test/selection-map.test.ts
 */
import { localMappingOf, mapPoint, mapRectLocal, mapSelectionLocal, type LocalMapping } from '../src/paint/selection-map.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

type Rect = { x: number; y: number; w: number; h: number };
const sameRect = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
const show = (r: Rect): string => `{${r.x},${r.y},${r.w},${r.h}}`;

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

test('a rect of a placed raster maps to its place in the document, a pixel out', () => {
  // the sunset demo's mountains: a 512×256 raster placed at y = 256 — its first
  // tile is the canvas's y 256..512, not its top-left corner
  const m = localMappingOf({ x: 0, y: 256, width: 512, height: 256 }, 512, 256)!;
  const got = mapRectLocal(m, { x: 0, y: 0, w: 256, h: 256 }, 512, 512);
  assert(sameRect(got, { x: 0, y: 255, w: 257, h: 257 }), `the first tile: ${show(got)}`);
  const second = mapRectLocal(m, { x: 256, y: 0, w: 256, h: 256 }, 512, 512);
  assert(sameRect(second, { x: 255, y: 255, w: 257, h: 257 }), `the second tile: ${show(second)}`);
  const whole = mapRectLocal(m, { x: 0, y: 0, w: 512, h: 256 }, 512, 512);
  assert(sameRect(whole, { x: 0, y: 255, w: 512, h: 257 }), `the whole raster, cut at the canvas: ${show(whole)}`);
  // a raster that is the canvas tile for tile grows by the pixel, no more
  const plain = mapRectLocal(localMappingOf(undefined, 512, 512)!, { x: 0, y: 0, w: 256, h: 256 }, 512, 512);
  assert(sameRect(plain, { x: 0, y: 0, w: 257, h: 257 }), `a canvas-aligned raster: ${show(plain)}`);
});

test('a scaled, a flipped and an off-canvas raster map their rects the same way', () => {
  // 2× at (10, 20): the raster's second tile column, 256..512 locally, is 522..1034
  const twice = mapRectLocal(localMappingOf({ x: 10, y: 20, width: 1024, height: 1024 }, 512, 512)!, { x: 256, y: 0, w: 256, h: 256 }, 2000, 2000);
  assert(sameRect(twice, { x: 521, y: 19, w: 514, h: 514 }), `2×: ${show(twice)}`);
  // flipped horizontally: local x 0..256 is the right half of the placed box
  const flipped = mapRectLocal(localMappingOf({ x: 100, y: 0, width: 512, height: 256, flipX: true }, 512, 256)!, { x: 0, y: 0, w: 256, h: 256 }, 800, 600);
  assert(sameRect(flipped, { x: 355, y: 0, w: 258, h: 257 }), `flipped: ${show(flipped)}`);
  // a tile wholly off the canvas's left edge asks for nothing
  const off = mapRectLocal(localMappingOf({ x: -300, y: 10 }, 512, 256)!, { x: 0, y: 0, w: 256, h: 256 }, 512, 512);
  assert(sameRect(off, { x: 0, y: 9, w: 0, h: 258 }), `off the canvas: ${show(off)}`);
});

test('the mapped rect holds every document pixel that reads the raster rect, at fractional scales too', () => {
  // what a region repaint must cover: a document pixel whose centre falls on a
  // raster pixel of the rect reads that pixel, so it has to lie inside the rect
  const docW = 900, docH = 700;
  const rect = { x: 250, y: 7, w: 133, h: 200 };
  for (const t of [
    { x: 37.3, y: -12.2, width: 557.7, height: 278.85 },
    { x: -60, y: 511, width: 1400, height: 700, flipX: true },
    { x: 400.5, y: 33.5, width: 278.5, height: 139.25, flipY: true, flipX: true },
    { x: 0, y: 0, width: 512, height: 256 },
  ]) {
    const m = localMappingOf(t, 512, 256)!;
    const r = mapRectLocal(m, rect, docW, docH);
    assert(r.x >= 0 && r.y >= 0 && r.x + r.w <= docW && r.y + r.h <= docH, `${JSON.stringify(t)}: ${show(r)} leaves the canvas`);
    let reading = 0, missed = 0;
    for (let y = 0; y < docH; y++) {
      for (let x = 0; x < docW; x++) {
        // the centre of document pixel (x, y), in the raster's frame
        const dx = (x + 0.5 - m.tx) / m.s, dy = (y + 0.5 - m.ty) / m.s;
        const lx = m.flipX ? m.nw - dx : dx, ly = m.flipY ? m.nh - dy : dy;
        if (lx < rect.x || lx >= rect.x + rect.w || ly < rect.y || ly >= rect.y + rect.h) continue;
        reading++;
        if (x < r.x || x >= r.x + r.w || y < r.y || y >= r.y + r.h) missed++;
      }
    }
    assert(reading > 0, `${JSON.stringify(t)}: no document pixel reads the rect — the check proves nothing`);
    assert(missed === 0, `${JSON.stringify(t)}: ${missed} of ${reading} pixels that read the rect lie outside ${show(r)}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
