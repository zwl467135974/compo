/**
 * Low-level PSD plane reader for the color modes ag-psd cannot decode:
 * Lab (its layer path stuffs L/a/b into RGB unconverted) and 16-bit CMYK
 * (throws). Walks the PSD sections directly (the psb.ts pattern at PSD
 * widths), decodes raw/RLE channel planes at 8/16/32-bit, and converts:
 * Lab → sRGB (D50 white, Bradford chromatic adaptation — the standard
 * Photoshop round-trip), CMYK → the same naive formula ag-psd uses so the
 * two readers agree byte-for-byte on 8-bit CMYK.
 */

export interface Planes {
  width: number;
  height: number;
  depth: 8 | 16 | 32;
  mode: number; // PSD color mode: 1 gray, 3 rgb, 4 cmyk, 9 lab
  /** composite planes in file order, 0..1 normalized per channel */
  composite: Float32Array[];
  layerRecords: Array<{
    name: string;
    top: number; left: number; bottom: number; right: number;
    opacity: number; hidden: boolean; blend: string;
    planes: Float32Array[]; // normalized color channel data in the layer rect
    alpha: Float32Array | null; // transparency plane (channel -1), null = opaque
    mask: Float32Array | null; // normalized user mask in the mask rect
    maskRect: { top: number; left: number; bottom: number; right: number } | null;
    /** the layer's SoLd/SoLE tagged block bytes (smart-object placement
     *  descriptor: transform, warp, mesh) — null unless the block exists */
    sold: Uint8Array | null;
  }>;
}

class R {
  view: DataView;
  off = 0;
  le = false;
  constructor(public buf: Uint8Array) { this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  u8(): number { return this.view.getUint8(this.off++); }
  i8(): number { return this.view.getInt8(this.off++); }
  u16(): number { const v = this.view.getUint16(this.off, this.le); this.off += 2; return v; }
  i16(): number { const v = this.view.getInt16(this.off, this.le); this.off += 2; return v; }
  u32(): number { const v = this.view.getUint32(this.off, this.le); this.off += 4; return v; }
  i32(): number { const v = this.view.getInt32(this.off, this.le); this.off += 4; return v; }
  i64(): number { const v = this.view.getBigInt64(this.off, this.le); this.off += 8; return Number(v); }
  ascii(n: number): string { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.u8()); return s; }
  skip(n: number): void { this.off += n; }
}

/** PackBits row: literal/repeat units are BYTES (a 16/32-bit sample can be
 *  split across pack runs) — decode to bytes, regroup into samples after. */
function decodeRleRowBytes(r: R, w: number, h: number, depth: 8 | 16 | 32, rowBytes: number): Uint8Array {
  void w; void h;
  const out = new Uint8Array(rowBytes);
  let o = 0;
  while (o < rowBytes) {
    const n = r.i8();
    if (n >= 0) {
      const cnt = Math.min(n + 1, rowBytes - o);
      for (let i = 0; i < cnt; i++) out[o++] = r.u8();
    } else if (n > -128) {
      const cnt = Math.min(1 - n, rowBytes - o);
      const v = r.u8();
      for (let i = 0; i < cnt; i++) out[o++] = v;
    }
  }
  return out;
}
function bytesToPlane(bytes: Uint8Array, depth: 8 | 16 | 32): Float32Array {
  const n = depth === 8 ? bytes.length : depth === 16 ? bytes.length >> 1 : bytes.length >> 2;
  const out = new Float32Array(n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < n; i++) {
    out[i] = depth === 8 ? bytes[i] / 255 : depth === 16 ? dv.getUint16(i * 2) / 65535 : dv.getFloat32(i * 4);
  }
  return out;
}

