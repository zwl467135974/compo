/**
 * PSD export — writes a compo project back to a Photoshop-readable PSD using
 * a streaming, low-memory container writer (only `ag-psd`'s additional-info
 * handlers are used, to serialize live adjustment and live text blocks — never
 * pixels). The trust gate is round-trip: what Photoshop (or our own importer)
 * reads back must composite identically.
 *
 * Mapping model:
 * - image / solid layers export as flattened pixel layers (transform, clip
 *   chain and effects baked into the pixels — the layer's `full` flatten unit),
 *   cropped directly from their tight unit bounds to ink bounds, with the
 *   project's own opacity, blend mode and name;
 * - enabled raster masks export as real PSD mask channels (-2), encoded
 *   directly from the 1-byte mask plane (never an RGBA canvas);
 * - groups export as real PSD groups (open section dividers);
 * - adjustment layers export as LIVE Photoshop adjustment records for the
 *   types PSD itself has (exposure/levels/curves/hue-sat/vibrance/
 *   brightness-contrast/invert/threshold/posterize/channel-mixer/photo-
 *   filter/selective-color); engine-only effects (blurs, grain, bloom...)
 *   still bake into the composite and are reported;
 * - the merged composite is our own render, matte-blended on the fly during
 *   PackBits encoding with zero extra full-canvas copy;
 * - text layers ALSO carry a live Photoshop text record (`TySh`) next to our
 *   rendered pixels.
 *
 * Dual-target (zero Node imports): `exportPsd` writes into one exact-sized
 * `Uint8Array` (no doubling reallocations), while `exportPsdStream` drives an
 * arbitrary `PsdStreamSink` (Node's `exportPsdToFile` stages compressed layer
 * channels on disk and seeks back for header/row-count patches for O(1-layer)
 * peak RAM).
 */
import type { Psd, Layer as AgLayer } from 'ag-psd';
import { createWriter, getWriterBufferNoCopy, writeSection, writeSignature } from 'ag-psd/dist/psdWriter.js';
import { infoHandlers } from 'ag-psd/dist/additionalInfo.js';
import type { Layer, TextSpec, Manifest } from './types.js';
import type { AssetMap, ComposePlatform, Surface } from './compose.js';
import { TreeRenderer, renderMaskPlane } from './compose.js';
import { throwIfCancelled } from './cancel.js';

/** compo blend names → exact 4-byte Photoshop blend signatures. */
const BLEND_SIG: Record<string, string> = {
  normal: 'norm', multiply: 'mul ', screen: 'scrn', overlay: 'over',
  darken: 'dark', lighten: 'lite', 'soft-light': 'sLit', 'hard-light': 'hLit',
  'color-dodge': 'div ', 'color-burn': 'idiv', 'darken-color': 'dark',
  'lighten-color': 'lite', difference: 'diff', exclusion: 'smud',
  dissolve: 'diss', 'darker-color': 'dkCl', 'lighter-color': 'lgCl',
  'linear-dodge': 'lddg', 'linear-burn': 'lbrn',
  'vivid-light': 'vLit', 'linear-light': 'lLit', 'pin-light': 'pLit',
  'hard-mix': 'hMix', subtract: 'fsub', divide: 'fdiv',
  hue: 'hue ', saturation: 'sat ', color: 'colr', luminosity: 'lum ',
};

function blendSig(name: string | undefined): string {
  return (name ? BLEND_SIG[name] : undefined) ?? 'norm';
}

export interface PsdExportReport {
  /** layers written as pixel records */
  layersWritten: number;
  /** adjustments baked into the composite only (not live in the PSD) */
  bakedAdjustments: string[];
  /** layers skipped entirely (empty bounds) */
  skipped: string[];
  /** 真 mask 通道 (T20): layers exported with a real PSD mask channel */
  masksWritten: number;
}

/**
 * Streaming output target for `exportPsdStream`.
 * When `stageChannel` + `flushStagedChannels` are provided, compressed layer
 * channel payloads are handed off immediately as each layer finishes (e.g. to
 * a sequential spill file in Node) so RAM never holds all layers at once.
 * When `writeAt` is provided, composite RLE streams row-by-row directly to the
 * sink and patches the header channel count, layer count sign, and composite
 * row-count table in place.
 */
export interface PsdStreamSink {
  readonly offset: number;
  write(chunk: Uint8Array): void;
  writeAt?(offset: number, chunk: Uint8Array): void;
  stageChannel?(chunk: Uint8Array): void;
  flushStagedChannels?(): void;
}

/** compo adjustment → ag-psd adjustment record. Returns null for engine-only
 *  effects that PSD has no adjustment-layer representation for (those bake). */
