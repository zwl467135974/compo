/**
 * Shape rendering: anti-aliased edges, the inside stroke of a rect, roundrect
 * and ellipse, and Align Edges (editor/src/shape.ts). The stroke rule is
 * Compositor's (`ShapeTool.fillShape`: the band round the outline is twice the
 * width and its inner half is the stroke, so the rim is the stroke alone);
 * the Align Edges rule and its table are PhotoCraft's
 * (docs/pixel-aligned-strokes.md). Run: npx tsx test/shape-render.test.ts
 */
import { alignedShape, rasterizeShapePixels, sampleStep } from '../editor/src/shape.js';
import type { LayerShape } from '../src/types.js';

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
const close = (a: number, b: number, tol = 1): boolean => Math.abs(a - b) <= tol;

type Raster = { d: Uint8ClampedArray; W: number; H: number };
const draw = (W: number, H: number, shape: Partial<LayerShape> & Pick<LayerShape, 'kind' | 'x0' | 'y0' | 'x1' | 'y1'>, samples?: number): Raster => {
  const d = new Uint8ClampedArray(W * H * 4);
  rasterizeShapePixels(d, W, H, { color: [0, 0, 0], ...shape } as LayerShape, samples);
  return { d, W, H };
};
const rgba = (r: Raster, x: number, y: number): number[] => {
  const i = (y * r.W + x) * 4;
  return [r.d[i], r.d[i + 1], r.d[i + 2], r.d[i + 3]];
};
const alpha = (r: Raster, x: number, y: number): number => r.d[(y * r.W + x) * 4 + 3];
const rect = (x0: number, y0: number, x1: number, y1: number, more: Partial<LayerShape> = {}): Partial<LayerShape> & Pick<LayerShape, 'kind' | 'x0' | 'y0' | 'x1' | 'y1'> => ({ kind: 'rect', x0, y0, x1, y1, ...more });

await test('sampleStep: the finer grid where the raster is small enough to afford it', () => {
  assert(sampleStep(65_536, 65_536, 4_194_304, 16_777_216) === 8 && sampleStep(65_537, 65_536, 4_194_304, 16_777_216) === 4, '8 × 8 to `tiny`, 4 × 4 past it');
  assert(sampleStep(4_194_304, 65_536, 4_194_304, 16_777_216) === 4 && sampleStep(4_194_305, 65_536, 4_194_304, 16_777_216) === 2, '4 × 4 to `fine`, 2 × 2 past it');
  assert(sampleStep(16_777_216, 65_536, 4_194_304, 16_777_216) === 2 && sampleStep(16_777_217, 65_536, 4_194_304, 16_777_216) === 1, '2 × 2 to `coarse`, the one centre sample past it');
});

await test('edges are anti-aliased: an ellipse gets partial coverage where it curves', () => {
  const e = draw(40, 40, { kind: 'ellipse', x0: 0, y0: 0, x1: 40, y1: 40 });
  let partial = 0;
  let opaque = 0;
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    const a = alpha(e, x, y);
    if (a > 0 && a < 255) partial++;
    if (a === 255) opaque++;
    // a pixel with any coverage carries its colour whatever the share (straight alpha)
    if (a > 0) assert(rgba(e, x, y)[0] === 0, `(${x},${y}): the colour of a covered pixel is the fill's`);
  }
  assert(partial > 40, `the rim is anti-aliased (${partial} partial pixels)`);
  assert(opaque > 1000, `the interior is whole (${opaque} opaque pixels)`);
  assert(alpha(e, 20, 20) === 255 && alpha(e, 0, 0) === 0 && alpha(e, 39, 39) === 0, 'the centre is filled, the corners of the box are clear');
});

await test('samples: 1 is the one centre sample a pixel — hard edges, as before', () => {
  const hard = draw(40, 40, { kind: 'ellipse', x0: 0, y0: 0, x1: 40, y1: 40 }, 1);
  for (let i = 3; i < hard.d.length; i += 4) assert(hard.d[i] === 0 || hard.d[i] === 255, `alpha ${hard.d[i]} at ${i}`);
  assert(alpha(hard, 20, 20) === 255 && alpha(hard, 0, 0) === 0, 'the centre filled, the corner clear');
});

