/**
 * PSB (Large Document Format) reader. Hand-rolled — ag-psd has no PSB
 * support — producing the SAME Psd document shape ag-psd yields, so
 * convertPsd and the whole downstream (structure, blend mapping, masks,
 * report) serve PSB without modification. Canvas creation is injected
 * (browser: DOM canvas; node: napi canvas), matching the interchange
 * layer's dual-target pattern.
 *
 * Layout notes verified against Compositor's shipping Swift reader
 * (PSDReader.swift), which is the executable spec here: only SOME fields
 * widen in PSB — section lengths, header width/height, and per-channel data
 * lengths (8 bytes). Layer-record rects, the extra-data length, the mask
 * section length, blending ranges and additional-info keys/lengths stay
 * 4-byte (extra length widens only behind the '8B64' signature or a fixed
 * large-key set); RLE row tables widen to 4 bytes. Two header variants are
 * accepted: Adobe's ('8BPB', 8 reserved bytes, 8-byte W/H, 4-byte layer
 * count) and Compositor's ('8BPS' + version 2, 6 reserved, 4-byte W/H,
 * 2-byte count). Decodes 8-bit RGB documents, raw + RLE channels, pixel
 * masks (channel −2) and groups ('lsct'); skips the merged preview.
 */
import type { Psd, Layer as PsdLayer } from 'ag-psd';

export interface PsbCtx {
  createImageData(w: number, h: number): { data: Uint8ClampedArray; width: number; height: number };
  putImageData(img: { data: Uint8ClampedArray; width: number; height: number }, x: number, y: number): void;
}
export interface PsbCanvas {
  width: number;
  height: number;
  getContext(type: '2d'): PsbCtx;
}
export type PsbCanvasFactory = (w: number, h: number) => PsbCanvas;

const BLEND_KEYS: Record<string, PsdLayer['blendMode']> = {
  norm: 'normal', mul: 'multiply', scrn: 'screen', over: 'overlay',
  dark: 'darken', lite: 'lighten', diff: 'difference',
  cdvg: 'color dodge', cbrn: 'color burn',
};
// additional-info keys whose data length field widens to 8 bytes in PSB
// (Adobe's key list unioned with Compositor's)
const LARGE_INFO_KEYS = new Set([
  'LMsk', 'Lr16', 'Lr32', 'Lr64', 'Layr', 'Mt16', 'Mt32', 'Mt64',
  'Mtrn', 'Mtrg', 'Alph', 'FMsk', 'lnk2', 'FEid', 'FXid', 'PxSD',
]);

class Reader {
  off = 0;
  private readonly view: DataView;
  constructor(private readonly b: Uint8Array) {
    this.view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  u8(): number { return this.view.getUint8(this.off++); }
  u16(): number { const v = this.view.getUint16(this.off); this.off += 2; return v; }
  i16(): number { const v = this.view.getInt16(this.off); this.off += 2; return v; }
  u32(): number { const v = this.view.getUint32(this.off); this.off += 4; return v; }
  i32(): number { const v = this.view.getInt32(this.off); this.off += 4; return v; }
  /** PSB-wide 8-byte length; safe as Number for any real image dimension. */
  u64(): number { const v = this.view.getBigUint64(this.off); this.off += 8; return Number(v); }
  i64(): number { const v = this.view.getBigInt64(this.off); this.off += 8; return Number(v); }
  ascii(n: number): string { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.b[this.off + i]); this.off += n; return s; }
  /** Pascal string padded to `pad` bytes total (layer names pad to 4). */
  pascal(pad: number): string {
    const n = this.u8();
    const s = this.ascii(n);
    this.off += (pad - ((n + 1) % pad)) % pad;
    return s;
  }
  skip(n: number): void { this.off += n; }
  /** Next `n` bytes as a view (does not advance). */
  peek(n: number, at: number): Uint8Array { return this.b.subarray(at, at + n); }
}

/** PackBits (RLE) decode of one packed row into `dst` starting at `di`. */
function unpackBits(src: Uint8Array, dst: Uint8Array, di: number): number {
  let sp = 0;
  let w = di;
  while (sp < src.length) {
    const raw = src[sp++];
    const n = raw > 127 ? raw - 256 : raw;
    if (n >= 0) {
      const count = n + 1;
      for (let i = 0; i < count; i++) dst[w++] = src[sp++];
    } else if (n > -128) {
      const byte = src[sp++];
      const count = 1 - n;
      for (let i = 0; i < count; i++) dst[w++] = byte;
    } // −128 is a no-op
  }
  return w - di;
}