function toAgAdjustment(adj: Layer['adjustment']): import('ag-psd').AdjustmentLayer | null {
  switch (adj?.type) {
    case 'exposure':
      return { type: 'exposure', exposure: adj.exposure, offset: adj.offset ?? 0, gamma: adj.gamma ?? 1 };
    case 'levels':
      return { type: 'levels', rgb: {
        shadowInput: adj.inBlack,
        highlightInput: adj.inWhite,
        shadowOutput: adj.outBlack,
        highlightOutput: adj.outWhite,
        // ag-psd scales ×100 on write (int16 fixed point): pass gamma itself
        midtoneInput: 1 / Math.max(adj.gamma, 0.001),
      } };
    case 'curves': {
      const curve = adj.points.map((p) => ({ input: p.x, output: p.y }));
      return {
        type: 'curves',
        rgb: curve,
        ...(adj.channels?.red ? { red: adj.channels.red.map((p) => ({ input: p.x, output: p.y })) } : {}),
        ...(adj.channels?.green ? { green: adj.channels.green.map((p) => ({ input: p.x, output: p.y })) } : {}),
        ...(adj.channels?.blue ? { blue: adj.channels.blue.map((p) => ({ input: p.x, output: p.y })) } : {}),
      };
    }
    case 'hue-saturation':
      return { type: 'hue/saturation', master: { a: -1, b: 0, c: 0, d: 0, hue: adj.hue, saturation: adj.saturation, lightness: adj.lightness } };
    case 'vibrance':
      return { type: 'vibrance', vibrance: adj.vibrance, saturation: adj.saturation ?? 0 };
    case 'brightness-contrast':
      return { type: 'brightness/contrast', brightness: adj.brightness, contrast: adj.contrast, useLegacy: adj.legacy === true };
    case 'invert':
      return { type: 'invert' };
    case 'threshold':
      return { type: 'threshold', level: adj.level };
    case 'posterize':
      return { type: 'posterize', levels: adj.levels };
    case 'channel-mixer':
      return {
        type: 'channel mixer',
        monochrome: adj.monochrome === true,
        ...(adj.red ? { red: { ...adj.red, constant: adj.red.const } } : {}),
        ...(adj.green ? { green: { ...adj.green, constant: adj.green.const } } : {}),
        ...(adj.blue ? { blue: { ...adj.blue, constant: adj.blue.const } } : {}),
        ...(adj.gray ? { gray: { ...adj.gray, constant: adj.gray.const } } : {}),
      };
    case 'photo-filter':
      return { type: 'photo filter', color: { r: adj.color[0], g: adj.color[1], b: adj.color[2] }, density: adj.density, preserveLuminosity: adj.preserveLuminosity === true };
    case 'selective-color': {
      const cmyk = (v: [number, number, number, number]) => ({ c: v[0], m: v[1], y: v[2], k: v[3] });
      return {
        type: 'selective color',
        mode: adj.relative ? 'relative' : 'absolute',
        reds: cmyk(adj.ranges.reds), yellows: cmyk(adj.ranges.yellows), greens: cmyk(adj.ranges.greens),
        cyans: cmyk(adj.ranges.cyans), blues: cmyk(adj.ranges.blues), magentas: cmyk(adj.ranges.magentas),
        whites: cmyk(adj.ranges.whites), neutrals: cmyk(adj.ranges.neutrals), blacks: cmyk(adj.ranges.blacks),
      };
    }
    default:
      return null;
  }
}

/** Best-effort CSS family → PostScript full name. */
const PS_FONT_NAMES: Record<string, string> = {
  'microsoft yahei': 'MicrosoftYaHei',
  simsun: 'SimSun',
  simhei: 'SimHei',
  kaiti: 'KaiTi',
  fangsong: 'FangSong',
  arial: 'ArialMT',
  georgia: 'Georgia',
  'times new roman': 'TimesNewRomanPSMT',
  'courier new': 'CourierNewPSMT',
};

function psFontName(cssFamily: string): string {
  const first = cssFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
  return PS_FONT_NAMES[first.toLowerCase()] ?? first.replace(/\s+/g, '');
}

/** compo TextSpec → ag-psd live text record. */
function toAgText(spec: TextSpec): NonNullable<AgLayer['text']> {
  const style: Record<string, unknown> = {
    font: { name: psFontName(spec.font) },
    fontSize: spec.size,
    fillColor: { r: spec.color[0], g: spec.color[1], b: spec.color[2] },
  };
  if (spec.bold === true) style.fauxBold = true;
  if (spec.italic === true) style.fauxItalic = true;
  if (spec.lineHeight !== undefined) {
    style.leading = spec.size * spec.lineHeight;
    style.autoLeading = false;
  }
  if (spec.letterSpacing !== undefined) {
    style.tracking = Math.round((spec.letterSpacing / spec.size) * 1000);
  }
  const rec: Record<string, unknown> = {
    text: spec.content.replace(/\n/g, '\r'),
    transform: [1, 0, 0, 1, spec.originX ?? 32, spec.originY ?? 32],
    style,
    paragraphStyle: { justification: spec.align },
  };
  if (spec.direction === 'vertical') rec.orientation = 'vertical';
  if (spec.runs?.length) {
    rec.styleRuns = spec.runs.map((run) => ({
      length: run.text.length,
      style: {
        font: { name: psFontName(run.font ?? spec.font) },
        fontSize: run.size ?? spec.size,
        ...(run.color ? { fillColor: { r: run.color[0], g: run.color[1], b: run.color[2] } } : {}),
      },
    }));
  }
  if (spec.boxW !== undefined) {
    rec.shapeType = 'box';
    const x0 = spec.originX ?? 32;
    const y0 = spec.originY ?? 32;
    rec.boxBounds = [y0, x0, y0 + (spec.boxH ?? spec.size * 1.25), x0 + spec.boxW];
  }
  return rec as unknown as NonNullable<AgLayer['text']>;
}

