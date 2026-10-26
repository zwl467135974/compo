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
import { createReader, type PsdReader } from 'ag-psd/dist/psdReader.js';
import { infoHandlersMap } from 'ag-psd/dist/additionalInfo.js';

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

// the full raw blend-key table (ag-psd helpers.js is the reference); the
// nine-key version silently degraded soft-light backgrounds to normal — a
// whole-file brightness error no per-layer toggle could isolate
const BLEND_KEYS: Record<string, PsdLayer['blendMode']> = {
  norm: 'normal', diss: 'dissolve',
  dark: 'darken', mul: 'multiply', idiv: 'color burn', lbrn: 'linear burn', dkCl: 'darker color',
  lite: 'lighten', scrn: 'screen', div: 'color dodge', lddg: 'linear dodge', lgCl: 'lighter color',
  over: 'overlay', sLit: 'soft light', hLit: 'hard light', vLit: 'vivid light', lLit: 'linear light',
  pLit: 'pin light', hMix: 'hard mix', diff: 'difference', smud: 'exclusion',
  fsub: 'subtract', fdiv: 'divide',
  hue: 'hue', sat: 'saturation', colr: 'color', lum: 'luminosity',
  pass: 'pass through',
  cdvg: 'color dodge', cbrn: 'color burn', // pre-PS6 legacy spellings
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
  f32(): number { const v = this.view.getFloat32(this.off); this.off += 4; return v; }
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
  /** clipping bit: this layer paints only inside the nearest base below */
  clipped?: boolean;
  /** descriptor-based additional-info blocks, in file order */
  info?: Array<{ key: string; bytes: Uint8Array }>;
  /** the layer-mask-data block: channel −2 decodes at THIS rect, which is
   *  often larger than or offset from the layer's own bounds (a glow layer's
   *  mask can be a canvas-wide band). defaultColor is the colour OUTSIDE the
   *  rect; the group-mask heuristic in psd.ts needs it. */
  maskRect?: { left: number; top: number; right: number; bottom: number; defaultColor: number; disabled: boolean };
}

/** Additional-info keys whose payloads are width-independent descriptors —
 *  ag-psd's own handlers decode them over a scratch reader, so PSB layers get
 *  the SAME effects/text objects the PSD path yields. Order is file order:
 *  the handlers' internal fallbacks depend on it (lrFX only fills in when no
 *  lfx2/lmfx precedes it — its copy is stale defaults). */
// NOTE: 'vmsk'/'vsms' (vector masks) were tried here (2026-10-26) and are
// deliberately NOT forwarded. Rendering them needs the shape's live vector
// STROKE ('vscg' gradient stroke content), which we do not rasterize — the
// stored channel pixels of such layers are a STALE writer cache (measured on
// 消除星星-UI: PS's preview and psd-tools' stack both hide 矩形 10 拷贝 2's
// pill where its channel raster paints it solid), and masking those pixels by
// the path's full coverage regressed the file 1.80 → 21.28. Until a vscg
// gradient-stroke rasterizer exists, these masks stay unimported.
const INFO_KEYS = new Set(['lfx2', 'lmfx', 'lrFX', 'TySh', 'iOpa']);

function applyInfoBlocks(layer: PsdLayer, blocks: Array<{ key: string; bytes: Uint8Array }>, width: number, height: number): void {
  for (const b of blocks) {
    const handler = (infoHandlersMap as Record<string, { read(r: PsdReader, t: PsdLayer, left: () => number, psd?: unknown, ir?: unknown): void } | undefined>)[b.key];
    if (!handler) continue;
    try {
      const rd = createReader(b.bytes.buffer, b.bytes.byteOffset, b.bytes.byteLength);
      // the vmsk handler scales its paths against { width, height } — the
      // canvas dims, the same context ag-psd's own reader passes
      handler.read(rd, layer, () => b.bytes.byteLength - rd.offset, { width, height });
    } catch { /* one bad block must not sink the layer's pixels */ }
  }
}

interface Plane { w: number; h: number; data: Uint8Array }

/** 32-bit samples are LINEAR and unclipped (round-19 finding: Photoshop
 *  stores 32-bit documents linear; the 8-bit preview applies a plain 1/2.2
 *  power, like ag-psd does for PSD layer data). */
