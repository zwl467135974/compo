/**
 * OpenEXR scanline codec, pure TypeScript (dual-target via zwrap) — the
 * HDR container for deep layers. Conventions: pixels are LINEAR-light
 * (EXR's own convention), straight alpha, this file is container-only —
 * sRGB encode/decode for the deep plane happens in the caller.
 *
 * Read: NONE / RLE / ZIPS / ZIP compression, HALF and FLOAT channels,
 * RGB(A) and luminance. Write: ZIPS (zlib per scanline + predictor), HALF.
 * Tiled, multipart, deep and PIZ/PXR/B44 variants are rejected loudly.
 */
import { halfToFloat, floatToHalf } from './halffloat.js';
import { zlibDeflate, zlibInflate } from './zwrap.js';

const EXR_MAGIC = [0x76, 0x2f, 0x31, 0x01];
const NO = 0, RLE = 1, ZIPS = 2, ZIP = 3;

class Reader {
  constructor(public b: Uint8Array, public v: DataView, public p = 0) {}
  u8(): number { return this.b[this.p++]; }
  i32(): number { const n = this.v.getInt32(this.p, true); this.p += 4; return n; }
  u64(): number { const lo = this.v.getUint32(this.p, true), hi = this.v.getUint32(this.p + 4, true); this.p += 8; return hi * 4294967296 + lo; }
  f32(): number { const n = this.v.getFloat32(this.p, true); this.p += 4; return n; }
  cstring(max = 65535): string {
    const start = this.p;
    while (this.p < this.b.length && this.b[this.p] !== 0 && this.p - start < max) this.p++;
    if (this.p >= this.b.length) throw new Error('EXR: unterminated string');
    const s = String.fromCharCode(...this.b.subarray(start, this.p));
    this.p++;
    return s;
  }
}

interface Channel {
  name: string;
  pixelType: 1 | 2; // half | float
  offset: number; // byte offset of this channel within one pixel
}

export interface ExrRaster {
  /** straight RGBA, LINEAR light (EXR convention) */
  rgba: Float32Array;
  width: number;
  height: number;
}

function rleDecompress(input: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let ip = 0, op = 0;
  while (ip < input.length && op < expected) {
    const count = input[ip++];
    if (count <= 127) {
      const n = count + 1;
      for (let i = 0; i < n && op < expected && ip < input.length; i++) out[op++] = input[ip++];
    } else {
      const n = 257 - count;
      const value = ip < input.length ? input[ip++] : 0;
      for (let i = 0; i < n && op < expected; i++) out[op++] = value;
    }
  }
  return out;
}

function rleCompress(input: Uint8Array): Uint8Array {
  // byte-oriented RLE with 128-byte max runs (control byte 257-n)
  const out = new Uint8Array(input.length + input.length / 127 + 8);
  let op = 0, at = 0;
  while (at < input.length) {
    let run = 1;
    while (run < 128 && at + run < input.length && input[at + run] === input[at]) run++;
    if (run >= 3) {
      out[op++] = 257 - run;
      out[op++] = input[at];
      at += run;
    } else {
      let lit = run;
      while (lit < 128 && at + lit < input.length) {
        let next = 1;
        while (next < 3 && at + lit + next < input.length && input[at + lit + next] === input[at + lit]) next++;
        if (next >= 3) break;
        lit++;
      }
      out[op++] = lit - 1;
      for (let i = 0; i < lit; i++) out[op++] = input[at + i];
      at += lit;
    }
  }
  return out.subarray(0, op);
}

/** Undoes the ZIP-family vertical predictor over `rows` scanlines of `stride` bytes. */
function unpredictRows(bytes: Uint8Array, rows: number, stride: number): void {
  for (let y = 1; y < rows; y++) {
    const row = y * stride, above = row - stride;
    for (let i = 0; i < stride; i++) bytes[row + i] = (bytes[row + i] + bytes[above + i]) & 0xff;
  }
}

/** Undoes the ZIP 16-scanline interleave: even flattened indices → first half. */
function uninterleave(bytes: Uint8Array): Uint8Array {
  const n = bytes.length;
  const out = new Uint8Array(n);
  const half = (n + 1) >> 1;
  for (let i = 0; i < half; i++) out[2 * i] = bytes[i];
  for (let i = half; i < n; i++) out[2 * (i - half) + 1] = bytes[i];
  return out;
}

/** Applies the vertical predictor + interleave (inverse of the above). */
function predictInterleave(bytes: Uint8Array, rows: number, stride: number): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let y = 0; y < rows; y++) {
    const row = y * stride, above = row - stride;
    for (let i = 0; i < stride; i++) {
      const prev = y > 0 ? bytes[above + i] : 0;
      out[row + i] = (bytes[row + i] - prev) & 0xff;
    }
  }
  const n = out.length;
  const shuffled = new Uint8Array(n);
  const half = (n + 1) >> 1;
  for (let i = 0; i < n; i++) {
    if (i & 1) shuffled[half + ((i - 1) >> 1)] = out[i];
    else shuffled[i >> 1] = out[i];
  }
  return shuffled;
}

