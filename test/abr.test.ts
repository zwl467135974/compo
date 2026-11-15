/**
 * .abr 导入 (T18 slice 1): the legacy v1/v2 parser against hand-built
 * synthetic files (computed tip / sampled tip raw / sampled tip PackBits
 * RLE / the v2 name header) and the mapping rules onto engine-shaped presets
 * (spacing %, GrayTile tip form). v6+ files refuse loudly — documented.
 * Run: npx tsx test/abr.test.ts
 */
import { parseAbr, mapToPresets } from '../src/abr.js';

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

// ---------- synthetic .abr builders ----------

function u16(v: number): number[] {
  return [(v >> 8) & 0xff, v & 0xff];
}
function i32(v: number): number[] {
  const q = v | 0;
  return [(q >> 24) & 0xff, (q >> 16) & 0xff, (q >> 8) & 0xff, q & 0xff];
}
function u16arr(v: number): number[] {
  return [(v >> 8) & 0xff, v & 0xff];
}

function computedBrush(spacingPct: number, diameter: number): number[] {
  // misc · spacing % · 2×u8 · u16 · 4×s32 bounds · s16 · u8 (20 bytes)
  return [
    ...u16arr(1), // misc
    ...u16arr(spacingPct),
    0x41, 0x42, // letters A B
    ...u16arr(0), // unknown
    ...i32(diameter), ...i32(diameter), ...i32(0), ...i32(0), // bounds
    ...u16arr(0),
    0, // int8
  ];
}

function packBitsRow(row: number[]): number[] {
  // all-same-value runs → literal for short rows (simplest valid encoding)
  const out: number[] = [];
  let i = 0;
  while (i < row.length) {
    const run = Math.min(3, row.length - i); // literal runs of ≤3
    out.push(run - 1, ...row.slice(i, i + run));
    i += run;
  }
  return out;
}

function sampledBrush(w: number, h: number, gray: number[], rle: boolean): number[] {
  const head = [...i32(0), ...i32(0), ...i32(h), ...i32(w), ...u16arr(0), ...u16arr(8), rle ? 1 : 0];
  if (!rle) return [...head, ...gray];
  const body: number[] = [];
  for (let y = 0; y < h; y++) {
    const packed = packBitsRow(gray.slice(y * w, (y + 1) * w));
    body.push(...u16arr(packed.length), ...packed);
  }
  return [...head, ...body];
}

function abrFile(v: number, name: string, brushes: number[][]): Uint8Array {
  const bytes: number[] = [0x38, 0x42, 0x50, 0x54, ...u16(v)];
  if (v === 2) {
    bytes.push(...i32(name.length), ...[...name].flatMap((c) => u16(c.charCodeAt(0))));
  }
  for (const b of brushes) {
    const type = b[0] === 1 ? 1 : 2;
    // brush[0] marker: we pass [isComputed(0|1) marker, ...payload]
    const payload = b.slice(1);
    bytes.push(...u16(type), ...i32(payload.length), ...payload);
  }
  return new Uint8Array(bytes);
}

await test('v1 computed tip parses (spacing % → fraction, bounds → diameter)', () => {
  const file = parseAbr(abrFile(1, '', [[1, ...computedBrush(15, 64)]]));
  assert(file.version === 1, 'version 1');
  assert(file.brushes.length === 1, 'one brush');
  const b = file.brushes[0];
  assert(b.kind === 'computed', 'computed kind');
  if (b.kind === 'computed') {
    assert(b.diameter === 64, `diameter 64, got ${b.diameter}`);
    assert(Math.abs(b.spacing - 0.15) < 1e-9, `spacing 15% → 0.15, got ${b.spacing}`);
  }
});

await test('spacing 0 maps to 25% (the spec rule)', () => {
  const file = parseAbr(abrFile(1, '', [[1, ...computedBrush(0, 32)]]));
  const b = file.brushes[0];
  if (b.kind === 'computed') assert(Math.abs(b.spacing - 0.25) < 1e-9, `spacing 0 → 0.25, got ${b.spacing}`);
});

await test('v2 sampled tip raw decodes', () => {
  const gray = [0, 64, 128, 255, 255, 128, 64, 0, 16, 32, 48, 64]; // 4×3
  const file = parseAbr(abrFile(2, '我的笔刷', [[2, ...sampledBrush(4, 3, gray, false)]]));
  assert(file.version === 2, 'version 2');
  const b = file.brushes[0];
  assert(b.kind === 'sampled', 'sampled kind');
  if (b.kind === 'sampled') {
    assert(b.width === 4 && b.height === 3, `4×3, got ${b.width}×${b.height}`);
    assert(b.gray[0] === 0 && b.gray[3] === 255 && b.gray[11] === 64, 'gray decodes row-major');
    assert(b.name.includes('我的笔刷'), 'v2 name rides in');
  }
});

await test('v2 sampled tip PackBits RLE decodes', () => {
  // 6×2 gray with runs (packBitsRow encodes literal runs of ≤3)
  const gray = [200, 200, 200, 0, 10, 20, 30, 40, 50, 60, 70, 80];
  const file = parseAbr(abrFile(2, '', [[2, ...sampledBrush(6, 2, gray, true)]]));
  const b = file.brushes[0];
  if (b.kind === 'sampled') {
    assert(b.width === 6 && b.height === 2, '6×2');
    for (let i = 0; i < gray.length; i++) {
      assert(b.gray[i] === gray[i], `pixel ${i}: ${b.gray[i]} vs ${gray[i]}`);
    }
  }
});

await test('bad magic and v6 refuse loudly', () => {
  let threw = '';
  try {
    parseAbr(new Uint8Array([0x41, 0x42, 0x43, 0x44]));
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(threw.includes('8BPT'), 'magic refused');
  threw = '';
  try {
    const bytes: number[] = [0x38, 0x42, 0x50, 0x54, ...u16(6)];
    parseAbr(new Uint8Array(bytes));
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(threw.includes('v6'), 'v6 refused with the documented limitation');
});

await test('mapToPresets: engine-shaped brush + GrayTile tip form', () => {
  const gray = [255, 128, 0, 64];
  const file = parseAbr(abrFile(1, '', [[2, ...sampledBrush(2, 2, gray, false)]]));
  const { presets, warnings } = mapToPresets(file, '测试组');
  assert(presets.length === 1 && warnings.length === 0, 'one preset, no warnings');
  const brush = presets[0].brush;
  assert(brush.size === 2, 'size = max side');
  assert(brush.aliased === false, 'anti-aliased by default');
  const tip = brush.tipImage!;
  assert(tip.width === 2 && tip.height === 2, 'tip dims');
  // base64 of LE u16 (8-bit values scaled <<8): 0xffff, 0x8000, 0x0000, 0x4000
  const bin = atob(tip.data);
  const le = [bin.charCodeAt(0) | (bin.charCodeAt(1) << 8), bin.charCodeAt(2) | (bin.charCodeAt(3) << 8), bin.charCodeAt(4) | (bin.charCodeAt(5) << 8), bin.charCodeAt(6) | (bin.charCodeAt(7) << 8)];
  assert(le[0] === 0xff00 && le[1] === 0x8000 && le[2] === 0x0000 && le[3] === 0x4000, `GrayTile u16 LE form, got ${le.join(',')}`);
  assert(presets[0].group === '测试组', 'group named');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`abr: ${results}`);
if (failed > 0) process.exit(1);