// -------------------------------------------------- additional-info metadata

const FOUR_BYTE_INFO_KEYS = new Set([
  'levl', 'Txt2', 'luni', 'vmsk', 'artb', 'artd', 'vogk', 'SoLd', 'lnk2',
  'vscg', 'vsms', 'GdFl', 'lmfx', 'lrFX', 'cinf', 'PlLd', 'Anno', 'CAI ',
  'OCIO', 'GenI', 'FEid', 'curv', 'CgEd', 'vibA', 'blwh', 'grdm',
]);
const UNPADDED_LEN_INFO_KEYS = new Set(['Txt2', 'cinf', 'extn', 'CAI ', 'OCIO']);

/** Serializes only a layer's additional-info tagged blocks (`luni`, `lsct`,
 *  live adjustment records, `TySh` text) via ag-psd's handlers — zero pixels. */
function serializeAdditionalInfo(target: Record<string, unknown>, stubPsd: Psd): Uint8Array {
  const w = createWriter(512);
  const opt = { layerIds: new Set<number>(), layerToId: new Map<unknown, number>() };
  for (const handler of infoHandlers) {
    const key = handler.key;
    if (!handler.has(target as never)) continue;
    const writeTotalLength = !UNPADDED_LEN_INFO_KEYS.has(key);
    const round = FOUR_BYTE_INFO_KEYS.has(key) ? 4 : 2;
    writeSignature(w, '8BIM');
    writeSignature(w, key);
    writeSection(w, round, () => handler.write(w, target as never, stubPsd, opt), writeTotalLength, false);
  }
  return getWriterBufferNoCopy(w).slice();
}

// ----------------------------------------------------------- PackBits RLE

/** Worst-case PackBits byte length for a single scanline of `width` samples. */
function packBitsRowMax(width: number): number {
  return width + Math.ceil(width / 128) + 2;
}

/**
 * Encodes one scanline of `width` bytes into `out` starting at `outPos` using
 * Adobe PackBits (runs of >= 3 emit a repeat packet; shorter runs merge into
 * literal packets up to 128 bytes). Returns the new `outPos`.
 */
function packBitsRow(row: Uint8Array, width: number, out: Uint8Array, outPos: number): number {
  let i = 0;
  let o = outPos;
  while (i < width) {
    const v = row[i];
    if (i + 2 < width && row[i + 1] === v && row[i + 2] === v) {
      let run = 3;
      while (run < 128 && i + run < width && row[i + run] === v) run++;
      out[o++] = (257 - run) & 0xff;
      out[o++] = v;
      i += run;
      continue;
    }
    const litStart = i;
    let lit = 1;
    i++;
    while (lit < 128 && i < width) {
      if (i + 2 < width && row[i] === row[i + 1] && row[i] === row[i + 2]) break;
      lit++;
      i++;
    }
    out[o++] = lit - 1;
    for (let k = 0; k < lit; k++) out[o++] = row[litStart + k];
  }
  return o;
}

/** Encodes a single layer channel (compression u16(1) + row counts + RLE rows)
 *  directly from an RGBA `ImageData` sub-rect. When `reusable` is supplied,
 *  writes into it and returns a subarray (zero per-channel allocation for
 *  streaming callers); otherwise returns a tightly sliced copy. */
function encodeLayerRgbaChannel(
  rgba: Uint8ClampedArray,
  srcW: number,
  x0: number,
  y0: number,
  cw: number,
  ch: number,
  offset: number,
  rowScratch: Uint8Array,
  reusable?: { buf: Uint8Array },
): Uint8Array {
  const countsOff = 2;
  const dataStart = 2 + ch * 2;
  const maxRow = packBitsRowMax(cw);
  const need = dataStart + ch * maxRow;
  let buf: Uint8Array;
  if (reusable) {
    if (reusable.buf.length < need) reusable.buf = new Uint8Array(need);
    buf = reusable.buf;
  } else {
    buf = new Uint8Array(need);
  }
  buf[0] = 0;
  buf[1] = 1; // Compression = RLE
  let pos = dataStart;
  for (let y = 0; y < ch; y++) {
    let p = ((y0 + y) * srcW + x0) * 4 + offset;
    for (let x = 0; x < cw; x++, p += 4) rowScratch[x] = rgba[p];
    const nextPos = packBitsRow(rowScratch, cw, buf, pos);
    const rowLen = nextPos - pos;
    const ci = countsOff + y * 2;
    buf[ci] = (rowLen >>> 8) & 0xff;
    buf[ci + 1] = rowLen & 0xff;
    pos = nextPos;
  }
  return reusable ? buf.subarray(0, pos) : buf.slice(0, pos);
}

