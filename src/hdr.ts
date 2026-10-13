/**
 * Radiance HDR (.hdr) — 32-bit RLE RGBE, hand-rolled like png16/exr so the
 * engine keeps zero image-library deps and works identically on both targets.
 *
 * The format stores linear-light RGB as shared-exponent bytes (mantissa 0..255
 * + one exponent per pixel); there is no alpha channel (we fill 1). Files may
 * store scanlines flat (legacy) or per-component RLE (the standard layout);
 * both are read, RLE is written. PRMAMRIES/EXPOSURE header lines: only
 * EXPOSURE is honored (a multiply factor, 1.0 in virtually every file).
 */

export interface HdrRaster {
  width: number;
  height: number;
  /** Straight-alpha LINEAR-light floats, rgba layout, alpha 1. */
  rgba: Float32Array;
}

class HdrError extends Error {
  constructor(why: string) {
    super(`bad .hdr file: ${why}`);
  }
}

/** Decodes .hdr bytes to linear floats. Throws HdrError on anything malformed. */
export function readHdr(bytes: Uint8Array): HdrRaster {
  if (bytes.length < 10 || bytes[0] !== 0x23 || bytes[1] !== 0x3f) {
    throw new HdrError('missing "#?" magic');
  }
  let pos = 0;
  const line = (): string => {
    let end = pos;
    while (end < bytes.length && bytes[end] !== 10) end++;
    const text = String.fromCharCode(...bytes.subarray(pos, end)).trim();
    pos = end < bytes.length ? end + 1 : end;
    return text;
  };

  // ---- header lines until the resolution line, which ends the block ----
  let width = 0, height = 0, flipY = false, flipX = false, exposure = 1;
  let resolution: string | null = null;
  while (pos < bytes.length && !resolution) {
    const text = line();
    if (text === '' || text.startsWith('#')) continue; // leading comments / stray blanks
    if (text.startsWith('EXPOSURE=')) {
      const v = Number(text.slice(9));
      if (Number.isFinite(v) && v > 0) exposure = v;
      continue;
    }
    if (/^[+-][XY]\s/i.test(text)) resolution = text;
    // FORMAT=, PRIMARIES=, and comments after the first line are accepted silently
  }
  if (!resolution) throw new HdrError('no resolution line (-Y H +X W)');
  // "-Y 1024 +X 768" — pairs of signed axis + count; Y may come in either order
  const parts = resolution.split(/\s+/);
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const axis = parts[i].toUpperCase();
    const count = Number(parts[i + 1]);
    if (!Number.isInteger(count) || count <= 0 || count > 46340) throw new HdrError(`bad axis count "${parts[i + 1]}"`);
    if (axis === '-Y') height = count;
    else if (axis === '+Y') { height = count; flipY = true; }
    else if (axis === '+X') width = count;
    else if (axis === '-X') { width = count; flipX = true; }
    else throw new HdrError(`unknown axis "${parts[i]}"`);
  }
  if (!width || !height) throw new HdrError('resolution needs both an X and a Y axis');

  // ---- pixel data: per scanline, RLE (2,2,w>>8,w&255 marker) or legacy flat ----
  const rgba = new Float32Array(width * height * 4);
  const comp = [new Uint8Array(width), new Uint8Array(width), new Uint8Array(width), new Uint8Array(width)];
  for (let y = 0; y < height; y++) {
    const rle = pos + 4 <= bytes.length
      && bytes[pos] === 2 && bytes[pos + 1] === 2
      && ((bytes[pos + 2] << 8) | bytes[pos + 3]) === width
      && width < 32768;
    if (rle) {
      pos += 4;
      for (let c = 0; c < 4; c++) {
        let x = 0;
        while (x < width) {
          if (pos >= bytes.length) throw new HdrError('truncated RLE scanline');
          const code = bytes[pos++];
          if (code > 128) {
            const run = code - 128;
            if (pos >= bytes.length || x + run > width) throw new HdrError('RLE run overflows the scanline');
            comp[c].fill(bytes[pos++], x, x + run);
            x += run;
          } else {
            if (code === 0 || pos + code > bytes.length || x + code > width) throw new HdrError('bad RLE literal block');
            comp[c].set(bytes.subarray(pos, pos + code), x);
            pos += code;
            x += code;
          }
        }
      }
    } else {
      if (pos + width * 4 > bytes.length) throw new HdrError('truncated flat scanline');
      // legacy layout interleaves rgbe per pixel
      for (let x = 0; x < width; x++) {
        comp[0][x] = bytes[pos + x * 4];
        comp[1][x] = bytes[pos + x * 4 + 1];
        comp[2][x] = bytes[pos + x * 4 + 2];
        comp[3][x] = bytes[pos + x * 4 + 3];
      }
      pos += width * 4;
    }
    const outY = flipY ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const e = comp[3][x];
      const p = (outY * width + (flipX ? width - 1 - x : x)) * 4;
      if (e === 0) {
        rgba[p] = 0; rgba[p + 1] = 0; rgba[p + 2] = 0;
      } else {
        const scale = Math.pow(2, e - 136) * exposure; // (mantissa + 0.5)/256 · 2^(e-128)
        rgba[p] = (comp[0][x] + 0.5) * scale;
        rgba[p + 1] = (comp[1][x] + 0.5) * scale;
        rgba[p + 2] = (comp[2][x] + 0.5) * scale;
      }
      rgba[p + 3] = 1;
    }
  }
  return { width, height, rgba };
}

