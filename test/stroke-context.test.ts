/**
 * The selection's record form (src/paint/stroke-context.ts): the two encoders
 * held to the same vectors, every wrong way of the bytes, the record field as
 * the loaders read it — and the crossing of languages: a plane the TS encodes
 * replayed by the native engine, a record the native engine writes read by the
 * TS.
 * Run: npx tsx test/stroke-context.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { zlibSync } from 'fflate';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { carriesContext, contextProblem, decodeSelection, decodeSelectionPlane, encodeSelection, encodeSelectionPlane, isMaskRecord, maskPlane, MASK_VERSION, recordContextProblem, SELECTION_MAX_BYTES, selectionProblem, selectionZlibMaxBytes, versionToCarry, ZLIB_VERSION, type SelectionRle } from '../src/paint/stroke-context.js';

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

const plane = (w: number, h: number, f: (x: number, y: number) => number): Uint8Array => {
  const v = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) v[y * w + x] = f(x, y);
  return v;
};
/** the vectors the Rust module's tests hold its encoder to — byte for byte the same list */
const VECTORS: Array<[string, number, number, Uint8Array, string]> = [
  ['all zero', 4, 3, plane(4, 3, () => 0), 'AAAA'],
  ['left half', 4, 2, plane(4, 2, (x) => (x < 2 ? 255 : 0)), 'CP8AAQH9AwABAA=='],
  ['right half', 4, 2, plane(4, 2, (x) => (x >= 2 ? 255 : 0)), 'CAAAAQH+AwABAA=='],
  ['a ramp', 4, 2, plane(4, 2, (x) => [0, 64, 128, 255][x]!), 'CAADgAGAAf4BAA=='],
  ['a full wide row', 300, 1, plane(300, 1, () => 255), 'BP8AqwI='],
  ['one pixel', 5, 5, plane(5, 5, (x, y) => (x === 2 && y === 3 ? 255 : 0)), 'AAAACgAAAQL+A/0DAAEDAAAE'],
  ['alternating', 8, 1, plane(8, 1, (x) => (x % 2 === 0 ? 10 : 20)), 'CQoHFBMUExQTFA=='],
  ['a literal run split at 127', 130, 1, plane(130, 1, (x) => x), 'hAEAfwICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI='],
  ['two-byte deltas', 3, 1, Uint8Array.from([200, 100, 200]), 'BsgCxwHIAQ=='],
  ['two rows that differ', 3, 2, Uint8Array.from([1, 2, 3, 3, 2, 1]), 'BAECAgIEAwIBAQ=='],
];

await test('the TS encoder gives the vectors, and its decoder gives the planes back', () => {
  for (const [name, w, h, p, gold] of VECTORS) {
    const sel = encodeSelection(p, w, h);
    assert(sel && sel.data === gold && sel.w === w && sel.h === h && sel.enc === 'delta1', `${name}: the encoder's bytes, got ${sel?.data}`);
    assert(Buffer.from(decodeSelectionPlane(Buffer.from(gold, 'base64'), w, h)).equals(Buffer.from(p)), `${name}: the decoder's plane`);
  }
});

await test('the cap: a plane that encodes over the limit is not carried — and the walk stops at the row that crosses it', () => {
  const noise = randomBytes(600 * 600);
  assert(encodeSelectionPlane(noise, 600, 600).length > SELECTION_MAX_BYTES, 'the noise encodes over the cap');
  assert(encodeSelection(noise, 600, 600) === null, 'and zlib cannot carry it either');
  // the boundary, exactly: a column of one value is one byte a row (each row the row above)
  assert(encodeSelectionPlane(new Uint8Array(SELECTION_MAX_BYTES), 1, SELECTION_MAX_BYTES).length === SELECTION_MAX_BYTES, 'a plane of exactly the cap is carried by delta1');
  assert(encodeSelectionPlane(new Uint8Array(SELECTION_MAX_BYTES + 1), 1, SELECTION_MAX_BYTES + 1).length === SELECTION_MAX_BYTES + 1, 'one byte more is one byte more');
  assert(encodeSelection(randomBytes(SELECTION_MAX_BYTES + 1), 1, SELECTION_MAX_BYTES + 1) === null, 'incompressible data is not carried even as zlib');
  // the capped walk gives the same bytes as the uncapped one wherever it gives any
  for (const [name, w, h, p, gold] of VECTORS) {
    assert(encodeSelection(p, w, h)?.data === gold, `${name}: the capped walk's bytes`);
  }
});

