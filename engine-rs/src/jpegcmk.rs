//! jpegcmk — the Adobe CMYK JPEG encoder (src/jpeg.ts verbatim): APP14 with
//! transform 0 (components are CMYK, not YCCK), 4:4:4 sampling, standard
//! Annex K tables. Photoshop and InDesign read this shape directly, and it
//! embeds in PDF as a DCTDecode DeviceCMYK image without re-encoding.
//!
//! CMYK arrives as ink bytes (0 = no ink, 255 = solid); the Adobe convention
//! stores components inverted — 255 is no ink.

/* ---- standard tables (JPEG Annex K, as libjpeg ships them) ---- */

const QUANT_LUMA: [usize; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61,
    12, 12, 14, 19, 26, 58, 60, 55,
    14, 13, 16, 24, 40, 57, 69, 56,
    14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77,
    24, 35, 55, 64, 81, 104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101,
    72, 92, 95, 98, 112, 100, 103, 99,
];
const QUANT_CHROMA: [usize; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99,
    18, 21, 26, 66, 99, 99, 99, 99,
    24, 26, 56, 99, 99, 99, 99, 99,
    47, 66, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
];

const DC_LUMA_BITS: [usize; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_LUMA_VALS: [usize; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_CHROMA_BITS: [usize; 16] = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_CHROMA_VALS: [usize; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_LUMA_BITS: [usize; 16] = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const AC_LUMA_VALS: [usize; 162] = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];
const AC_CHROMA_BITS: [usize; 16] = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119];
const AC_CHROMA_VALS: [usize; 162] = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
    0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
    0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
    0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
    0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
    0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];

/// natural-order index of each zigzag position
const ZIGZAG: [usize; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10,
    17, 24, 32, 25, 18, 11, 4, 5,
    12, 19, 26, 33, 40, 48, 41, 34,
    27, 20, 13, 6, 7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36,
    29, 22, 15, 23, 30, 37, 44, 51,
    58, 59, 52, 45, 38, 31, 39, 46,
    53, 60, 61, 54, 47, 55, 62, 63,
];

struct Huffman {
    /// value → (code, size); codes sized per the spec's BITS
    codes: [u32; 256],
    sizes: [u8; 256],
}

fn build_huffman(bits: &[usize], values: &[usize]) -> Huffman {
    let mut h = Huffman { codes: [0; 256], sizes: [0; 256] };
    let mut code = 0u32;
    let mut k = 0usize;
    for len in 1..=16usize {
        for _ in 0..bits[len - 1] {
            h.codes[values[k]] = code;
            h.sizes[values[k]] = len as u8;
            code += 1;
            k += 1;
        }
        code <<= 1;
    }
    h
}

struct BitWriter {
    bytes: Vec<u8>,
    acc: u32,
    n: u32,
}

impl BitWriter {
    fn write(&mut self, value: u32, size: u32) {
        if size == 0 {
            return;
        }
        let v = if size < 32 { value & ((1u32 << size) - 1) } else { value };
        self.acc = (self.acc << size) | v;
        self.n += size;
        while self.n >= 8 {
            self.n -= 8;
            let byte = ((self.acc >> self.n) & 0xff) as u8;
            self.bytes.push(byte);
            if byte == 0xff {
                self.bytes.push(0x00); // byte stuffing
            }
        }
        self.acc &= (1u32 << self.n).wrapping_sub(1);
    }

    /// Pad the tail with 1s (the decoder treats that as fill) and finish.
    fn finish(&mut self) {
        if self.n > 0 {
            let pad = 8 - self.n;
            self.write((1u32 << pad) - 1, pad);
        }
    }
}

/// Scaled quant table for a libjpeg-style quality.
fn quant_table(base: &[usize], quality: u32) -> [u8; 64] {
    let q = quality.clamp(1, 100);
    let scale: i64 = if q < 50 { (5000 / q as i64) } else { 200 - q as i64 * 2 };
    let mut out = [0u8; 64];
    for i in 0..64 {
        out[i] = ((base[i] as i64 * scale + 50) / 100).clamp(1, 255) as u8;
    }
    out
}

