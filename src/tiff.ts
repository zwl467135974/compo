/**
 * Minimal classic TIFF writer for CMYK export — uncompressed, interleaved
 * (chunky) CMYK8, little-endian. Ink data only: print pipelines want the
 * separated pixels, not a screen preview.
 */

/** Writes a CMYK8 TIFF: `inks` interleaved c,m,y,k per pixel, w×h. */
export function writeTiffCmyk(inks: Uint8Array, w: number, h: number): Uint8Array {
  const pixels = w * h;
  const imageBytes = pixels * 4;
  const entries = 11;
  const bpsOff = 8 + 2 + entries * 12 + 4; // the 4 × u16 BitsPerSample array
  const dataOff = bpsOff + 8;
  const out = new Uint8Array(dataOff + imageBytes);
  const dv = new DataView(out.buffer);

  out[0] = 0x49; out[1] = 0x49; // II
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);

  let p = 8;
  dv.setUint16(p, entries, true);
  p += 2;
  const tag = (id: number, type: number, count: number, value: number): void => {
    dv.setUint16(p, id, true);
    dv.setUint16(p + 2, type, true);
    dv.setUint32(p + 4, count, true);
    if (type === 3 && count === 1) {
      dv.setUint16(p + 8, value, true);
      dv.setUint16(p + 10, 0, true);
    } else {
      dv.setUint32(p + 8, value, true);
    }
    p += 12;
  };
  tag(256, 3, 1, w); // ImageWidth
  tag(257, 3, 1, h); // ImageLength
  tag(258, 3, 4, bpsOff); // BitsPerSample → 8,8,8,8
  tag(259, 3, 1, 1); // Compression = none
  tag(262, 3, 1, 5); // Photometric = Separated (CMYK)
  tag(273, 4, 1, dataOff); // StripOffsets
  tag(277, 3, 1, 4); // SamplesPerPixel
  tag(278, 3, 1, h); // RowsPerStrip = all rows, one strip
  tag(279, 4, 1, imageBytes); // StripByteCounts
  tag(284, 3, 1, 1); // PlanarConfiguration = chunky
  tag(332, 3, 1, 1); // InkSet = CMYK
  dv.setUint32(p, 0, true); // no next IFD
  for (let i = 0; i < 4; i++) dv.setUint16(bpsOff + i * 2, 8, true);
  out.set(inks, dataOff);
  return out;
}

/** Reads a classic TIFF: II/MM, uncompressed (1), 8-bit, chunky, RGB
 *  (Photometric 2) with 0..N extra samples — the spot-channel contract
 *  (ExtraSamples 338 carries their semantics; PS writes 0 = unspecified).
 *  Built for the materials/spot-channels instrument; anything else
 *  (LZW/ZIP, planar, CMYK, 16-bit) rejects loudly, like the DPX codec. */
export interface TiffRgbaExtras {
  width: number;
  height: number;
  /** RGB (a=255 implied unless 4 samples), w*h*3 or w*h*4 */
  rgb: Uint8Array;
  /** one gray plane (w*h) per extra sample, in file order */
  extras: Uint8Array[];
  extraSamples: number[];
}

export function readTiffRgbaExtras(bytes: Uint8Array): TiffRgbaExtras {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const le = dv.getUint16(0, true) === 0x4949;
  const be = dv.getUint16(0, false) === 0x4d4d;
  if (!le && !be) throw new Error('TIFF: not a TIFF (II/MM missing)');
  const u16 = (o: number): number => dv.getUint16(o, le);
  const u32 = (o: number): number => dv.getUint32(o, le);
  if (u16(2) !== 42) throw new Error('TIFF: magic 42 missing');
  const ifd = u32(4);
  const n = u16(ifd);
  const tag = (id: number): { type: number; count: number; value: number | number[] } | null => {
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) !== id) continue;
      const type = u16(e + 2);
      const count = u32(e + 4);
      // count 1 stores the value INLINE at e+8 (u16 for SHORT, u32 for LONG);
      // count > 1 stores an offset to the array
      if (count === 1) return { type, count, value: type === 3 ? u16(e + 8) : u32(e + 8) };
      const p = u32(e + 8);
      const out: number[] = [];
      for (let k = 0; k < count; k++) out.push(type === 3 ? u16(p + k * 2) : u32(p + k * 4));
      return { type, count, value: out };
    }
    return null;
  };
  const one = (id: number, what: string): number => {
    const t = tag(id);
    if (!t || t.count !== 1) throw new Error('TIFF: ' + what + ' missing');
    return t.value as number;
  };
  const w = one(256, 'ImageWidth');
  const h = one(257, 'ImageLength');
  const bps = tag(258);
  const comp = one(259, 'Compression');
  const photo = one(262, 'Photometric');
  const spp = one(277, 'SamplesPerPixel');
  const planar = one(284, 'PlanarConfiguration');
  if (comp !== 1) throw new Error('TIFF: compression ' + comp + ' — uncompressed (1) only');
  if (photo !== 2) throw new Error('TIFF: photometric ' + photo + ' — RGB (2) only');
  if (planar !== 1) throw new Error('TIFF: planar (2) not supported — chunky only');
  if (spp < 3 || spp > 6) throw new Error('TIFF: SamplesPerPixel ' + spp + ' — 3..6 only');
  const bpsArr = Array.isArray(bps?.value) ? bps.value as number[] : [];
  if (bpsArr.length !== spp || bpsArr.some((v) => v !== 8)) throw new Error('TIFF: 8-bit samples only');
  const extraT = tag(338);
  const extraSamples = (extraT && Array.isArray(extraT.value) ? extraT.value : extraT ? [extraT.value as number] : []) as number[];
  const expected = spp - 3;
  if (extraSamples.length !== expected) throw new Error('TIFF: ExtraSamples count ' + extraSamples.length + ' != extras ' + expected);
  const strips = tag(273);
  const counts = tag(279);
  const offs = Array.isArray(strips?.value) ? strips.value as number[] : [strips?.value as number];
  const lens = Array.isArray(counts?.value) ? counts.value as number[] : [counts?.value as number];
  const rgb = new Uint8Array(w * h * Math.min(3, spp));
  const extras: Uint8Array[] = [];
  for (let e = 0; e < expected; e++) extras.push(new Uint8Array(w * h));
  let o = 0;
  for (let s = 0; s < offs.length; s++) {
    const end = Math.min(o + (lens[s] ?? 0) / spp, w * h);
    for (let p = offs[s]; o < end && p + spp <= bytes.length; p += spp, o++) {
      rgb[o * 3] = bytes[p];
      rgb[o * 3 + 1] = bytes[p + 1];
      rgb[o * 3 + 2] = bytes[p + 2];
      for (let e = 0; e < expected; e++) extras[e][o] = bytes[p + 3 + e];
    }
  }
  if (o !== w * h) throw new Error('TIFF: short pixel data (' + o + '/' + (w * h) + ')');
  return { width: w, height: h, rgb, extras, extraSamples };
}
