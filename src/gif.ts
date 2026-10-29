/**
 * GIF89a decoder + encoder, hand-rolled and dual-target (node + browser,
 * zero dependencies — the deep-color precedent). Compositor leans on
 * ImageIO/CoreGraphics here; we can't, so this file IS the spec:
 *  - decode: LZW with variable code width, interlace, local color tables,
 *    transparency, disposal 0-3 (composited to full-canvas frames, the
 *    model our layers materialize), NETSCAPE loop count
 *  - encode: median-cut palette (exact when the pixels fit), full-frame
 *    descriptors with disposal 2, per-frame delays, loop extension
 *
 * Straight RGBA throughout — the moment a canvas touches these bytes,
 * alpha-0 pixels lose the color they carry.
 */

export interface GifFrame {
  /** straight RGBA, width×height of the logical screen */
  rgba: Uint8ClampedArray;
  delayMs: number;
}

export interface DecodedGif {
  width: number;
  height: number;
  /** 0 = loop forever (NETSCAPE semantics); 1 = play once */
  loopCount: number;
  frames: GifFrame[];
}

export class GifError extends Error {}

/** Decodes a GIF87a/89a byte stream to full-canvas RGBA frames. */
export function decodeGif(bytes: Uint8Array, limits: { maxFrames: number; maxTotalPixels: number }): DecodedGif {
  let pos = 0;
  const u8 = (): number => {
    if (pos >= bytes.length) throw new GifError('GIF: unexpected end of file');
    return bytes[pos++];
  };
  const u16 = (): number => u8() | (u8() << 8);
  const ascii = (n: number): string => {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(u8());
    return s;
  };
  const magic = ascii(6);
  if (magic !== 'GIF87a' && magic !== 'GIF89a') throw new GifError('GIF: not a GIF file');
  const W = u16();
  const H = u16();
  if (W === 0 || H === 0) throw new GifError('GIF: zero-sized canvas');
  const lsd = u8();
  u8(); // background color index — viewers composite over transparency, not bg
  u8(); // pixel aspect ratio
  let gct: Uint8Array | null = null;
  if (lsd & 0x80) gct = bytes.subarray(pos, pos + 3 * (2 << (lsd & 7)));
  if (gct) pos += gct.length;

  const canvas = new Uint8ClampedArray(W * H * 4);
  const frames: GifFrame[] = [];
  let loopCount = 1; // no NETSCAPE block = play once
  let gce: { disposal: number; delayCs: number; transIdx: number } | null = null;

  const totalPixelCap = (): void => {
    if (frames.length + 1 > limits.maxFrames) {
      throw new GifError(`GIF: too many frames (${frames.length + 1} > ${limits.maxFrames})`);
    }
    if ((frames.length + 1) * W * H > limits.maxTotalPixels) {
      throw new GifError('GIF: animation exceeds the total-pixel budget');
    }
  };

  // Reads one sub-block chain into a fresh buffer (LZW data / app payloads).
  const subBlocks = (): Uint8Array => {
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const n = u8();
      if (n === 0) break;
      const chunk = bytes.subarray(pos, pos + n);
      if (chunk.length !== n) throw new GifError('GIF: truncated sub-block');
      pos += n;
      parts.push(chunk);
      total += n;
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };

  for (;;) {
    const blockType = u8();
    if (blockType === 0x3b) break; // trailer
    if (blockType === 0x21) {
      const label = u8();
      if (label === 0xf9) {
        // graphic control: disposal<<2 | userInput<<1 | transparentFlag, delay, index
        const data = subBlocks();
        if (data.length >= 4) {
          gce = {
            disposal: (data[0] >> 2) & 7,
            delayCs: data[1] | (data[2] << 8),
            transIdx: data[0] & 1 ? data[3] : -1,
          };
        }
      } else if (label === 0xff) {
        const size = u8(); // application block: an 11-byte identifier (spec)
        const app = ascii(Math.min(11, size));
        if (size > 11) pos += size - 11; // lenient: some writers pad the id
        const data = subBlocks();
        if (app.startsWith('NETSCAPE') && data.length >= 3 && data[0] === 1) {
          loopCount = data[1] | (data[2] << 8);
        }
      } else {
        subBlocks(); // comment / plain text — skipped
      }
      continue;
    }
    if (blockType !== 0x2c) throw new GifError(`GIF: unknown block 0x${blockType.toString(16)}`);

    // image descriptor
    const ix = u16();
    const iy = u16();
    const iw = u16();
    const ih = u16();
    if (iw === 0 || ih === 0) throw new GifError('GIF: zero-sized frame');
    const packed = u8();
    let table = gct;
    if (packed & 0x80) {
      table = bytes.subarray(pos, pos + 3 * (2 << (packed & 7)));
      pos += table.length;
    }
    if (!table) throw new GifError('GIF: no color table for frame');
    const minCodeSize = u8();
    if (minCodeSize < 2 || minCodeSize > 11) throw new GifError('GIF: bad LZW code size');
    const indices = lzwDecode(minCodeSize, subBlocks(), iw * ih);

    totalPixelCap();
    const saved = gce?.disposal === 3 ? canvas.slice() : null;
    // interlace: stored rows arrive in four passes (0/8, 4/8, 2/4, 1/2)
    const pass1 = Math.ceil(ih / 8);
    const pass2 = Math.ceil(Math.max(0, ih - 4) / 8);
    const pass3 = Math.ceil(Math.max(0, ih - 2) / 4);
    const destRow = (stored: number): number => {
      if (stored < pass1) return stored * 8;
      stored -= pass1;
      if (stored < pass2) return 4 + stored * 8;
      stored -= pass2;
      if (stored < pass3) return 2 + stored * 4;
      return 1 + (stored - pass3) * 2;
    };
    // map indices onto the compositing canvas; transparent pixels leave the
    // underlying canvas untouched (that IS transparency in GIF)
    for (let row = 0; row < ih; row++) {
      const y = packed & 0x40 ? destRow(row) : row;
      if (y >= ih) break;
      const cy = iy + y;
      if (cy >= H) continue;
      for (let x = 0; x < iw; x++) {
        const cx = ix + x;
        if (cx >= W) continue;
        const idx = indices[y * iw + x];
        if (gce && idx === gce.transIdx) continue;
        const t = idx * 3;
        if (t + 2 >= table.length) continue; // index beyond the table: skip (viewer behavior)
        const o = (cy * W + cx) * 4;
        canvas[o] = table[t];
        canvas[o + 1] = table[t + 1];
        canvas[o + 2] = table[t + 2];
        canvas[o + 3] = 255;
      }
    }
    frames.push({ rgba: canvas.slice(), delayMs: gce ? Math.max(0, gce.delayCs) * 10 : 100 });
    if (gce?.disposal === 2) {
      // restore to background: viewers clear the frame rect to transparent
      for (let y = Math.max(0, iy); y < Math.min(H, iy + ih); y++) {
        canvas.fill(0, (y * W + Math.max(0, ix)) * 4, (y * W + Math.min(W, ix + iw)) * 4);
      }
    } else if (gce?.disposal === 3 && saved) {
      canvas.set(saved);
    }
    gce = null;
  }
  if (!frames.length) throw new GifError('GIF: no frames');
  return { width: W, height: H, loopCount, frames };
}

