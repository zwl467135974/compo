/**
 * jpeg-corpus — builds the JPEG parity corpus (.probe/jpeg-corpus/) plus the
 * Skia reference decode (.probe/jpeg-corpus/skia-rgba/):
 *   - a real-world baseline file (Windows wallpaper)
 *   - @napi-rs/canvas encoder products (Skia's own encoder settings)
 *   - structural fixtures from a local encoder with full control: 4:4:4 /
 *     4:2:2 / 4:2:0 / 4:1:1 / grayscale / restart markers / odd edges /
 *     progressive (DC first+refine, spectral selection, successive
 *     approximation stepped 2→1→0, EOBn runs via a custom AC table)
 *
 * The encoder mirrors libjpeg-turbo's decoder bookkeeping (jdphuff.c) so the
 * progressive bytes are well-formed by construction. Validity-focused: any
 * DCT rounding is fine (the oracle decodes the bytes).
 *
 * Run: node .probe/jpeg-corpus.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(repo, '.probe', 'jpeg-corpus');
mkdirSync(OUT, { recursive: true });
mkdirSync(join(OUT, 'skia-rgba'), { recursive: true });

// ------------------------------------------------------------- patterns
function photoCanvas(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y++) {
    for (let gx = 0; gx < 6; gx++) {
      x.fillStyle = `rgb(${(y * 5 + gx * 47) % 256},${(y * 11 + gx * 83) % 256},${(y * 23 + gx * 17) % 256})`;
      x.fillRect(Math.floor((gx * w) / 6), y, Math.ceil(w / 6), 1);
    }
  }
  x.fillStyle = '#ffff00';
  x.fillRect(7, 11, 23, 19);
  const g = x.createRadialGradient(w * 0.7, h * 0.6, 2, w * 0.7, h * 0.6, Math.max(2, h * 0.4));
  g.addColorStop(0, '#ffffff');
  g.addColorStop(1, '#102030');
  x.fillStyle = g;
  x.fillRect(0, 0, w, h);
  return cv;
}

// --------------------------------------------------------- the encoder
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
const QLUM = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const QCHR = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

// standard Annex-K Huffman tables + a custom progressive AC table carrying
// EOBn symbols (real encoders use them; the sample tables cannot, so the
// decoder's EOB-run path needs this custom one exercised)
const T_DC_L = { bits: [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const T_DC_C = { bits: [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const T_AC_L = {
  bits: [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  vals: [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa],
};
const T_AC_C = {
  bits: [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  vals: [0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa],
};
// custom progressive AC table: EOB0/2/4/8, ZRL, every (run ≤ 4) × (size
// 1..6) combo — scans use bands ≤ 5 positions wide, so runs stay ≤ 4 and
// (clamped ±255 coefficients, coded first at Al=2) sizes stay ≤ 6
const T_AC_P = (() => {
  const vals = [];
  for (let run = 0; run <= 4; run++) for (let sz = 1; sz <= 6; sz++) vals.push((run << 4) | sz);
  vals.push(0x00, 0x10, 0x20, 0x30, 0xF0); // EOB runs + ZRL
  // 35 symbols; lengths chosen so the Kraft sum stays ≤ 1 (the naive
  // 1,2,4,8,20 oversubscribes — len-6 codes would collide with len-4 prefixes)
  return { bits: [0, 0, 1, 1, 2, 4, 8, 16, 3, 0, 0, 0, 0, 0, 0, 0, 0], vals };
})();

function buildCodes(t) {
  const codes = new Map(); // symbol -> [len, code]
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < t.bits[len]; i++) {
      codes.set(t.vals[k], [len, code]);
      code++;
      k++;
    }
    code <<= 1;
  }
  return codes;
}
const CODES = new Map([
  ['dcL', buildCodes(T_DC_L)], ['dcC', buildCodes(T_DC_C)],
  ['acL', buildCodes(T_AC_L)], ['acC', buildCodes(T_AC_C)], ['acP', buildCodes(T_AC_P)],
]);
const emitSym = (bw, table, sym) => {
  const c = CODES.get(table).get(sym);
  if (!c) throw new Error('huffman symbol 0x' + sym.toString(16) + ' not in table ' + table);
  bw.put(c[1], c[0]);
};

class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.n = 0; }
  put(code, len) {
    this.acc = (this.acc << len) | (code >>> 0);
    this.n += len;
    while (this.n >= 8) {
      this.n -= 8;
      const b = (this.acc >>> this.n) & 0xff;
      this.bytes.push(b);
      if (b === 0xff) this.bytes.push(0); // byte stuffing
    }
  }
  flushToMarker() {
    if (this.n > 0) {
      const b = ((this.acc << (8 - this.n)) | ((1 << (8 - this.n)) - 1)) & 0xff;
      this.bytes.push(b);
      if (b === 0xff) this.bytes.push(0);
      this.n = 0;
    }
  }
}

const cat = (v) => (v === 0 ? 0 : 32 - Math.clz32(Math.abs(v)));

function fdct8x8(block) {
  const out = new Float64Array(64);
  const tmp = new Float64Array(64);
  const C = (u) => (u === 0 ? Math.SQRT1_2 : 1);
  for (let y = 0; y < 8; y++)
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let x = 0; x < 8; x++) s += block[y * 8 + x] * Math.cos((2 * x + 1) * u * Math.PI / 16);
      tmp[y * 8 + u] = 0.5 * C(u) * s;
    }
  for (let u = 0; u < 8; u++)
    for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let y = 0; y < 8; y++) s += tmp[y * 8 + u] * Math.cos((2 * y + 1) * v * Math.PI / 16);
      out[v * 8 + u] = 0.5 * C(v) * s;
    }
  return out;
}

/** rgba + dims → jpeg bytes. comps: [{h,v}] luma-first (1 or 3 entries).
 *  opts: { progressive, restart, qscale } */