function f32To8(f: number): number {
  return Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(f, 0), 1 / 2.2) * 255)));
}

function decodeChannel(r: Reader, w: number, h: number, depth = 8): Plane {
  const compression = r.u16();
  if (compression === 0) {
    if (depth === 8) {
      const out = new Uint8Array(w * h);
      for (let i = 0; i < out.length; i++) out[i] = r.u8();
      return { w, h, data: out };
    }
    if (depth === 32) {
      const out = new Uint8Array(w * h);
      for (let i = 0; i < out.length; i++) {
        out[i] = f32To8(r.f32());
      }
      return { w, h, data: out };
    }
    throw new Error(`PSB: unsupported bit depth ${depth} for raw channels`);
  }
  if (compression === 1) {
    // PSB: 4 bytes per row in the length table (PSD used 2)
    const rowBytes: number[] = [];
    for (let y = 0; y < h; y++) rowBytes.push(r.u32());
    if (depth === 8) {
      const out = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        const packed = r.peek(rowBytes[y], r.off);
        r.off += rowBytes[y];
        unpackBits(packed, out, y * w);
      }
      return { w, h, data: out };
    }
    if (depth === 32) {
      const out = new Uint8Array(w * h);
      const tmp = new Uint8Array(w * 4);
      for (let y = 0; y < h; y++) {
        const packed = r.peek(rowBytes[y], r.off);
        r.off += rowBytes[y];
        unpackBits(packed, tmp, 0);
        // PSD floats are BIG-endian; a Float32Array view would misread on LE
        const dvv = new DataView(tmp.buffer, tmp.byteOffset);
        for (let x = 0; x < w; x++) out[y * w + x] = f32To8(dvv.getFloat32(x * 4));
      }
      return { w, h, data: out };
    }
    throw new Error(`PSB: unsupported bit depth ${depth} for RLE channels`);
  }
  throw new Error(`PSB: unsupported channel compression ${compression} (zip channels need a future pass)`);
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

/** Merged-preview section that follows the layer & mask section. One
 *  compression field for the whole document, then the channels planar;
 *  the RLE row table covers every row of every channel (unlike layer
 *  channel blocks, which each carry their own table). */
function readComposite(r: Reader, create: PsbCanvasFactory, w: number, h: number, chCount: number, depth = 8): PsbCanvas {
  const compression = r.u16();
  const planes = new Map<number, Plane>();
  if (compression === 0) {
    for (let c = 0; c < chCount; c++) {
      if (depth === 8) {
        const out = new Uint8Array(w * h);
        for (let i = 0; i < out.length; i++) out[i] = r.u8();
        planes.set(c, { w, h, data: out });
      } else if (depth === 32) {
        const out = new Uint8Array(w * h);
        for (let i = 0; i < out.length; i++) {
          out[i] = f32To8(r.f32());
        }
        planes.set(c, { w, h, data: out });
      }
    }
  } else if (compression === 1) {
    const rowBytes: number[] = [];
    for (let i = 0; i < h * chCount; i++) rowBytes.push(r.u32());
    for (let c = 0; c < chCount; c++) {
      if (depth === 8) {
        const out = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) {
          const packed = r.peek(rowBytes[c * h + y], r.off);
          r.off += rowBytes[c * h + y];
          unpackBits(packed, out, y * w);
        }
        planes.set(c, { w, h, data: out });
      } else if (depth === 32) {
        const out = new Uint8Array(w * h);
        const tmp = new Uint8Array(w * 4);
        for (let y = 0; y < h; y++) {
          const packed = r.peek(rowBytes[c * h + y], r.off);
          r.off += rowBytes[c * h + y];
          unpackBits(packed, tmp, 0);
          // PSD floats are BIG-endian; a Float32Array view would misread on LE
          const dvv = new DataView(tmp.buffer, tmp.byteOffset);
          for (let x = 0; x < w; x++) out[y * w + x] = f32To8(dvv.getFloat32(x * 4));
        }
        planes.set(c, { w, h, data: out });
      }
    }
  } else {
    throw new Error(`PSB 拼合图使用了不支持的压缩方式（${compression}）`);
  }
  return channelsToCanvas(create, planes, w, h);
}

