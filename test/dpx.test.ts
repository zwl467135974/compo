/**
 * The DPX codec, validated against REAL Nuke-written scans
 * (test/fixtures/dpx — OpenImageIO-images, BSD-3-Clause): the container
 * walk must reproduce the FFmpeg-extracted 10-bit codes exactly, the
 * printing-density conversion is the documented arithmetic, and the
 * unsupported variants (RLE, old Cineon) reject loudly.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readDpx, writeDpx, dpxCodeToLinear } from '../src/dpx.js';
import assert from 'node:assert/strict';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`); }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const FIX = resolve('test/fixtures/dpx');

await test('dpx: the real scan decodes to the exact ground-truth codes', () => {
  const bytes = readFileSync(join(FIX, 'dpx_nuke_10bits_rgb.dpx'));
  const r = readDpx(bytes);
  assert(r.width === 512 && r.height === 512, `512×512 (got ${r.width}×${r.height})`);
  // ground truth: FFmpeg's rgb48le >> 6 = the raw 10-bit codes (npy: the
  // header length is the u16 at offset 8, data follows at 10 + len)
  const raw = readFileSync(join(FIX, 'ground-truth-10bit-codes.npy'));
  assert(raw.subarray(1, 6).toString('latin1') === 'NUMPY', 'npy magic');
  const hdrLen = raw.readUInt16LE(8);
  const dataStart = 10 + hdrLen;
  const gt = new Uint16Array(raw.buffer, raw.byteOffset + dataStart, (raw.byteLength - dataStart) / 2);
  let worst = 0;
  for (let p = 0; p < r.width * r.height; p++) {
    for (let c = 0; c < 3; c++) {
      const code = gt[p * 3 + c];
      const want = dpxCodeToLinear(code);
      const d = Math.abs(r.rgba[p * 4 + c] - want);
      const tol = want * 1e-6 + 1e-9; // f32 storage
      if (d > tol && d > worst) worst = d;
    }
  }
  assert(worst === 0, `every decoded sample matches its ground-truth code (worst ${worst})`);
});

await test('dpx: the conversion is the documented printing-density curve', () => {
  assert(Math.abs(dpxCodeToLinear(685) - 1) < 1e-12, 'code 685 = 1.0 white');
  const black = dpxCodeToLinear(95);
  assert(black > 0.01 && black < 0.011, `code 95 ≈ 0.0108 film black (got ${black})`);
  assert(Math.abs(dpxCodeToLinear(775) / dpxCodeToLinear(685) - Math.pow(10, 0.3)) < 1e-12, 'one stop per 90 codes');
});

await test('dpx: RLE-compressed and old-Cineon files reject loudly', () => {
  const rejects = (file: string, re: RegExp): void => {
    try {
      readDpx(readFileSync(join(FIX, file)));
      throw new Error(`${file} decoded but must have been refused (${re})`);
    } catch (e) {
      if (!re.test(e instanceof Error ? e.message : String(e))) throw new Error(`wrong refusal for ${file}: ${e instanceof Error ? e.message : e}`);
    }
  };
  rejects('dpx_nuke_16bits_rgba.dpx', /not supported|descriptor|packing/);
  rejects('checker.cin', /container|DPX|unknown|Cineon|no image|dimensions|descriptor|transfer|unsupported|version/i);
});

await test('dpx: write→read preserves the 10-bit codes (roundtrip)', () => {
  const W = 33, H = 17;
  const linear = new Float32Array(W * H * 4);
  const codes: number[] = [];
  for (let p = 0; p < W * H; p++) {
    const code = (p * 37) % 1024;
    const lin = dpxCodeToLinear(code);
    linear[p * 4] = lin; linear[p * 4 + 1] = lin; linear[p * 4 + 2] = lin; linear[p * 4 + 3] = 1;
    codes.push(code);
  }
  const bytes = writeDpx(linear, W, H);
  const back = readDpx(bytes);
  assert(back.width === W && back.height === H, 'dims survive');
  for (let p = 0; p < W * H; p++) {
    const want = dpxCodeToLinear(codes[p]);
    for (let c = 0; c < 3; c++) {
      assert(Math.abs(back.rgba[p * 4 + c] - want) <= want * 1e-6 + 1e-9, `code ${codes[p]} survives at ${p},${c}`);
    }
  }
});

function join(a: string, b: string): string { return resolve(a, b); }

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