/** GIF LZW expand: variable-width codes, LSB-first, dictionary via flat arrays. */
function lzwDecode(minCodeSize: number, data: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let bitBuf = 0;
  let bitCnt = 0;
  let dp = 0;
  let op = 0;
  let prev = -1;
  for (;;) {
    while (bitCnt < codeSize) {
      if (dp >= data.length) {
        if (op < expected) out.fill(0, op); // truncated stream: viewers fill with color 0
        return out;
      }
      bitBuf |= data[dp++] << bitCnt;
      bitCnt += 8;
    }
    const code = bitBuf & ((1 << codeSize) - 1);
    bitBuf >>= codeSize;
    bitCnt -= codeSize;
    if (code === eoi) break;
    if (code === clear) {
      next = eoi + 1;
      codeSize = minCodeSize + 1;
      prev = -1;
      continue;
    }
    if (prev === -1) {
      if (code >= clear) throw new GifError('GIF: bad first LZW code');
      out[op++] = code;
      prev = code;
      continue;
    }
    let sp = 0;
    let root: number;
    if (code < next && code !== next) {
      let c = code;
      while (c >= clear && sp <= 4096) {
        stack[sp++] = suffix[c];
        c = prefix[c];
      }
      if (sp > 4096) throw new GifError('GIF: LZW dictionary cycle');
      stack[sp++] = c;
      root = c;
    } else if (code === next) {
      // KwKwK: the previous string plus its own first byte
      let c = prev;
      while (c >= clear && sp <= 4096) {
        stack[sp++] = suffix[c];
        c = prefix[c];
      }
      if (sp > 4096) throw new GifError('GIF: LZW dictionary cycle');
      stack[sp++] = c;
      root = c;
      // the string is prevString FOLLOWED BY its own first byte — emit the
      // stack (prevString reversed → right order) then repeat the root
      while (sp > 0) {
        if (op >= expected) break;
        out[op++] = stack[--sp];
      }
      if (op < expected) out[op++] = root;
    } else {
      throw new GifError('GIF: LZW code out of range');
    }
    while (sp > 0) {
      if (op >= expected) break; // some encoders pad the final codes
      out[op++] = stack[--sp];
    }
    if (op > expected) throw new GifError('GIF: LZW output overflow');
    if (next < 4096) {
      prefix[next] = prev;
      suffix[next] = root;
      next++;
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prev = code;
  }
  if (op < expected) out.fill(0, op);
  return out;
}

// ---------------------------------------------------------------- encode

export interface GifEncodeOptions {
  /** NETSCAPE loop count; 0 = forever (default), 1 = once */
  loopCount?: number;
  /** palette size ceiling (default 256; one slot may go to transparency) */
  maxColors?: number;
  /** per-frame local color tables instead of one shared global palette
   *  (default false). Costs ≤768 B/frame; when frames differ wildly (a
   *  color grade, day/night) each gets a near-exact palette instead of a
   *  muddy compromise. */
  perFramePalette?: boolean;
  /** Floyd–Steinberg dithering in the palette lookup (default false) —
   *  dissolves gradients instead of banding them, at some file size. */
  dither?: boolean;
  /** k-means refinement passes over the median-cut palette (default 0).
   *  Median cut splits boxes by channel RANGE over UNIQUE colors — weak on
   *  photographic content, where thousands of near-duplicates in one box
   *  drag its average. Each pass re-assigns every sample to its nearest
   *  centroid (weighted by occurrence) and re-averages; 3 passes already
   *  halve the error on photos. Costs ~0.5 s per frame at 640×500. */
  refine?: number;
}

/** Encodes straight-RGBA frames into a GIF89a byte stream. Every frame is
 *  full-canvas with disposal 2, so each frame stands alone. */
export function encodeGif(
  width: number,
  height: number,
  frames: Array<{ rgba: Uint8ClampedArray; delayMs: number }>,
  opts: GifEncodeOptions = {},
): Uint8Array {
  if (!frames.length) throw new GifError('GIF encode: no frames');
  const maxColors = Math.max(2, Math.min(256, opts.maxColors ?? 256));
  const perFrame = opts.perFramePalette === true;
  const dither = opts.dither === true;
  const refine = Math.max(0, Math.min(16, opts.refine ?? 0));

  // ---- palette(s): one shared table by default, a local table per frame
  // when asked (sample opaque pixels; the cap keeps big GIFs quick)
  const sampleFrame = (rgba: Uint8ClampedArray): number[] => {
    const samples: number[] = [];
    const stride = Math.max(1, Math.floor(width * height / 65536));
    for (let p = 0; p < width * height; p += stride) {
      const i = p * 4;
      if (rgba[i + 3] < 128) continue;
      samples.push((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]);
    }
    return samples;
  };
  const frameHasAlpha = (rgba: Uint8ClampedArray): boolean => {
    for (let p = 0; p < width * height; p++) {
      if (rgba[p * 4 + 3] < 128) return true;
    }
    return false;
  };

  let globalPalette: Array<[number, number, number]> | null = null;
  let globalTrans = -1;
  let hasTransparency = false;
  if (!perFrame) {
    const totalPixels = width * height * frames.length;
    const stride = Math.max(1, Math.floor(totalPixels / 65536));
    const samples: number[] = [];
    for (const f of frames) {
      for (let p = 0; p < width * height; p += stride) {
        const i = p * 4;
        if (f.rgba[i + 3] < 128) {
          hasTransparency = true;
          continue;
        }
        samples.push((f.rgba[i] << 16) | (f.rgba[i + 1] << 8) | f.rgba[i + 2]);
      }
    }
    globalPalette = medianCut(samples, hasTransparency ? maxColors - 1 : maxColors, refine);
    globalTrans = hasTransparency ? globalPalette.length : -1;
  }

  /** palette lookup with a coarse nearest-color cache. 5-bit/channel by
   *  default; dithering needs 6-bit — FS diffusion amplifies the coarser
   *  cache's mis-picks into visible noise (an exact-palette staircase must
   *  round-trip at ~0). */
  const makeNearest = (palette: Array<[number, number, number]>, bits: 5 | 6): ((r: number, g: number, b: number) => number) => {
    const shift = 8 - bits;
    const size = 1 << (bits * 3);
    const lookup = new Int32Array(size).fill(-1);
    return (r, g, b): number => {
      const key = ((r >> shift) << (bits * 2)) | ((g >> shift) << bits) | (b >> shift);
      let idx = lookup[key];
      if (idx < 0) {
        let best = 0;
        let bestD = Infinity;
        for (let c = 0; c < palette.length; c++) {
          const dr = r - palette[c][0];
          const dg = g - palette[c][1];
          const db = b - palette[c][2];
          const d = dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11;
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        idx = lookup[key] = best;
      }
      return idx;
    };
  };

  /** palette indices for one frame — straight nearest, or Floyd–Steinberg
   *  (error diffused 7/16 →, 3/16 ↙, 5/16 ↓, 1/16 ↘) */
  const quantize = (
    rgba: Uint8ClampedArray,
    palette: Array<[number, number, number]>,
    transIdx: number,
  ): Uint8Array => {
    const indices = new Uint8Array(width * height);
    const nearest = makeNearest(palette, dither ? 6 : 5);
    if (!dither) {
      for (let p = 0; p < width * height; p++) {
        const i = p * 4;
        indices[p] = rgba[i + 3] < 128 ? transIdx : nearest(rgba[i], rgba[i + 1], rgba[i + 2]);
      }
      return indices;
    }
    // two error rows (current diffuses into the next), 1px guard each side
    const rowBytes = width + 2;
    let cur = new Float32Array(rowBytes * 3);
    let next = new Float32Array(rowBytes * 3);
    const clamp255 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const o = (x + 1) * 3;
        if (rgba[i + 3] < 128) {
          indices[y * width + x] = transIdx;
          continue; // transparent pixels carry no error
        }
        const r = clamp255(rgba[i] + cur[o]);
        const g = clamp255(rgba[i + 1] + cur[o + 1]);
        const b = clamp255(rgba[i + 2] + cur[o + 2]);
        const idx = nearest(r, g, b);
        indices[y * width + x] = idx;
        const er = r - palette[idx][0];
        const eg = g - palette[idx][1];
        const eb = b - palette[idx][2];
        cur[o + 3] += er * 7 / 16;
        cur[o + 4] += eg * 7 / 16;
        cur[o + 5] += eb * 7 / 16;
        next[o - 3] += er * 3 / 16;
        next[o - 2] += eg * 3 / 16;
        next[o - 1] += eb * 3 / 16;
        next[o] += er * 5 / 16;
        next[o + 1] += eg * 5 / 16;
        next[o + 2] += eb * 5 / 16;
        next[o + 3] += er * 1 / 16;
        next[o + 4] += eg * 1 / 16;
        next[o + 5] += eb * 1 / 16;
      }
      cur = next;
      next = new Float32Array(rowBytes * 3);
    }
    return indices;
  };

  const out: number[] = [];
  const byte = (v: number): void => {
    out.push(v & 0xff);
  };
  const str = (s: string): void => {
    for (let i = 0; i < s.length; i++) byte(s.charCodeAt(i));
  };
  const emitTable = (palette: Array<[number, number, number]>, slots: number): void => {
    for (const [r, g, b] of palette) {
      byte(r);
      byte(g);
      byte(b);
    }
    for (let i = palette.length; i < slots; i++) {
      byte(0);
      byte(0);
      byte(0);
    }
  };

  str('GIF89a');
  byte(width); byte(width >> 8);
  byte(height); byte(height >> 8);
  let globalField = 0;
  if (perFrame) {
    // a 2-entry placeholder GCT (max compatibility — some viewers dislike a
    // table-less header); every frame then carries its real local table
    byte(0x80); // GCT present, 2 entries
    byte(0); // background
    byte(0); // aspect
    emitTable([[0, 0, 0], [255, 255, 255]], 2);
  } else {
    const palette = globalPalette!;
    // GCT field stores log2(count) - 1; count is a power of two ≥ 2
    const gctCount = Math.max(2, 1 << Math.ceil(Math.log2(palette.length + (hasTransparency ? 1 : 0))));
    globalField = Math.round(Math.log2(gctCount)) - 1;
    byte(0x80 | globalField); // GCT present
    byte(0); // background
    byte(0); // aspect
    emitTable(palette, gctCount);
  }

  byte(0x21); byte(0xff); byte(11); str('NETSCAPE2.0');
  byte(3); byte(1); byte(opts.loopCount ?? 0); byte((opts.loopCount ?? 0) >> 8); byte(0);

  for (const f of frames) {
    let palette: Array<[number, number, number]>;
    let transIdx: number;
    let localField = -1; // <0 → use the global table
    if (perFrame) {
      const alpha = frameHasAlpha(f.rgba);
      palette = medianCut(sampleFrame(f.rgba), alpha ? maxColors - 1 : maxColors, refine);
      transIdx = alpha ? palette.length : -1;
      const count = Math.max(2, 1 << Math.ceil(Math.log2(palette.length + (alpha ? 1 : 0))));
      localField = Math.round(Math.log2(count)) - 1;
    } else {
      palette = globalPalette!;
      transIdx = globalTrans;
    }
    const indices = quantize(f.rgba, palette, transIdx);
    // graphic control: disposal 2 (each frame independent), delay, transparency
    const delayCs = Math.max(0, Math.min(65535, Math.round(f.delayMs / 10)));
    byte(0x21); byte(0xf9);
    byte(4); byte((transIdx >= 0 ? 1 : 0) | (2 << 2)); byte(delayCs); byte(delayCs >> 8); byte(Math.max(0, transIdx)); byte(0);
    byte(0x2c); // image descriptor
    byte(0); byte(0); byte(0); byte(0); // at 0,0
    byte(width); byte(width >> 8);
    byte(height); byte(height >> 8);
    if (localField >= 0) {
      byte(0x80 | localField); // local color table
      emitTable(palette, 1 << (localField + 1));
    } else {
      byte(0); // global table, no interlace
    }
    const minCodeSize = Math.max(2, (localField >= 0 ? localField : globalField) + 1);
    byte(minCodeSize);
    const lzw = lzwEncode(indices, minCodeSize);
    for (let at = 0; at < lzw.length; at += 255) {
      const n = Math.min(255, lzw.length - at);
      byte(n);
      for (let k = 0; k < n; k++) byte(lzw[at + k]);
    }
    byte(0); // end of sub-block chain
  }
  byte(0x3b); // trailer
  return new Uint8Array(out);
}

