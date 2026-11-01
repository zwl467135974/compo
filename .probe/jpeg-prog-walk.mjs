/**
 * jpeg-prog-walk — walks a progressive JPEG's scans with a jdphuff.c-mirror
 * entropy reader, reporting the first point where the stream desyncs from
 * the scan structure (block/MCU counts, EOB runs, marker alignment).
 * Diagnostic for the corpus encoder; reads nothing but the bytes.
 *
 * Run: node .probe/jpeg-prog-walk.mjs <file.jpg>
 */
import { readFileSync } from 'node:fs';

const buf = readFileSync(process.argv[2]);
let i = 2;
const quants = new Map();
const dcs = new Map(), acs = new Map();
let frame = null;
let ri = 0;
const scans = [];
while (i + 1 < buf.length) {
  if (buf[i] !== 0xff) { i++; continue; }
  const m = buf[i + 1];
  if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
  if (m === 0xd9) break;
  const len = buf.readUInt16BE(i + 2);
  if (m === 0xdb) {
    let p = i + 4;
    while (p < i + 2 + len) {
      const id = buf[p] & 15;
      const n = (buf[p] & 0xf0) === 0 ? 64 : 256;
      p++;
      quants.set(id, Array.from(buf.subarray(p, p + n)));
      p += n;
    }
  } else if (m === 0xc2 || m === 0xc0) {
    frame = {
      prog: m === 0xc2,
      h: buf.readUInt16BE(i + 5),
      w: buf.readUInt16BE(i + 7),
      n: buf[i + 9],
      comps: [],
    };
    for (let c = 0; c < frame.n; c++) {
      const o = i + 10 + c * 3;
      frame.comps.push({ id: buf[o], h: buf[o + 1] >> 4, v: buf[o + 1] & 15, tq: buf[o + 2] });
    }
  } else if (m === 0xc4) {
    let p = i + 4;
    while (p < i + 2 + len) {
      const tc = buf[p] >> 4, th = buf[p] & 15;
      const bits = Array.from(buf.subarray(p + 1, p + 17));
      let total = bits.reduce((a, b) => a + b, 0);
      const vals = Array.from(buf.subarray(p + 17, p + 17 + total));
      (tc === 0 ? dcs : acs).set(th, { bits, vals });
      p += 17 + total;
    }
  } else if (m === 0xdd) {
    ri = buf.readUInt16BE(i + 4);
  } else if (m === 0xda) {
    const ns = buf[i + 4];
    const comps = [];
    for (let c = 0; c < ns; c++) {
      const o = i + 5 + c * 2;
      comps.push({ cs: buf[o], td: buf[o + 1] >> 4, ta: buf[o + 1] & 15 });
    }
    const o = i + 5 + ns * 2;
    scans.push({ comps, ss: buf[o], se: buf[o + 1], ah: buf[o + 2] >> 4, al: buf[o + 2] & 15, dataStart: i + 2 + len });
  }
  i += 2 + len;
}
if (!frame.prog) { console.log('not progressive'); process.exit(0); }

// derived table: bits/vals → decoder maps (jpeg_make_d_derived_tbl)
function derive(t) {
  const mincode = new Array(18).fill(-1);
  const valoffset = new Array(18).fill(0);
  let code = 0, k = 0;
  for (let l = 1; l <= 16; l++) {
    if (t.bits[l]) {
      valoffset[l] = k - code;
      for (let x = 0; x < t.bits[l]; x++) { code++; k++; }
      mincode[l] = code - 1;
    }
    code <<= 1;
  }
  return { mincode, valoffset, vals: t.vals };
}

const hmax = Math.max(...frame.comps.map((c) => c.h));
const vmax = Math.max(...frame.comps.map((c) => c.v));
const mcusX = Math.ceil(frame.w / (hmax * 8));
const mcusY = Math.ceil(frame.h / (vmax * 8));
for (const c of frame.comps) {
  c.wib = Math.ceil(frame.w * c.h / hmax / 8);
  c.hib = Math.ceil(frame.h * c.v / vmax / 8);
}
console.log(`frame ${frame.w}x${frame.h} comps ${frame.n} MCU grid ${mcusX}x${mcusY}, ${scans.length} scans, DRI ${ri}`);

// bit reader over one scan segment, marker-aware
class Br {
  constructor(start) {
    this.p = start;
    this.buf = 0; this.n = 0; this.marker = 0;
  }
  fill() {
    while (this.n < 25) {
      if (this.marker) { this.buf <<= 25 - this.n; this.n = 25; break; }
      if (this.p >= buf.length) { this.marker = 0xd9; this.buf <<= 25 - this.n; this.n = 25; break; }
      let c = buf[this.p];
      if (c === 0xff) {
        let q = this.p + 1;
        while (q < buf.length && buf[q] === 0xff) q++;
        const c2 = q < buf.length ? buf[q] : 0xd9;
        if (c2 === 0) { this.p = q + 1; c = 0xff; }
        else { this.marker = c2; this.p = q; this.buf <<= 25 - this.n; this.n = 25; break; }
      } else this.p++;
      this.buf = (this.buf << 8) | c;
      this.n += 8;
    }
  }
  get(k) { this.fill(); const v = (this.buf >>> (this.n - k)) & ((1 << k) - 1); this.n -= k; return v; }
  huff(t) {
    const d = derive(t);
    this.fill();
    let code = 0;
    let l = 1;
    for (;;) {
      code = (code << 1) | this.get(1);
      if (l > 16) throw new Error('bad huffman code (ran past len 16)');
      if (d.mincode[l] >= 0 && code <= d.mincode[l]) return d.vals[code + d.valoffset[l]];
      l++;
    }
  }
}

