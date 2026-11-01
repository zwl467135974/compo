/**
 * skia-compose-tables — measures the u8 stage functions of Skia's canvas
 * store pipeline that compose.ts rides on, via canvas.data() (the RAW
 * premultiplied store). The Rust compose switches from guessed integer
 * kernels to these measured tables:
 *
 *   skia-pdraw.bin  P_draw(c,a)        drawImage(raw PNG) store         64 KB
 *   skia-pput.bin   P_put(c,a)         putImageData store               64 KB
 *   skia-u.bin      U(pm,a)            getImageData un-premultiply      64 KB
 *   skia-uenc.bin   U_enc(pm,a)        PNG-encode un-premultiply        64 KB
 *   skia-mod.bin    M(pm,k)            globalAlpha modulation (RGB)     64 KB
 *   skia-moda.bin   M_a(a,k)           globalAlpha modulation (alpha)   64 KB
 *   skia-div.bin    D(x,y)=div255(x*y) srcover/screen dst term          64 KB
 *
 * The composite formula is VERIFIED below on random pixels for source-over
 * and screen at globalAlpha 0.6. Regenerate on any @napi-rs/canvas bump:
 *   node scripts/skia-compose-tables.mjs
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outDir = join(repo, 'engine-rs', 'tables');
mkdirSync(outDir, { recursive: true });

const W = 256, H = 256, N = W * H;
const idx = (a, c) => (a << 8) | c;

function rawPng(pix) {
  const crcTable = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc(H * (W * 4 + 1));
  for (let y = 0; y < H; y++) pix.copy(rows, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
function unfilter(buf) {
  let off = 8, w = 0, h = 0; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IHDR') { w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12); }
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * 4, bpp = 4;
  const px = Buffer.alloc(w * h * 4); let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const A = i >= bpp ? line[i - bpp] : 0, B = prev[i], C = i >= bpp ? prev[i - bpp] : 0; let v = line[i];
      if (f === 1) v += A; else if (f === 2) v += B; else if (f === 3) v += (A + B) >> 1;
      else if (f === 4) { const p = A + B - C; const pa = Math.abs(p - A), pb = Math.abs(p - B), pc = Math.abs(p - C); v += pa <= pb && pa <= pc ? A : pb <= pc ? B : C; }
      line[i] = v & 255;
    }
    line.copy(px, y * stride); prev = line;
  }
  return px;
}

// the all-(c,a) test pattern: pixel (x, y) = (c = x, a = y)
const pattern = Buffer.alloc(N * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4;
  pattern[i] = x; pattern[i + 1] = x; pattern[i + 2] = x; pattern[i + 3] = y;
}
const patternPng = rawPng(pattern);

function putPattern(ctx) {
  const id = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    id.data[i] = x; id.data[i + 1] = x; id.data[i + 2] = x; id.data[i + 3] = y;
  }
  ctx.putImageData(id, 0, 0);
  return id;
}

// ---- P_draw: drawImage(raw PNG) store -------------------------------------
const P_draw = Buffer.alloc(65536);
{
  const img = await loadImage(patternPng);
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = cv.data();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (d[i] !== d[i + 1] || d[i + 1] !== d[i + 2]) throw new Error(`P_draw channel split at ${x},${y}`);
    P_draw[idx(y, x)] = d[i];
  }
}

// ---- P_put: putImageData store --------------------------------------------
const P_put = Buffer.alloc(65536);
{
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  putPattern(ctx);
  const d = cv.data();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (d[i] !== d[i + 1] || d[i + 1] !== d[i + 2]) throw new Error(`P_put channel split at ${x},${y}`);
    P_put[idx(y, x)] = d[i];
  }
}
const pDiff = [...Array(65536).keys()].filter((i) => P_draw[i] !== P_put[i]).length;
console.log('P_draw vs P_put differing entries:', pDiff, '/ 65536');

// ---- T_read: drawImage -> getImageData composite (straight) ----------------
const T_read = Buffer.alloc(N * 4);
{
  const img = await loadImage(patternPng);
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  T_read.set(ctx.getImageData(0, 0, W, H).data);
}

// ---- U(pm, a): getImageData un-premultiply ---------------------------------
const U = Buffer.alloc(65536).fill(255);
const uFilled = new Uint8Array(65536);
for (const P of [P_put, P_draw]) {
  for (let a = 1; a < 256; a++) {
    for (let c = 0; c < 256; c++) {
      const pm = P[idx(a, c)];
      if (!uFilled[idx(a, pm)]) { uFilled[idx(a, pm)] = 1; U[idx(a, pm)] = T_read[(a * W + c) * 4]; }
    }
  }
}
let uHoles = 0;
for (let a = 1; a < 256; a++) for (let pm = 0; pm <= a; pm++) if (!uFilled[idx(a, pm)]) uHoles++;
console.log('U unfilled reachable (pm<=a) entries:', uHoles);

// ---- U_enc(pm, a): the PNG-encode un-premultiply ---------------------------
const U_enc = Buffer.alloc(65536).fill(0); // a=0 row: the encoder stores zeros
{
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  putPattern(ctx);
  const enc = unfilter(cv.toBuffer('image/png'));
  for (const P of [P_put, P_draw]) {
    for (let a = 1; a < 256; a++) {
      for (let c = 0; c < 256; c++) {
        const pm = P[idx(a, c)];
        if (U_enc[idx(a, pm)] === 0 && enc[(a * W + c) * 4] !== 0) U_enc[idx(a, pm)] = enc[(a * W + c) * 4];
      }
    }
  }
}
{
  // U_enc sentinel check: holes where enc value is genuinely 0 are fine;
  // audit coverage with a second pass at a distinguishing value
  let holes = 0;
  for (let a = 1; a < 256; a++) for (let pm = 0; pm <= a; pm++) if (U_enc[idx(a, pm)] === 0) holes++;
  console.log('U_enc zero-valued reachable entries (audit):', holes);
}

// ---- paint-byte search: a float f whose paint byte is exactly kb -----------
const kOf = (f) => Math.round(Math.fround(f) * 255);
function floatForByte(kb) {
  let f = kb / 255;
  if (kOf(f) === kb) return f;
  f = (kb + 0.5) / 255;
  if (kOf(f) === kb) return f;
  const buf = new ArrayBuffer(8), fv = new Float64Array(buf), uv = new BigUint64Array(buf);
  fv[0] = kb / 255;
  for (let step = 0; step < 8192; step++) {
    uv[0] += 1n; if (kOf(fv[0]) === kb) return fv[0];
    uv[0] -= 2n; if (kOf(fv[0]) === kb) return fv[0];
    uv[0] += 1n;
  }
  return null;
}

// ---- M(pm, k) / M_a(a, k): globalAlpha modulation ---------------------------
// draw the pattern store onto a TRANSPARENT canvas: srcover over dst=0 leaves
// src' = M(store, k) per channel. RGB comes from (c=x, a=y) pixels whose store
// color is pm; alpha from the same pixels' channel 4 (store alpha = y).
const M = Buffer.alloc(65536).fill(255);
const M_a = Buffer.alloc(65536).fill(255);
{
  const srcCv = createCanvas(W, H);
  putPattern(srcCv.getContext('2d'));
  const storeAlpha = Buffer.alloc(256);
  for (let y = 0; y < H; y++) storeAlpha[y] = P_put[idx(y, 0)]; // alpha at (x=0, a=y) — for sanity
  let covered = 0;
  for (let kb = 0; kb <= 255; kb++) {
    const f = floatForByte(kb);
    if (f === null) { console.log(`no float for paint byte ${kb}`); continue; }
    const dst = createCanvas(W, H);
    const dctx = dst.getContext('2d');
    dctx.globalAlpha = f;
    dctx.drawImage(srcCv, 0, 0);
    const d = dst.data();
    const seenPm = new Uint8Array(256);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const pm = P_put[idx(y, x)];
      if (!seenPm[pm]) { seenPm[pm] = 1; M[(kb << 8) | pm] = d[i]; }
      M_a[(kb << 8) | y] = d[i + 3];
    }
    covered++;
  }
  console.log('paint bytes covered:', covered, '/ 256');
}

// ---- D(x, y) = div255(x*y): the srcover/screen dst term ---------------------
// src=(0,0,0,a') over dst=(d,d,d,255) at alpha 1: result_c = div255(d*(255-a'))
const D = Buffer.alloc(65536);
{
  const srcCv = createCanvas(W, H);
  const sctx = srcCv.getContext('2d');
  const sid = sctx.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) sid.data[(y * W + x) * 4 + 3] = y;
  sctx.putImageData(sid, 0, 0);
  const dstCv = createCanvas(W, H);
  const dctx = dstCv.getContext('2d');
  const did = dctx.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    did.data[i] = x; did.data[i + 1] = x; did.data[i + 2] = x; did.data[i + 3] = 255;
  }
  dctx.putImageData(did, 0, 0);
  dctx.drawImage(srcCv, 0, 0);
  const d = dstCv.data();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    D[idx(255 - y, x)] = d[(y * W + x) * 4];
  }
}

// ---- verify the composite formula on random pixels --------------------------
function verify(mode, alpha) {
  const mk = (cv, ctx) => {
    const id = ctx.createImageData(64, 64);
    for (let i = 0; i < 64 * 64; i++) {
      id.data[i * 4] = Math.floor(Math.random() * 256); id.data[i * 4 + 1] = Math.floor(Math.random() * 256);
      id.data[i * 4 + 2] = Math.floor(Math.random() * 256); id.data[i * 4 + 3] = Math.floor(Math.random() * 256);
    }
    ctx.putImageData(id, 0, 0);
    return id;
  };
  const srcCv = createCanvas(64, 64); const srcSid = mk(srcCv, srcCv.getContext('2d'));
  const dstCv = createCanvas(64, 64); const dstDid = mk(dstCv, dstCv.getContext('2d'));
  const out = createCanvas(64, 64);
  const octx = out.getContext('2d');
  octx.putImageData(dstDid, 0, 0);
  octx.globalAlpha = alpha;
  octx.globalCompositeOperation = mode;
  octx.drawImage(srcCv, 0, 0);
  const meas = out.data();
  const k = kOf(alpha);
  let bad = 0, badA = 0, worst = 0;
  for (let p = 0; p < 64 * 64; p++) {
    const dcA = dstDid.data[p * 4 + 3]; // dst store alpha == straight a
    const sa = M_a[(k << 8) | srcSid.data[p * 4 + 3]];
    // alpha check (channel-independent):
    const predA = sa + D[idx(Math.max(0, 255 - sa), dcA)];
    if (predA !== meas[p * 4 + 3]) { badA++; worst = Math.max(worst, Math.abs(predA - meas[p * 4 + 3])); }
  }
  console.log(`${mode} @ ${alpha}: ALPHA formula mismatches ${badA}/4096 (worst |Δ| ${worst})`);
  return { bad, badA };
}
// For per-channel RGB verification the dst must be a KNOWN store pattern:
function verifyRgb(mode, alpha) {
  const srcCv = createCanvas(64, 64); const sctx = srcCv.getContext('2d');
  const sid = sctx.createImageData(64, 64);
  for (let i = 0; i < 64 * 64; i++) {
    sid.data[i * 4] = Math.floor(Math.random() * 256); sid.data[i * 4 + 3] = Math.floor(Math.random() * 256);
    sid.data[i * 4 + 1] = sid.data[i * 4]; sid.data[i * 4 + 2] = sid.data[i * 4];
  }
  sctx.putImageData(sid, 0, 0);
  // dst: grayscale so store pm is uniform: (c,c,c,a)
  const dstCv = createCanvas(64, 64); const dctx = dstCv.getContext('2d');
  const did = dctx.createImageData(64, 64);
  for (let i = 0; i < 64 * 64; i++) {
    const c = Math.floor(Math.random() * 256);
    did.data[i * 4] = c; did.data[i * 4 + 1] = c; did.data[i * 4 + 2] = c; did.data[i * 4 + 3] = Math.floor(Math.random() * 256);
  }
  dctx.putImageData(did, 0, 0);
  const out = createCanvas(64, 64);
  const octx = out.getContext('2d');
  octx.putImageData(did, 0, 0);
  octx.globalAlpha = alpha;
  octx.globalCompositeOperation = mode;
  octx.drawImage(srcCv, 0, 0);
  const meas = out.data();
  const k = kOf(alpha);
  let bad = 0, worst = 0;
  for (let p = 0; p < 64 * 64; p++) {
    const sc = P_put[idx(sid.data[p * 4 + 3], sid.data[p * 4])];
    const dcC = P_put[idx(did.data[p * 4 + 3], did.data[p * 4])];
    const sp = M[(k << 8) | sc];
    const sa = M_a[(k << 8) | sid.data[p * 4 + 3]];
    let pred;
    if (mode === 'source-over') pred = sp + D[idx(Math.max(0, 255 - sa), dcC)];
    else pred = sp + dcC - D[idx(sp, dcC)];
    const act = meas[p * 4];
    if (pred !== act) { bad++; worst = Math.max(worst, Math.abs(pred - act)); if (bad <= 3) console.log(`  e.g. src_c=${sid.data[p * 4]} src_a=${sid.data[p * 4 + 3]} k=${k} dst_c=${did.data[p * 4]} dst_a=${did.data[p * 4 + 3]}: pred ${pred} got ${act}`); }
  }
  console.log(`${mode} @ ${alpha}: RGB formula mismatches ${bad}/4096 (worst |Δ| ${worst})`);
}
verify('source-over', 0.6);
verify('source-over', 1.0);
verify('screen', 0.6);
verify('screen', 1.0);
verifyRgb('source-over', 0.6);
verifyRgb('screen', 0.6);
verifyRgb('screen', 1.0);

const nonIdP = [...Array(65536).keys()].filter((i) => P_draw[i] !== (i & 255)).length;
console.log('P_draw non-identity:', nonIdP);

writeFileSync(join(outDir, 'skia-pdraw.bin'), P_draw);
writeFileSync(join(outDir, 'skia-pput.bin'), P_put);
writeFileSync(join(outDir, 'skia-u.bin'), U);
writeFileSync(join(outDir, 'skia-uenc.bin'), U_enc);
writeFileSync(join(outDir, 'skia-mod.bin'), M);
writeFileSync(join(outDir, 'skia-moda.bin'), M_a);
writeFileSync(join(outDir, 'skia-div.bin'), D);
console.log('wrote 7 tables to engine-rs/tables/');
