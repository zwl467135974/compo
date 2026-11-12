/**
 * The APNG encoder (Genesis gap 2's second export): standard 8-bit RGBA
 * animation — IHDR + acTL + (fcTL + IDAT) for the first frame + (fcTL +
 * fdAT) per subsequent one. Full-frame source blend (dispose 0 / blend 0):
 * every frame carries the whole canvas, so frames are order-complete and a
 * plain PNG decoder still shows the first frame. Delays are ms (den 1000),
 * clamped to the GIF delay bounds for cross-format parity.
 *
 * Node-side (zlib) — reached from render.ts. Rust APNG rides a later
 * increment; TS is the authoritative animation encoder for now.
 */
import { deflateSync } from 'node:zlib';

export interface ApngFrame { rgba: Uint8ClampedArray; delayMs: number }

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let CRC_TABLE: Uint32Array | null = null;
function crc32(buf: Buffer): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function u32be(...vals: number[]): Buffer {
  const b = Buffer.alloc(vals.length * 4);
  vals.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
}

function scanlines(w: number, h: number, rgba: Uint8ClampedArray): Buffer {
  // filter byte 0 (None) per row — the composite is the compressor's problem
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (1 + w * 4) + 1);
  }
  return deflateSync(raw, { level: 6 });
}

function fctl(seq: number, w: number, h: number, delayMs: number): Buffer {
  // fcTL: seq(4) w(4) h(4) x(4) y(4) delay_num(2) delay_den(2) dispose(1) blend(1)
  const num = Math.min(65535, Math.max(20, Math.round(delayMs)));
  const b = Buffer.alloc(26);
  b.writeUInt32BE(seq >>> 0, 0);
  b.writeUInt32BE(w, 4);
  b.writeUInt32BE(h, 8);
  b.writeUInt32BE(0, 12);
  b.writeUInt32BE(0, 16);
  b.writeUInt16BE(num, 20);
  b.writeUInt16BE(1000, 22);
  b.writeUInt8(0, 24); // dispose: none — every frame is order-complete
  b.writeUInt8(0, 25); // blend: source
  return chunk('fcTL', b);
}

/** Encodes frames (all exactly w×h RGBA) to animated PNG bytes. */
export function encodeApng(
  w: number,
  h: number,
  frames: ApngFrame[],
  opts?: { loopCount?: number },
): Uint8Array {
  if (frames.length < 1) throw new Error('encodeApng: at least one frame required');
  for (const f of frames) {
    if (f.rgba.length !== w * h * 4) throw new Error(`encodeApng: frame rgba must be exactly ${w}×${h}×4`);
  }
  const ihdr = chunk('IHDR', Buffer.concat([u32be(w, h), Buffer.from([8, 6, 0, 0, 0])]));
  const actl = chunk('acTL', u32be(frames.length, Math.min(65535, Math.max(0, Math.floor(opts?.loopCount ?? 0)))));
  const parts: Buffer[] = [SIG, ihdr, actl];
  let seq = 0;
  for (let k = 0; k < frames.length; k++) {
    const data = scanlines(w, h, frames[k].rgba);
    parts.push(fctl(seq++, w, h, frames[k].delayMs));
    if (k === 0) {
      parts.push(chunk('IDAT', data));
    } else {
      parts.push(chunk('fdAT', Buffer.concat([u32be(seq++), data])));
    }
  }
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/** Walks an APNG's chunk structure (tests + round-trip checks). */
export function parseApngChunks(bytes: Uint8Array): Array<{ type: string; data: Uint8Array }> {
  const out: Array<{ type: string; data: Uint8Array }> = [];
  let off = 8;
  while (off + 8 <= bytes.length) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + off, 8);
    const len = dv.getUint32(0);
    const type = Buffer.from(bytes.buffer, bytes.byteOffset + off + 4, 4).toString('ascii');
    out.push({ type, data: bytes.subarray(off + 8, off + 8 + len) });
    off += 12 + len;
  }
  return out;
}
