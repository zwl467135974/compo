/**
 * 崩溃 journal (T21 slice 2): the append/read/clear lifecycle over an
 * injectable storage — per-project slots, the freshest unsaved session wins,
 * trim at 500 records, the quota-failure half-drop retry, and recovery only
 * matching the opened dir.
 * Run: npx tsx test/journal.test.ts
 */
import { journalAppend, journalRead, journalClear, journalPopTail, journalStrokeOf, type JournalStorage } from '../editor/src/journal.js';
import { decodeSelection, encodeSelection } from '../src/paint/stroke-context.js';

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

function shim(opts: { failAt?: number } = {}): JournalStorage & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  let writes = 0;
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      writes++;
      if (opts.failAt !== undefined && writes > opts.failAt) throw new Error('quota');
      map.set(k, v);
    },
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map),
  };
}

const rec = (i: number) => ({ layerId: 'l', seq: i, brush: { size: 20, seed: i }, points: [{ x: i, y: 0, pressure: 1 }], seed: i });

await test('append/read/clear lifecycle', () => {
  const st = shim();
  journalAppend(st, '/proj', rec(1));
  journalAppend(st, '/proj', rec(2));
  const entry = journalRead(st, '/proj')!;
  assert(entry.records.length === 2 && entry.records[1].seq === 2, 'records in order');
  assert(entry.dir === '/proj', 'dir recorded');
  assert(entry.ts > 0, 'timestamped');
  assert(journalRead(st, '/other') === null, 'a different dir recovers nothing');
  journalClear(st);
  assert(journalRead(st, '/proj') === null, 'cleared');
});

await test('a different project replaces the one-slot journal', () => {
  const st = shim();
  journalAppend(st, '/a', rec(1));
  journalAppend(st, '/b', rec(2));
  const entry = journalRead(st, '/b')!;
  assert(entry.records.length === 1 && entry.records[0].seq === 2, 'the freshest session wins');
  assert(journalRead(st, '/a') === null, 'the old session is gone');
});

await test('trims to the last 500 records', () => {
  const st = shim();
  for (let i = 0; i < 520; i++) journalAppend(st, '/p', rec(i));
  const entry = journalRead(st, '/p')!;
  assert(entry.records.length === 500, `trimmed to 500, got ${entry.records.length}`);
  assert(entry.records[0].seq === 20 && entry.records[499].seq === 519, 'the newest 500 kept');
});

await test('quota failure drops the journal instead of throwing', () => {
  // 499 appends succeed; the 500th write hits the quota — the half-drop
  // retry fails too, so the journal drops (never a thrown error mid-paint)
  const st = shim({ failAt: 499 });
  for (let i = 0; i < 499; i++) journalAppend(st, '/p', rec(i));
  const entry = journalRead(st, '/p')!;
  assert(entry.records.length === 499, 'the pre-quota records intact');
  journalAppend(st, '/p', rec(999)); // quota hit: drop + retry both fail
  assert(journalRead(st, '/p') === null, 'quota overflow drops the journal cleanly');
});

await test('an undone stroke comes back out of the journal', () => {
  const st = shim();
  journalAppend(st, '/p', rec(1));
  journalAppend(st, '/p', rec(2));
  journalAppend(st, '/p', rec(3));
  // the tail is listed in the order the strokes were made and matched
  // against the journal's end from the back
  journalPopTail(st, '/p', [{ layerId: 'l', seq: 2 }, { layerId: 'l', seq: 3 }]);
  let entry = journalRead(st, '/p')!;
  assert(entry.records.length === 1 && entry.records[0].seq === 1, `two popped, got ${entry.records.length}`);
  // a tail that is not the journal's end pops only what matches
  journalAppend(st, '/p', rec(5));
  journalPopTail(st, '/p', [{ layerId: 'l', seq: 9 }]);
  entry = journalRead(st, '/p')!;
  assert(entry.records.length === 2, `a mismatched tail touches nothing, got ${entry.records.length}`);
  journalPopTail(st, '/p', [{ layerId: 'l', seq: 1 }, { layerId: 'l', seq: 5 }]);
  assert(journalRead(st, '/p') === null, 'the last records gone: the journal clears');
  journalPopTail(st, '/p', [{ layerId: 'l', seq: 1 }]); // nothing left — never throws
  assert(journalRead(st, '/p') === null, 'popping an empty journal is a no-op');
});

await test('the journal takes the engine\'s records and the density brush\'s, each by its session id — nothing else', () => {
  const engine = journalStrokeOf('l', 7, { brush: { size: 4 }, points: [{ x: 1, y: 2, pressure: 1 }], seed: 3, symmetry: { mode: 'vertical', center: [0, 0] } })!;
  assert(engine.kind === undefined && engine.layerId === 'l' && engine.seq === 7 && engine.seed === 3 && engine.symmetry !== undefined, 'the engine record, with its id and its symmetry');
  const density = journalStrokeOf('l', 8, { kind: 'density', tool: 'eraser', points: [{ x: 1, y: 2, pressure: 1 }], size: 6, hardness: 1, opacity: 1, color: [0, 0, 0], target: 'pixels', space: 'layer', selection: false, lockAlpha: false, rendered: 'cpu', replay: 'exact' })!;
  assert(density.kind === 'density' && density.seq === 8 && density.tool === 'eraser', 'the density record keeps its kind');
  assert(journalStrokeOf('l', 9, { kind: 'conv', tool: 'blur', points: [{ x: 1, y: 2 }], size: 4, strength: 0.5, replay: 'exact' }) === null, 'a conv stroke is not journaled');
  assert(journalStrokeOf('l', 9, { kind: 'stamp', tool: 'clone', replay: 'none', why: 'reads its source' }) === null, 'nor a stamp stroke');
  const st = shim();
  journalAppend(st, '/p', engine);
  journalAppend(st, '/p', density);
  assert(journalRead(st, '/p')!.records.length === 2 && journalRead(st, '/p')!.records[1].kind === 'density', 'both kinds in one journal');
  journalPopTail(st, '/p', [{ layerId: 'l', seq: 8 }]);
  assert(journalRead(st, '/p')!.records.length === 1, 'popped by the session id');
});

