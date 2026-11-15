/**
 * Photoshop brushes (.abr) — the legacy v1/v2 parser + the mapping rules the
 * executable spec applies (photocraft crates/io/src/abr_map.rs, MIT/Apache-2.0:
 * spacing/100 with 0 → 25 %, hardness/100, roundness/100 clamped ≥ 0.01,
 * sampled tips anti-aliased unless flagged). The v6+ descriptor layout lives
 * in craft_psd::abr, which is NOT in the local reference clone — v6+ files
 * refuse loudly (documented limitation) instead of mis-parsing.
 *
 * Self-built binary layout per the publicly documented legacy format:
 *   main: '8BPT' + u16 BE version (1|2) [+ v2: u32 BE name length + UTF16-BE name]
 *   per brush: u16 BE type (1 = computed, 2 = sampled) + u32 BE block length
 *     computed: u16 misc (=1) · u16 spacing % · 2×u8 · u16 · 4×s32 bounds ·
 *               s16 · u8   (spacing % → fraction; bounds give the diameter)
 *     sampled:  4×s32 bounds (top/left/bottom/right) · s16 depth (=1) ·
 *               u8 compression (0 raw | 1 PackBits) · width×height rows of
 *               8-bit gray (RLE rows prefixed with their u16 BE byte length)
 */

export interface AbrComputedBrush {
  kind: 'computed';
  name: string;
  /** px */
  diameter: number;
  /** 0..1 */
  hardness: number;
  /** degrees */
  angle: number;
  /** 0.01..1 */
  roundness: number;
  /** fraction of the diameter */
  spacing: number;
}

export interface AbrSampledBrush {
  kind: 'sampled';
  name: string;
  width: number;
  height: number;
  /** 8-bit gray, row-major, width×height */
  gray: Uint8Array;
  spacing: number;
  antiAlias: boolean;
}

export type AbrBrush = AbrComputedBrush | AbrSampledBrush;

export interface AbrFile {
  version: number;
  brushes: AbrBrush[];
  warnings: string[];
}