/** Encodes a layer's mask channel (-2) directly from the 1-byte mask plane
 *  over `(left, top, cw, ch)` — never allocates an RGBA mask canvas. */
function encodeLayerMaskChannel(
  plane: Uint8Array | Uint8ClampedArray,
  rect: { x: number; y: number; w: number; h: number },
  left: number,
  top: number,
  cw: number,
  ch: number,
  rowScratch: Uint8Array,
  reusable?: { buf: Uint8Array },
): Uint8Array {
  const countsOff = 2;
  const dataStart = 2 + ch * 2;
  const maxRow = packBitsRowMax(cw);
  const need = dataStart + ch * maxRow;
  let buf: Uint8Array;
  if (reusable) {
    if (reusable.buf.length < need) reusable.buf = new Uint8Array(need);
    buf = reusable.buf;
  } else {
    buf = new Uint8Array(need);
  }
  buf[0] = 0;
  buf[1] = 1;
  let pos = dataStart;
  for (let y = 0; y < ch; y++) {
    const fy = top - rect.y + y;
    if (fy >= 0 && fy < rect.h) {
      const rowBase = fy * rect.w;
      for (let x = 0; x < cw; x++) {
        const fx = left - rect.x + x;
        rowScratch[x] = fx >= 0 && fx < rect.w ? plane[rowBase + fx] : 0;
      }
    } else {
      rowScratch.fill(0, 0, cw);
    }
    const nextPos = packBitsRow(rowScratch, cw, buf, pos);
    const rowLen = nextPos - pos;
    const ci = countsOff + y * 2;
    buf[ci] = (rowLen >>> 8) & 0xff;
    buf[ci + 1] = rowLen & 0xff;
    pos = nextPos;
  }
  return reusable ? buf.subarray(0, pos) : buf.slice(0, pos);
}

// ------------------------------------------------------------ binary helpers

const EMPTY_CHANNEL = new Uint8Array([0, 0]);

function u16be(v: number): Uint8Array {
  return new Uint8Array([(v >>> 8) & 0xff, v & 0xff]);
}

function i16be(v: number): Uint8Array {
  return u16be(v & 0xffff);
}

function u32be(v: number): Uint8Array {
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}

function writeAscii(buf: Uint8Array, off: number, s: string): number {
  for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i) & 0x7f;
  return off + s.length;
}

function writeI32BE(buf: Uint8Array, off: number, v: number): number {
  buf[off] = (v >>> 24) & 0xff;
  buf[off + 1] = (v >>> 16) & 0xff;
  buf[off + 2] = (v >>> 8) & 0xff;
  buf[off + 3] = v & 0xff;
  return off + 4;
}

function writeU32BE(buf: Uint8Array, off: number, v: number): number {
  return writeI32BE(buf, off, v >>> 0);
}

function writeI16BE(buf: Uint8Array, off: number, v: number): number {
  buf[off] = (v >>> 8) & 0xff;
  buf[off + 1] = v & 0xff;
  return off + 2;
}

function writeU16BE(buf: Uint8Array, off: number, v: number): number {
  buf[off] = (v >>> 8) & 0xff;
  buf[off + 1] = v & 0xff;
  return off + 2;
}

/** Pascal string padded to a 4-byte multiple (matches ag-psd's writePascalString). */
function pascalNamePadded4(name: string): Uint8Array {
  const truncated = name.slice(0, 255);
  const bytes = new Uint8Array(truncated.length);
  for (let i = 0; i < truncated.length; i++) {
    const c = truncated.charCodeAt(i);
    bytes[i] = c < 128 ? c : 0x3f;
  }
  const total = Math.ceil((bytes.length + 1) / 4) * 4;
  const out = new Uint8Array(total);
  out[0] = bytes.length;
  out.set(bytes, 1);
  return out;
}

interface EncodedLayerRec {
  header: Uint8Array;
  channels: Uint8Array[] | null;
  channelBytes: number;
}

interface LayerHeaderSpec {
  top: number;
  left: number;
  bottom: number;
  right: number;
  channelMeta: Array<{ id: number; length: number }>;
  blend: string;
  opacity: number;
  clipping: boolean;
  hidden: boolean;
  pixelsIrrelevant: boolean;
  name: string;
  mask?: { top: number; left: number; bottom: number; right: number; defaultColor: number };
  extraInfo: Uint8Array;
}

