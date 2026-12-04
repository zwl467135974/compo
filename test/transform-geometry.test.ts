/**
 * Free-transform geometry: the gesture a press starts on the box, the way
 * the rotate pointer faces, the resize pointer, and what the HUD says. The
 * rules are Compositor's (`TransformOverlay.swift`, `TransformDrag`): a
 * corner scales, just outside a corner rotates, the box and the canvas past
 * the rotate zones move; a drag lands on whole degrees, Shift steps the
 * rotation by 15°. Tools.pointerDown / cursorAt run this file.
 * Run: npx tsx test/transform-geometry.test.ts
 */
import { BOX_RING, draggedRotation, hudAngle, hudSize, insideQuad, resizeCursor, rotateFacing, transformHit } from '../editor/src/transform-geometry.js';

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

const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;
const TAU = Math.PI * 2;
/** an angle in screen space, as a multiple of 45° — 0 = right, 2 = down (y is down), -2 = up */
const eighth = (a: number): number => Math.round((a / TAU) * 8);

/** an upright box, 100..200 */
const BOX = [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 100, y: 200 }, { x: 200, y: 200 }];
/** the same box turned 45°: TL on top, TR on the right, BL on the left, BR at the bottom */
const DIAMOND = [{ x: 150, y: 50 }, { x: 250, y: 150 }, { x: 50, y: 150 }, { x: 150, y: 250 }];

await test('transformHit: a corner scales, the box moves, just outside a corner rotates', () => {
  assert(JSON.stringify(transformHit(BOX, { x: 100, y: 100 })) === '{"kind":"resize","index":0}', 'on the top-left corner');
  assert(JSON.stringify(transformHit(BOX, { x: 203, y: 103 })) === '{"kind":"resize","index":1}', '3 px off the top-right corner, still its handle');
  assert(transformHit(BOX, { x: 150, y: 150 })?.kind === 'move', 'the middle of the box');
  assert(transformHit(BOX, { x: 115, y: 115 })?.kind === 'move', 'inside, clear of the corners: move');
  assert(transformHit(BOX, { x: 90, y: 90 })?.kind === 'rotate', 'diagonally out from the top-left corner');
  assert(transformHit(BOX, { x: 95, y: 100 })?.kind === 'resize', '5 px left of the top-left corner is still its handle');
  assert(transformHit(BOX, { x: 82, y: 100 })?.kind === 'rotate', '18 px left of the top-left corner: past the handle, in the rotate zone');
  assert(transformHit(BOX, { x: 210, y: 210 })?.kind === 'rotate', 'out from the bottom-right corner');
  assert(transformHit(BOX, { x: 150, y: 95 }) === null, 'outside an edge, far from both corners: no gesture (the press moves)');
  assert(transformHit(BOX, { x: 80, y: 80 }) === null, '28 px out from a corner is past the rotate zone');
  assert(transformHit(BOX, { x: 100, y: 78 })?.kind === 'rotate', '22 px above the top-left corner: the zone is a circle round the corner');
});

await test('transformHit: a turned box is read by its corners, not by the upright rectangle round it', () => {
  assert(insideQuad(DIAMOND, { x: 100, y: 100 }) && !insideQuad(DIAMOND, { x: 60, y: 60 }), 'insideQuad follows the four sides');
  assert(transformHit(DIAMOND, { x: 100, y: 100 })?.kind === 'move', 'a point of the diamond off its axes moves');
  assert(transformHit(DIAMOND, { x: 60, y: 60 }) === null, 'a corner of the upright rectangle round it is outside: no gesture');
  assert(transformHit(DIAMOND, { x: 150, y: 42 })?.kind === 'resize', '8 px above the top corner is its handle');
  assert(transformHit(DIAMOND, { x: 150, y: 35 })?.kind === 'rotate', '15 px above the top corner rotates');
  assert(transformHit(DIAMOND, { x: 258, y: 150 })?.kind === 'resize' && transformHit(DIAMOND, { x: 265, y: 150 })?.kind === 'rotate', 'the right corner alike');
  assert(transformHit(DIAMOND, { x: 150, y: 270 })?.kind === 'rotate' && transformHit(DIAMOND, { x: 150, y: 277 }) === null, 'the rotate zone ends 26 px out');
  // the other winding reads the same
  assert(transformHit([...DIAMOND].reverse(), { x: 100, y: 100 })?.kind === 'move', 'either winding');
});