await test('what a stroke was painted under — the lock, the selection — rides the engine\'s record into the journal and back (format v27)', () => {
  const sel = new Uint8Array(16);
  for (let i = 0; i < 16; i++) sel[i] = i < 8 ? 255 : 0;
  const locked = journalStrokeOf('l', 10, { brush: { size: 4 }, points: [{ x: 1, y: 2, pressure: 1 }], seed: 3, lockAlpha: true, selection: encodeSelection(sel, 4, 4)! })!;
  assert(locked.lockAlpha === true && typeof locked.selection === 'object', 'the record keeps both');
  const free = journalStrokeOf('l', 11, { brush: { size: 4 }, points: [{ x: 1, y: 2, pressure: 1 }], seed: 3 })!;
  assert(!('lockAlpha' in free) && !('selection' in free), 'a stroke painted free carries neither field');
  const st = shim();
  journalAppend(st, '/p', locked);
  journalAppend(st, '/p', free);
  const back = journalRead(st, '/p')!.records;
  const first = back[0] as typeof locked;
  assert(back.length === 2 && first.lockAlpha === true && first.selection?.enc === 'delta1', 'through the storage: both fields survive');
  assert(Buffer.from(decodeSelection(first.selection!)!).equals(Buffer.from(sel)), 'and the selection is still the plane');
  assert(!('lockAlpha' in back[1]!) && !('selection' in back[1]!), 'the free stroke gained nothing');
});

await test('a mask stroke\'s target rides the engine\'s record into the journal and back (format v28)', () => {
  const sel = new Uint8Array(16);
  for (let i = 0; i < 16; i++) sel[i] = i < 8 ? 255 : 0;
  const mask = journalStrokeOf('l', 12, { brush: { size: 6, color: [0, 0, 0, 1], erase: false }, points: [{ x: 2, y: 3, pressure: 1 }], seed: 5, target: 'mask', selection: encodeSelection(sel, 4, 4)! })!;
  assert(mask.kind === undefined && mask.target === 'mask' && !('lockAlpha' in mask) && typeof mask.selection === 'object', 'the journal stroke keeps target "mask" and its selection, with no lockAlpha');
  const px = journalStrokeOf('l', 13, { brush: { size: 6 }, points: [{ x: 2, y: 3, pressure: 1 }], seed: 6 })!;
  assert(px.kind === undefined && !('target' in px), 'a pixel stroke carries no target');
  const st = shim();
  journalAppend(st, '/p', mask);
  journalAppend(st, '/p', px);
  const back = journalRead(st, '/p')!.records;
  assert(back.length === 2 && back[0]!.kind === undefined && back[0]!.target === 'mask' && back[0]!.selection?.enc === 'delta1', 'through the storage: target and selection survive');
  assert(back[1]!.kind === undefined && !('target' in back[1]!), 'the pixel stroke gained no target');
});

await test('the canvas grain rides the engine\'s record into the journal and back (format v30) — on pixels and on a mask', () => {
  const grain = { style: 'canvas' as const, size: 64, seed: 1, depth: 1 };
  const grained = journalStrokeOf('l', 14, { brush: { size: 6 }, points: [{ x: 2, y: 3, pressure: 1 }], seed: 8, grain })!;
  assert(grained.kind === undefined && JSON.stringify(grained.grain) === JSON.stringify(grain), `the journal stroke keeps the grain: ${JSON.stringify(grained)}`);
  const onMask = journalStrokeOf('l', 15, { brush: { size: 6, color: [0, 0, 0, 1], erase: false }, points: [{ x: 2, y: 3, pressure: 1 }], seed: 9, target: 'mask', grain })!;
  assert(onMask.kind === undefined && onMask.target === 'mask' && JSON.stringify(onMask.grain) === JSON.stringify(grain) && !('lockAlpha' in onMask), 'and a mask stroke keeps both its target and its grain');
  const plain = journalStrokeOf('l', 16, { brush: { size: 6 }, points: [{ x: 2, y: 3, pressure: 1 }], seed: 10 })!;
  const st = shim();
  journalAppend(st, '/p', grained);
  journalAppend(st, '/p', onMask);
  journalAppend(st, '/p', plain);
  const back = journalRead(st, '/p')!.records as Array<{ grain?: unknown; target?: string }>;
  assert(back.length === 3 && JSON.stringify(back[0]!.grain) === JSON.stringify(grain), 'through the storage: the grain survives');
  assert(back[1]!.target === 'mask' && JSON.stringify(back[1]!.grain) === JSON.stringify(grain), 'on the mask stroke too');
  assert(!('grain' in back[2]!), 'the plain stroke gained no grain');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`journal: ${results}`);
if (failed > 0) process.exit(1);
