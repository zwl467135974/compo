/**
 * skia-tables — measures the two pixel-boundary transforms the TS engine's
 * canvas-backed ops ride through, as lookup tables over (alpha, channel):
 *
 *   T_read  : PNG raw byte (c, a) -> getImageData byte   (loadImage ->
 *             drawImage -> getImageData — the op's read boundary)
 *   T_write : edited straight byte (c, a) -> PNG file byte (putImageData ->
 *             encodeSync('image/png') — the op's write boundary)
 *
 * The TS op path is exactly: file -> T_read -> kernel -> T_write -> file.
 * Embedding both tables in engine-rs makes the Rust op path bit-identical
 * BY CONSTRUCTION — no formula guessing (Skia's f32 pipeline, FMA and
 * vector rounding rules defy closed-form fits; we measured 191 residual
 * mismatches with the best fround model).
 *
 * Regenerate whenever @napi-rs/canvas (Skia) is bumped:
 *   node scripts/skia-tables.mjs
 * writes engine-rs/tables/skia-read.bin and skia-write.bin (65536 bytes
 * each, indexed (a << 8) | c).
 */
import { createCanvas } from '@napi-rs/canvas';
import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outDir = join(repo, 'engine-rs', 'tables');
mkdirSync(outDir, { recursive: true });

// 512x512: pixel (x, y) carries channel=x, alpha=y — every (c, a) pair.
const W = 512, H = 512;
const N = W * H;

/** Handcraft a PNG with EXACT raw bytes (no canvas roundtrip in the way). */
function rawPng(pix) {
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const rawRows = Buffer.alloc(N * 5);
  for (let y = 0; y < H; y++) {
    rawRows[y * (W * 4 + 1)] = 0; // filter none
    pix.copy(rawRows, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rawRows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function decodePng(buf) {
  // real unfilter: Skia's encoder picks Sub/Up/Average/Paeth per row
  let off = 8;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IHDR') {
      if (buf[off + 16] !== 8 || buf[off + 17] !== 6) throw new Error(`unexpected IHDR bitdepth/colortype ${buf[off + 16]}/${buf[off + 17]}`);
    }
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = W * 4;
  const pix = Buffer.alloc(N * 4);
  const bpp = 4;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (f !== 0) throw new Error(`filter ${f}`);
      line[i] = v & 255;
    }
    line.copy(pix, y * stride);
    prev = line;
  }
  return pix;
}

// all-65536 input table: c = x & 255, a = y
const input = Buffer.alloc(N * 4);
for (let y = 0; y < H; y++) {
  const a = y;
  for (let x = 0; x < W; x++) {
    const c = x & 255;
    const i = (y * W + x) * 4;
    input[i] = c; input[i + 1] = c; input[i + 2] = c; input[i + 3] = a;
  }
}

// ---- T_read: loadImage -> drawImage -> getImageData --------------------
const pngBytes = rawPng(input);
const read = Buffer.alloc(65536);
{
  const img = await createCanvas(1, 1); // warm
  const { loadImage } = await import('@napi-rs/canvas');
  const decoded = await loadImage(pngBytes);
  if (decoded.width !== W || decoded.height !== H) throw new Error('decode size');
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(decoded, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;
  for (let y = 0; y < H; y++) {
    const a = y;
    // one (c -> read) mapping per alpha; all 4 channels agree or we shout
    for (let c = 0; c < 256; c++) {
      const i = (y * W + c) * 4;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (r !== g || g !== b) throw new Error(`channel split at a=${a} c=${c}: ${r},${g},${b}`);
      read[(a << 8) | c] = r;
    }
  }
}

// ---- T_write: putImageData -> encodeSync('image/png') -> file bytes ----
const write = Buffer.alloc(65536);
{
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    const a = y;
    for (let c = 0; c < 256; c++) {
      const i = (y * W + c) * 4;
      id.data[i] = c; id.data[i + 1] = c; id.data[i + 2] = c; id.data[i + 3] = a;
    }
  }
  ctx.putImageData(id, 0, 0);
  const out = cv.toBuffer('image/png');
  const pix = decodePng(out);
  for (let y = 0; y < H; y++) {
    const a = y;
    for (let c = 0; c < 256; c++) {
      const i = (y * W + c) * 4;
      const r = pix[i], g = pix[i + 1], b = pix[i + 2];
      if (r !== g || g !== b) throw new Error(`write channel split at a=${a} c=${c}: ${r},${g},${b}`);
      write[(a << 8) | c] = r;
    }
  }
}

const nonIdentityRead = [...read].filter((v, i) => v !== (i & 255)).length;
const nonIdentityWrite = [...write].filter((v, i) => v !== (i & 255)).length;
console.log('T_read  non-identity entries:', nonIdentityRead, '/ 65536');
console.log('T_write non-identity entries:', nonIdentityWrite, '/ 65536');
writeFileSync(join(outDir, 'skia-read.bin'), read);
writeFileSync(join(outDir, 'skia-write.bin'), write);
console.log('wrote', join(outDir, 'skia-read.bin'), 'and skia-write.bin');