export async function readExr(bytes: Uint8Array): Promise<ExrRaster> {
  if (bytes.length < 8 || EXR_MAGIC.some((m, i) => bytes[i] !== m)) throw new Error('not an EXR file');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = new Reader(bytes, v, 4);
  const version = r.i32();
  if ((version & 0xff) !== 2) throw new Error(`EXR: unsupported version ${version & 0xff}`);
  const tiled = (version & 0x200) !== 0, longNames = (version & 0x400) !== 0, nonImage = (version & 0x800) !== 0, multipart = (version & 0x1000) !== 0;
  if (tiled) throw new Error('EXR: tiled images are not supported');
  if (nonImage || multipart) throw new Error('EXR: non-image / multipart files are not supported');

  let channels: Channel[] = [];
  let compression = -1;
  let dataWindow = { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
  for (;;) {
    const name = r.cstring(longNames ? 255 : 31);
    if (!name) break;
    const type = r.cstring(longNames ? 255 : 31);
    const size = r.i32();
    const at = r.p;
    switch (type) {
      case 'chlist': {
        channels = [];
        let offset = 0;
        for (;;) {
          const cname = r.cstring();
          if (!cname) break;
          const pixelType = r.i32();
          r.p += 4; // pLinear uchar + 3 reserved
          const xs = r.i32(), ys = r.i32();
          if (xs !== 1 || ys !== 1) throw new Error(`EXR: subsampled channel ${cname} is not supported`);
          if (pixelType !== 1 && pixelType !== 2) throw new Error(`EXR: channel ${cname} is not half/float`);
          channels.push({ name: cname, pixelType: pixelType as 1 | 2, offset });
          offset += pixelType === 1 ? 2 : 4;
        }
        break;
      }
      case 'compression': compression = r.u8(); break;
      case 'box2i': {
        const box = { xMin: r.i32(), yMin: r.i32(), xMax: r.i32(), yMax: r.i32() };
        if (name === 'dataWindow') dataWindow = box;
        break;
      }
      case 'lineOrder': r.p += 1; break; // any order works — chunks place by y
      case 'float': r.p += 4; break; // pixelAspectRatio / screenWindowWidth
      case 'v2f': r.p += 8; break; // screenWindowCenter
      default: r.p += size; break; // unknown attribute — skip by declared size
    }
    if (r.p !== at + size) r.p = at + size; // honor the declared size over parsed slack
  }
  if (!channels.length) throw new Error('EXR: no channels');
  if (compression < NO || compression > ZIP) {
    throw new Error(`EXR: compression method ${compression} (PIZ/PXR/B44…) is not supported`);
  }

  const width = dataWindow.xMax - dataWindow.xMin + 1;
  const height = dataWindow.yMax - dataWindow.yMin + 1;
  const bytesPerPixel = channels.reduce((n, c) => n + (c.pixelType === 1 ? 2 : 4), 0);
  const stride = width * bytesPerPixel;
  const linesPerChunk = compression === ZIP ? 16 : 1;
  const numChunks = Math.ceil(height / linesPerChunk);
  const offsets: number[] = [];
  for (let i = 0; i < numChunks; i++) offsets.push(r.u64());

  const flat = new Uint8Array(stride * height);
  for (let c = 0; c < numChunks; c++) {
    r.p = offsets[c];
    const y = r.i32();
    const dataSize = r.i32();
    const data = bytes.subarray(r.p, r.p + dataSize);
    if (data.length < dataSize) throw new Error('EXR: truncated chunk');
    const chunkLines = Math.min(linesPerChunk, height - (y - dataWindow.yMin));
    const rawSize = stride * chunkLines;
    let raw: Uint8Array;
    if (compression === NO) raw = data;
    else if (compression === RLE) raw = rleDecompress(data, rawSize);
    else {
      raw = await zlibInflate(data);
      if (compression === ZIP) {
        raw = uninterleave(raw);
        unpredictRows(raw, chunkLines, stride);
      } else {
        // ZIPS: one scanline per chunk, predictor only
        unpredictRows(raw, 1, stride);
      }
    }
    if (raw.length < rawSize) throw new Error('EXR: chunk decompressed too short');
    const rowStart = (y - dataWindow.yMin) * stride;
    flat.set(raw.subarray(0, rawSize), rowStart);
  }

  // pull R/G/B/A (or luminance Y) out of the interleaved channel layout
  const find = (names: string[]): Channel | undefined =>
    channels.find((c) => names.some((n) => c.name.toLowerCase() === n));
  const rC = find(['r', 'red']), gC = find(['g', 'green']), bC = find(['b', 'blue']);
  const yC = find(['y', 'luminance']);
  const aC = find(['a', 'alpha']);
  const rgba = new Float32Array(width * height * 4);
  const dv = new DataView(flat.buffer, flat.byteOffset, flat.byteLength);
  for (let p = 0, i = 0; p < rgba.length; p += 4, i += bytesPerPixel) {
    const sample = (c: Channel | undefined): number => {
      if (!c) return 0;
      return c.pixelType === 1 ? halfToFloat(dv.getUint16(i + c.offset, true)) : dv.getFloat32(i + c.offset, true);
    };
    const l = yC ? sample(yC) : 0;
    rgba[p] = rC ? sample(rC) : l;
    rgba[p + 1] = gC ? sample(gC) : l;
    rgba[p + 2] = bC ? sample(bC) : l;
    rgba[p + 3] = aC ? sample(aC) : 1;
  }
  return { rgba, width, height };
}

class Writer {
  b: Uint8Array;
  v: DataView;
  p = 0;
  constructor(size: number) {
    this.b = new Uint8Array(size);
    this.v = new DataView(this.b.buffer);
  }
  u8(n: number): void { this.b[this.p++] = n; }
  i32(n: number): void { this.v.setInt32(this.p, n, true); this.p += 4; }
  u64(n: number): void { this.v.setUint32(this.p, n % 4294967296, true); this.v.setUint32(this.p + 4, Math.floor(n / 4294967296), true); this.p += 8; }
  f32(n: number): void { this.v.setFloat32(this.p, n, true); this.p += 4; }
  cstring(s: string): void { for (let i = 0; i < s.length; i++) this.b[this.p++] = s.charCodeAt(i); this.b[this.p++] = 0; }
  bytes(u8: Uint8Array): void { this.b.set(u8, this.p); this.p += u8.length; }
}

/** Writes straight RGBA linear-light float as a ZIPS-compressed HALF EXR. */
export async function writeExr(rgba: Float32Array, width: number, height: number): Promise<Uint8Array> {
  // channels written A,B,G,R (the file-format convention), half, interleaved per pixel
  const order = ['A', 'B', 'G', 'R'];
  const stride = width * 8; // 4 half channels
  // original (un-predicted) lines first — the predictor diffs against these
  const rawLines: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const line = new Uint8Array(stride);
    const dv = new DataView(line.buffer);
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4; // straight RGBA source
      for (let c = 0; c < 4; c++) {
        const chName = order[c];
        const src = chName === 'R' ? s : chName === 'G' ? s + 1 : chName === 'B' ? s + 2 : s + 3;
        dv.setUint16(x * 8 + c * 2, floatToHalf(rgba[src]), true);
      }
    }
    rawLines.push(line);
  }
  const chunks: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    // ZIPS: one scanline per chunk — the predictor never fires inside a
    // single-line chunk (it diffs within the chunk, not across chunks)
    const zipped = await zlibDeflate(rawLines[y]);
    const chunk = new Uint8Array(8 + zipped.length);
    const cv = new DataView(chunk.buffer);
    cv.setInt32(0, y, true);
    cv.setInt32(4, zipped.length, true);
    chunk.set(zipped, 8);
    chunks.push(chunk);
  }

  // measure the header once, then write header + offset table + chunks
  let headerBytes = 0;
  {
    const probe = new Writer(1024);
    writeHeader(probe, width, height, order);
    headerBytes = probe.p;
  }
  const tableStart = headerBytes;
  const total = tableStart + height * 8 + chunks.reduce((n, c) => n + c.length, 0);
  const w = new Writer(total);
  writeHeader(w, width, height, order);
  let dataAt = tableStart + height * 8;
  for (let y = 0; y < height; y++) {
    w.u64(dataAt);
    dataAt += chunks[y].length;
  }
  for (let y = 0; y < height; y++) w.bytes(chunks[y]);
  return w.b.subarray(0, w.p);
}

