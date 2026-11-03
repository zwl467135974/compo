//! tiff — the minimal classic TIFF writer for CMYK export (src/tiff.ts
//! verbatim): uncompressed, interleaved (chunky) CMYK8, little-endian. Ink
//! data only: print pipelines want the separated pixels.

/// Writes a CMYK8 TIFF: `inks` interleaved c,m,y,k per pixel, w×h.
pub fn write_tiff_cmyk(inks: &[u8], w: usize, h: usize) -> Vec<u8> {
    let pixels = w * h;
    let image_bytes = pixels * 4;
    let entries = 11usize;
    let bps_off = 8 + 2 + entries * 12 + 4; // the 4 × u16 BitsPerSample array
    let data_off = bps_off + 8;
    let mut out = vec![0u8; data_off + image_bytes];

    out[0] = 0x49;
    out[1] = 0x49; // II
    out[2..4].copy_from_slice(&42u16.to_le_bytes());
    out[4..8].copy_from_slice(&8u32.to_le_bytes());

    let mut p = 8usize;
    out[p..p + 2].copy_from_slice(&(entries as u16).to_le_bytes());
    p += 2;
    let mut tag = |out: &mut Vec<u8>, p: &mut usize, id: u16, ty: u16, count: u32, value: u32| {
        out[*p..*p + 2].copy_from_slice(&id.to_le_bytes());
        out[*p + 2..*p + 4].copy_from_slice(&ty.to_le_bytes());
        out[*p + 4..*p + 8].copy_from_slice(&count.to_le_bytes());
        if ty == 3 && count == 1 {
            out[*p + 8..*p + 10].copy_from_slice(&(value as u16).to_le_bytes());
            out[*p + 10..*p + 12].copy_from_slice(&0u16.to_le_bytes());
        } else {
            out[*p + 8..*p + 12].copy_from_slice(&value.to_le_bytes());
        }
        *p += 12;
    };
    tag(&mut out, &mut p, 256, 3, 1, w as u32); // ImageWidth
    tag(&mut out, &mut p, 257, 3, 1, h as u32); // ImageLength
    tag(&mut out, &mut p, 258, 3, 4, bps_off as u32); // BitsPerSample → 8,8,8,8
    tag(&mut out, &mut p, 259, 3, 1, 1); // Compression = none
    tag(&mut out, &mut p, 262, 3, 1, 5); // Photometric = Separated (CMYK)
    tag(&mut out, &mut p, 273, 4, 1, data_off as u32); // StripOffsets
    tag(&mut out, &mut p, 277, 3, 1, 4); // SamplesPerPixel
    tag(&mut out, &mut p, 278, 3, 1, h as u32); // RowsPerStrip = one strip
    tag(&mut out, &mut p, 279, 4, 1, image_bytes as u32); // StripByteCounts
    tag(&mut out, &mut p, 284, 3, 1, 1); // PlanarConfiguration = chunky
    tag(&mut out, &mut p, 332, 3, 1, 1); // InkSet = CMYK
    out[p..p + 4].copy_from_slice(&0u32.to_le_bytes()); // no next IFD
    for i in 0..4 {
        out[bps_off + i * 2..bps_off + i * 2 + 2].copy_from_slice(&8u16.to_le_bytes());
    }
    out[data_off..].copy_from_slice(inks);
    out
}