function encodeJpeg(rgba, w, h, comps, opts = {}) {
  const ncomp = comps.length;
  const hmax = Math.max(...comps.map((c) => c.h));
  const vmax = Math.max(...comps.map((c) => c.v));
  const mcusX = Math.ceil(w / (hmax * 8));
  const mcusY = Math.ceil(h / (vmax * 8));
  const qscale = opts.qscale ?? 1;

  // per-component quantized coefficient planes (useful blocks only; edge
  // MCUs re-read the last real block — the stream MUST carry a full MCU's
  // worth of blocks or the decoder desyncs). AC clamped to ±255 so the
  // custom progressive table covers the sizes.
  const planes = comps.map((c, ci) => {
    const pw = Math.ceil((w * c.h / hmax) / 8);
    const ph = Math.ceil((h * c.v / vmax) / 8);
    const plane = new Int16Array(pw * ph * 64);
    const sample = (x, y) => {
      const sx0 = Math.floor((x * w) / pw), sy0 = Math.floor((y * h) / ph);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * w) / pw));
      const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * h) / ph));
      let Y = 0, Cb = 0, Cr = 0, n = 0;
      for (let yy = sy0; yy < Math.min(sy1, h); yy++)
        for (let xx = sx0; xx < Math.min(sx1, w); xx++) {
          const p = (yy * w + xx) * 4;
          const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
          Y += 0.299 * r + 0.587 * g + 0.114 * b;
          Cb += -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
          Cr += 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
          n++;
        }
      n = Math.max(1, n);
      return [Y / n - 128, Cb / n - 128, Cr / n - 128][ci];
    };
    const q = (ci === 0 ? QLUM : QCHR).map((v) => Math.min(255, v * qscale));
    for (let by = 0; by < ph; by++)
      for (let bx = 0; bx < pw; bx++) {
        const blk = new Float64Array(64);
        for (let y = 0; y < 8; y++)
          for (let x = 0; x < 8; x++) blk[y * 8 + x] = sample(bx * 8 + x, by * 8 + y);
        const F = fdct8x8(blk);
        for (let i = 0; i < 64; i++) {
          let v = Math.round(F[ZIGZAG[i]] / q[i]);
          v = Math.max(-2047, Math.min(i === 0 ? 2047 : 255, v));
          plane[(by * pw + bx) * 64 + i] = v;
        }
      }
    if (process.env.DBG2) console.error(`coef c${ci} blk0..2:`, Array.from(plane.slice(0, 3 * 64)).join(" "));
    return { plane, pw, ph, ...c };
  });
  // block base offset with edge clamping (dummy MCU blocks reuse the last real block)
  const base = (p, bx, by) => (Math.min(by, p.ph - 1) * p.pw + Math.min(bx, p.pw - 1)) * 64;

  const out = [];
  const byte = (v) => out.push(v & 0xff);
  const w16 = (v) => { byte(v >> 8); byte(v); };
  const marker = (m, payload) => {
    byte(0xff); byte(m);
    if (payload !== undefined) { w16(payload.length + 2); for (const p of payload) byte(p); }
  };

  byte(0xff); byte(0xd8);
  marker(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]); // APP0 JFIF
  const nTables = ncomp === 1 ? 1 : 2;
  for (let t = 0; t < nTables; t++) {
    marker(0xdb, [t, ...(t === 0 ? QLUM : QCHR).map((v) => Math.min(255, v * qscale))]);
  }
  marker(opts.progressive ? 0xc2 : 0xc0,
    [8, h >> 8, h & 0xff, w >> 8, w & 0xff, ncomp, ...planes.flatMap((p, i) => [i + 1, (p.h << 4) | p.v, i === 0 ? 0 : 1])]);
  const emitHuff = (id, t) => marker(0xc4, [id, ...t.bits.slice(1), ...t.vals]);
  const progTables = opts.progressive;
  emitHuff(0x00, T_DC_L);
  if (nTables === 2) emitHuff(0x01, T_DC_C);
  if (nTables === 2) {
    if (progTables) { emitHuff(0x10, T_AC_P); emitHuff(0x11, T_AC_P); }
    else { emitHuff(0x10, T_AC_L); emitHuff(0x11, T_AC_C); }
  } else {
    emitHuff(0x10, progTables ? T_AC_P : T_AC_L);
  }
  if (opts.restart) marker(0xdd, [opts.restart >> 8, opts.restart & 0xff]); // DRI: len 4, just Ri

  const bw = new BitWriter();
  const DBG = process.env.DBG;
  const DBG2 = process.env.DBG2;
  const emitBytes = () => { for (const v of bw.bytes) byte(v); bw.bytes.length = 0; };
  const dcTable = (ci) => (ci === 0 ? 'dcL' : 'dcC');
  const acTable = (ci) => (progTables ? 'acP' : ci === 0 ? 'acL' : 'acC');
  const magnitude = (v, s) => (v < 0 ? v + (1 << s) - 1 : v) & ((1 << s) - 1);

  const totalMcus = mcusX * mcusY;
  let mcuSeen = 0, rstNum = 0;
  const endMcu = (pred) => { // restart machinery (baseline) — predictors reset at RST
    mcuSeen++;
    if (opts.restart && mcuSeen % opts.restart === 0 && mcuSeen < totalMcus) {
      bw.flushToMarker(); emitBytes();
      byte(0xff); byte(0xd0 + (rstNum++ & 7));
      pred.fill(0);
    }
  };

  if (!opts.progressive) {
    // one interleaved scan (or the single-component scan for gray)
    marker(0xda, [ncomp, ...planes.map((_, i) => [i + 1, i === 0 ? 0x00 : 0x11]).flat(), 0, 63, 0]);
    const pred = new Array(ncomp).fill(0);
    for (let my = 0; my < mcusY; my++)
      for (let mx = 0; mx < mcusX; mx++) {
        for (let ci = 0; ci < ncomp; ci++) {
          const p = planes[ci];
          for (let v = 0; v < p.v; v++)
            for (let hh = 0; hh < p.h; hh++) {
              const b0 = base(p, mx * p.h + hh, my * p.v + v);
              const dT = dcTable(ci), aT = acTable(ci);
              const diff = p.plane[b0] - pred[ci];
              pred[ci] = p.plane[b0];
              const s = cat(diff);
              emitSym(bw, dT, s);
              if (s) bw.put(magnitude(diff, s), s);
              let run = 0;
              for (let k = 1; k < 64; k++) {
                const val = p.plane[b0 + k];
                if (val === 0) { run++; continue; }
                while (run > 15) { emitSym(bw, aT, 0xf0); run -= 16; }
                const sz = cat(val);
                emitSym(bw, aT, (run << 4) | sz);
                bw.put(magnitude(val, sz), sz);
                run = 0;
              }
              if (run > 0) emitSym(bw, aT, 0x00);
            }
        }
        endMcu(pred);
      }
    bw.flushToMarker(); emitBytes();
  } else {
    // ---- progressive, mirroring jdphuff.c's decoder bookkeeping
    // scan 1 — interleaved DC first (Al=1)
    marker(0xda, [ncomp, ...planes.map((_, i) => [i + 1, i === 0 ? 0x00 : 0x01]).flat(), 0, 0, 0x01]);
    {
      const pred = new Array(ncomp).fill(0);
      for (let my = 0; my < mcusY; my++)
        for (let mx = 0; mx < mcusX; mx++)
          for (let ci = 0; ci < ncomp; ci++) {
            const p = planes[ci];
            for (let v = 0; v < p.v; v++)
              for (let hh = 0; hh < p.h; hh++) {
                const b0 = base(p, mx * p.h + hh, my * p.v + v);
                const dc = p.plane[b0] >> 1; // point transform Al=1 (arithmetic)
                const diff = dc - pred[ci];
                pred[ci] = dc;
                const s = cat(diff);
                if (DBG && my === 0 && mx < 2) console.error(`enc dc0 ci=${ci} b=${b0 / 64} dc=${dc} diff=${diff} sym=${s} m=${s ? magnitude(diff, s) : 0} bw.n=${bw.n} bytes=${bw.bytes.length}`);
                emitSym(bw, dcTable(ci), s);
                if (s) bw.put(magnitude(diff, s), s);
              }
          }
      bw.flushToMarker(); emitBytes();
    }
    // scan 2 — DC refinement (Ah=1, Al=0): the low bit of each DC value
    marker(0xda, [ncomp, ...planes.map((_, i) => [i + 1, i === 0 ? 0x00 : 0x01]).flat(), 0, 0, 0x10]);
    for (let my = 0; my < mcusY; my++)
      for (let mx = 0; mx < mcusX; mx++)
        for (let ci = 0; ci < ncomp; ci++) {
          const p = planes[ci];
          for (let v = 0; v < p.v; v++)
            for (let hh = 0; hh < p.h; hh++) {
              const b0 = base(p, mx * p.h + hh, my * p.v + v);
              bw.put(p.plane[b0] & 1, 1);
            }
        }
    bw.flushToMarker(); emitBytes();

    // AC scans — non-interleaved (single component), stepped Al 2→1→0.
    // Bands are ≤ 5 positions wide, so run lengths stay ≤ 4 (every needed
    // symbol is in T_AC_P; ZRL never occurs).
    // AC point transforms operate on the ABSOLUTE value with the sign kept
    // separately (jcphuff COMPUTE_ABSVALUES_*); a JS arithmetic shift on the
    // signed coef floors toward -inf and disagrees for negative coefs
    const pt = (f, sh) => (f < 0 ? -(-f >> sh) : f >> sh); // sign · (|f| >> sh)
    const acFirst = (ci, ss, se, al) => {
      const p = planes[ci];
      const aT = acTable(ci);
      marker(0xda, [1, ci + 1, 0x10, ss, se, al]);
      const nBlocks = p.pw * p.ph;
      const empty = (i) => {
        const b0 = i * 64;
        for (let k = ss; k <= se; k++) if (pt(p.plane[b0 + k], al) !== 0) return false;
        return true;
      };
      // EOBn is consumed at the run's FIRST block — lookahead the run and
      // emit the symbol there, chunked ≤ 15 (the table carries r ≤ 3)
      const emitEobn = (n0) => {
        let r = 0;
        if (n0 >= 2) r = Math.min(3, 31 - Math.clz32(n0));
        if (DBG) console.error(`enc EOBn r=${r} n0=${n0}`); emitSym(bw, aT, r << 4);
        if (r) bw.put(n0 - (1 << r), r);
      };
      let b = 0;
      while (b < nBlocks) {
        if (empty(b)) {
          let s = 1;
          while (b + s < nBlocks && empty(b + s)) s++;
          while (s > 0) {
            const take = Math.min(15, s);
            emitEobn(take);
            s -= take;
            b += take;
          }
          continue;
        }
        const b0 = b * 64;
        let run = 0;
        for (let k = ss; k <= se; k++) {
          const v = pt(p.plane[b0 + k], al);
          if (v === 0) { run++; continue; }
          while (run > 15) { emitSym(bw, aT, 0xf0); run -= 16; }
          const sz = cat(v);
          if (DBG) console.error(`enc ac1 band=${ss}-${se} al=${al} blk=${b} sym=${((run << 4) | sz).toString(16).padStart(2, '0')} k=${k}`);
          emitSym(bw, aT, (run << 4) | sz);
          bw.put(magnitude(v, sz), sz);
          run = 0;
        }
        if (run > 0) emitSym(bw, aT, 0x00); // trailing zeros (no symbol if the band ended on the coef)
        b++;
      }
      bw.flushToMarker(); emitBytes();
    };
    const acRefine = (ci, ss, se, ah, al) => {
      const p = planes[ci];
      const aT = acTable(ci);
      marker(0xda, [1, ci + 1, 0x10, ss, se, (ah << 4) | al]);
      // decoder-visible state entering the scan: bits ≥ ah known
      // → sign * (|F| >> ah) << ah (magnitude truncation, NOT signed floor)
      const V = new Int16Array(p.pw * p.ph * 64);
      for (let b = 0; b < p.pw * p.ph; b++)
        for (let k = ss; k <= se; k++) {
          const f = p.plane[b * 64 + k];
          V[b * 64 + k] = pt(f, ah) << ah; // EXACT decoder state entering the scan
        }
      const nBlocks = p.pw * p.ph;
      const hasNewIn = (i) => {
        const b0 = i * 64;
        for (let k = ss; k <= se; k++) {
          const f = p.plane[b0 + k];
          if (V[b0 + k] === 0 && pt(f, al) !== 0) return true; // |F| ∈ [2^al, 2^ah)
        }
        return false;
      };
      const corrBits = (i) => { // one bit per old coef, in k order
        const bits = [];
        const b0 = i * 64;
        for (let k = ss; k <= se; k++) {
          const f = p.plane[b0 + k];
          if (V[b0 + k] !== 0) bits.push(((f < 0 ? -f : f) >> al) & 1);
        }
        return bits;
      };
      const emitEobn = (n0) => {
        let r = 0;
        if (n0 >= 2) r = Math.min(3, 31 - Math.clz32(n0));
        emitSym(bw, aT, r << 4);
        if (r) bw.put(n0 - (1 << r), r);
      };
      let b = 0;
      while (b < nBlocks) {
        if (!hasNewIn(b)) {
          // run of no-new blocks: the EOBn symbol is consumed at the FIRST
          // of them, then each run block's correction bits in order
          let s = 1;
          while (b + s < nBlocks && !hasNewIn(b + s)) s++;
          while (s > 0) {
            const take = Math.min(15, s);
            emitEobn(take);
            for (let i = 0; i < take; i++) for (const c of corrBits(b + i)) bw.put(c, 1);
            s -= take;
            b += take;
          }
          continue;
        }
        const b0 = b * 64;
        let pending = []; // correction bits owed to old coefs since the last symbol
        let r = 0;
        let lastNewK = -1;
        for (let k = ss; k <= se; k++) {
          const f = p.plane[b0 + k];
          if (V[b0 + k] !== 0) {
            // old coef: one correction bit = bit `al` of the final magnitude
            pending.push(((f < 0 ? -f : f) >> al) & 1);
          } else if (pt(f, al) !== 0) { // representable at this scan: |F| ∈ [2^al, 2^ah)
            // newly significant — the decoder reads the symbol + sign, then
            // the pending bits as its walk passes the old coefs, then places
            // (wire sign: 1 = positive — jcphuff.c signbits is (neg ? 0 : 1))
            if (DBG) console.error(`enc acr band=${ss}-${se} ah=${ah} al=${al} blk=${b} sym=${((r << 4) | 1).toString(16)} sign=${f < 0 ? 0 : 1} corr=[${pending.join('')}] k=${k}`);
            emitSym(bw, aT, (r << 4) | 1);
            bw.put(f < 0 ? 0 : 1, 1);
            for (const c of pending) bw.put(c, 1);
            pending = [];
            V[b0 + k] = f < 0 ? -(1 << al) : (1 << al);
            r = 0;
            lastNewK = k;
          } else {
            r++;
          }
        }
        if (lastNewK < se) {
          // positions remain after the last new coef → EOB0, then its bits
          if (DBG) console.error(`enc acr band=${ss}-${se} ah=${ah} al=${al} blk=${b} EOB0 corr=[${pending.join('')}]`);
          emitSym(bw, aT, 0x00);
          for (const c of pending) bw.put(c, 1);
        }
        // else: the band ended exactly on the new coefficient — no EOB
        b++;
      }
      bw.flushToMarker(); emitBytes();
    };
    const bands = [];
    const bandStep = Number(process.env.PROG_BAND_STEP ?? 5);
    const keep = Number(process.env.PROG_BAND_KEEP ?? 1); // keep every Kth band (legal: scripts needn't cover all coefs)
    // bands per comp capped at 10 (92 scans for color): the gate's oracle
    // (Skia's libjpeg wrapper) refuses progressive files past ~100 scans —
    // measured 92 decode / 101 blank; real-world scripts stay far below
    const bandMax = Number(process.env.PROG_BAND_MAX ?? 10);
    let kept = 0;
    for (let s = 1; s <= 63; s += bandStep) {
      if (kept++ % keep === 0) bands.push([s, Math.min(s + bandStep - 1, 63)]);
    }
    bands.length = Math.min(bands.length, bandMax);
    for (let ci = 0; ci < ncomp; ci++) {
      for (const [ss, se] of bands) {
        acFirst(ci, ss, se, 2);
        acRefine(ci, ss, se, 2, 1);
        acRefine(ci, ss, se, 1, 0);
      }
    }
  }
  byte(0xff); byte(0xd9);
  return Buffer.from(out);
}