function buildLayerRecordHeader(spec: LayerHeaderSpec): Uint8Array {
  const pascal = pascalNamePadded4(spec.name);
  const maskLen = spec.mask ? 20 : 0;
  const extraLen = (4 + maskLen) + 4 + pascal.length + spec.extraInfo.length;
  const recLen = 16 + 2 + spec.channelMeta.length * 6 + 4 + 4 + 4 + 4 + extraLen;
  const out = new Uint8Array(recLen);
  let o = 0;
  o = writeI32BE(out, o, spec.top);
  o = writeI32BE(out, o, spec.left);
  o = writeI32BE(out, o, spec.bottom);
  o = writeI32BE(out, o, spec.right);
  o = writeU16BE(out, o, spec.channelMeta.length);
  for (const c of spec.channelMeta) {
    o = writeI16BE(out, o, c.id);
    o = writeU32BE(out, o, c.length);
  }
  o = writeAscii(out, o, '8BIM');
  o = writeAscii(out, o, spec.blend);
  out[o++] = Math.round(Math.max(0, Math.min(1, spec.opacity)) * 255);
  out[o++] = spec.clipping ? 1 : 0;
  let flags = 0x08;
  if (spec.hidden) flags |= 0x02;
  if (spec.pixelsIrrelevant) flags |= 0x10;
  out[o++] = flags;
  out[o++] = 0;
  o = writeU32BE(out, o, extraLen);
  o = writeU32BE(out, o, maskLen);
  if (spec.mask) {
    o = writeI32BE(out, o, spec.mask.top);
    o = writeI32BE(out, o, spec.mask.left);
    o = writeI32BE(out, o, spec.mask.bottom);
    o = writeI32BE(out, o, spec.mask.right);
    out[o++] = spec.mask.defaultColor;
    out[o++] = 0;
    out[o++] = 0;
    out[o++] = 0;
  }
  o = writeU32BE(out, o, 0);
  out.set(pascal, o);
  o += pascal.length;
  out.set(spec.extraInfo, o);
  return out;
}

// ------------------------------------------------------------- layer walk

/** Walks the manifest bottom-first, flattening ONE layer at a time via an
 *  ephemeral `TreeRenderer`, trimming directly in-place, and RLE-encoding each
 *  channel immediately (staging to `stageChannel` when supplied). */