/** Shared-exponent encoding of one linear rgb triple into rgbe bytes. */
function toRgbe(r: number, g: number, b: number, out: Uint8Array, at: number): void {
  const max = Math.max(r, g, b);
  if (!(max > 1e-38)) {
    out[at] = 0; out[at + 1] = 0; out[at + 2] = 0; out[at + 3] = 0;
    return;
  }
  // e = ceil(log2(max)) puts the brightest channel's mantissa in (0.5, 1] → 128..255
  let e = Math.ceil(Math.log2(max));
  if (e < -127) e = -127;
  if (e > 126) e = 126;
  const scale = Math.pow(2, -e) * 256;
  out[at] = Math.min(255, Math.max(0, Math.round(r * scale - 0.5)));
  out[at + 1] = Math.min(255, Math.max(0, Math.round(g * scale - 0.5)));
  out[at + 2] = Math.min(255, Math.max(0, Math.round(b * scale - 0.5)));
  out[at + 3] = e + 128;
}

/** Encodes linear rgba floats as a 32-bit_rle_rgbe .hdr file (alpha ignored). */
export function writeHdr(rgba: Float32Array, width: number, height: number): Uint8Array {
  const head = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\nEXPOSURE=1.0\n\n'
    + `-Y ${height} +X ${width}\n`;
  const headBytes = new Uint8Array(head.length);
  for (let i = 0; i < head.length; i++) headBytes[i] = head.charCodeAt(i);

  const row = new Uint8Array(width * 4); // r,g,b,e planes, rgbe layout per pixel
  const enc = new Uint8Array(width + 2); // one encoded component plane, worst case
  const parts: Uint8Array[] = [headBytes];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      toRgbe(rgba[p], rgba[p + 1], rgba[p + 2], row, x * 4);
    }
    parts.push(new Uint8Array([2, 2, width >> 8, width & 255]));
    for (let c = 0; c < 4; c++) {
      let n = 0, x = 0;
      while (x < width) {
        // a run of ≥4 equal bytes becomes a repeat block, everything else literals
        let run = 1;
        while (x + run < width && row[x * 4 + c] === row[(x + run) * 4 + c] && run < 127) run++;
        if (run >= 4) {
          enc[n++] = 128 + run;
          enc[n++] = row[x * 4 + c];
          x += run;
        } else {
          let lit = 0;
          while (lit < 127 && x + lit < width) {
            let next = 1;
            while (x + lit + next < width && row[(x + lit) * 4 + c] === row[(x + lit + next) * 4 + c] && next < 4) next++;
            if (next >= 4) break;
            lit++;
          }
          enc[n++] = lit;
          for (let k = 0; k < lit; k++) enc[n++] = row[(x + k) * 4 + c];
          x += lit;
        }
      }
      parts.push(enc.slice(0, n)); // copy — enc is reused by the next plane
    }
  }
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
