/**
 * The editor keeps a selection's record form from one stroke to the next
 * (editor/src/sel-record-cache.ts): the deflate of a soft selection is paid
 * once per selection, not once per pen-down — and a plane that changed, in
 * place or by size, is encoded again.
 * Run: npx tsx test/sel-record-cache.test.ts
 */
import { SelectionRecordCache } from '../editor/src/sel-record-cache.js';
import { encodeSelection } from '../src/paint/stroke-context.js';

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

/** a feathered ellipse a row-delta form cannot carry: the record is zlib */
function soft(w: number, h: number): Uint8Array {
  const v = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = Math.hypot(x - w * 0.45, (y - h / 2) * 1.3);
    v[y * w + x] = Math.round(Math.max(0, Math.min(1, (Math.min(w, h) * 0.35 - u) / 60)) * (0.6 + 0.4 * Math.abs(Math.sin(x / 37.3) * Math.cos(y / 51.7))) * 255);
  }
  return v;
}
/** a cache around a counting encoder */
function fixture() {
  const calls: Array<[number, number, number]> = [];
  const cache = new SelectionRecordCache((p, w, h) => { calls.push([p.length, w, h]); return encodeSelection(p, w, h); });
  // the encoder ran n times, and says how many it ran when it did not
  const runs = (n: number): void => assert(calls.length === n, `the encoder ran ${calls.length} times, ${n} expected`);
  return { cache, runs, calls };
}

await test('the same plane is encoded once; the next stroke gets the same record', () => {
  const { cache, runs } = fixture();
  const plane = soft(2000, 1500);
  const a = cache.encode(plane, 2000, 1500);
  const b = cache.encode(plane, 2000, 1500);
  runs(1);
  assert(a !== null && a.enc === 'zlib', `the fixture: ${a ? a.enc : 'not carried'}`);
  assert(a === b, 'the second stroke got another object');
  assert(JSON.stringify(a) === JSON.stringify(encodeSelection(plane, 2000, 1500)), 'differs from a plain encodeSelection');
});

await test('a plane changed in place is encoded again', () => {
  const { cache, runs } = fixture();
  const plane = soft(2000, 1500);
  const a = cache.encode(plane, 2000, 1500);
  plane[123456] = plane[123456]! ^ 255;
  const c = cache.encode(plane, 2000, 1500);
  runs(2);
  assert(c !== a && JSON.stringify(c) === JSON.stringify(encodeSelection(plane, 2000, 1500)), 'the changed plane kept the old record');
});

await test('a plane of another size, or under another name, is encoded again', () => {
  const { cache, runs, calls } = fixture();
  const plane = new Uint8Array(64 * 64).fill(200);
  cache.encode(plane, 64, 64);
  cache.encode(new Uint8Array(64 * 64).fill(200), 64, 32);
  cache.encode(new Uint8Array(64 * 64).fill(200), 32, 64);
  cache.encode(new Uint8Array(32 * 64).fill(200), 32, 64);
  runs(4);
  assert(calls.every(([, w, h]) => w * h <= 64 * 64), 'a size was passed through wrong');
});

await test('a plane that cannot be carried is null until the selection is another one', () => {
  const { cache, runs } = fixture();
  let seed = 0x9e3779b9;
  const noise = new Uint8Array(600 * 600);
  for (let i = 0; i < noise.length; i++) { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; noise[i] = seed & 255; }
  assert(cache.encode(noise, 600, 600) === null, 'the fixture: noise is not carried');
  assert(cache.encode(noise, 600, 600) === null, 'still not carried, and not encoded again');
  runs(1);
  noise.fill(255);
  const all = cache.encode(noise, 600, 600);
  assert(all !== null && all.enc === 'delta1', 'a plane that can be carried is, after one that could not');
  runs(2);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
