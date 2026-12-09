/**
 * editor/src/drag-scroll.ts — how far the layers list scrolls in a frame
 * while a drag is held near one of its ends (the browser's drag scrolling
 * does not scroll an inner list). Run: npx tsx test/drag-scroll.test.ts
 */
import { edgeScrollDelta } from '../editor/src/drag-scroll.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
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

// a list from y = 100 to y = 500, bands of 40 px, up to 18 px a frame
const at = (y: number): number => edgeScrollDelta(y, 100, 500, 40, 18);

test('the middle of the list does not scroll, nor does a pointer that is not over it', () => {
  assert(at(300) === 0, 'middle');
  assert(at(140) === 0 && at(460) === 0, 'the bands\' inner boundaries');
  assert(at(99) === 0 && at(501) === 0, 'outside');
  assert(at(-500) === 0 && at(5000) === 0, 'far outside');
});

test('inside a band the step grows from 1 px to the maximum at the edge, each way', () => {
  assert(at(139) === -1 && at(100) === -18, 'the top band: up, fastest at the top edge');
  assert(at(461) === 1 && at(500) === 18, 'the bottom band: down, fastest at the bottom edge');
  let last = 0;
  for (let y = 139; y >= 100; y--) {
    const d = at(y);
    assert(d < 0 && d <= last, `y = ${y}: ${d} after ${last}`);
    last = d;
  }
  assert(at(120) === -9, 'half way into the band is half the maximum');
});

test('a list shorter than two bands splits what it has', () => {
  // 20 px tall: bands of 10
  assert(edgeScrollDelta(0, 0, 20, 40, 18) === -18, 'the top edge of a short list');
  assert(edgeScrollDelta(20, 0, 20, 40, 18) === 18, 'the bottom edge of a short list');
  assert(edgeScrollDelta(10, 0, 20, 40, 18) === 0, 'its middle');
});

test('no band or no speed asks for nothing', () => {
  assert(edgeScrollDelta(101, 100, 500, 0, 18) === 0, 'no band');
  assert(edgeScrollDelta(101, 100, 500, 40, 0) === 0, 'no speed');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