let gS = Number(process.env.WSCAN ?? 0);
for (let s = 0; s < scans.length; s++) {
  const sc = scans[s];
  const br = new Br(sc.dataStart);
  const isDC = sc.ss === 0;
  const single = sc.comps.length === 1;
  let nMcus;
  if (single) {
    const comp = frame.comps.find((c) => c.id === sc.comps[0].cs);
    nMcus = comp.wib * comp.hib;
  } else nMcus = mcusX * mcusY;
  let eobrun = 0;
  let lastDc = [0, 0, 0, 0];
  let m = 0;
  try {
    for (; m < nMcus; m++) {
      if (isDC) {
        for (const csel of sc.comps) {
          const ci = frame.comps.findIndex((c) => c.id === csel.cs);
          if (sc.ah === 0) {
            const t = dcs.get(csel.td);
            if (!t) throw new Error(`scan ${s}: missing DC table ${csel.td}`);
            const sss = br.huff(t); if (s === gS) console.log(`  dc sym ${sss}`);
            if (sss) br.get(sss);
          } else {
            br.get(1);
          }
        }
      } else if (sc.ah === 0) {
        const csel = sc.comps[0];
        const t = acs.get(csel.ta);
        if (!t) throw new Error(`scan ${s}: missing AC table ${csel.ta}`);
        if (eobrun > 0) { eobrun--; continue; }
        let k = sc.ss;
        while (k <= sc.se) {
          const sym = br.huff(t); if (s === gS) console.log(`  ac1 sym ${sym.toString(16)} k=${k}`);
          const r = sym >> 4, sz = sym & 15;
          if (sz) {
            k += r;
            if (k > sc.se) throw new Error(`scan ${s} mcu ${m}: k=${k} > Se=${sc.se} (desync)`);
            br.get(sz);
            k++;
          } else if (r === 15) k += 16;
          else {
            eobrun = 1 << r;
            if (r) eobrun += br.get(r);
            eobrun--;
            break;
          }
        }
      } else {
        const csel = sc.comps[0];
        const t = acs.get(csel.ta);
        if (!t) throw new Error(`scan ${s}: missing AC table ${csel.ta}`);
        let k = sc.ss;
        if (eobrun === 0) {
          for (; k <= sc.se; k++) {
            const sym = br.huff(t);
            const r = sym >> 4, sz = sym & 15;
            let s;
            if (sz) {
              if (sz !== 1) throw new Error(`scan ${s} mcu ${m}: refinement size ${sz} != 1 (desync)`);
              s = br.get(1);
            } else {
              if (r !== 15) {
                eobrun = 1 << r;
                if (r) eobrun += br.get(r);
                break;
              }
              s = 0;
            }
            // walk over old coefs reading correction bits — we don't track
            // coefficient state, but bit-count integrity is what we probe:
            // read r+... we cannot know old-coef positions without state, so
            // refinement scans only check symbol/EOB structure here
            // real walk: V[] tracked globally for this scan
          if (!globalThis.V) globalThis.V = new Int16Array(64 * 64 * 64);
          const V = globalThis.V;
          const blk = Math.floor(m / 1); // one block per MCU
          loop2: for (;;) {
            if (k > sc.se) break;
            const pos = blk * 64 + NAT[globalThis.zz ? 0 : 0];
            break loop2;
          }
                  if (eobrun > 0) eobrun--;
      }
    }
    const note = br.marker ? `ends at marker 0x${br.marker.toString(16)} pos ${br.p}` : `ends mid-data pos ${br.p}`;
    console.log(`scan ${s}: ns=${sc.comps.length} Ss=${sc.ss} Se=${sc.se} Ah=${sc.ah} Al=${sc.al} — ${nMcus} MCUs, ${note}`);
    if (!br.marker) {
      // the next bytes must be a marker for the next SOS/EOI — if not, we
      // under-consumed (encoder emitted too much) or overshot
      let q = br.p;
      while (q + 1 < buf.length && buf[q] !== 0xff) q++;
      console.log(`  NOTE: next FF at ${q} (scan data may overrun by ${q - br.p} bytes)`);
    }
  } catch (e) {
    console.log(`scan ${s}: DESYNC at mcu ${m ?? "?"}/${nMcus} — ${e.message}`);
    break;
  }
}
