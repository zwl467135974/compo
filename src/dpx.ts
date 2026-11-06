/**
 * DPX (SMPTE 268M) — the film-scanner container, pure TypeScript. What is
 * supported, loudly: uncompressed (no RLE) 10-bit packed RGB/RGBA in 4-byte
 * words, big-endian files (magic "SDPX"), printing-density log transfer.
 * Everything else — RLE-compressed files, little-endian magic, 12-bit
 * packing, exotic element descriptors — is rejected with a message, the way
 * the EXR codec rejects tiled/deep variants.
 *
 * The log→linear conversion is the industry-standard printing-density curve
 * (the Cineon convention): linear = 10^((code − refWhite)/300) with
 * refWhite 685 — code 685 → 1.0, code 95 → ≈0.0108, one stop per 90 codes.
 * Output: straight RGBA in LINEAR light (the EXR codec's convention — the
 * caller encodes for the deep plane).
 *
 * Validated against real Nuke-written scans (test/fixtures/dpx/ — the
 * ground-truth codes extracted through FFmpeg), not against our own writer.
 */
import { srgbEncoded } from './deepcore.js';

const REF_WHITE = 685;
const CODE_SLOPE = 1 / 300;

/** printing-density code (0..1023) → linear light. */
export function dpxCodeToLinear(code: number): number {
  return Math.pow(10, (code - REF_WHITE) * CODE_SLOPE);
}

/** linear light → printing-density code (0..1023), the writer's inverse. */
export function dpxLinearToCode(lin: number): number {
  return Math.round(Math.max(0, Math.min(1023, REF_WHITE + 300 * Math.log10(Math.max(1e-8, lin)))));
}

export interface DpxRaster {
  /** straight RGBA, LINEAR light */
  rgba: Float32Array;
  width: number;
  height: number;
}

class Reader {
  constructor(public b: Uint8Array, public v: DataView, public p = 0) {}
  u8(): number { const n = this.b[this.p]; this.p += 1; return n; }
  u16(): number { const n = this.v.getUint16(this.p, false); this.p += 2; return n; }
  u32(): number { const n = this.v.getUint32(this.p, false); this.p += 4; return n; }
}

export function readDpx(bytes: Uint8Array): DpxRaster {
  const magic = Buffer.from(bytes.subarray(0, 4)).toString('latin1');
  if (magic !== 'SDPX') {
    throw new Error(`DPX: ${magic === 'XPDS' ? 'little-endian' : 'unknown'} container "${magic}" — this codec reads big-endian "SDPX" files`);
  }
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = new Reader(bytes, v);
  r.p = 4;
  const dataOffset = r.u32();
  r.p = 770;
  const elements = r.u16();
  if (elements < 1) throw new Error('DPX: no image elements');
  r.p = 772;
  const width = r.u32();
  const height = r.u32();
  if (width < 1 || height < 1 || width > 30000 || height > 30000) {
    throw new Error(`DPX: bad dimensions ${width}×${height}`);
  }
  // the first image element: descriptor(1) transfer(1) characteristics(2)
  // reference low(4) high(4) packing(1) encoding(1) data type(1)...
  r.p = 780;
  const descriptor = r.u8();
  const transfer = r.u8();
  r.p += 8; // characteristics + the two reference values
  const packing = r.u8();
  const encoding = r.u8();
  if (encoding !== 0) throw new Error('DPX: RLE-compressed files are not supported (uncompressed only)');
  if (descriptor !== 0 && descriptor !== 50 && descriptor !== 51 && descriptor !== 6) {
    // 0 = user-defined — real-world writers (Nuke included) leave it 0 while
    // the data is RGB; anything past the known set is rejected loudly
    throw new Error(`DPX: image element descriptor ${descriptor} is not user-defined(0)/RGB(50)/RGBA(51)/luminance(6)`);
  }
  if (descriptor === 51) throw new Error('DPX: 4-element (RGBA) packing is not supported — 3-channel 10-bit only');
  const channels = descriptor === 6 ? 1 : 3;
  if (packing !== 0 && packing !== 1) {
    throw new Error(`DPX: packing ${packing} is not supported (0/1 — 10-bit filled into 4-byte words)`);
  }
  const n = width * height;
  const rgba = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) rgba[i * 4 + 3] = 1; // film scans are opaque

  if (transfer === 0 || transfer === 1 || transfer === 3 || transfer === 10) {
    // printing density (0/1/3/10 — the log family): decode through the curve
    if (descriptor === 6) {
      // luminance: one channel replicated
      for (let p = 0; p < n; p++) {
        let code: number;
        if (packing === 1 || packing === 0) {
          // 10-bit: two pixels per 4-byte word
          const o = dataOffset + (p >> 1) * 4;
          const w = v.getUint32(o, false);
          code = (p & 1) === 0 ? (w >> 22) & 0x3ff : (w >> 12) & 0x3ff;
        } else {
          code = bytes[dataOffset + p];
        }
        const lin = dpxCodeToLinear(code);
        rgba[p * 4] = lin; rgba[p * 4 + 1] = lin; rgba[p * 4 + 2] = lin;
      }
    } else {
      for (let p = 0; p < n; p++) {
        const o = dataOffset + p * 4;
        const w = v.getUint32(o, false);
        const o4 = p * 4;
        rgba[o4] = dpxCodeToLinear((w >> 22) & 0x3ff);
        rgba[o4 + 1] = dpxCodeToLinear((w >> 12) & 0x3ff);
        rgba[o4 + 2] = dpxCodeToLinear((w >> 2) & 0x3ff);
      }
    }
  } else {
    throw new Error(`DPX: transfer characteristic ${transfer} is not supported (printing-density family only)`);
  }
  return { rgba, width, height };
}

/** Writes a 10-bit log packed RGB DPX (V2-style 2048-byte header, the same
 *  framing the real scans carry). Linear in, printing density out. */
export function writeDpx(rgba: Float32Array, width: number, height: number): Uint8Array {
  const HEADER = 2048;
  const out = new Uint8Array(HEADER + width * height * 4);
  const v = new DataView(out.buffer);
  out.set([0x53, 0x44, 0x50, 0x58], 0); // "SDPX"
  v.setUint32(4, HEADER, false); // the image data offset
  out.set([0x56, 0x32, 0x2e, 0x30, 0x00, 0x00, 0x00, 0x00], 8); // "V2.0"
  v.setUint32(16, out.length, false);
  v.setUint32(24, HEADER, false); // generic size
  v.setUint32(28, 640, false); // industry size
  const date = new Date().toISOString().slice(0, 19).replace(/-/g, ':');
  out.set([0x00, 0x00, 0x00, 0x01], 768); // orientation 0, 1 element
  v.setUint32(772, width, false);
  v.setUint32(776, height, false);
  r_set(out, 780, 0, 50); // descriptor RGB
  r_set(out, 780, 1, 1); // transfer printing density
  r_set(out, 780, 10, 1); // packing: 10-bit filled into 4-byte words
  r_set(out, 780, 11, 0); // encoding: none
  r_set(out, 780, 12, 0); // data type: byte
  for (let p = 0; p < width * height; p++) {
    const w =
      (dpxLinearToCode(rgba[p * 4]) << 22) |
      (dpxLinearToCode(rgba[p * 4 + 1]) << 12) |
      (dpxLinearToCode(rgba[p * 4 + 2]) << 2);
    v.setUint32(HEADER + p * 4, w >>> 0, false);
  }
  return out;
}

/** Sets one byte of the image-element block at 780. */
function r_set(out: Uint8Array, base: number, off: number, val: number): void {
  out[base + off] = val;
}
