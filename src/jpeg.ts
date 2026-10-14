/**
 * A baseline JPEG encoder for CMYK — the Adobe CMYK flavor: APP14 marker
 * with transform 0 (components are CMYK, not YCCK; some readers — Skia
 * among them — ignore a transform-2 request, while every reader honors
 * plain CMYK). 4:4:4 sampling, standard Annex K tables. Photoshop and
 * InDesign read this shape directly, and it embeds in PDF as a DCTDecode
 * DeviceCMYK image without re-encoding.
 *
 * CMYK arrives as ink bytes (0 = no ink, 255 = solid). The Adobe
 * convention stores components inverted — 255 is no ink. Pure typed-array
 * code; Node and the browser editor both run it.
 */

/* ---- standard tables (JPEG Annex K, as libjpeg ships them) ---- */

const QUANT_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const QUANT_CHROMA = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
];

const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_LUMA_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_CHROMA_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const AC_LUMA_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];
const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119];
const AC_CHROMA_VALS = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

/** natural-order index of each zigzag position */
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
];

interface Huffman {
  /** value → (code, size); codes sized per the spec's BITS */
  codes: Uint32Array;
  sizes: Uint8Array;
}

function buildHuffman(bits: number[], values: number[]): Huffman {
  const codes = new Uint32Array(256).fill(0);
  const sizes = new Uint8Array(256);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) {
      codes[values[k]] = code;
      sizes[values[k]] = len;
      code++;
      k++;
    }
    code <<= 1;
  }
  return { codes, sizes };
}

class BitWriter {
  bytes: number[] = [];
  private acc = 0;
  private n = 0;

  write(value: number, size: number): void {
    if (size === 0) return;
    const v = size < 32 ? value & ((1 << size) - 1) : value >>> 0;
    this.acc = (this.acc << size) | v;
    this.n += size;
    while (this.n >= 8) {
      this.n -= 8;
      const byte = (this.acc >>> this.n) & 0xff;
      this.bytes.push(byte);
      if (byte === 0xff) this.bytes.push(0x00); // byte stuffing
    }
    this.acc &= (1 << this.n) - 1;
  }

  /** Pad the tail with 1s (the decoder treats that as fill) and finish. */
  finish(): void {
    if (this.n > 0) this.write((1 << (8 - this.n)) - 1, 8 - this.n);
  }
}

/** Scaled quant table for a libjpeg-style quality. */
function quantTable(base: number[], quality: number): Uint8Array {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  const out = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    out[i] = Math.min(255, Math.max(1, Math.floor((base[i] * scale + 50) / 100)));
  }
  return out;
}

/* Separable DCT-II with the JPEG coefficient scaling (α(0) = 1/(2√2),
 * α(u>0) = 1/2): rows then columns gives exactly F(u,v) as quantized. */
const COS = new Float64Array(64);
for (let u = 0; u < 8; u++) {
  for (let n = 0; n < 8; n++) COS[u * 8 + n] = Math.cos(((2 * n + 1) * u * Math.PI) / 16);
}
const ALPHA = new Float64Array(8).fill(0.5);
ALPHA[0] = 1 / (2 * Math.SQRT2);

function fdct(block: Float64Array): void {
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let x = 0; x < 8; x++) sum += block[y * 8 + x] * COS[u * 8 + x];
      tmp[y * 8 + u] = sum * ALPHA[u];
    }
  }
  for (let x = 0; x < 8; x++) {
    for (let v = 0; v < 8; v++) {
      let sum = 0;
      for (let y = 0; y < 8; y++) sum += tmp[y * 8 + x] * COS[v * 8 + y];
      block[v * 8 + x] = sum * ALPHA[v];
    }
  }
}

/** Encodes one quantized block's symbols (DC diff + AC run/level). */
function encodeBlock(coeffs: Int16Array, dc: Huffman, ac: Huffman, lastDC: number, w: BitWriter): number {
  const diff = coeffs[0] - lastDC;
  w.write(dc.codes[category(diff)], dc.sizes[category(diff)]);
  if (diff !== 0) w.write(positiveBits(diff, category(diff)), category(diff));
  let run = 0;
  for (let i = 1; i < 64; i++) {
    const v = coeffs[ZIGZAG[i]];
    if (v === 0) {
      run++;
      continue;
    }
    while (run > 15) {
      w.write(ac.codes[0xf0], ac.sizes[0xf0]); // ZRL: sixteen zeros
      run -= 16;
    }
    const s = category(v);
    const symbol = (run << 4) | s;
    w.write(ac.codes[symbol], ac.sizes[symbol]);
    w.write(positiveBits(v, s), s);
    run = 0;
  }
  if (run > 0) w.write(ac.codes[0x00], ac.sizes[0x00]); // EOB
  return coeffs[0];
}