await test('an edge on a whole pixel stays crisp: the anti-aliased rect is the hard one', () => {
  const W = 40, H = 40;
  const soft = draw(W, H, rect(0, 0, 20, 20));
  const hard = draw(W, H, rect(0, 0, 20, 20), 1);
  for (let i = 0; i < soft.d.length; i++) assert(soft.d[i] === hard.d[i], `byte ${i} differs`);
  for (let y = 0; y < H; y++) {
    assert(alpha(soft, 19, y) === (y < 20 ? 255 : 0) && alpha(soft, 20, y) === 0, `column 19/20 on row ${y}`);
  }
  assert(alpha(soft, 5, 0) === 255 && alpha(soft, 5, 19) === 255 && alpha(soft, 5, 20) === 0, 'the top and bottom edges land on pixel rows');
});

await test('an edge half a pixel in splits its coverage between two columns', () => {
  const r = draw(40, 8, rect(10.5, 0, 20, 8), 8);
  assert(alpha(r, 9, 4) === 0, 'clear of the edge');
  assert(alpha(r, 10, 4) === 128, `column 10 is half covered (${alpha(r, 10, 4)})`);
  assert(alpha(r, 11, 4) === 255 && alpha(r, 19, 4) === 255, 'whole columns in between');
  assert(alpha(r, 20, 4) === 0, 'the right edge, at 20, is a pixel boundary');
});

await test('a stroked edge is the stroke alone: no fringe of the fill (Compositor aStrokedEdgeHasNoFringeOfTheFill)', () => {
  const e = draw(40, 40, { kind: 'ellipse', x0: 0, y0: 0, x1: 40, y1: 40, color: [255, 255, 255], stroke: { width: 4, color: [0, 0, 0] } });
  let rim = 0;
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    // pixels on the outer edge only: the inner edge of the stroke rightly blends into the fill
    if (Math.hypot(x + 0.5 - 20, y + 0.5 - 20) <= 19) continue;
    const [r, , , a] = rgba(e, x, y);
    if (a === 0 || a === 255) continue;
    rim++;
    assert(r === 0, `white fill showing in the black rim at ${x},${y} (r ${r}, alpha ${a})`);
  }
  assert(rim > 20, `the rim is anti-aliased (${rim} partial pixels)`);
  assert(rgba(e, 20, 20)[3] === 255 && rgba(e, 20, 20)[0] === 255, 'the middle is the fill');
  // the stroke's inner edge blends into the fill, both at full opacity
  let blended = 0;
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    const [r, g, b, a] = rgba(e, x, y);
    if (a === 255 && r > 0 && r < 255) { blended++; assert(r === g && g === b, `grey at ${x},${y}`); }
  }
  assert(blended > 0, 'some pixels take the stroke and the fill in proportion');
});

await test('an inside stroke recolours the edge and keeps the shape (Compositor anInsideStrokeRecolorsTheEdgeAndKeepsTheShape)', () => {
  // the reference's 40 × 30 at 10..50 × 5..35, an 8 px stroke
  const r = draw(60, 40, rect(10, 5, 50, 35, { color: [255, 255, 255], stroke: { width: 8, color: [0, 0, 0] } }), 4);
  assert(JSON.stringify(rgba(r, 14, 20)) === JSON.stringify([0, 0, 0, 255]), 'inside the stroke');
  assert(JSON.stringify(rgba(r, 30, 20)) === JSON.stringify([255, 255, 255, 255]), 'the middle stays the fill');
  assert(alpha(r, 9, 20) === 0 && alpha(r, 50, 20) === 0 && alpha(r, 30, 4) === 0, 'the box does not grow');
  assert(JSON.stringify(rgba(r, 17, 20)) === JSON.stringify([0, 0, 0, 255]) && JSON.stringify(rgba(r, 18, 20)) === JSON.stringify([255, 255, 255, 255]), 'the stroke is exactly 8 px wide: columns 10..17, the fill from 18');
  assert(JSON.stringify(rgba(r, 30, 12)) === JSON.stringify([0, 0, 0, 255]) && JSON.stringify(rgba(r, 30, 13)) === JSON.stringify([255, 255, 255, 255]), 'and 8 px down from the top edge: rows 5..12, the fill from 13');
});