/** Layer channel data: each channel's RLE block carries its OWN count table. */
function decodeRlePlane(r: R, w: number, h: number, depth: 8 | 16 | 32): Float32Array {
  const bytesPer = depth === 8 ? 1 : depth === 16 ? 2 : 4;
  const rowBytes = w * bytesPer;
  const counts = new Array(h);
  for (let i = 0; i < h; i++) counts[i] = r.u16();
  const all = new Uint8Array(rowBytes * h);
  for (let y = 0; y < h; y++) {
    const save = r.off;
    const row = decodeRleRowBytes(r, w, h, depth, rowBytes);
    all.set(row, y * rowBytes);
    r.off = save + counts[y];
  }
  return bytesToPlane(all, depth);
}
function decodeRawPlane(r: R, w: number, h: number, depth: 8 | 16 | 32): Float32Array {
  const bytesPer = depth === 8 ? 1 : depth === 16 ? 2 : 4;
  const all = new Uint8Array(w * h * bytesPer);
  for (let i = 0; i < all.length; i++) all[i] = r.u8();
  return bytesToPlane(all, depth);
}
export function decodeChannelPlane(bytes: Uint8Array, compression: number, w: number, h: number, depth: 8 | 16 | 32): Float32Array {
  const r = new R(bytes);
  if (compression === 1) return decodeRlePlane(r, w, h, depth);
  if (compression === 2) return decodeZipPlane(r, bytes.length + 2, w, h, depth, false); // +2: the mc prefix lives in the caller (2 = plain ZIP)
  if (compression === 3) return decodeZipPlane(r, bytes.length + 2, w, h, depth, true); // 3 = ZIP + horizontal deltas
  return decodeRawPlane(r, w, h, depth);
}

/** Composite RLE: ONE shared count table (nCh×h entries) precedes all
 *  channels' packed rows — decode the whole section at once. */
function decodeRleComposite(r: R, w: number, h: number, nCh: number, depth: 8 | 16 | 32): Float32Array[] {
  const bytesPer = depth === 8 ? 1 : depth === 16 ? 2 : 4;
  const rowBytes = w * bytesPer;
  const counts = new Array(nCh * h);
  for (let i = 0; i < nCh * h; i++) counts[i] = r.u16();
  const out: Float32Array[] = [];
  for (let c = 0; c < nCh; c++) {
    const all = new Uint8Array(rowBytes * h);
    for (let y = 0; y < h; y++) {
      const save = r.off;
      const row = decodeRleRowBytes(r, w, h, depth, rowBytes);
      all.set(row, y * rowBytes);
      r.off = save + counts[c * h + y];
    }
    out.push(bytesToPlane(all, depth));
  }
  return out;
}

/** ZIP-compressed channel data needs an inflate. Node callers inject
 *  zlib.inflateSync; the browser wires fflate when it adopts this reader. */
let inflateFn: ((b: Uint8Array) => Uint8Array) | null = null;
export function setPsdInflate(fn: ((b: Uint8Array) => Uint8Array) | null): void { inflateFn = fn; }

/** Undo PSD's ZIP-with-prediction (compression 3), exactly as Photoshop does
 *  (per the clean-room spec): 8-bit = byte deltas per row; 16-bit = big-endian
 *  u16 sample deltas per row; 32-bit = the row's samples split into four byte
 *  planes (MSB plane first), each plane byte-delta coded. */
function unpredict(bytes: Uint8Array, w: number, h: number, depth: 8 | 16 | 32): Uint8Array {
  const rb = w * (depth === 8 ? 1 : depth === 16 ? 2 : 4);
  const n = rb * h;
  if (bytes.length < n) {
    const grown = new Uint8Array(n);
    grown.set(bytes.subarray(0, Math.min(bytes.length, n)));
    bytes = grown;
  }
  if (depth === 8) {
    for (let y = 0; y < h; y++) {
      const row = y * rb;
      for (let x = 1; x < rb; x++) bytes[row + x] = (bytes[row + x] + bytes[row + x - 1]) & 0xff;
    }
  } else if (depth === 16) {
    for (let y = 0; y < h; y++) {
      const row = y * rb;
      for (let i = 1; i < w; i++) {
        const a = (bytes[row + 2 * i] << 8) | bytes[row + 2 * i + 1];
        const b = (bytes[row + 2 * i - 2] << 8) | bytes[row + 2 * i - 1];
        const v = (a + b) & 0xffff;
        bytes[row + 2 * i] = v >> 8;
        bytes[row + 2 * i + 1] = v & 0xff;
      }
    }
  } else {
    const planes = [new Uint8Array(w), new Uint8Array(w), new Uint8Array(w), new Uint8Array(w)];
    const out = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * rb;
      for (let k = 0; k < 4; k++) {
        for (let i = 0; i < w; i++) planes[k][i] = bytes[row + i * 4 + k];
        for (let i = 1; i < w; i++) planes[k][i] = (planes[k][i] + planes[k][i - 1]) & 0xff;
        for (let i = 0; i < w; i++) out[row + i * 4 + k] = planes[k][i];
      }
    }
    return out;
  }
  return bytes;
}