/* Separable DCT-II with the JPEG coefficient scaling (α(0) = 1/(2√2),
 * α(u>0) = 1/2): rows then columns gives exactly F(u,v) as quantized. */
fn fdct(block: &mut [f64; 64]) {
    let mut cos = [0.0f64; 64];
    for u in 0..8usize {
        for n in 0..8usize {
            cos[u * 8 + n] = (((2 * n + 1) * u) as f64 * std::f64::consts::PI / 16.0).cos();
        }
    }
    let mut alpha = [0.5f64; 8];
    alpha[0] = 1.0 / (2.0 * std::f64::consts::SQRT_2);
    let mut tmp = [0.0f64; 64];
    for y in 0..8usize {
        for (u, a) in alpha.iter().enumerate() {
            let mut sum = 0.0;
            for x in 0..8usize {
                sum += block[y * 8 + x] * cos[u * 8 + x];
            }
            tmp[y * 8 + u] = sum * a;
        }
    }
    for x in 0..8usize {
        for (v, a) in alpha.iter().enumerate() {
            let mut sum = 0.0;
            for y in 0..8usize {
                sum += tmp[y * 8 + x] * cos[v * 8 + y];
            }
            block[v * 8 + x] = sum * a;
        }
    }
}

fn category(v: i16) -> u32 {
    // clz32 semantics: the u16 abs widens to u32 or the category miscounts
    let a = v.unsigned_abs() as u32;
    if a == 0 { 0 } else { 32 - a.leading_zeros() }
}

/// The extra-bits payload for a DC/AC value: negatives are one below the
/// category's base, which decodes back exactly.
fn positive_bits(v: i16, size: u32) -> u32 {
    if v >= 0 { v as u32 } else { (v as i32 + (1 << size) - 1) as u32 }
}

/// Encodes one quantized block's symbols (DC diff + AC run/level).
fn encode_block(coeffs: &[i16; 64], dc: &Huffman, ac: &Huffman, last_dc: i16, w: &mut BitWriter) -> i16 {
    let diff = coeffs[0] - last_dc;
    let cat = category(diff);
    w.write(dc.codes[cat as usize], dc.sizes[cat as usize] as u32);
    if diff != 0 {
        w.write(positive_bits(diff, cat), cat);
    }
    let mut run = 0u32;
    for i in 1..64usize {
        let v = coeffs[ZIGZAG[i]];
        if v == 0 {
            run += 1;
            continue;
        }
        while run > 15 {
            w.write(ac.codes[0xf0], ac.sizes[0xf0] as u32); // ZRL: sixteen zeros
            run -= 16;
        }
        let s = category(v);
        let symbol = (run << 4) | s;
        w.write(ac.codes[symbol as usize], ac.sizes[symbol as usize] as u32);
        w.write(positive_bits(v, s), s);
        run = 0;
    }
    if run > 0 {
        w.write(ac.codes[0x00], ac.sizes[0x00] as u32); // EOB
    }
    coeffs[0]
}