await test('a stroke past half the shorter side meets itself in the middle', () => {
  const wide = draw(40, 30, rect(0, 0, 40, 30, { color: [255, 255, 255], stroke: { width: 20, color: [0, 0, 0] } }), 4);
  assert(JSON.stringify(rgba(wide, 20, 15)) === JSON.stringify([0, 0, 0, 255]), 'a 20 px stroke on a 30 px shape: the middle is stroke colour');
  const narrow = draw(40, 30, rect(0, 0, 40, 30, { color: [255, 255, 255], stroke: { width: 10, color: [0, 0, 0] } }), 4);
  assert(JSON.stringify(rgba(narrow, 20, 15)) === JSON.stringify([255, 255, 255, 255]), 'a 10 px stroke leaves the middle');
});

await test('a roundrect and an ellipse carry the stroke round their curves, inside the box', () => {
  const rr = draw(40, 40, { kind: 'roundrect', x0: 0, y0: 0, x1: 40, y1: 40, radius: 12, color: [255, 255, 255], stroke: { width: 4, color: [0, 0, 0] } }, 4);
  assert(JSON.stringify(rgba(rr, 20, 1)) === JSON.stringify([0, 0, 0, 255]), 'along the top edge');
  assert(JSON.stringify(rgba(rr, 4, 4)) === JSON.stringify([0, 0, 0, 255]), 'round the corner arc (1.4 px inside the circle, in the band)');
  assert(JSON.stringify(rgba(rr, 8, 8)) === JSON.stringify([255, 255, 255, 255]), '7 px inside the corner arc is the fill again');
  assert(JSON.stringify(rgba(rr, 20, 20)) === JSON.stringify([255, 255, 255, 255]), 'the centre');
  assert(alpha(rr, 1, 1) === 0, 'the corner of the box stays clear');
  const sq = draw(40, 40, { kind: 'roundrect', x0: 0, y0: 0, x1: 40, y1: 40, radius: 12, smooth: true, color: [255, 255, 255], stroke: { width: 4, color: [0, 0, 0] } }, 4);
  assert(JSON.stringify(rgba(sq, 20, 1)) === JSON.stringify([0, 0, 0, 255]) && JSON.stringify(rgba(sq, 20, 20)) === JSON.stringify([255, 255, 255, 255]), 'the smoothed corners alike');
  assert(alpha(sq, 1, 1) === 0, 'and their corner tip stays cut');
  const e = draw(40, 40, { kind: 'ellipse', x0: 0, y0: 0, x1: 40, y1: 40, color: [255, 255, 255], stroke: { width: 8, color: [0, 0, 255] } }, 4);
  assert(JSON.stringify(rgba(e, 20, 4)) === JSON.stringify([0, 0, 255, 255]), 'inside the rim (Compositor anEllipseStrokeStaysInside…)');
  assert(JSON.stringify(rgba(e, 20, 20)) === JSON.stringify([255, 255, 255, 255]), 'the middle is the fill');
  assert(alpha(e, 0, 0) === 0, 'the corner of the box stays clear');
});

await test('a dashed inside stroke: gaps along the edge show the fill', () => {
  // dashes 3w/2w by the stroke's own width: on 0..12, off 12..20, on 20..32 along the top edge from its left end
  const r = draw(48, 16, rect(0, 0, 48, 16, { color: [255, 255, 255], stroke: { width: 4, color: [0, 0, 0], style: 'dashed' } }), 4);
  assert(JSON.stringify(rgba(r, 2, 1)) === JSON.stringify([0, 0, 0, 255]), 'on-span');
  assert(JSON.stringify(rgba(r, 16, 1)) === JSON.stringify([255, 255, 255, 255]), 'the gap: the fill shows through');
  assert(JSON.stringify(rgba(r, 24, 1)) === JSON.stringify([0, 0, 0, 255]), 'on again');
});