function decodeZipPlane(r: R, len: number, w: number, h: number, depth: 8 | 16 | 32, predicted: boolean): Float32Array {
  const zlen = len - 2;
  const zbuf = new Uint8Array(zlen);
  for (let i = 0; i < zlen; i++) zbuf[i] = r.u8();
  if (!inflateFn) throw new Error('ZIP-compressed PSD channel data needs an inflate (setPsdInflate)');
  let raw = inflateFn(zbuf);
  const bpp = depth === 8 ? 1 : depth === 16 ? 2 : 4;
  if (predicted) raw = unpredict(raw, w, h, depth);
  return bytesToPlane(raw, depth);
}

/** Layer info section: count, records, then channel data in record order.
 *  Shared by the main section and nested-Lr16 content. */
function parseLayerInfo(r: R, end: number, depth: 8 | 16 | 32, mode: number, layerRecords: Planes['layerRecords']): void {
  const buf = r.buf;
  if (r.off >= end - 2) return;
  const layerCount = r.i16();
  const count = Math.abs(layerCount);
  interface RawRec { rec: Planes['layerRecords'][number]; chans: Array<{ id: number; len: number }>; lsct: number }
  const raws: RawRec[] = [];
  for (let i = 0; i < count && r.off < end; i++) {
    const top = r.i32(), left = r.i32(), bottom = r.i32(), right = r.i32();
    const nch = r.u16();
    const chans: Array<{ id: number; len: number }> = [];
    for (let c = 0; c < nch; c++) chans.push({ id: r.i16(), len: r.u32() });
    r.ascii(4); // signature
    const blend = r.ascii(4).trim();
    const opacity = r.u8() / 255;
    r.u8(); r.u8(); // clipping, flags
    r.u8(); // filler
    const extraLen = r.u32();
    const extraEnd = r.off + extraLen;
    let maskRect: Planes['layerRecords'][number]['maskRect'] = null;
    const maskLen = r.u32();
    if (maskLen > 0) {
      const mt = r.i32(), ml = r.i32(), mb = r.i32(), mr = r.i32();
      maskRect = { top: mt, left: ml, bottom: mb, right: mr };
      r.skip(maskLen - 16);
    }
    const brLen = r.u32(); r.skip(brLen);
    const nameLen = r.u8();
    let name = r.ascii(nameLen);
    r.skip((4 - ((nameLen + 1) % 4)) % 4); // pascal name pads to a multiple of 4
    let lsct = 0;
    let unicodeName: string | undefined;
    let sold: Uint8Array | null = null;
    while (r.off < extraEnd - 8) {
      r.ascii(4); // signature
      const key = r.ascii(4);
      const len = r.u32();
      const keyEnd = r.off + len;
      if (key === 'luni') {
        let s2 = '';
        const n2 = r.u32();
        for (let k = 0; k < n2; k++) s2 += String.fromCharCode(r.u16());
        unicodeName = s2;
      } else if (key === 'lsct') {
        lsct = r.u32();
      } else if (key === 'SoLd' || key === 'SoLE') {
        sold = buf.subarray(r.off, r.off + len);
      }
      r.off = keyEnd;
      if ((len & 1) !== 0) r.off += 1; // PSD keys pad to even
    }
    r.off = extraEnd;
    if (unicodeName) name = unicodeName;
    raws.push({ rec: { name, top, left, bottom, right, opacity, hidden: false, blend, planes: [], alpha: null, mask: null, maskRect, sold }, chans, lsct });
  }
  // channel image data follows in record order
  for (const raw of raws) {
    const w = Math.max(0, raw.rec.right - raw.rec.left);
    const h = Math.max(0, raw.rec.bottom - raw.rec.top);
    const chansById = new Map<number, Float32Array>();
    for (const ch of raw.chans) {
      if (ch.id === -2 && raw.rec.maskRect) {
        const mw = raw.rec.maskRect.right - raw.rec.maskRect.left;
        const mh = raw.rec.maskRect.bottom - raw.rec.maskRect.top;
        const mc = r.u16();
        const plane = mc === 1 ? decodeRlePlane(r, Math.max(1, mw), Math.max(1, mh), depth) : null;
        if (plane) raw.rec.mask = plane;
        if (mc !== 1) r.skip(ch.len - 2);
      } else if (ch.id === -1 && w > 0 && h > 0) {
        const mc = r.u16();
        if (mc === 1) raw.rec.alpha = decodeRlePlane(r, w, h, depth);
        else if (mc === 0) raw.rec.alpha = decodeRawPlane(r, w, h, depth);
        else if (mc === 2) raw.rec.alpha = decodeZipPlane(r, ch.len, w, h, depth, false);
        else if (mc === 3) raw.rec.alpha = decodeZipPlane(r, ch.len, w, h, depth, true);
        else r.skip(ch.len - 2);
      } else if (ch.id >= 0 && w > 0 && h > 0) {
        const mc = r.u16();
        if (mc === 1) chansById.set(ch.id, decodeRlePlane(r, w, h, depth));
        else if (mc === 0) chansById.set(ch.id, decodeRawPlane(r, w, h, depth));
        else if (mc === 2) chansById.set(ch.id, decodeZipPlane(r, ch.len, w, h, depth, false));
        else if (mc === 3) chansById.set(ch.id, decodeZipPlane(r, ch.len, w, h, depth, true));
        else r.skip(ch.len - 2);
      } else {
        r.skip(ch.len);
      }
    }
    const order = mode === 4 ? [0, 1, 2, 3] : [0, 1, 2];
    for (const id of order) if (chansById.has(id)) raw.rec.planes.push(chansById.get(id)!);
    if (raw.rec.maskRect && raw.rec.mask === null && raw.rec.maskRect.top === raw.rec.maskRect.bottom) raw.rec.maskRect = null;
  }
  // bottom-first file order; group markers and pixel-less records drop out
  for (const raw of raws) {
    if (raw.lsct === 1 || raw.lsct === 2 || raw.lsct === 3) continue;
    if (raw.rec.planes.length === 0 && !raw.rec.mask) continue;
    layerRecords.push(raw.rec);
  }
}