/// Encodes ink bytes (4 per pixel, 0 = no ink) as an Adobe CMYK JPEG.
/// `quality` 1..100, libjpeg's scale (default 90 ≈ Photoshop "High").
pub fn encode_cmyk_jpeg(inks: &[u8], w: usize, h: usize, quality: u32) -> Vec<u8> {
    let qy = quant_table(&QUANT_LUMA, quality);
    let qc = quant_table(&QUANT_CHROMA, quality);
    let dc_y = build_huffman(&DC_LUMA_BITS, &DC_LUMA_VALS);
    let ac_y = build_huffman(&AC_LUMA_BITS, &AC_LUMA_VALS);
    let dc_c = build_huffman(&DC_CHROMA_BITS, &DC_CHROMA_VALS);
    let ac_c = build_huffman(&AC_CHROMA_BITS, &AC_CHROMA_VALS);

    let mut head: Vec<u8> = Vec::new();

    // SOI + Adobe APP14 (transform 0 = CMYK components)
    head.extend_from_slice(&[0xff, 0xd8]);
    let mut adobe: Vec<u8> = b"Adobe".to_vec();
    adobe.extend_from_slice(&[0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    head.extend_from_slice(&[0xff, 0xee, 0x00, 0x0e]);
    head.extend_from_slice(&adobe);

    // DQT (both tables in zigzag order)
    for (ti, q) in [&qy, &qc].into_iter().enumerate() {
        head.extend_from_slice(&[0xff, 0xdb, 0x00, 67, ti as u8]);
        for i in 0..64usize {
            head.push(q[ZIGZAG[i]]);
        }
    }

    // SOF0: 4 components, all 1×1 (4:4:4); Y uses table 0, Cb/Cr/K table 1
    head.extend_from_slice(&[
        0xff, 0xc0, 0x00, 0x14, 0x08, (h >> 8) as u8, (h & 0xff) as u8, (w >> 8) as u8, (w & 0xff) as u8, 4,
        1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 4, 0x11, 1,
    ]);

    // DHT: the four standard tables
    let dht = |head: &mut Vec<u8>, cls: u8, id: u8, bits: &[usize], vals: &[usize]| {
        let size = 2 + 1 + 16 + vals.len();
        head.extend_from_slice(&[0xff, 0xc4, (size >> 8) as u8, (size & 0xff) as u8, (cls << 4) | id]);
        for b in bits {
            head.push(*b as u8);
        }
        for v in vals {
            head.push(*v as u8);
        }
    };
    dht(&mut head, 0, 0, &DC_LUMA_BITS, &DC_LUMA_VALS);
    dht(&mut head, 1, 0, &AC_LUMA_BITS, &AC_LUMA_VALS);
    dht(&mut head, 0, 1, &DC_CHROMA_BITS, &DC_CHROMA_VALS);
    dht(&mut head, 1, 1, &AC_CHROMA_BITS, &AC_CHROMA_VALS);

    // SOS: Y on the luma tables, Cb/Cr/K on the chroma ones
    head.extend_from_slice(&[0xff, 0xda, 0x00, 0x0e, 4, 1, 0x00, 2, 0x11, 3, 0x11, 4, 0x11, 0, 63, 0]);

    // the entropy-coded scan
    let mut bw = BitWriter { bytes: Vec::new(), acc: 0, n: 0 };
    let mut block = [0.0f64; 64];
    let mut coeffs = [0i16; 64];
    let mut last_dc = [0i16; 4];
    for by in (0..h).step_by(8) {
        for bx in (0..w).step_by(8) {
            for comp in 0..4usize {
                let table: &[u8; 64] = if comp == 0 { &qy } else { &qc };
                for y in 0..8usize {
                    let sy = (h - 1).min(by + y);
                    for x in 0..8usize {
                        let sx = (w - 1).min(bx + x);
                        let i = (sy * w + sx) * 4;
                        // Adobe stores every component inverted (255 = no ink)
                        let sample = 255 - inks[i + comp];
                        block[y * 8 + x] = sample as f64 - 128.0;
                    }
                }
                fdct(&mut block);
                for i in 0..64usize {
                    // Math.round semantics (half toward +∞): f64::round goes
                    // half away from zero and flips negative coefficients
                    coeffs[i] = ((block[i] / table[i] as f64) + 0.5).floor() as i16;
                }
                let (dc, ac) = if comp == 0 { (&dc_y, &ac_y) } else { (&dc_c, &ac_c) };
                last_dc[comp] = encode_block(&coeffs, dc, ac, last_dc[comp], &mut bw);
            }
        }
    }
    bw.finish();
    // assemble without spreading the (possibly multi-MB) scan: markers, scan, EOI
    let mut all = head;
    all.extend_from_slice(&bw.bytes);
    all.extend_from_slice(&[0xff, 0xd9]);
    all
}

