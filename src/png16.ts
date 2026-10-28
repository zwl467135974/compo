/**
 * 16-bit PNG codec, pure TypeScript — the platform canvases (Skia, WebView)
 * only expose 8-bit surfaces, so deep pixels need our own container I/O.
 * Dual-target: zlib via zwrap. Color types 0/2/4/6 at bit depth 16, no
 * interlace (Adam7 16-bit is vanishingly rare — rejected loudly, not
 * mis-decoded). Straight (non-premultiplied) big-endian samples, sRGB.
 */
import { zlibDeflate, zlibInflate } from './zwrap.js';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface PngInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlaced: boolean;
}

/** Reads the IHDR — enough to route a file between the 8-bit canvas path and
 *  the deep codec without touching IDAT. Returns null for non-PNG bytes. */
export function pngInfo(png: Uint8Array): PngInfo | null {
  if (png.length < 33) return null;
  if (png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return null;
  if (String.fromCharCode(png[4], png[5], png[6], png[7]) !== '\r\n\x1a\n') return null;
  const len = (png[8] << 24) | (png[9] << 16) | (png[10] << 8) | png[11];
  if (len !== 13 || String.fromCharCode(png[12], png[13], png[14], png[15]) !== 'IHDR') return null;
  const be32 = (o: number): number => (png[o] << 24) | (png[o + 1] << 16) | (png[o + 2] << 8) | png[o + 3];
  return {
    width: be32(16),
    height: be32(20),
    bitDepth: png[24],
    colorType: png[25],
    interlaced: png[28] !== 0,
  };
}

interface Chunk {
  type: string;
  data: Uint8Array;
}

function readChunks(png: Uint8Array): Chunk[] {
  const chunks: Chunk[] = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const len = (png[at] << 24) | (png[at + 1] << 16) | (png[at + 2] << 8) | png[at + 3];
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    const end = at + 12 + len;
    if (end > png.length) throw new Error('PNG: truncated chunk');
    const body = png.subarray(at + 4, at + 8 + len);
    const stored = ((png[at + 8 + len] << 24) | (png[at + 9 + len] << 16) | (png[at + 10 + len] << 8) | png[at + 11 + len]) >>> 0;
    if (crc32(body) !== stored) throw new Error(`PNG: CRC mismatch in ${type}`);
    chunks.push({ type, data: png.subarray(at + 8, at + 8 + len) });
    at = end;
    if (type === 'IEND') break;
  }
  return chunks;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Unfilters one scanline in place. bpp = bytes per pixel. */
function unfilter(row: Uint8Array, prev: Uint8Array | null, filter: number, bpp: number): void {
  switch (filter) {
    case 0: return;
    case 1:
      for (let i = bpp; i < row.length; i++) row[i] = (row[i] + row[i - bpp]) & 0xff;
      return;
    case 2:
      if (prev) for (let i = 0; i < row.length; i++) row[i] = (row[i] + prev[i]) & 0xff;
      return;
    case 3:
      for (let i = 0; i < row.length; i++) {
        const left = i >= bpp ? row[i - bpp] : 0;
        const up = prev ? prev[i] : 0;
        row[i] = (row[i] + ((left + up) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let i = 0; i < row.length; i++) {
        const left = i >= bpp ? row[i - bpp] : 0;
        const up = prev ? prev[i] : 0;
        const ul = prev && i >= bpp ? prev[i - bpp] : 0;
        row[i] = (row[i] + paeth(left, up, ul)) & 0xff;
      }
      return;
    default:
      throw new Error(`PNG: unknown filter ${filter}`);
  }
}

export interface DeepRaster16 {
  /** straight RGBA, 16 bits per sample */
  rgba16: Uint16Array;
  width: number;
  height: number;
}

/** Decodes a 16-bit PNG (color types 0/2/4/6) to straight RGBA uint16. */
export async function decodePng16(png: Uint8Array): Promise<DeepRaster16> {
  const info = pngInfo(png);
  if (!info) throw new Error('not a PNG');
  if (info.bitDepth !== 16) throw new Error(`PNG: expected 16-bit depth (found ${info.bitDepth})`);
  if (info.interlaced) throw new Error('PNG: interlaced 16-bit images are not supported');
  const channels = info.colorType === 6 ? 4 : info.colorType === 2 ? 3 : info.colorType === 4 ? 2 : info.colorType === 0 ? 1 : -1;
  if (channels < 0) throw new Error(`PNG: color type ${info.colorType} has no 16-bit variant`);
  const { width: W, height: H } = info;
  if (W <= 0 || H <= 0) throw new Error('PNG: empty image');
  const bpp = channels * 2;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const ch of readChunks(png)) {
    if (ch.type === 'IDAT') {
      parts.push(ch.data);
      total += ch.data.length;
    } else if (ch.type === 'PLTE') {
      throw new Error('PNG: palette color type has no 16-bit variant');
    }
  }
  const zipped = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    zipped.set(p, at);
    at += p.length;
  }
  const inflated = await zlibInflate(zipped);
  const stride = W * bpp;
  const rawSize = H * (1 + stride);
  if (inflated.length < rawSize) throw new Error('PNG: IDAT too short');
  let prev: Uint8Array | null = null;
  for (let y = 0; y < H; y++) {
    const rowStart = y * (1 + stride);
    const filter = inflated[rowStart];
    const row = inflated.subarray(rowStart + 1, rowStart + 1 + stride);
    unfilter(row, prev, filter, bpp);
    prev = row;
  }
  // assemble straight RGBA
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const row = inflated.subarray(y * (1 + stride) + 1);
    for (let x = 0; x < W; x++) {
      const s = x * bpp;
      const d = (y * W + x) * 4;
      const be16 = (o: number): number => (row[o] << 8) | row[o + 1];
      switch (channels) {
        case 4:
          rgba16[d] = be16(s);
          rgba16[d + 1] = be16(s + 2);
          rgba16[d + 2] = be16(s + 4);
          rgba16[d + 3] = be16(s + 6);
          break;
        case 3:
          rgba16[d] = be16(s);
          rgba16[d + 1] = be16(s + 2);
          rgba16[d + 2] = be16(s + 4);
          rgba16[d + 3] = 65535;
          break;
        case 2: {
          const g = be16(s);
          rgba16[d] = g;
          rgba16[d + 1] = g;
          rgba16[d + 2] = g;
          rgba16[d + 3] = be16(s + 2);
          break;
        }
        default: {
          const g = be16(s);
          rgba16[d] = g;
          rgba16[d + 1] = g;
          rgba16[d + 2] = g;
          rgba16[d + 3] = 65535;
        }
      }
    }
  }
  return { rgba16, width: W, height: H };
}