await test('a line ignores the stroke, and a rect stroke ignores `align`', () => {
  const line = { kind: 'line', x0: 0, y0: 10, x1: 40, y1: 30, lineWidth: 3 } as const;
  const plain = draw(40, 40, line, 4);
  const stroked = draw(40, 40, { ...line, stroke: { width: 6, color: [255, 0, 0] } }, 4);
  for (let i = 0; i < plain.d.length; i++) assert(plain.d[i] === stroked.d[i], `byte ${i} differs`);
  const inside = draw(40, 20, rect(0, 0, 40, 20, { stroke: { width: 4, color: [255, 0, 0], align: 'inside' } }), 4);
  const centre = draw(40, 20, rect(0, 0, 40, 20, { stroke: { width: 4, color: [255, 0, 0], align: 'center' } }), 4);
  const outside = draw(40, 20, rect(0, 0, 40, 20, { stroke: { width: 4, color: [255, 0, 0], align: 'outside' } }), 4);
  assert(inside.d.every((v, i) => v === centre.d[i] && v === outside.d[i]), 'on a rect the stroke is inside whatever `align` says');
});

await test('row bands: a shape is rendered the same wherever it falls among them', () => {
  // 600 × 600 at 4 samples: bands of 109 rows — the ellipse straddles six, at
  // another phase once it starts 50 rows down
  const W = 600, H = 600;
  const shape: Partial<LayerShape> & Pick<LayerShape, 'kind' | 'x0' | 'y0' | 'x1' | 'y1'> = { kind: 'ellipse', x0: 20, y0: 0, x1: 580, y1: 600, color: [10, 200, 30], stroke: { width: 9, color: [200, 10, 30] } };
  const here = draw(W, H, shape, 4);
  const moved = draw(W, H + 50, { ...shape, y0: 50, y1: 650 }, 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = (y * W + x) * 4, b = ((y + 50) * W + x) * 4;
    for (let c = 0; c < 4; c++) assert(here.d[a + c] === moved.d[b + c], `(${x},${y}) byte ${c}: ${here.d[a + c]} vs ${moved.d[b + c]}`);
  }
});

await test('Align Edges: the painted box is fitted to whole pixels (PhotoCraft\'s table)', () => {
  const row = (x0: number, x1: number): number[] => {
    const r = draw(48, 8, rect(x0, 0, x1, 8, { alignEdges: true }), 8);
    const out: number[] = [];
    for (let x = 0; x < 48; x++) out.push(alpha(r, x, 4));
    return out;
  };
  const covered = (alphas: number[]): number[] => alphas.map((a, x) => (a === 255 ? x : -1)).filter((x) => x >= 0);
  const span = (alphas: number[]): string => { const c = covered(alphas); return `${c[0]}..${c[c.length - 1]} (${c.length})`; };
  const crisp = (alphas: number[]): boolean => alphas.every((a) => a === 0 || a === 255);
  assert(span(row(10.5, 30.5)) === '11..30 (20)' && crisp(row(10.5, 30.5)), '10.5..30.5 covers columns 11..30');
  assert(span(row(10.25, 30.75)) === '10..30 (21)', '10.25..30.75 covers 10..30');
  assert(span(row(10.4, 30.6)) === '10..29 (20)', '10.4..30.6 covers 10..29');
  assert(span(row(10.75, 30.25)) === '11..30 (20)', '10.75..30.25 covers 11..30');
  const off = draw(48, 8, rect(10.5, 0, 30.5, 8), 8);
  assert(alpha(off, 10, 4) === 128 && alpha(off, 11, 4) === 255 && alpha(off, 30, 4) === 128, 'the flag off: the same rect blurs over columns 10 and 30');
  // a side under half a pixel keeps its size: it is moved, not stretched to vanish
  const thin = draw(48, 8, rect(10.2, 0, 10.4, 8, { alignEdges: true }), 8);
  assert(alpha(thin, 10, 4) > 0 && alpha(thin, 10, 4) < 255 && alpha(thin, 11, 4) === 0, `a 0.2 px sliver stays a sliver (${alpha(thin, 10, 4)})`);
});

