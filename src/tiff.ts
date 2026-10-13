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