function encodeLayerRecords(
  manifest: Manifest,
  assets: AssetMap,
  platform: ComposePlatform,
  report: PsdExportReport,
  stageChannel?: (chunk: Uint8Array) => void,
): EncodedLayerRec[] {
  const W = manifest.canvas.width;
  const H = manifest.canvas.height;
  const stubPsd = { width: W, height: H, channels: 3, bitsPerChannel: 8 } as Psd;
  const renderer = new TreeRenderer(manifest, assets, platform, { ephemeral: true });
  const byParent = new Map<string | null, Layer[]>();
  for (const layer of manifest.layers) {
    throwIfCancelled();
    const key = layer.parentId ?? null;
    const list = byParent.get(key);
    if (list) list.push(layer);
    else byParent.set(key, [layer]);
  }

  const recs: EncodedLayerRec[] = [];
  const rowScratch = new Uint8Array(Math.max(W, 1));
  const chanScratch = stageChannel ? { buf: new Uint8Array(0) } : undefined;

  const emitEmptyLayer = (spec: Omit<LayerHeaderSpec, 'top' | 'left' | 'bottom' | 'right' | 'channelMeta' | 'pixelsIrrelevant'>, pixelsIrrelevant: boolean): void => {
    const channelMeta = [
      { id: -1, length: 2 },
      { id: 0, length: 2 },
      { id: 1, length: 2 },
      { id: 2, length: 2 },
    ];
    const header = buildLayerRecordHeader({
      ...spec,
      top: 0, left: 0, bottom: 0, right: 0,
      channelMeta,
      pixelsIrrelevant,
    });
    if (stageChannel) {
      for (let i = 0; i < 4; i++) stageChannel(EMPTY_CHANNEL);
      recs.push({ header, channels: null, channelBytes: 8 });
    } else {
      recs.push({ header, channels: [EMPTY_CHANNEL, EMPTY_CHANNEL, EMPTY_CHANNEL, EMPTY_CHANNEL], channelBytes: 8 });
    }
  };

  const walk = (parentId: string | null, inheritedHidden: boolean, depth: number): void => {
    if (depth > 64) return;
    const layers = byParent.get(parentId) ?? [];
    for (const layer of layers) {
      throwIfCancelled();
      const hidden = inheritedHidden || layer.visible === false;
      const name = layer.name ?? layer.id;
      if (layer.isGroup === true) {
        const dividerInfo = serializeAdditionalInfo({
          name: '</Layer group>',
          sectionDivider: { type: 3 },
        }, stubPsd);
        emitEmptyLayer({
          name: '</Layer group>',
          blend: 'norm',
          opacity: 1,
          clipping: false,
          hidden,
          extraInfo: dividerInfo,
        }, true);
        walk(layer.id, hidden, depth + 1);
        const gSig = layer.blendMode && layer.blendMode !== 'normal' ? blendSig(layer.blendMode) : 'pass';
        const groupInfo = serializeAdditionalInfo({
          name,
          sectionDivider: { type: 1, key: gSig, subType: 0 },
        }, stubPsd);
        emitEmptyLayer({
          name,
          blend: gSig === 'pass' ? 'norm' : gSig,
          opacity: layer.opacity ?? 1,
          clipping: layer.clipTo !== undefined,
          hidden,
          extraInfo: groupInfo,
        }, true);
        continue;
      }
      if (layer.kind === 'adjustment') {
        const adjustment = layer.adjustment ? toAgAdjustment(layer.adjustment) : null;
        if (!adjustment) {
          report.bakedAdjustments.push(name);
          continue;
        }
        const adjInfo = serializeAdditionalInfo({ name, adjustment }, stubPsd);
        emitEmptyLayer({
          name,
          blend: blendSig(layer.blendMode),
          opacity: layer.opacity ?? 1,
          clipping: layer.clipTo !== undefined,
          hidden,
          extraInfo: adjInfo,
        }, true);
        continue;
      }
      if (layer.kind !== 'image' && layer.kind !== 'solid') continue;
      const unit = renderer.flattenedUnitTight(layer.id);
      if (!unit) continue;

      const sx0 = Math.max(0, -unit.x);
      const sy0 = Math.max(0, -unit.y);
      const sx1 = Math.min(unit.w, W - unit.x);
      const sy1 = Math.min(unit.h, H - unit.y);
      if (sx1 <= sx0 || sy1 <= sy0) {
        report.skipped.push(name);
        continue;
      }
      const rgba = unit.surf.getContext('2d').getImageData(0, 0, unit.w, unit.h).data as unknown as Uint8ClampedArray;
      let minX = sx1, minY = sy1, maxX = -1, maxY = -1;
      for (let y = sy0; y < sy1; y++) {
        let p = (y * unit.w + sx0) * 4 + 3;
        for (let x = sx0; x < sx1; x++, p += 4) {
          if (rgba[p] > 0) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) {
        report.skipped.push(name);
        continue;
      }
      const cw = maxX - minX + 1;
      const ch = maxY - minY + 1;
      const left = unit.x + minX;
      const top = unit.y + minY;
      const right = left + cw;
      const bottom = top + ch;

      const channelMeta: Array<{ id: number; length: number }> = [];
      const memChannels: Uint8Array[] | null = stageChannel ? null : [];
      let channelBytes = 0;

      for (const [id, off] of [[-1, 3], [0, 0], [1, 1], [2, 2]] as const) {
        const packed = encodeLayerRgbaChannel(rgba, unit.w, minX, minY, cw, ch, off, rowScratch, chanScratch);
        channelMeta.push({ id, length: packed.byteLength });
        channelBytes += packed.byteLength;
        if (stageChannel) stageChannel(packed);
        else memChannels!.push(packed);
      }

      let maskHeader: LayerHeaderSpec['mask'];
      if (layer.mask?.enabled) {
        const full = renderMaskPlane(layer, assets, platform, { x: 0, y: 0, w: W, h: H });
        if (full) {
          const packedMask = encodeLayerMaskChannel(full.plane, full.rect, left, top, cw, ch, rowScratch, chanScratch);
          channelMeta.push({ id: -2, length: packedMask.byteLength });
          channelBytes += packedMask.byteLength;
          if (stageChannel) stageChannel(packedMask);
          else memChannels!.push(packedMask);
          maskHeader = { top, left, bottom, right, defaultColor: 255 };
          report.masksWritten++;
        }
      }

      const infoTarget: Record<string, unknown> = { name };
      if (layer.text) infoTarget.text = toAgText(layer.text);
      const extraInfo = serializeAdditionalInfo(infoTarget, stubPsd);

      const header = buildLayerRecordHeader({
        top, left, bottom, right,
        channelMeta,
        blend: blendSig(layer.blendMode),
        opacity: layer.opacity ?? 1,
        clipping: layer.clipTo !== undefined,
        hidden,
        pixelsIrrelevant: false,
        name,
        mask: maskHeader,
        extraInfo,
      });
      recs.push({ header, channels: memChannels, channelBytes });
      report.layersWritten++;
    }
  };

  walk(null, false, 0);
  renderer.invalidate();

  if (recs.length === 0) {
    emitEmptyLayer({
      name: '',
      blend: 'norm',
      opacity: 1,
      clipping: false,
      hidden: false,
      extraInfo: new Uint8Array(0),
    }, false);
  }
  return recs;
}

// ------------------------------------------------------- composite helpers

function hasNonOpaqueAlpha(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 255) return true;
  }
  return false;
}

function fillCompositeRow(
  rgba: Uint8ClampedArray,
  width: number,
  y: number,
  ch: number,
  matte: boolean,
  row: Uint8Array,
): void {
  let p = y * width * 4;
  if (!matte || ch === 3) {
    p += ch;
    for (let x = 0; x < width; x++, p += 4) row[x] = rgba[p];
    return;
  }
  for (let x = 0; x < width; x++, p += 4) {
    const pa = rgba[p + 3];
    if (pa === 255 || pa === 0) {
      row[x] = rgba[p + ch];
    } else {
      const a = pa / 255;
      row[x] = Math.round(rgba[p + ch] * a + 255 * (1 - a));
    }
  }
}