await test('rotateFacing: out from the middle through the nearest corner, as an angle (y down)', () => {
  assert(eighth(rotateFacing(BOX, { x: 90, y: 90 })) === -3, 'the top-left corner: up and left (-135°)');
  assert(eighth(rotateFacing(BOX, { x: 210, y: 90 })) === -1, 'the top-right corner: up and right (-45°)');
  assert(eighth(rotateFacing(BOX, { x: 90, y: 210 })) === 3, 'the bottom-left corner');
  assert(eighth(rotateFacing(BOX, { x: 210, y: 210 })) === 1, 'the bottom-right corner');
  assert(eighth(rotateFacing(DIAMOND, { x: 150, y: 35 })) === -2, 'a turned box: straight up beside its top corner');
  assert(eighth(rotateFacing(DIAMOND, { x: 35, y: 150 })) === 4, 'straight left beside its left corner');
});

await test('resizeCursor: the double arrow nearest the corner, turning with the box', () => {
  const names = (c: typeof BOX): string => [0, 1, 2, 3].map((i) => resizeCursor(c, i)).join(' ');
  assert(names(BOX) === 'nwse-resize nesw-resize nesw-resize nwse-resize', 'upright: the two diagonals');
  // turned 90°: the top edge runs down the screen
  const turned = [{ x: 100, y: 100 }, { x: 100, y: 200 }, { x: 0, y: 100 }, { x: 0, y: 200 }];
  assert(names(turned) === 'nesw-resize nwse-resize nwse-resize nesw-resize', 'turned 90°: each corner took its neighbour\'s arrow');
  assert(names(DIAMOND) === 'ns-resize ew-resize ew-resize ns-resize', 'turned 45°: the single arrows');
  assert(names([{ x: 100, y: 100 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 }]) === 'nwse-resize nesw-resize nesw-resize nwse-resize', 'a box with no top edge: Math.atan2(0, 0) = 0 reads as upright');
});

await test('draggedRotation: whole degrees, Shift in steps of 15°, a half away from zero', () => {
  const d = (origin: number, delta: number, shift = false): number => draggedRotation(origin, delta, shift);
  assert(d(0, 34.377) === 34 && d(0, -7.5) === -8 && d(0, 7.5) === 8, 'whole degrees, a half away from zero');
  assert(d(12.4, 3.4) === 16, 'a typed fraction is left behind by the first drag, as Compositor\'s does');
  assert(d(-90, 0) === -90 && d(0, 0) === 0 && d(0, -0.4) === 0, 'no turn is no turn');
  assert(d(20, 34.377, true) === 60 && d(20, 34.377) === 54, 'Shift: 54.4° goes to the nearer step, 60°');
  assert(d(10, 0, true) === 15 && d(7.4, 0, true) === 0 && d(7.5, 0, true) === 15 && d(-7.5, 0, true) === -15, 'the steps are counted from zero, a half away from it');
  assert(d(0, 180, true) === 180 && d(0, -180, true) === -180, 'a half turn keeps its sign');
});

await test('hudAngle and hudSize: what the HUD says', () => {
  const h = hudAngle;
  assert(h(0) === '0°' && h(90) === '90°' && h(-90) === '-90°', 'within −180° to 180° as they are');
  assert(h(180) === '-180°' && h(-180) === '-180°' && h(270) === '-90°' && h(-270) === '90°' && h(365) === '5°', 'past 180° the angle is read the short way round');
  assert(h(-7.5) === '-8°' && h(7.5) === '8°', 'whole degrees, a half away from zero');
  assert(hudSize(120.4, 80.6) === '120 × 81 px' && hudSize(50, 0) === '50 × 0 px' && hudSize(-5, 10) === '5 × 10 px', 'the size in whole pixels');
});

await test('BOX_RING: the corners in the order that draws the sides', () => {
  // how long the outline is when the corners are joined in this order
  const walk = (order: ReadonlyArray<number>): number => {
    let len = 0;
    for (let i = 0; i < order.length; i++) {
      const a = BOX[order[i]];
      const b = BOX[order[(i + 1) % order.length]];
      len += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return len;
  };
  assert(JSON.stringify(BOX_RING) === '[0,1,3,2]', 'TL, TR, BR, BL');
  assert(Math.abs(walk(BOX_RING) - 400) < 1e-9, 'round a 100 × 100 box: four sides of 100');
  assert(Math.abs(walk([0, 1, 2, 3]) - (200 + 2 * Math.hypot(100, 100))) < 1e-9, 'in row order (TL, TR, BL, BR) the outline crosses the box: two sides and two diagonals');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