export function parsePsb(buffer: Uint8Array, createCanvas: PsbCanvasFactory, opts?: { flattenOnly?: boolean }): Psd {
  const r = new Reader(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const signature = r.ascii(4);
  const adobe = signature === '8BPB';
  if (!adobe && signature !== '8BPS') throw new Error('不是有效的 PSB 文件（签名既不是 8BPB 也不是 8BPS）');
  const version = r.u16();
  if (version !== 2) throw new Error(`PSB 版本异常：${version}`);
  r.skip(adobe ? 8 : 6); // Adobe reserves 8 bytes; Compositor's variant keeps PSD's 6
  const docChannels = r.u16(); // channel count (document level)
  const height = adobe ? r.i64() : r.u32();
  const width = adobe ? r.i64() : r.u32();
  const depth = r.u16();
  const colorMode = r.u16();
  if (depth !== 8 && depth !== 32) throw new Error(`此 PSB 为 ${depth}-bit 深度，暂只支持 8-bit 或 32-bit`);
  if (colorMode !== 3) throw new Error(`此 PSB 不是 RGB 文档（颜色模式 ${colorMode}），暂不支持`);
  // Adobe's variant widens these section lengths to 8; Compositor's keeps 4
  r.skip(adobe ? r.u64() : r.u32()); // color mode data
  r.skip(adobe ? r.u64() : r.u32()); // image resources

  const sectionLen = r.u64(); // layer & mask info
  const sectionEnd = r.off + sectionLen;
  if (opts?.flattenOnly) {
    // huge-file choice: skip the whole layer section, read just the merged
    // preview (sectionEnd already bounds what we are jumping over)
    const out: Psd = { width, height, children: [] };
    r.off = sectionEnd;
    (out as { canvas?: HTMLCanvasElement }).canvas = readComposite(r, createCanvas, width, height, docChannels, depth) as unknown as HTMLCanvasElement;
    return out;
  }
  if (sectionLen === 0) {
    // flattened-only PSB: no layer records — the merged preview starts right
    // here (walking the layer-info fields would eat into it)
    const flat: Psd = { width, height, children: [] };
    (flat as { canvas?: HTMLCanvasElement }).canvas = readComposite(r, createCanvas, width, height, docChannels, depth) as unknown as HTMLCanvasElement;
    return flat;
  }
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
    const clipping = r.u8();
    const flags = r.u8();
    r.u8(); // filler
    const rec: RawRecord = {
      left, top, right, bottom, channels, blend,
      opacity: opacity / 255,
      hidden: (flags & 2) !== 0,
      clipped: clipping !== 0,
      name: '',
    };
    const extraLen = r.u32(); // stays 4-byte in PSB
    const extraEnd = r.off + extraLen;
    // layer mask data (pixels arrive via channel −2): rect + default colour +
    // flags, widths identical to PSD. Real-mask parameters (size 36) refine
    // vector masks only — the base rect sizes the raster decode.
    const maskLen = r.u32();
    const maskEnd = r.off + maskLen;
    if (maskLen >= 20) {
      const mTop = r.i32(), mLeft = r.i32(), mBottom = r.i32(), mRight = r.i32();
      const defaultColor = r.u8();
      const flags = r.u8();
      if (mRight - mLeft > 0 && mBottom - mTop > 0) {
        rec.maskRect = { left: mLeft, top: mTop, right: mRight, bottom: mBottom, defaultColor, disabled: (flags & 2) !== 0 };
      }
    }
    r.off = maskEnd;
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
      } else if (INFO_KEYS.has(key)) {
        (rec.info ??= []).push({ key, bytes: r.peek(len, r.off) });
        r.skip(len);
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
      const isMaskCh = ch.id === -2 || ch.id === -3;
      const mr = rec.maskRect;
      const plane = decodeChannel(
        r,
        isMaskCh && mr ? Math.max(0, mr.right - mr.left) : w,
        isMaskCh && mr ? Math.max(0, mr.bottom - mr.top) : h,
        depth,
      );
      if (ch.id === -2) mask = plane;
      else if (ch.id === -3 && !mask) mask = plane; // real user mask stands in when −2 is absent
      else planes.set(ch.id, plane);
      r.off = end;
    }
    return { planes, mask };
  });

  // assemble the ag-psd-shaped tree. Real files store, bottom-to-top:
  // [closer(lsct3), children…, folder(lsct1)] — the folder record is the
  // group's TOP. Mirror ag-psd's reader exactly: iterate top-first, unshift
  // every layer and push/pop the group stack, which lands children[0] on the
  // bottom at every level (the order convertPsd expects).
  const roots: PsdLayer[] = [];
  const parentStack: Array<{ children?: PsdLayer[] }> = [{ children: roots }];
  const pushLayer = (l: PsdLayer): void => {
    const p = parentStack[parentStack.length - 1];
    (p.children ??= []).unshift(l);
  };
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i];
    if (rec.lsct === 1 || rec.lsct === 2) {
      const group: PsdLayer = { name: rec.name || 'Group', hidden: rec.hidden, opacity: rec.opacity, children: [] };
      if (rec.clipped) group.clipping = true;
      if (rec.info) applyInfoBlocks(group, rec.info, width, height);
      pushLayer(group);
      parentStack.push(group);
      continue;
    }
    if (rec.lsct === 3 || rec.name === '</Layer group>') { parentStack.pop(); continue; }
    const { planes, mask } = decoded[i];
    if (planes.size === 0 && !mask) continue; // pure boundary/empty record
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
    if (mask) {
      const mr = rec.maskRect;
      // the ag-psd mask shape: canvas at the mask's own rect, placed in
      // document space by psd.ts's attachPixelMask (maskLinked false), and
      // defaultColor for the uniform-mask heuristic
      (layer as { mask?: Record<string, unknown> }).mask = mr
        ? {
            canvas: planeToCanvas(createCanvas, mask, 'gray') as unknown as HTMLCanvasElement,
            left: mr.left, top: mr.top, right: mr.right, bottom: mr.bottom,
            defaultColor: mr.defaultColor, disabled: mr.disabled,
          }
        : { canvas: planeToCanvas(createCanvas, mask, 'gray') as unknown as HTMLCanvasElement };
    }
    if (rec.clipped) layer.clipping = true;
    if (rec.info) applyInfoBlocks(layer, rec.info, width, height);
    pushLayer(layer);
  }

  // records arrive bottom-to-top and push in order — roots and every group's
  // children are already bottom-first, the order convertPsd expects
  const children = roots;
  const out: Psd = { width, height, children };

  // layer & mask section tail: the document's patterns ('Patt'/'Pat2'/'Pat3'
  // blocks). The tail's BLOCK FRAMING is writer-dependent — some writers
  // (Photopea-class; seen on CDN-sourced files) leave stray bytes between the
  // channel data and the first block — so locate pattern frames by byte scan,
  // the same robust-locator pattern as readFilterEffectMasks, and decode each
  // through ag-psd's own handler onto the document. Zero-length Patt
  // placeholders (references with no data) skip.
  if (r.off < sectionEnd) {
    const tailStart = r.off;
    r.off = sectionEnd;
    const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    for (let p = tailStart; p + 12 <= sectionEnd; p++) {
      if (buffer[p] !== 0x38 || buffer[p + 1] !== 0x42 || buffer[p + 2] !== 0x49 || buffer[p + 3] !== 0x4d) continue; // '8BIM'
      if (buffer[p + 4] !== 0x50 || buffer[p + 5] !== 0x61 || buffer[p + 6] !== 0x74) continue; // 'Pat*'
      const kind = buffer[p + 7];
      if (kind !== 0x74 && kind !== 0x32 && kind !== 0x33) continue; // 't'/'2'/'3'
      const len = kind === 0x74 ? dv.getUint32(p + 8) : Number(dv.getBigUint64(p + 8));
      if (len <= 4 || p + 12 + len > sectionEnd) continue; // placeholder frame or not a real block
      const key = String.fromCharCode(buffer[p + 4], buffer[p + 5], buffer[p + 6], buffer[p + 7]);
      applyInfoBlocks(out, [{ key, bytes: r.peek(len, p + 12) }], width, height);
      p += 11 + len; // the loop's p++ lands past the frame
    }
  }
  // flattened-only PSB (no layer section): expose the merged preview so the
  // import falls back to a single image layer, like a flattened PSD
  if (children.length === 0 && width > 0 && height > 0) {
    (out as { canvas?: HTMLCanvasElement }).canvas = readComposite(r, createCanvas, width, height, docChannels, depth) as unknown as HTMLCanvasElement;
  }
  return out;
}