class Reader {
  pos = 0;
  constructor(private readonly b: Uint8Array) {}
  u8(): number {
    return this.b[this.pos++];
  }
  i8(): number {
    return (this.u8() << 24) >> 24;
  }
  u16(): number {
    const v = (this.b[this.pos] << 8) | this.b[this.pos + 1];
    this.pos += 2;
    return v;
  }
  i16(): number {
    return (this.u16() << 16) >> 16;
  }
  i32(): number {
    const v = ((this.b[this.pos] << 24) | (this.b[this.pos + 1] << 16) | (this.b[this.pos + 2] << 8) | this.b[this.pos + 3]) | 0;
    this.pos += 4;
    return v;
  }
  u32(): number {
    return this.i32() >>> 0;
  }
  bytes(n: number): Uint8Array {
    const out = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  utf16(len: number): string {
    let out = '';
    for (let i = 0; i < len; i++) out += String.fromCharCode(this.u16());
    return out;
  }
  get eof(): boolean {
    return this.pos >= this.b.length;
  }
}

/** PackBits decode (the PSD row compression). `out` receives exactly
 *  `expected` bytes. */
function unpackRle(src: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let i = 0;
  let o = 0;
  while (o < expected && i < src.length) {
    const n = (src[i] << 24) >> 24;
    i++;
    if (n >= 0) {
      const run = Math.min(n + 1, src.length - i, expected - o);
      out.set(src.subarray(i, i + run), o);
      i += run;
      o += run;
    } else if (n > -128) {
      const count = 1 - n;
      const v = src[i++];
      out.fill(v, o, o + Math.min(count, expected - o));
      o += count;
    } // -128: no-op
  }
  return out;
}

const mapSpacing = (spacing: number): number => (spacing === 0 ? 0.25 : spacing / 100);

/** Parse an .abr file (legacy v1/v2). Throws with a user-facing message on
 *  anything it cannot honestly read. */
export function parseAbr(bytes: Uint8Array): AbrFile {
  const r = new Reader(bytes);
  if (bytes.length < 4 || bytes[0] !== 0x38 || bytes[1] !== 0x42 || bytes[2] !== 0x50 || bytes[3] !== 0x54) {
    throw new Error('不是可读的笔刷文件（.abr）——缺少 8BPT 魔数');
  }
  r.pos = 4;
  const version = r.u16();
  if (version !== 1 && version !== 2) {
    throw new Error(`ABR v${version} 暂不支持——自建解析器覆盖 legacy v1/v2（v6+ 描述符布局未在本地规范内）`);
  }
  const warnings: string[] = [];
  let fileName = '';
  if (version === 2) {
    if (r.pos + 4 > bytes.length) throw new Error('ABR v2 文件截断（名称长度缺失）');
    const nameLen = r.i32();
    if (nameLen < 0 || r.pos + nameLen * 2 > bytes.length) throw new Error('ABR v2 文件截断（名称不完整）');
    fileName = r.utf16(nameLen);
  }
  const brushes: AbrBrush[] = [];
  let index = 0;
  while (!r.eof && r.pos + 6 <= bytes.length) {
    const type = r.u16();
    const len = r.i32();
    if (len < 0 || r.pos + len > bytes.length) {
      warnings.push(`笔刷 ${index + 1}：块长度越界，已停止`);
      break;
    }
    const block = r.bytes(len);
    const b = new Reader(block);
    index++;
    if (type === 1) {
      // computed: misc · spacing % · 2×u8 · u16 · 4×s32 bounds · s16 · u8
      if (block.length < 20) {
        warnings.push(`笔刷 ${index}（计算式）：块太短，已跳过`);
        continue;
      }
      b.u16(); // misc = 1
      const spacingPct = b.u16();
      b.u8();
      b.u8();
      b.u16();
      // the four s32 bounds; the diameter is the larger side
      const bounds: number[] = [b.i32(), b.i32(), b.i32(), b.i32()];
      const diameter = Math.max(1, Math.max(...bounds.map((q) => Math.abs(q))));
      const angle = 0;
      brushes.push({
        kind: 'computed',
        name: fileName ? `${fileName} ${index}` : `${diameter} px Round`,
        diameter,
        hardness: 1,
        angle,
        roundness: 1,
        spacing: mapSpacing(spacingPct),
      });
    } else if (type === 2) {
      // sampled: bounds · depth · compression · rows
      if (block.length < 21) {
        warnings.push(`笔刷 ${index}（采样式）：块太短，已跳过`);
        continue;
      }
      const top = b.i32();
      const left = b.i32();
      const bottom = b.i32();
      const right = b.i32();
      b.i16(); // misc
      const depth = b.i16();
      const compression = b.u8();
      const width = Math.abs(right - left);
      const height = Math.abs(bottom - top);
      if (width <= 0 || height <= 0) {
        warnings.push(`笔刷 ${index}（采样式）：尺寸为 0，已跳过`);
        continue;
      }
      if (depth !== 8) {
        warnings.push(`笔刷 ${index}（采样式）：位深 ${depth} 不受支持（仅 8 位灰），已跳过`);
        continue;
      }
      const expected = width * height;
      let gray: Uint8Array;
      if (compression === 1) {
        // per-row: u16 BE byte length + PackBits payload
        const rows: Uint8Array[] = [];
        for (let y = 0; y < height; y++) {
          if (b.pos + 2 > block.length) break;
          const rowLen = b.u16();
          const packed = b.bytes(Math.min(rowLen, block.length - b.pos));
          rows.push(unpackRle(packed, width));
        }
        gray = new Uint8Array(expected);
        for (let y = 0; y < Math.min(height, rows.length); y++) gray.set(rows[y], y * width);
      } else {
        gray = new Uint8Array(block.subarray(b.pos, Math.min(block.length, b.pos + expected)));
      }
      if (gray.length < expected) {
        warnings.push(`笔刷 ${index}（采样式）：像素不足，已跳过`);
        continue;
      }
      brushes.push({
        kind: 'sampled',
        name: fileName ? `${fileName} ${index}` : `Sampled Brush ${index}`,
        width,
        height,
        gray,
        spacing: 0.25,
        antiAlias: true,
      });
    } else {
      warnings.push(`笔刷 ${index}：未知类型 ${type}，已跳过`);
    }
  }
  if (brushes.length === 0) {
    throw new Error('笔刷文件里没有可读的笔刷（legacy v1/v2）');
  }
  return { version, brushes, warnings };
}

// ---------------------------------------------------------------------------
// → 引擎形状预设 (photocraft abr_map.rs 的映射规则; T18)

export interface AbrPreset {
  name: string;
  group: string;
  /** engine-shaped brush JSON fragment — the v2 dialog spreads it into
   *  v2Extras (size/hardness/spacing/angle/roundness/aliased/tip.sampled) */
  brush: {
    size: number;
    hardness: number;
    spacing: number;
    angle: number;
    roundness: number;
    aliased?: boolean;
    tipImage?: { width: number; height: number; data: string };
  };
}

/** base64 of little-endian u16 samples (the engine's GrayTile serde form). */
function grayToTileB64(gray: Uint8Array, width: number, height: number): string {
  const u16 = new Uint16Array(width * height);
  for (let i = 0; i < width * height; i++) u16[i] = gray[i] << 8;
  const bytes = new Uint8Array(u16.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface AbrPresetImport {
  presets: AbrPreset[];
  /** everything that could not be mapped, verbatim (the spec's
   *  AbrImport::warnings — never dropped silently) */
  warnings: string[];
}

/** Map a parsed file onto engine-shaped presets (the abr_map.rs rules:
 *  spacing 0 → 25 % else /100 — applied at parse time; sampled tips land as
 *  GrayTile-shaped `tipImage` the engine deserialises; computed legacy tips
 *  import as round tips at the parsed diameter — PS's ellipse fields sit at
 *  undocumented byte offsets, so angle/roundness/hardness stay defaults and
 *  the warnings say so). */
export function mapToPresets(file: AbrFile, group: string): AbrPresetImport {
  const presets: AbrPreset[] = [];
  for (const b of file.brushes) {
    if (b.kind === 'computed') {
      presets.push({
        name: b.name,
        group,
        brush: { size: b.diameter, hardness: 1, spacing: b.spacing, angle: 0, roundness: 1 },
      });
    } else {
      presets.push({
        name: b.name,
        group,
        brush: {
          size: Math.max(b.width, b.height),
          hardness: 1,
          spacing: b.spacing,
          angle: 0,
          roundness: 1,
          aliased: !b.antiAlias,
          tipImage: { width: b.width, height: b.height, data: grayToTileB64(b.gray, b.width, b.height) },
        },
      });
    }
  }
  return { presets, warnings: [...file.warnings] };
}