/** Filter cost in the libpng signed-sum heuristic. */
function cost(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) sum += bytes[i] < 128 ? bytes[i] : 256 - bytes[i];
  return sum;
}

/** Encodes straight RGBA uint16 as a 16-bit PNG (color type 6, adaptive
 *  filters, zlib IDAT). */
export async function encodePng16(rgba16: Uint16Array, width: number, height: number): Promise<Uint8Array> {
  const bpp = 8;
  const stride = width * bpp;
  const raw = new Uint8Array(height * (1 + stride));
  const trial = new Uint8Array(stride);
  let prev: Uint8Array | null = null;
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // provisional: replaced by the winning filter
    const straight = new Uint8Array(stride);
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = x * bpp;
      straight[d] = rgba16[s] >>> 8;
      straight[d + 1] = rgba16[s] & 0xff;
      straight[d + 2] = rgba16[s + 1] >>> 8;
      straight[d + 3] = rgba16[s + 1] & 0xff;
      straight[d + 4] = rgba16[s + 2] >>> 8;
      straight[d + 5] = rgba16[s + 2] & 0xff;
      straight[d + 6] = rgba16[s + 3] >>> 8;
      straight[d + 7] = rgba16[s + 3] & 0xff;
    }
    let bestFilter = 0;
    let bestCost = Infinity;
    let bestRow = straight;
    for (let f = 0; f < 5; f++) {
      let target: Uint8Array;
      if (f === 0) {
        target = straight;
      } else {
        target = trial;
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? straight[i - bpp] : 0;
          const up = prev ? prev[i] : 0;
          const ul = prev && i >= bpp ? prev[i - bpp] : 0;
          let predictor: number;
          if (f === 1) predictor = left;
          else if (f === 2) predictor = up;
          else if (f === 3) predictor = (left + up) >> 1;
          else predictor = paeth(left, up, ul);
          target[i] = (straight[i] - predictor) & 0xff;
        }
      }
      const c = cost(target);
      if (c < bestCost) {
        bestCost = c;
        bestFilter = f;
        bestRow = f === 0 ? straight : target.slice();
      }
    }
    raw[rowStart] = bestFilter;
    raw.set(bestRow, rowStart + 1);
    prev = straight;
  }
  const idat = await zlibDeflate(raw);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    out[0] = (data.length >>> 24) & 0xff;
    out[1] = (data.length >>> 16) & 0xff;
    out[2] = (data.length >>> 8) & 0xff;
    out[3] = data.length & 0xff;
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    const body = out.subarray(4, 8 + data.length);
    const crc = crc32(body);
    out[8 + data.length] = (crc >>> 24) & 0xff;
    out[9 + data.length] = (crc >>> 16) & 0xff;
    out[10 + data.length] = (crc >>> 8) & 0xff;
    out[11 + data.length] = crc & 0xff;
    return out;
  };
  const ihdr = new Uint8Array(13);
  ihdr[0] = (width >>> 24) & 0xff;
  ihdr[1] = (width >>> 16) & 0xff;
  ihdr[2] = (width >>> 8) & 0xff;
  ihdr[3] = width & 0xff;
  ihdr[4] = (height >>> 24) & 0xff;
  ihdr[5] = (height >>> 16) & 0xff;
  ihdr[6] = (height >>> 8) & 0xff;
  ihdr[7] = height & 0xff;
  ihdr[8] = 16; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