/** Palette from packed-RGB samples: exact when the colors fit, weighted
 *  median cut otherwise, optionally refined by weighted k-means passes.
 *  Deterministic (sorted splits at the lower weighted median). */
function medianCut(samples: number[], maxColors: number, refine = 0): Array<[number, number, number]> {
  const counts = new Map<number, number>();
  for (const s of samples) counts.set(s, (counts.get(s) ?? 0) + 1);
  const unique = [...counts.keys()];
  if (unique.length <= maxColors) {
    return unique.sort((a, b) => a - b).map((c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255]);
  }
  interface Box { colors: number[] } // occurrence weights live in `counts`
  let boxes: Box[] = [{ colors: unique }];
  while (boxes.length < maxColors) {
    // split the box with the largest channel range (ties: the first)
    let pick = -1;
    let pickRange = 1;
    let pickChannel = 0;
    for (let i = 0; i < boxes.length; i++) {
      let loR = 255, hiR = 0, loG = 255, hiG = 0, loB = 255, hiB = 0;
      for (const c of boxes[i].colors) {
        const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        if (r < loR) loR = r; if (r > hiR) hiR = r;
        if (g < loG) loG = g; if (g > hiG) hiG = g;
        if (b < loB) loB = b; if (b > hiB) hiB = b;
      }
      const ranges = [hiR - loR, hiG - loG, hiB - loB];
      const channel = ranges.indexOf(Math.max(...ranges));
      if (ranges[channel] + 1 > pickRange) {
        pickRange = ranges[channel] + 1;
        pickChannel = channel;
        pick = i;
      }
    }
    if (pick < 0) break; // every box is a single color already
    const box = boxes[pick].colors.slice().sort((a, b) => ((a >> (pickChannel * 8)) & 255) - ((b >> (pickChannel * 8)) & 255));
    // weighted median: half the box's pixel mass on each side
    const total = box.reduce((s, c) => s + (counts.get(c) ?? 0), 0);
    let acc = 0;
    let mid = box.length >> 1;
    for (let i = 0; i < box.length; i++) {
      acc += counts.get(box[i]) ?? 0;
      if (acc >= total / 2) {
        mid = Math.max(1, i + 1);
        break;
      }
    }
    if (mid === 0 || mid >= box.length) break;
    boxes.splice(pick, 1, { colors: box.slice(0, mid) }, { colors: box.slice(mid) });
  }
  let palette = boxes.map((box): [number, number, number] => {
    let r = 0, g = 0, b = 0, w = 0;
    for (const c of box.colors) {
      const n = counts.get(c) ?? 1;
      r += ((c >> 16) & 255) * n;
      g += ((c >> 8) & 255) * n;
      b += (c & 255) * n;
      w += n;
    }
    return [Math.round(r / w), Math.round(g / w), Math.round(b / w)];
  });
  if (refine > 0) {
    // Lloyd iterations weighted by occurrence: re-assign every unique
    // color to its nearest centroid, re-average. Deterministic, and heavy
    // regions keep their dedicated entries.
    for (let pass = 0; pass < refine; pass++) {
      const sumR = new Float64Array(palette.length);
      const sumG = new Float64Array(palette.length);
      const sumB = new Float64Array(palette.length);
      const sumW = new Float64Array(palette.length);
      for (const c of unique) {
        const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        const w = counts.get(c) ?? 1;
        let best = 0;
        let bestD = Infinity;
        for (let k = 0; k < palette.length; k++) {
          const dr = r - palette[k][0];
          const dg = g - palette[k][1];
          const db = b - palette[k][2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        }
        sumR[best] += r * w;
        sumG[best] += g * w;
        sumB[best] += b * w;
        sumW[best] += w;
      }
      palette = palette.map((p, k) =>
        sumW[k] > 0 ? [Math.round(sumR[k] / sumW[k]), Math.round(sumG[k] / sumW[k]), Math.round(sumB[k] / sumW[k])] : p);
    }
  }
  return palette;
}

/** GIF LZW compress with dictionary reset at the 4096 cap. */
function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  const dict = new Map<number, number>();
  const out: number[] = [];
  let bitBuf = 0;
  let bitCnt = 0;
  const emit = (code: number): void => {
    bitBuf |= code << bitCnt;
    bitCnt += codeSize;
    while (bitCnt >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCnt -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next);
      // the encoder's dictionary runs one entry AHEAD of the decoder's (it
      // knows the pixel the decoder will only see in the next code), so the
      // width widens when the entry being ADDED reaches 1<<codeSize — one
      // entry later than the decoder's own post-increment check
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
      next++;
    } else {
      // table full: reset (viewers handle mid-stream clears)
      emit(clear);
      dict.clear();
      next = eoi + 1;
      codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bitCnt > 0) out.push(bitBuf & 0xff);
  return new Uint8Array(out);
}