function writeHeader(w: Writer, width: number, height: number, order: string[]): void {
  const chlistSize = order.reduce((n, name) => n + name.length + 1 + 16, 0) + 1;
  w.bytes(new Uint8Array(EXR_MAGIC));
  w.i32(2); // version 2, no flags
  w.cstring('channels'); w.cstring('chlist'); w.i32(chlistSize);
  for (const name of order) {
    w.cstring(name);
    w.i32(1); // HALF
    w.u8(0); w.u8(0); w.u8(0); w.u8(0); // pLinear + reserved
    w.i32(1); w.i32(1); // sampling
  }
  w.u8(0); // chlist terminator
  w.cstring('compression'); w.cstring('compression'); w.i32(1); w.u8(ZIPS);
  w.cstring('lineOrder'); w.cstring('lineOrder'); w.i32(1); w.u8(0);
  w.cstring('pixelAspectRatio'); w.cstring('float'); w.i32(4); w.f32(1);
  w.cstring('screenWindowCenter'); w.cstring('v2f'); w.i32(8); w.f32(0); w.f32(0);
  w.cstring('screenWindowWidth'); w.cstring('float'); w.i32(4); w.f32(1);
  w.cstring('displayWindow'); w.cstring('box2i'); w.i32(16); w.i32(0); w.i32(0); w.i32(width - 1); w.i32(height - 1);
  w.cstring('dataWindow'); w.cstring('box2i'); w.i32(16); w.i32(0); w.i32(0); w.i32(width - 1); w.i32(height - 1);
  w.u8(0); // header terminator
}