// --------------------------------------------------------------- build
const cases = [
  ['struct-444', 64, 48, { comps: [{ h: 1, v: 1 }, { h: 1, v: 1 }, { h: 1, v: 1 }] }],
  ['struct-422', 64, 48, { comps: [{ h: 2, v: 1 }, { h: 1, v: 1 }, { h: 1, v: 1 }] }],
  ['struct-420', 64, 48, { comps: [{ h: 2, v: 2 }, { h: 1, v: 1 }, { h: 1, v: 1 }] }],
  ['struct-411', 64, 48, { comps: [{ h: 4, v: 1 }, { h: 1, v: 1 }, { h: 1, v: 1 }] }],
  ['struct-gray', 64, 48, { comps: [{ h: 1, v: 1 }] }],
  ['struct-420-restart', 64, 48, { comps: [{ h: 2, v: 2 }, { h: 1, v: 1 }, { h: 1, v: 1 }], restart: 3 }],
  ['struct-422-odd', 45, 37, { comps: [{ h: 2, v: 1 }, { h: 1, v: 1 }, { h: 1, v: 1 }] }],
  ['struct-422-dummy', 40, 48, { comps: [{ h: 2, v: 1 }, { h: 1, v: 1 }, { h: 1, v: 1 }] }], // last MCU column carries a dummy Y block
  ['struct-420-odd', 33, 25, { comps: [{ h: 2, v: 2 }, { h: 1, v: 1 }, { h: 1, v: 1 }] }],
  ['struct-444-prog', 64, 48, { comps: [{ h: 1, v: 1 }, { h: 1, v: 1 }, { h: 1, v: 1 }], progressive: true, qscale: 8 }],
  ['struct-420-prog', 64, 48, { comps: [{ h: 2, v: 2 }, { h: 1, v: 1 }, { h: 1, v: 1 }], progressive: true, qscale: 8 }],
  ['struct-gray-prog', 64, 48, { comps: [{ h: 1, v: 1 }], progressive: true, qscale: 8 }],
];