function streamCompositeToSink(
  rgba: Uint8ClampedArray,
  W: number,
  H: number,
  globalAlpha: boolean,
  sink: PsdStreamSink,
): void {
  const nCh = globalAlpha ? 4 : 3;
  sink.write(u16be(1));
  const countsOff = sink.offset;
  const countsBuf = new Uint8Array(nCh * H * 2);
  sink.write(countsBuf);

  const rowScratch = new Uint8Array(Math.max(W, 1));
  const maxRow = packBitsRowMax(W);
  const chunkCap = Math.max(65536, maxRow * 2);
  const chunk = new Uint8Array(chunkCap);
  let cPos = 0;
  let ci = 0;

  for (let ch = 0; ch < nCh; ch++) {
    throwIfCancelled();
    for (let y = 0; y < H; y++) {
      fillCompositeRow(rgba, W, y, ch, globalAlpha, rowScratch);
      if (cPos + maxRow > chunkCap) {
        sink.write(chunk.subarray(0, cPos));
        cPos = 0;
      }
      const nextPos = packBitsRow(rowScratch, W, chunk, cPos);
      const rowLen = nextPos - cPos;
      countsBuf[ci++] = (rowLen >>> 8) & 0xff;
      countsBuf[ci++] = rowLen & 0xff;
      cPos = nextPos;
    }
  }
  if (cPos > 0) sink.write(chunk.subarray(0, cPos));
  sink.writeAt!(countsOff, countsBuf);
}

function encodeCompositeCompact(
  rgba: Uint8ClampedArray,
  W: number,
  H: number,
  globalAlpha: boolean,
): { counts: Uint8Array; channels: Uint8Array[]; totalBytes: number } {
  const nCh = globalAlpha ? 4 : 3;
  const counts = new Uint8Array(nCh * H * 2);
  const channels: Uint8Array[] = [];
  const rowScratch = new Uint8Array(Math.max(W, 1));
  const maxRow = packBitsRowMax(W);
  let ci = 0;
  let totalBytes = 2 + counts.byteLength;

  for (let ch = 0; ch < nCh; ch++) {
    throwIfCancelled();
    let buf = new Uint8Array(H * (W + Math.ceil(W / 128) + 2));
    let pos = 0;
    for (let y = 0; y < H; y++) {
      fillCompositeRow(rgba, W, y, ch, globalAlpha, rowScratch);
      if (pos + maxRow > buf.length) {
        const next = new Uint8Array(Math.max(buf.length * 2, pos + maxRow));
        next.set(buf.subarray(0, pos));
        buf = next;
      }
      const nextPos = packBitsRow(rowScratch, W, buf, pos);
      const rowLen = nextPos - pos;
      counts[ci++] = (rowLen >>> 8) & 0xff;
      counts[ci++] = rowLen & 0xff;
      pos = nextPos;
    }
    const tight = buf.slice(0, pos);
    channels.push(tight);
    totalBytes += tight.byteLength;
  }
  return { counts, channels, totalBytes };
}

function buildHeaderBytes(W: number, H: number, channels: number): Uint8Array {
  const out = new Uint8Array(26 + 4 + 4);
  let o = 0;
  o = writeAscii(out, o, '8BPS');
  o = writeU16BE(out, o, 1);
  o += 6;
  o = writeU16BE(out, o, channels);
  o = writeU32BE(out, o, H);
  o = writeU32BE(out, o, W);
  o = writeU16BE(out, o, 8);
  o = writeU16BE(out, o, 3);
  o = writeU32BE(out, o, 0);
  writeU32BE(out, o, 0);
  return out;
}

function renderMerged(manifest: Manifest, assets: AssetMap, platform: ComposePlatform, composite?: Surface): Surface {
  if (composite) return composite;
  const merged = platform.createCanvas(manifest.canvas.width, manifest.canvas.height);
  const renderer = new TreeRenderer(manifest, assets, platform, { ephemeral: true });
  renderer.renderTo(merged.getContext('2d'));
  renderer.invalidate();
  return merged;
}

// ------------------------------------------------------------ public exports

/**
 * Streams a loaded project as a Photoshop PSD into `sink`.
 * When `sink` supplies `stageChannel` / `flushStagedChannels` / `writeAt`
 * (as `exportPsdToFile` in `psd-write-node.ts` does), peak RAM stays O(1 layer)
 * independent of layer count and output file size.
 */