export function readPsdPlanes(buf: Uint8Array): Planes {
  const r = new R(buf);
  if (r.ascii(4) !== '8BPS') throw new Error('not a PSD (8BPS)');
  const version = r.u16();
  if (version !== 1) throw new Error('not a PSD v1 (PSB uses psb.ts)');
  r.skip(6);
  const channels = r.u16();
  const height = r.u32();
  const width = r.u32();
  const depth = r.u16() as 8 | 16 | 32;
  const mode = r.u16();
  // color mode data
  r.skip(r.u32());
  // image resources
  r.skip(r.u32());
  // layer and mask information (shared by the outer file and the nested
  // PSD inside Lr16/Lr32 blocks)
  const layerRecords: Planes['layerRecords'] = [];
  const layerLen = r.u32();
  const layerEnd = r.off + layerLen;
  if (layerLen > 0) {
    const layerInfoLen = r.u32();
    if (layerInfoLen > 0) {
      parseLayerInfo(r, Math.min(r.off + layerInfoLen, layerEnd), depth, mode, layerRecords);
    } else {
      // deep documents (16/32-bit): the main layer info is EMPTY; after it
      // come the global-layer-mask length field (+data) and then the
      // additional-info blocks, where 'Lr16'/'Lr32' carries a NESTED
      // complete PSD (own 8BPS header) — recurse into it
      const glmLen = r.u32();
      r.skip(glmLen);
      while (r.off < layerEnd - 12) {
        r.ascii(4); // signature (8BIM)
        const key = r.ascii(4);
        const len = r.u32();
        const blockEnd = Math.min(r.off + len, layerEnd);
        if (key === 'Lr16' || key === 'Lr32') {
          // the block content IS a plain layer-info section (count +
          // records + channel data) — parse directly
          parseLayerInfo(r, blockEnd, depth, mode, layerRecords);
          break;
        }
        r.off = blockEnd;
        if ((len & 1) !== 0 && r.off < layerEnd) r.off += 1;
      }
    }
    r.off = layerEnd;
  }
  // composite (image data section)
  const comp = r.u16();
  const nComp = mode === 4 ? 4 : mode === 9 ? 3 : mode === 1 ? 1 : channels;
  let composite: Float32Array[];
  if (comp === 1) composite = decodeRleComposite(r, width, height, nComp, depth);
  else if (comp === 0) {
    composite = [];
    for (let c = 0; c < nComp; c++) composite.push(decodeRawPlane(r, width, height, depth));
  } else if (comp === 2 || comp === 3) {
    // deep files often ZIP the composite too — the whole remaining payload
    // (all channels) is one stream per channel, lengths unknown up front:
    // inflate everything and split into equal channels
    if (!inflateFn) throw new Error('ZIP composite needs an inflate (setPsdInflate)');
    const zbuf = new Uint8Array(Math.max(0, buf.length - r.off));
    for (let i = 0; i < zbuf.length; i++) zbuf[i] = r.u8();
    let raw = inflateFn(zbuf);
    const planeLen = width * height * (depth === 8 ? 1 : depth === 16 ? 2 : 4);
    if (comp === 3) {
      // prediction runs per CHANNEL row (each plane decoded separately, as
      // Photoshop encodes them independently)
      const chSize = planeLen;
      const fixed = new Uint8Array(nComp * chSize);
      for (let c = 0; c < nComp; c++) {
        fixed.set(unpredict(raw.subarray(c * chSize, (c + 1) * chSize), width, height, depth), c * chSize);
      }
      raw = fixed;
    }
    composite = [];
    for (let c = 0; c < nComp; c++) composite.push(bytesToPlane(raw.subarray(c * planeLen, (c + 1) * planeLen), depth));
  } else composite = [];
  return { width, height, depth, mode, composite, layerRecords };
}