function category(v: number): number {
  const a = v < 0 ? -v : v;
  return a === 0 ? 0 : 32 - Math.clz32(a);
}

/** The extra-bits payload for a DC/AC value: negatives are one below the
 *  category's base, which decodes back exactly. */
function positiveBits(v: number, size: number): number {
  return v >= 0 ? v : v + (1 << size) - 1;
}

/**
 * Encodes ink bytes (4 per pixel, 0 = no ink) as an Adobe YCCK JPEG.
 * @param quality 1..100, libjpeg's scale (default 90 ≈ Photoshop "High")
 */
export function encodeCmykJpeg(inks: Uint8Array, w: number, h: number, quality = 90): Uint8Array {
  const qy = quantTable(QUANT_LUMA, quality);
  const qc = quantTable(QUANT_CHROMA, quality);
  const dcY = buildHuffman(DC_LUMA_BITS, DC_LUMA_VALS);
  const acY = buildHuffman(AC_LUMA_BITS, AC_LUMA_VALS);
  const dcC = buildHuffman(DC_CHROMA_BITS, DC_CHROMA_VALS);
  const acC = buildHuffman(AC_CHROMA_BITS, AC_CHROMA_VALS);

  const out: number[] = [];
  const push = (...bytes: number[]): void => { out.push(...bytes); };
  const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0) & 0xff);

  // SOI + Adobe APP14 (transform 0 = CMYK components)
  push(0xff, 0xd8);
  const adobe = [...ascii('Adobe'), 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
  push(0xff, 0xee, 0x00, 14, ...adobe);

  // DQT (both tables in zigzag order)
  for (const [t, q] of [[0, qy], [1, qc]] as const) {
    push(0xff, 0xdb, 0x00, 67, t);
    for (let i = 0; i < 64; i++) push(q[ZIGZAG[i]]);
  }

  // SOF0: 4 components, all 1×1 (4:4:4); Y uses table 0, Cb/Cr/K table 1
  push(0xff, 0xc0, 0x00, 20, 8, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 4,
    1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 4, 0x11, 1);

  // DHT: the four standard tables
  const dht = (cls: number, id: number, bits: number[], vals: number[]): void => {
    const size = 2 + 1 + 16 + vals.length;
    push(0xff, 0xc4, (size >> 8) & 0xff, size & 0xff, (cls << 4) | id);
    for (const b of bits) push(b);
    push(...vals);
  };
  dht(0, 0, DC_LUMA_BITS, DC_LUMA_VALS);
  dht(1, 0, AC_LUMA_BITS, AC_LUMA_VALS);
  dht(0, 1, DC_CHROMA_BITS, DC_CHROMA_VALS);
  dht(1, 1, AC_CHROMA_BITS, AC_CHROMA_VALS);

  // SOS: Y on the luma tables, Cb/Cr/K on the chroma ones
  push(0xff, 0xda, 0x00, 14, 4, 1, 0x00, 2, 0x11, 3, 0x11, 4, 0x11, 0, 63, 0);

  // the entropy-coded scan
  const bw = new BitWriter();
  const block = new Float64Array(64);
  const coeffs = new Int16Array(64);
  const lastDC = [0, 0, 0, 0];
  for (let by = 0; by < h; by += 8) {
    for (let bx = 0; bx < w; bx += 8) {
      for (let comp = 0; comp < 4; comp++) {
        const table = comp === 0 ? qy : qc;
        for (let y = 0; y < 8; y++) {
          const sy = Math.min(h - 1, by + y);
          for (let x = 0; x < 8; x++) {
            const sx = Math.min(w - 1, bx + x);
            const i = (sy * w + sx) * 4;
            // Adobe stores components inverted (255 = no ink); the inverted
            // CMY triple is the RGB the YCCK transform runs on
            // Adobe stores every component inverted (255 = no ink)
            const sample = 255 - inks[i + comp];
            block[y * 8 + x] = sample - 128;
          }
        }
        fdct(block);
        for (let i = 0; i < 64; i++) {
          coeffs[i] = Math.round(block[i] / table[i]);
        }
        lastDC[comp] = encodeBlock(
          coeffs,
          comp === 0 ? dcY : dcC,
          comp === 0 ? acY : acC,
          lastDC[comp],
          bw,
        );
      }
    }
  }
  bw.finish();
  // assemble without spreading the (possibly multi-MB) scan: markers, scan, EOI
  const head = Uint8Array.from(out);
  const all = new Uint8Array(head.length + bw.bytes.length + 2);
  all.set(head, 0);
  for (let i = 0; i < bw.bytes.length; i++) all[head.length + i] = bw.bytes[i];
  all[all.length - 2] = 0xff;
  all[all.length - 1] = 0xd9;
  return all;
}