for (const [name, w, h, cfg] of cases) {
  const ctx = photoCanvas(w, h).getContext('2d');
  const rgba = ctx.getImageData(0, 0, w, h).data;
  writeFileSync(join(OUT, name + '.jpg'), encodeJpeg(rgba, w, h, cfg.comps, cfg));
}
for (const [name, q] of [['canvas-q92', 0.92], ['canvas-q50', 0.5]]) {
  writeFileSync(join(OUT, name + '.jpg'), photoCanvas(96, 72).toBuffer('image/jpeg', q));
}
try {
  copyFileSync('C:/Windows/Web/Wallpaper/ThemeA/img20.jpg', join(OUT, 'wall-theme.jpg'));
  console.log('wallpaper', statSync(join(OUT, 'wall-theme.jpg')).size, 'bytes');
} catch (e) { console.log('skip wallpaper:', e.message); }

// ------------------------------------------------- Skia reference decode
writeFileSync(join(OUT, 'decode-ref.cjs'), `
const { loadImage, createCanvas } = require('@napi-rs/canvas');
const fs = require('fs');
const dir = process.argv[2];
const join = (...p) => p.join('/');
(async () => {
  const meta = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jpg'))) {
    const img = await loadImage(join(dir, f));
    const c = createCanvas(img.width, img.height);
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    fs.writeFileSync(join(dir, 'skia-rgba', f.replace(/\\.jpg$/, '.rgba')), Buffer.from(x.getImageData(0, 0, img.width, img.height).data));
    meta.push({ f: f.replace(/\\.jpg$/, ''), w: img.width, h: img.height });
    console.log('decoded', f, img.width + 'x' + img.height);
  }
  fs.writeFileSync(join(dir, '..', 'skia-rgba', 'meta.json'), JSON.stringify(meta));
})().catch((e) => { console.error(e); process.exit(1); });
`);
const r = spawnSync('node', [join(OUT, 'decode-ref.cjs'), join(OUT)], { stdio: 'inherit' });
if (r.status !== 0) process.exit(1);
console.log('corpus ready');