interface RawChannel { id: number; len: number }
interface RawRecord {
  left: number; top: number; right: number; bottom: number;
  channels: RawChannel[];
  blend: string;
  opacity: number;
  hidden: boolean;
  name: string;
  lsct?: number;
}

interface Plane { w: number; h: number; data: Uint8Array }

function decodeChannel(r: Reader, w: number, h: number): Plane {
  const compression = r.u16();
  const out = new Uint8Array(w * h);
  if (compression === 0) {
    for (let i = 0; i < out.length; i++) out[i] = r.u8();
  } else if (compression === 1) {
    // PSB: 4 bytes per row in the length table (PSD used 2)
    const rowBytes: number[] = [];
    for (let y = 0; y < h; y++) rowBytes.push(r.u32());
    for (let y = 0; y < h; y++) {
      const packed = r.peek(rowBytes[y], r.off);
      r.off += rowBytes[y];
      unpackBits(packed, out, y * w);
    }
  } else {
    throw new Error(`PSB: unsupported channel compression ${compression} (zip channels need a future pass)`);
  }
  return { w, h, data: out };
}

function planeToCanvas(create: PsbCanvasFactory, plane: Plane, mode: 'rgba' | 'gray'): PsbCanvas {
  const cv = create(plane.w, plane.h);
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(plane.w, plane.h);
  for (let p = 0, i = 0; p < plane.data.length; p++, i += 4) {
    const v = plane.data[p];
    if (mode === 'rgba') {
      img.data[i + 3] = v;
    } else {
      img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

function channelsToCanvas(create: PsbCanvasFactory, planes: Map<number, Plane>, w: number, h: number): PsbCanvas {
  const cv = create(w, h);
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(w, h);
  const r = planes.get(0)?.data ?? null;
  const g = planes.get(1)?.data ?? null;
  const b = planes.get(2)?.data ?? null;
  const a = planes.get(-1)?.data ?? null;
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    img.data[i] = r ? r[p] : 0;
    img.data[i + 1] = g ? g[p] : 0;
    img.data[i + 2] = b ? b[p] : 0;
    img.data[i + 3] = a ? a[p] : 255;
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

export function parsePsb(buffer: Uint8Array, createCanvas: PsbCanvasFactory): Psd {
  const r = new Reader(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const signature = r.ascii(4);
  const adobe = signature === '8BPB';
  if (!adobe && signature !== '8BPS') throw new Error("PSB: not a PSB file (signature is neither '8BPB' nor '8BPS')");
  const version = r.u16();
  if (version !== 2) throw new Error(`PSB: unexpected version ${version}`);
  r.skip(adobe ? 8 : 6); // Adobe reserves 8 bytes; Compositor's variant keeps PSD's 6
  r.u16(); // channel count (document level)
  const height = adobe ? r.i64() : r.u32();
  const width = adobe ? r.i64() : r.u32();
  const depth = r.u16();
  const colorMode = r.u16();
  if (depth !== 8) throw new Error(`PSB: only 8-bit depth is supported (got ${depth})`);
  if (colorMode !== 3) throw new Error(`PSB: only RGB documents are supported (color mode ${colorMode})`);
  // Adobe's variant widens these section lengths to 8; Compositor's keeps 4
  r.skip(adobe ? r.u64() : r.u32()); // color mode data
  r.skip(adobe ? r.u64() : r.u32()); // image resources

  const sectionLen = r.u64(); // layer & mask info
  const sectionEnd = r.off + sectionLen;
  r.u64(); // layer info length (bounds the records + channel data)
  const count = Math.abs(adobe ? r.i32() : r.i16());

  const records: RawRecord[] = [];
  for (let i = 0; i < count; i++) {
    // layer-record rects stay 4-byte in PSB (verified against Compositor)
    const top = r.i32();
    const left = r.i32();
    const bottom = r.i32();
    const right = r.i32();
    const nch = r.u16();
    const channels: RawChannel[] = [];
    for (let c = 0; c < nch; c++) {
      const id = r.i16();
      const len = r.u64(); // channel data length is one of the widened fields
      channels.push({ id, len });
    }
    if (r.ascii(4) !== '8BIM') throw new Error('PSB: bad blend-mode signature');
    const blend = r.ascii(4);
    const opacity = r.u8();
    r.u8(); // clipping
    const flags = r.u8();
    r.u8(); // filler
    const rec: RawRecord = {
      left, top, right, bottom, channels, blend,
      opacity: opacity / 255,
      hidden: (flags & 2) !== 0,
      name: '',
    };
    const extraLen = r.u32(); // stays 4-byte in PSB
    const extraEnd = r.off + extraLen;
    r.skip(r.u32()); // layer mask data section (pixels arrive via channel −2)
    r.skip(r.u32()); // blending ranges
    rec.name = r.pascal(4);
    // additional layer info: 4-byte key always; the length widens only
    // behind the '8B64' signature or the large-key set; odd payloads pad
    while (r.off + 12 <= extraEnd) {
      const sig = r.ascii(4);
      if (sig !== '8BIM' && sig !== '8B64') break;
      const key = r.ascii(4);
      const len = sig === '8B64' || LARGE_INFO_KEYS.has(key) ? r.u64() : r.u32();
      if (key === 'lsct' || key === 'lsdk') {
        rec.lsct = r.i32();
        r.skip(len - 4);
      } else if (key === 'luni') {
        const chars = r.u32();
        let name = '';
        for (let c = 0; c < chars; c++) name += String.fromCharCode(r.u16());
        if (name) rec.name = name;
        r.skip(len - 4 - chars * 2);
      } else {
        r.skip(len);
      }
      if (len % 2 === 1) r.skip(1);
    }
    r.off = extraEnd;
    records.push(rec);
  }

  // channel data follows the records, in record order then channel order
  interface Decoded { planes: Map<number, Plane>; mask: Plane | null }
  const decoded: Decoded[] = records.map((rec) => {
    const w = Math.max(0, rec.right - rec.left);
    const h = Math.max(0, rec.bottom - rec.top);
    const planes = new Map<number, Plane>();
    let mask: Plane | null = null;
    for (const ch of rec.channels) {
      const end = r.off + ch.len;
      if (ch.len < 2) {
        r.skip(Math.max(0, ch.len)); // empty placeholder channel
        continue;
      }
      const plane = decodeChannel(r, w, h);
      if (ch.id === -2) mask = plane;
      else planes.set(ch.id, plane);
      r.off = end;
    }
    return { planes, mask };
  });

  // assemble the ag-psd tree: file order is bottom-to-top; groups via lsct
  const roots: PsdLayer[] = [];
  const stack: PsdLayer[] = [];
  records.forEach((rec, i) => {
    if (rec.lsct === 1 || rec.lsct === 2) {
      const group: PsdLayer = { name: rec.name || 'Group', hidden: rec.hidden, opacity: rec.opacity, children: [] };
      (stack.length ? stack[stack.length - 1].children! : roots).push(group);
      stack.push(group);
      return;
    }
    if (rec.name === '</Layer group>' || rec.lsct === 3) {
      stack.pop();
      return;
    }
    const { planes, mask } = decoded[i];
    if (planes.size === 0 && !mask) return; // pure boundary/empty record
    const w = Math.max(0, rec.right - rec.left);
    const h = Math.max(0, rec.bottom - rec.top);
    const layer = {
      name: rec.name || `Layer ${i}`,
      left: rec.left, top: rec.top, right: rec.right, bottom: rec.bottom,
      hidden: rec.hidden,
      opacity: rec.opacity,
      blendMode: BLEND_KEYS[rec.blend.trim()] ?? 'normal',
    } as PsdLayer;
    const setPixels = (v: PsbCanvas | null): void => {
      (layer as { canvas?: HTMLCanvasElement | null }).canvas = v as unknown as HTMLCanvasElement;
    };
    if (planes.size > 0) setPixels(channelsToCanvas(createCanvas, planes, w, h));
    if (mask) (layer as { mask?: { canvas?: HTMLCanvasElement } }).mask = { canvas: planeToCanvas(createCanvas, mask, 'gray') as unknown as HTMLCanvasElement };
    (stack.length ? stack[stack.length - 1].children! : roots).push(layer);
  });

  r.off = sectionEnd;
  // file order is bottom-to-top; ag-psd wants top-first at EVERY level
  const flip = (l: PsdLayer): PsdLayer => {
    if (l.children) l.children = l.children.reverse().map(flip);
    return l;
  };
  return { width, height, children: roots.reverse().map(flip) };
}
