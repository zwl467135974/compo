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
  if (m === 0x00) { i += 2; continue; } // FF/00 stuffing inside entropy data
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
      // counts are 16 bytes for lengths 1..16; prepend a dummy so bits[l]
      // is the count for length l (derive() indexes bits[1..16])
      const bits = [0, ...Array.from(buf.subarray(p + 1, p + 17))];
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

let gS = Number(process.env.WSCAN ?? -1);
// Cross-scan coefficient state, zigzag domain, per component:
// coef[ci] = Int16Array(wib * hib * 64). Needed because AC-refine correction
// bits land on the nonzero coefficients the EARLIER scans left behind — the
// walk cannot count bits without modeling that state (exactly what jdphuff's
// decoder does). Reconstructing it from the stream alone validates the
// encoder end-to-end.
const coef = frame.comps.map((c) => new Int16Array(c.wib * c.hib * 64));
const huffExtend = (v, s) => (v < (1 << (s - 1)) ? v + (-1 << s) + 1 : v);
const enc = process.env.WSTATE; // per-scan state dumps for the diff harness
let encOut = null, encScan = 0;
if (enc) { encOut = []; }
for (let s = 0; s < scans.length; s++) {
  const sc = scans[s];
  const br = new Br(sc.dataStart);
  const isDC = sc.ss === 0;
  const single = sc.comps.length === 1;
  const sci = single ? frame.comps.findIndex((c) => c.id === sc.comps[0].cs) : -1;
  let nMcus;
  if (single) nMcus = frame.comps[sci].wib * frame.comps[sci].hib;
  else nMcus = mcusX * mcusY;
  let eobrun = 0;
  let m = 0; // block/scan unit counter, hoisted for the catch reporter
  const pred = [0, 0, 0, 0];
  const log = (...a) => { if (s === gS) console.log(...a); };
  log(`  scan start ${sc.dataStart} first bytes ${buf[sc.dataStart]?.toString(16)} ${buf[sc.dataStart + 1]?.toString(16)} comps ${JSON.stringify(sc.comps)}`);
  // block index of MCU m's v-th/h-th block of comp ci (interleaved scans)
  const blkOf = (m, ci, hh, vv) => {
    const c = frame.comps[ci];
    const mx = m % mcusX, my = Math.floor(m / mcusX);
    return (my * c.v + vv) * c.wib + mx * c.h + hh;
  };
  try {
    for (m = 0; m < nMcus; m++) {
      if (isDC) {
        for (let n = 0; n < sc.comps.length; n++) {
          const csel = sc.comps[n];
          const ci = frame.comps.findIndex((c) => c.id === csel.cs);
          const c = frame.comps[ci];
          for (let vv = 0; vv < c.v; vv++)
            for (let hh = 0; hh < c.h; hh++) {
              const b = blkOf(m, ci, hh, vv);
              if (sc.ah === 0) {
                const t = dcs.get(csel.td);
                if (!t) throw new Error(`scan ${s}: missing DC table ${csel.td}`);
                const sym = br.huff(t);
                let v = 0;
                if (sym) v = huffExtend(br.get(sym), sym);
                pred[n] += v;
                coef[ci][b * 64] = pred[n] << sc.al;
                log(`  dc blk ${b} sym ${sym} v ${v} pred ${pred[n]}`);
              } else {
                coef[ci][b * 64] |= br.get(1) << sc.al;
              }
            }
        }
      } else if (sc.ah === 0) {
        // decode_mcu_AC_first
        const csel = sc.comps[0];
        const t = acs.get(csel.ta);
        if (!t) throw new Error(`scan ${s}: missing AC table ${csel.ta}`);
        const V = coef[sci];
        if (eobrun > 0) { eobrun--; continue; }
        let k = sc.ss;
        while (k <= sc.se) {
          const sym = br.huff(t);
          const r = sym >> 4, sz = sym & 15;
          log(`  ac1 blk ${m} sym ${sym.toString(16)} k=${k}`);
          if (sz) {
            k += r;
            if (k > sc.se) throw new Error(`scan ${s} mcu ${m}: k=${k} > Se=${sc.se} (desync)`);
            V[m * 64 + k] = huffExtend(br.get(sz), sz) << sc.al;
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
        // decode_mcu_AC_refine — the jdphuff.c mirror (correction bits on
        // old coefs; sign bit 1 = positive; nonzero coefs never consume r)
        const csel = sc.comps[0];
        const t = acs.get(csel.ta);
        if (!t) throw new Error(`scan ${s}: missing AC table ${csel.ta}`);
        const V = coef[sci];
        const p1 = 1 << sc.al, m1 = -1 << sc.al;
        let k = sc.ss;
        if (eobrun === 0) {
          for (; k <= sc.se; k++) {
            const sym = br.huff(t);
            log(`  acr blk ${m} sym ${sym.toString(16)} k=${k}`);
            let r = sym >> 4, sz = sym & 15;
            let nv;
            if (sz) {
              if (sz !== 1) throw new Error(`scan ${s} mcu ${m}: refinement size ${sz} != 1 (desync)`);
              nv = br.get(1) ? p1 : m1;
            } else if (r !== 15) {
              eobrun = 1 << r;
              if (r) eobrun += br.get(r);
              log(`  acr blk ${m} EOBn r=${r} run=${eobrun} k=${k}`);
              break;
            } else nv = 0; // ZRL
            const corrLog = [];
            do {
              const v = V[m * 64 + k];
              if (v !== 0) {
                const b1 = br.get(1);
                corrLog.push(b1);
                if (b1 && (v & p1) === 0) V[m * 64 + k] = v >= 0 ? v + p1 : v + m1;
              } else {
                if (--r < 0) break;
              }
              k++;
            } while (k <= sc.se);
            if (corrLog.length) log(`  acr blk ${m} corr [${corrLog.join('')}]`);
            if (sz) V[m * 64 + k] = nv;
          }
        }
        if (eobrun > 0) {
          for (; k <= sc.se; k++) {
            const v = V[m * 64 + k];
            if (v !== 0 && br.get(1) && (v & p1) === 0) V[m * 64 + k] = v >= 0 ? v + p1 : v + m1;
          }
          eobrun--;
        }
      }
    }
    if (encOut) encOut.push(coef.map((a) => Array.from(a)));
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
    process.exitCode = 1;
    break;
  }
}
if (encOut) {
  // WSTATE=<file>: dump the reconstructed per-scan coefficient state as JSON
  // for the harness that diffs it against the decoder's per-scan state.
  const { writeFileSync } = await import('node:fs');
  writeFileSync(enc, JSON.stringify(encOut));
}