await test('a soft selection that delta1 cannot carry rides as zlib and needs v29', () => {
  const W = 2000, H = 1500;
  const soft = plane(W, H, (x, y) => {
    const u = Math.hypot(x - 900, (y - 750) * 1.3);
    return Math.round(Math.max(0, Math.min(1, (520 - u) / 60)) * (0.6 + 0.4 * Math.abs(Math.sin(x / 37.3) * Math.cos(y / 51.7))) * 255);
  });
  assert(encodeSelectionPlane(soft, W, H).length > SELECTION_MAX_BYTES, 'the fixture: delta1 is over the cap');
  const sel = encodeSelection(soft, W, H)!;
  assert(sel.enc === 'zlib', `the soft selection uses ${sel.enc}`);
  assert(Buffer.from(sel.data, 'base64').length <= SELECTION_MAX_BYTES, 'zlib fits the cap');
  assert(Buffer.from(decodeSelection(sel, W, H)!).equals(Buffer.from(soft)), 'zlib round trip is exact');
  assert(selectionProblem(sel) === null, 'the record shape reads');
  assert(versionToCarry(28, { selection: sel }) === ZLIB_VERSION, 'a zlib selection takes the document to 29');
  assert(/needs version 29/.test(recordContextProblem({ selection: sel }, 'r.strokes[0]', 28) ?? ''), 'v28 refuses the zlib selection');
  assert(recordContextProblem({ selection: sel }, 'r.strokes[0]', 29) === null, 'v29 reads it');
});

await test('the zlib ceiling grows with the plane — and the reader inflates under the plane size, as the Rust one does', () => {
  assert(selectionZlibMaxBytes(1, 1) === SELECTION_MAX_BYTES, 'a small plane keeps the fixed cap');
  assert(selectionZlibMaxBytes(2000, 1500) === 375000 && selectionZlibMaxBytes(3000, 2000) === 750000, 'a larger one may carry an eighth of itself');
  // the round-trip fixture's ellipse on three times the area: past the fixed cap, inside the eighth
  const W = 3000, H = 2000;
  const soft = plane(W, H, (x, y) => {
    const u = Math.hypot(x - 1350, (y - 1000) * 1.3);
    return Math.round(Math.max(0, Math.min(1, (780 - u) / 60)) * (0.6 + 0.4 * Math.abs(Math.sin(x / 37.3) * Math.cos(y / 51.7))) * 255);
  });
  const sel = encodeSelection(soft, W, H);
  assert(sel?.enc === 'zlib', `on a 3000×2000 layer the soft selection is ${sel ? sel.enc : 'not carried'}`);
  const len = Buffer.from(sel.data, 'base64').length;
  assert(len > SELECTION_MAX_BYTES && len <= selectionZlibMaxBytes(W, H), `${len} bytes of zlib`);
  assert(Buffer.from(decodeSelection(sel, W, H)!).equals(Buffer.from(soft)), 'zlib round trip is exact');
  // noise past an eighth of its plane is still not carried
  assert(encodeSelection(randomBytes(W * H), W, H) === null, 'noise of 3000×2000 is not carried');
  // the reader: a stream has to come out at the plane's size, whichever side it misses
  const small = plane(4, 4, (x) => (x < 2 ? 255 : 0));
  const z = (bytes: Uint8Array): SelectionRle => ({ w: 4, h: 4, enc: 'zlib', data: Buffer.from(zlibSync(bytes)).toString('base64') });
  assert(Buffer.from(decodeSelection(z(small), 4, 4)!).equals(Buffer.from(small)), 'a 4×4 plane reads');
  assert(/not a zlib plane: the zlib plane has the wrong size/.test(selectionProblem(z(new Uint8Array(17))) ?? ''), 'seventeen bytes for a 4×4 plane');
  assert(/not a zlib plane: the zlib plane has the wrong size/.test(selectionProblem(z(new Uint8Array(15))) ?? ''), 'fifteen bytes for a 4×4 plane');
  assert(/not a zlib plane: the zlib plane has the wrong size/.test(selectionProblem(z(new Uint8Array(4 * 1024 * 1024))) ?? ''), 'a short stream that would inflate to 4 MB for a 4×4 plane');
  assert(/not a zlib plane/.test(selectionProblem({ ...z(small), data: z(small).data.slice(0, 6) }, 'selection') ?? ''), 'a torn stream');
});