/** Lab → sRGB. Inputs are NORMALIZED planes as stored: L 0..1 (→ 0..100
 *  Lab units), a/b 0..1 (0.5 = 0 → −128..127). D50 white, Bradford to sRGB
 *  D65, sRGB gamma — the standard Photoshop round-trip. */
export function labToSrgb(L01: number, a01: number, b01: number): [number, number, number] {
  const fy = (L01 * 100 + 16) / 116;
  const fy255 = fy;
  const fx = fy255 + ((a01 - 0.5) * 255) / 500;
  const fz = fy255 - ((b01 - 0.5) * 255) / 500;
  const d = 6 / 29;
  const fInv = (t: number) => (t > d ? t * t * t : 3 * d * d * (t - 4 / 29));
  const x = fInv(fx) * 0.9642;
  const y = fInv(fy);
  const z = fInv(fz) * 0.8249; // D50 white
  // Bradford D50 → sRGB (D65)
  const r0 = 3.1338561 * x - 1.6168667 * y - 0.4906146 * z;
  const g0 = -0.9787684 * x + 1.9161415 * y + 0.0334540 * z;
  const b0 = 0.0719453 * x - 0.2289914 * y + 1.4052427 * z;
  const gamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  return [gamma(Math.max(0, r0)), gamma(Math.max(0, g0)), gamma(Math.max(0, b0))];
}

/** CMYK planes (0..1 normalized from raw bytes) → RGB, EXACTLY ag-psd's
 *  active formula (r = Cb·Kb/255 on raw bytes; Photoshop stores CMYK
 *  inverted, so this is the multiplicative ink model) — byte-consistency
 *  with the reader our 8-bit CMYK path uses, on both layers and composite. */
export function cmykToRgbNaive(c: number, m: number, y: number, k: number): [number, number, number] {
  return [
    Math.min(255, (c * 255 * k * 255) / 255),
    Math.min(255, (m * 255 * k * 255) / 255),
    Math.min(255, (y * 255 * k * 255) / 255),
  ];
}


/** A smart-filter mask read from a file-level 'FEid' (Filter Effects) block.
 *  Photoshop stores the layer's channel data ALREADY FILTERED and keeps the
 *  smart object's ORIGINAL pixels in the embedded linked file; the filter
 *  mask — where the filter applies — lives in the FEid item's "extra" plane,
 *  keyed by the smart object's GUID. Measured against the corpus
 *  (sf-filter-mask-gradient): mixing original + (filtered − original)·m
 *  reproduces Photoshop's composite to 1/255. */
export interface FilterEffectMask {
  uuid: string;
  left: number; top: number; width: number; height: number;
  plane: Uint8Array; // 0..255, 255 = filter applies
}

/** Decodes every 'FEid' block's mask planes from a PSD buffer. The blocks
 *  live at the file level (after the layer-and-mask section), so a byte scan
 *  for the 8BIM/8B64 signature is the robust locator; each hit is
 *  structurally validated before use. */