await test('Align Edges: a pen path moves by the half pixel, and the stored geometry is never changed', () => {
  const tri = (alignEdges?: boolean): Partial<LayerShape> & Pick<LayerShape, 'kind' | 'x0' | 'y0' | 'x1' | 'y1'> => ({
    kind: 'path', x0: 0, y0: 0, x1: 48, y1: 48, alignEdges,
    points: [{ x: 10.5, y: 10.5 }, { x: 30.5, y: 10.5 }, { x: 10.5, y: 30.5 }],
  });
  const on = draw(48, 48, tri(true), 4);
  const off = draw(48, 48, tri(false), 4);
  assert(alpha(on, 11, 20) === 255 && alpha(on, 10, 20) === 0, 'the vertical edge lands on x = 11');
  assert(alpha(off, 10, 20) === 128 && alpha(off, 11, 20) === 255, 'the flag off, it straddles columns 10 and 11');
  assert(alpha(on, 20, 11) === 255 && alpha(on, 20, 10) === 0, 'the horizontal edge lands on y = 11');
  assert(alpha(on, 29, 11) === 255 && alpha(on, 31, 11) === 0, 'the hypotenuse starts at x = 31');
  assert(alpha(on, 30, 11) > 0 && alpha(on, 30, 11) < 255, `it passes through the corner pixel (${alpha(on, 30, 11)})`);
  const shape = tri(true);
  const before = JSON.stringify(shape);
  draw(48, 48, shape, 4);
  assert(JSON.stringify(shape) === before, 'rasterizing does not touch the shape it was given');
});

await test('alignedShape: the fit as geometry, and nothing done when there is nothing to do', () => {
  const whole = rect(0, 0, 40, 30, { alignEdges: true });
  assert(alignedShape(whole as LayerShape) === whole, 'a shape already on whole pixels is handed back as it is');
  const flaggedOff = rect(10.5, 0, 30.5, 8);
  assert(alignedShape(flaggedOff as LayerShape) === flaggedOff, 'the flag off: untouched');
  const tri: LayerShape = { kind: 'path', x0: 0, y0: 0, x1: 48, y1: 48, alignEdges: true, color: [0, 0, 0], points: [{ x: 10.5, y: 10.5 }, { x: 30.5, y: 10.5 }, { x: 10.5, y: 30.5 }] };
  const a = alignedShape(tri);
  assert(a !== tri && JSON.stringify(a.points) === JSON.stringify([{ x: 11, y: 11 }, { x: 31, y: 11 }, { x: 11, y: 31 }]), `the triangle moves to whole pixels (${JSON.stringify(a.points)})`);
  assert(JSON.stringify(tri.points) === JSON.stringify([{ x: 10.5, y: 10.5 }, { x: 30.5, y: 10.5 }, { x: 10.5, y: 30.5 }]), 'the original is not changed');
  // a stroke that leaves the fill widens the painted box by its reach, and a
  // half rounds up; the stroke keeps its width
  const stroked: LayerShape = { ...tri, stroke: { width: 2, color: [0, 0, 0], align: 'outside' } };
  const b = alignedShape(stroked);
  assert(close(b.points![0].x, 11, 1e-9), `with an outside 2 px stroke the painted box is 8.5..32.5 and is fitted to 9..33: the path moves by half a pixel (${b.points![0].x})`);
  assert(b.stroke === stroked.stroke, 'the stroke keeps its width');
  // a line: its thickness round its ends counts
  const line: LayerShape = { kind: 'line', x0: 3.2, y0: 10.7, x1: 40.6, y1: 10.7, lineWidth: 2, alignEdges: true, color: [0, 0, 0] };
  const l = alignedShape(line);
  assert(close(l.y0, 11, 1e-9) && close(l.y1, 11, 1e-9), `a 2 px line at y 10.7 paints 9.7..11.7 and moves onto rows 10..12 (${l.y0})`);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