await test('every wrong way of the bytes is refused', () => {
  const full = encodeSelectionPlane(Uint8Array.from(new Array(16).fill(200)), 4, 4);
  for (let n = 0; n < full.length; n++) {
    let threw = false;
    try {
      decodeSelectionPlane(full.subarray(0, n), 4, 4);
    } catch {
      threw = true;
    }
    assert(threw, `a truncated stream (${n} bytes of ${full.length}) never decodes`);
  }
  const bad = (bytes: number[], w: number, h: number, what: string): void => {
    let message = '';
    try {
      decodeSelectionPlane(Uint8Array.from(bytes), w, h);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    assert(message, `${what}: it decoded`);
  };
  bad([1, 0], 4, 1, 'a body one byte long for a row of four');
  bad([3, 7, 0, 0], 4, 1, 'a zero run that is empty');
  bad([3, 7, 0, 5], 4, 1, 'a zero run past the row');
  bad([2, 7, 5], 4, 1, 'a literal run past the row');
  bad([6, 7, 3, 2, 2, 2, 9], 4, 1, 'a row with bytes left over');
  bad([3, 250, 1, 20], 2, 1, 'a delta that leaves 0..255');
  bad([0, 0, 0, 9], 2, 3, 'bytes left over after the rows');
  bad([], 0, 1, 'no width');
});

await test('the record field: well-formed passes, the rest is refused naming the field', () => {
  const good = encodeSelection(plane(8, 6, (x, y) => (x * 30 + y * 7) % 256), 8, 6)!;
  assert(recordContextProblem({ lockAlpha: true, selection: good }, 'r.strokes[0]', 27) === null, 'a carried context at v27');
  assert(/need version 27/.test(recordContextProblem({ lockAlpha: true }, 'r.strokes[0]', 26) ?? ''), 'at v26 it needs 27');
  assert(/lockAlpha must be true/.test(recordContextProblem({ lockAlpha: false }, 'r.strokes[0]', 27) ?? ''), 'lockAlpha is written only as true');
  assert(/enc "brotli" is not known here/.test(recordContextProblem({ selection: { ...good, enc: 'brotli' } }, 'r.strokes[0]', 27) ?? ''), 'an encoding this build cannot read');
  assert(/not a delta1 plane/.test(recordContextProblem({ selection: { ...good, data: '!!!!' } }, 'r.strokes[0]', 27) ?? ''), 'not base64');
  assert(/not a delta1 plane/.test(recordContextProblem({ selection: { ...good, data: good.data.slice(0, 4) } }, 'r.strokes[0]', 27) ?? ''), 'a torn plane');
  assert(decodeSelection({ ...good, w: good.w + 1 }, good.w, good.h) === null, "a plane of another size is not this layer's");
});

await test("a density record's own lockAlpha and selection are not a carried context", () => {
  const density = { kind: 'density', tool: 'brush', lockAlpha: false, selection: true };
  assert(carriesContext(density) === false, 'not carried: the density kind has its own booleans');
  assert(recordContextProblem(density, 'r.strokes[0]', 26) === null, 'and the engine rule leaves it alone');
  const locked = { kind: 'density', tool: 'eraser', lockAlpha: true, selection: false };
  assert(carriesContext(locked) === false && recordContextProblem(locked, 'r.strokes[0]', 26) === null, 'a locked density record is still the density kind’s business, at any version');
});

await test('the version a document moves to: 27 when a record carries a context, else nowhere — and the shape the stroke-library ops check', () => {
  const good = encodeSelection(plane(8, 6, (x, y) => (x * 30 + y * 7) % 256), 8, 6)!;
  const plain = { brush: {}, points: [{ x: 1, y: 2 }] };
  assert(versionToCarry(26, { lockAlpha: true }) === 27, 'a locked record at 26');
  assert(versionToCarry(1, plain, { selection: good }) === 27, 'a selected record among plain ones at 1');
  assert(versionToCarry(26, plain) === null && versionToCarry(26) === null, 'nothing carried, or nothing at all: the document stays');
  assert(versionToCarry(26, { kind: 'density', lockAlpha: true }) === null, "a density record's own lockAlpha is not a carried context");
  assert(/lockAlpha must be true/.test(contextProblem({ lockAlpha: false }, 'addStrokes: strokes[0]') ?? ''), 'the shape names the field as the op passed it');
  assert(/strokes\[0\]\.selection\.data is not a delta1 plane/.test(contextProblem({ selection: { ...good, data: '!!!!' } }, 'addStrokes: strokes[0]') ?? ''), 'and a selection that does not decode');
  assert(contextProblem({ lockAlpha: true, selection: good }, 'x') === null, 'a carried context is well-shaped');
  assert(contextProblem({ kind: 'density', lockAlpha: false }, 'x') === null, 'the other kinds are not its business');
});

await test('a mask stroke\'s record: 28 to hold it, and the loader\'s words below it', () => {
  const plain = { brush: {}, points: [{ x: 1, y: 2 }] };
  assert(MASK_VERSION === 28, 'the version a mask record needs');
  assert(versionToCarry(27, { target: 'mask' }) === 28, 'a mask record at 27');
  assert(versionToCarry(1, plain, { target: 'mask' }) === 28, 'at 1 too — it stands over the context rule');
  assert(versionToCarry(28, { target: 'mask' }) === null && versionToCarry(28, plain) === null, 'at 28 the document stays');
  assert(/needs version 28/.test(recordContextProblem({ target: 'mask' }, 'r.strokes[0]', 27) ?? ''), 'a mask record at 27 needs 28');
  assert(recordContextProblem({ target: 'mask' }, 'r.strokes[0]', 28) === null, 'at 28 it reads');
  assert(/target must be "mask"/.test(contextProblem({ target: 'pixels' }, 'x') ?? ''), 'a target is written only for a mask stroke');
  assert(isMaskRecord({ target: 'mask' }) && !isMaskRecord({ kind: 'density', target: 'mask' }) && !isMaskRecord({}), 'what a mask record is');
});

await test('maskPlane normalizes a mask to an opaque gray plane by luma (twin of Rust paint_v2::mask_plane)', () => {
  // coloured translucent pixel (220, 40, 90, 64) → luma 82, opaque; gray opaque stays as-is
  const px = new Uint8Array([220, 40, 90, 64, 128, 128, 128, 255, 0, 0, 0, 0, 255, 255, 255, 10]);
  maskPlane(px);
  assert([...px.slice(0, 4)].join() === '82,82,82,255', `coloured translucent pixel normalized to gray opaque, got ${[...px.slice(0, 4)]}`);
  assert([...px.slice(4, 8)].join() === '128,128,128,255', `opaque gray untouched, got ${[...px.slice(4, 8)]}`);
  assert([...px.slice(8, 12)].join() === '0,0,0,255', `transparent black becomes opaque black, got ${[...px.slice(8, 12)]}`);
  assert([...px.slice(12, 16)].join() === '255,255,255,255', `translucent white becomes opaque white, got ${[...px.slice(12, 16)]}`);
});

await test('across the languages: the native engine replays a plane the TS encoded', async () => {
  const exe = resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  const dir = mkdtempSync(join(tmpdir(), 'compo-ctx-'));
  try {
    const W = 100, H = 100;
    const left = plane(W, H, (x) => (x < 50 ? 255 : 0));
    const record = { brush: { size: 20, hardness: 1, spacing: 0.02 }, points: [{ x: 10, y: 50 }, { x: 90, y: 50 }], seed: 5, selection: encodeSelection(left, W, H) };
    const png = join(dir, 'layer.png');
    writeFileSync(png, createCanvas(W, H).toBuffer('image/png'));
    const list = join(dir, 'records.json');
    writeFileSync(list, JSON.stringify([record]));
    const run = spawnSync(exe, ['paint-strokes', png, list], { encoding: 'utf8' });
    assert(run.status === 0, `paint-strokes: ${run.stderr}`);
    const out = createCanvas(W, H);
    const o = out.getContext('2d');
    o.drawImage(await loadImage(readFileSync(png)), 0, 0);
    const d = o.getImageData(0, 0, W, H).data;
    const alpha = (x: number): number => d[(50 * W + x) * 4 + 3];
    assert(alpha(25) > 200 && alpha(75) === 0, `inside painted, outside untouched (${alpha(25)} / ${alpha(75)})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('across the languages: the native engine replays a zlib selection the TS encoded', async () => {
  const exe = resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  const dir = mkdtempSync(join(tmpdir(), 'compo-ctx-zlib-'));
  try {
    const W = 100, H = 100;
    const left = plane(W, H, (x) => (x < 50 ? 255 : 0));
    const record = {
      brush: { size: 20, hardness: 1, spacing: 0.02 }, points: [{ x: 10, y: 50 }, { x: 90, y: 50 }], seed: 5,
      selection: { w: W, h: H, enc: 'zlib', data: Buffer.from(zlibSync(left)).toString('base64') },
    };
    const png = join(dir, 'layer.png');
    writeFileSync(png, createCanvas(W, H).toBuffer('image/png'));
    const list = join(dir, 'records.json');
    writeFileSync(list, JSON.stringify([record]));
    const run = spawnSync(exe, ['paint-strokes', png, list], { encoding: 'utf8' });
    assert(run.status === 0, `paint-strokes: ${run.stderr}`);
    const out = createCanvas(W, H);
    const o = out.getContext('2d');
    o.drawImage(await loadImage(readFileSync(png)), 0, 0);
    const d = o.getImageData(0, 0, W, H).data;
    const alpha = (x: number): number => d[(50 * W + x) * 4 + 3];
    assert(alpha(25) > 200 && alpha(75) === 0, `inside painted, outside untouched (${alpha(25)} / ${alpha(75)})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('across the languages: a record the native engine writes, the TS reads — and it takes the document to 27', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-ctx-rec-'));
  try {
    const W = 64, H = 48;
    mkdirSync(join(dir, 'images'));
    writeFileSync(join(dir, 'images', 'a.png'), createCanvas(W, H).toBuffer('image/png'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 26, canvas: { width: W, height: H }, layers: [{ id: 'pic', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent' }] }));
    const op = { op: 'strokePath', id: 'pic', tool: 'brush', brush: { size: 12, hardness: 1, color: [255, 255, 255] }, points: [{ x: 4, y: 24 }, { x: 60, y: 24 }], seed: 3, selection: { x: 0, y: 0, w: 32, h: 48 }, record: true } as unknown as Op;
    const report = await applyOps(dir, [op]);
    assert(report.applied === 1, `applied ${report.applied}`);
    const m = loadProject(dir).manifest;
    const rec = m.layers.find((l) => l.id === 'pic')!.strokes![0]! as Record<string, unknown>;
    assert(rec.lockAlpha === undefined && typeof rec.selection === 'object', 'the record carries the selection, and no lock');
    const back = decodeSelection(rec.selection as SelectionRle, W, H);
    assert(back && Buffer.from(back).equals(Buffer.from(plane(W, H, (x) => (x < 32 ? 255 : 0)))), 'the TS reads the plane the native engine wrote');
    assert(m.version === 27, `a record with a context takes the document to 27 (${m.version})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`stroke-context: ${passed} passed, 0 failed`);
if (failed) {
  console.error(`${failed} stroke-context test(s) failed`);
  process.exit(1);
}