export function exportPsdStream(
  manifest: Manifest,
  assets: AssetMap,
  platform: ComposePlatform,
  sink: PsdStreamSink,
  composite?: Surface,
): PsdExportReport {
  const W = manifest.canvas.width;
  const H = manifest.canvas.height;
  const report: PsdExportReport = { layersWritten: 0, bakedAdjustments: [], skipped: [], masksWritten: 0 };

  const staged = typeof sink.stageChannel === 'function' && typeof sink.flushStagedChannels === 'function';
  const recs = encodeLayerRecords(manifest, assets, platform, report, staged ? (c) => sink.stageChannel!(c) : undefined);

  let recordsHeaderBytes = 0;
  let recordsChannelBytes = 0;
  for (const r of recs) {
    recordsHeaderBytes += r.header.byteLength;
    recordsChannelBytes += r.channelBytes;
  }
  const layerInfoRaw = 2 + recordsHeaderBytes + recordsChannelBytes;
  const layerInfoPad = (4 - (layerInfoRaw % 4)) % 4;
  const layerInfoLen = layerInfoRaw + layerInfoPad;
  const layerSectionLen = 4 + layerInfoLen + 4;

  if (typeof sink.writeAt === 'function') {
    sink.write(buildHeaderBytes(W, H, 3));
    sink.write(u32be(layerSectionLen));
    sink.write(u32be(layerInfoLen));
    const layerCountOff = sink.offset;
    sink.write(i16be(recs.length));
    for (const r of recs) sink.write(r.header);
    if (staged) {
      sink.flushStagedChannels!();
    } else {
      for (const r of recs) {
        if (r.channels) {
          for (const ch of r.channels) sink.write(ch);
          r.channels = null;
        }
      }
    }
    if (layerInfoPad > 0) sink.write(new Uint8Array(layerInfoPad));
    sink.write(u32be(0));

    const merged = renderMerged(manifest, assets, platform, composite);
    const rgba = merged.getContext('2d').getImageData(0, 0, W, H).data as unknown as Uint8ClampedArray;
    const globalAlpha = hasNonOpaqueAlpha(rgba);
    if (globalAlpha) {
      sink.writeAt(12, u16be(4));
      sink.writeAt(layerCountOff, i16be(-recs.length));
    }
    streamCompositeToSink(rgba, W, H, globalAlpha, sink);
    return report;
  }

  const merged = renderMerged(manifest, assets, platform, composite);
  const rgba = merged.getContext('2d').getImageData(0, 0, W, H).data as unknown as Uint8ClampedArray;
  const globalAlpha = hasNonOpaqueAlpha(rgba);
  const comp = encodeCompositeCompact(rgba, W, H, globalAlpha);

  sink.write(buildHeaderBytes(W, H, globalAlpha ? 4 : 3));
  sink.write(u32be(layerSectionLen));
  sink.write(u32be(layerInfoLen));
  sink.write(i16be(globalAlpha ? -recs.length : recs.length));
  for (const r of recs) sink.write(r.header);
  if (staged) {
    sink.flushStagedChannels!();
  } else {
    for (const r of recs) {
      if (r.channels) {
        for (const ch of r.channels) sink.write(ch);
        r.channels = null;
      }
    }
  }
  if (layerInfoPad > 0) sink.write(new Uint8Array(layerInfoPad));
  sink.write(u32be(0));
  sink.write(u16be(1));
  sink.write(comp.counts);
  for (let i = 0; i < comp.channels.length; i++) {
    sink.write(comp.channels[i]);
    comp.channels[i] = EMPTY_CHANNEL;
  }
  return report;
}

/**
 * Exports a loaded project as a Photoshop PSD in a single exact-sized
 * `Uint8Array` (no buffer doubling, one layer uncompressed at a time, each
 * layer's compressed channels released as copied into the output buffer).
 */
export function exportPsd(
  manifest: Manifest,
  assets: AssetMap,
  platform: ComposePlatform,
  composite?: Surface,
): { bytes: Uint8Array; report: PsdExportReport } {
  const W = manifest.canvas.width;
  const H = manifest.canvas.height;
  const report: PsdExportReport = { layersWritten: 0, bakedAdjustments: [], skipped: [], masksWritten: 0 };

  const recs = encodeLayerRecords(manifest, assets, platform, report);

  let recordsHeaderBytes = 0;
  let recordsChannelBytes = 0;
  for (const r of recs) {
    recordsHeaderBytes += r.header.byteLength;
    recordsChannelBytes += r.channelBytes;
  }
  const layerInfoRaw = 2 + recordsHeaderBytes + recordsChannelBytes;
  const layerInfoPad = (4 - (layerInfoRaw % 4)) % 4;
  const layerInfoLen = layerInfoRaw + layerInfoPad;
  const layerSectionLen = 4 + layerInfoLen + 4;

  let globalAlpha: boolean;
  let comp: { counts: Uint8Array; channels: Uint8Array[]; totalBytes: number };
  {
    const merged = renderMerged(manifest, assets, platform, composite);
    const rgba = merged.getContext('2d').getImageData(0, 0, W, H).data as unknown as Uint8ClampedArray;
    globalAlpha = hasNonOpaqueAlpha(rgba);
    comp = encodeCompositeCompact(rgba, W, H, globalAlpha);
  }

  const totalBytes = 34 + 4 + layerSectionLen + comp.totalBytes;
  const out = new Uint8Array(totalBytes);
  let pos = 0;
  const push = (chunk: Uint8Array): void => {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  };

  push(buildHeaderBytes(W, H, globalAlpha ? 4 : 3));
  push(u32be(layerSectionLen));
  push(u32be(layerInfoLen));
  push(i16be(globalAlpha ? -recs.length : recs.length));
  for (const r of recs) push(r.header);
  for (const r of recs) {
    if (r.channels) {
      for (const ch of r.channels) push(ch);
      r.channels = null;
    }
  }
  pos += layerInfoPad;
  push(u32be(0));
  push(u16be(1));
  push(comp.counts);
  for (let i = 0; i < comp.channels.length; i++) {
    push(comp.channels[i]);
    comp.channels[i] = EMPTY_CHANNEL;
  }
  return { bytes: out, report };
}