export function readFilterEffectMasks(buf: Uint8Array): FilterEffectMask[] {
  const out: FilterEffectMask[] = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const at = (p: number, n: number): string => String.fromCharCode(...buf.slice(p, p + n));
  // TypedArray.indexOf has no string overload in the shared lib target —
  // scan for the 'FEid' byte sequence directly
  const findFeid = (from: number): number => {
    for (let i = from; i + 8 <= buf.length; i++) {
      if (buf[i] === 0x46 && buf[i + 1] === 0x45 && buf[i + 2] === 0x69 && buf[i + 3] === 0x64) return i;
    }
    return -1;
  };
  let p = 0;
  for (;;) {
    const hit = findFeid(p);
    if (hit < 4 || hit + 8 > buf.length) break;
    const sig = at(hit - 4, 4);
    if (sig !== '8BIM' && sig !== '8B64') { p = hit + 1; continue; }
    const base = hit - 4;
    try {
      const mask = readOneFilterEffect(dv, buf, base);
      if (mask) out.push(mask);
    } catch { /* not a valid FEid — a coincidental signature */ }
    p = hit + 4;
  }
  return out;
}

function readOneFilterEffect(dv: DataView, buf: Uint8Array, base: number): FilterEffectMask | null {
  let off = base + 12;
  const version = dv.getUint32(off); off += 4;
  if (version < 1 || version > 3) return null;
  // one length-prefixed item per smart object (u64, padded to 4)
  const itemLen = Number(dv.getBigUint64(off)); off += 8;
  if (itemLen <= 0 || off + itemLen > buf.length + 8) return null;
  const itemEnd = off + itemLen;
  const uuidLen = buf[off];
  if (uuidLen > 64) return null;
  off += 1;
  let uuid = '';
  for (let i = 0; i < uuidLen; i++) uuid += String.fromCharCode(buf[off + i]);
  off += uuidLen;
  const itemVersion = dv.getUint32(off); off += 4;
  if (itemVersion > 1) return null;
  const bodyLen = Number(dv.getBigUint64(off)); off += 8;
  const bodyEnd = off + bodyLen;
  const top = dv.getInt32(off), left = dv.getInt32(off + 4), bottom = dv.getInt32(off + 8), right = dv.getInt32(off + 12);
  off += 16;
  const depth = dv.getUint32(off), maxChannels = dv.getUint32(off + 4);
  off += 8;
  const w = right - left, h = bottom - top;
  if (depth !== 8 || w <= 0 || h <= 0 || w > 300000 || h > 300000 || maxChannels > 56) return null;
  // (maxChannels + 2) channel slots: 0..2 hold the RGB PREVIEW of the
  // filtered result; the mask is the trailing "extra" plane
  const decode = (): Uint8Array | null => {
    const compression = dv.getUint16(off); off += 2;
    if (compression === 0) {
      const o = new Uint8Array(w * h);
      for (let i = 0; i < o.length && off + i < buf.length; i++) o[i] = buf[off + i];
      off += o.length;
      return o;
    }
    if (compression !== 1) return null;
    const counts = new Uint16Array(h);
    for (let y = 0; y < h; y++) { counts[y] = dv.getUint16(off); off += 2; }
    let total = 0;
    for (const c of counts) total += c;
    const o = new Uint8Array(w * h);
    let p = off;
    for (let y = 0; y < h; y++) {
      let x = 0;
      const rowEnd = p + counts[y];
      while (x < w && p < rowEnd) {
        const b = buf[p++];
        if (b < 128) { for (let k = 0; k <= b && x < w; k++) o[y * w + x++] = buf[p++]; }
        else if (b > 128) { const v = buf[p++]; for (let k = 0; k <= 255 - b && x < w; k++) o[y * w + x++] = v; }
      }
      p = rowEnd;
    }
    off += total;
    return o;
  };
  for (let c = 0; c < maxChannels + 2; c++) {
    const written = dv.getUint32(off); off += 4;
    if (!written) continue;
    const clen = Number(dv.getBigUint64(off)); off += 8;
    const cend = off + clen;
    decode(); // preview channels are skipped
    off = cend;
  }
  if (off >= itemEnd) return null;
  const extraWritten = buf[off]; off += 1;
  if (!extraWritten) return null;
  off += 16; // extra rect (same size as the item rect)
  const elen = Number(dv.getBigUint64(off)); off += 8;
  const eend = off + elen;
  const plane = decode();
  if (!plane) return null;
  let nonzero = 0;
  for (const v of plane) if (v > 8) nonzero++;
  if (nonzero === 0) return null; // Photoshop writes empty extras when there is no mask
  return { uuid, left, top, width: w, height: h, plane };
}
