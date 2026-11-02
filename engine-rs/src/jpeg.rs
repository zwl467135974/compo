//! jpeg — a port of libjpeg-turbo 2.1.x's decode path (what Skia's JPEG
//! codec runs): jdhuff.c/jdphuff.c entropy decoding, jidctint.c's islow
//! IDCT, jdsample.c's fancy/box/int upsampling, jdcolor.c's YCbCr→RGB
//! tables, and the edge semantics of jdcoefct.c/jdmainct.c (dummy MCU
//! blocks decode but never transform; upsampling context rows clamp to
//! the first/last real row). Every fixed-point constant and rounding
//! shift comes from the C. Reference decodes: .probe/jpeg-corpus (gate).
//!
//! Scope: baseline + progressive, 8-bit, grayscale and 3-component
//! YCbCr/RGB (Adobe transform 0), restart markers, any sampling factors.
//! 4-component Adobe CMYK/YCCK refuses loudly — its Skia mapping needs
//! its own characterized gate.

// ---------------------------------------------------------------- tables

const NATURAL_ORDER: [usize; 80] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33,
    40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50,
    43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46,
    53, 60, 61, 54, 47, 55, 62, 63,
    // overrun guard (jdcoefct's extra entries, all 63)
    63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63,
];

/// jdmaster.c prepare_range_limit_table: post-IDCT limiting with the
/// CENTERJSAMPLE offset built in, indexed by a masked 10-bit value.
fn post_idct_table() -> [u8; 1024] {
    let mut t = [0u8; 1024];
    let mut i = 0;
    while i < 128 {
        t[i] = (128 + i) as u8;
        i += 1;
    }
    while i < 512 {
        t[i] = 255;
        i += 1;
    }
    while i < 896 {
        t[i] = 0;
        i += 1;
    }
    while i < 1024 {
        t[i] = (i - 896) as u8;
        i += 1;
    }
    t
}

/// Color-conversion range limit over x ∈ [-384, 639] (index x + 384).
fn clamp_table() -> [u8; 1024] {
    let mut t = [0u8; 1024];
    for (i, v) in t.iter_mut().enumerate() {
        *v = (i as i64 - 384).clamp(0, 255) as u8;
    }
    t
}

const SCALEBITS: i64 = 16;
const ONE_HALF: i64 = 1 << (SCALEBITS - 1);
const fn fix(x: f64) -> i64 { (x * (1i64 << SCALEBITS) as f64 + 0.5) as i64 }

/// jdcolor.c build_ycc_rgb_table.
struct Ycc {
    cr_r: [i32; 256],
    cb_b: [i32; 256],
    cr_g: [i64; 256],
    cb_g: [i64; 256],
}
fn ycc_tables() -> Ycc {
    let mut t = Ycc { cr_r: [0; 256], cb_b: [0; 256], cr_g: [0; 256], cb_g: [0; 256] };
    for i in 0..=255usize {
        let x = i as i64 - 128; // CENTERJSAMPLE
        t.cr_r[i] = ((fix(1.40200) * x + ONE_HALF) >> SCALEBITS) as i32;
        t.cb_b[i] = ((fix(1.77200) * x + ONE_HALF) >> SCALEBITS) as i32;
        t.cr_g[i] = -fix(0.71414) * x;
        t.cb_g[i] = -fix(0.34414) * x + ONE_HALF;
    }
    t
}

// jidctint.c islow constants (CONST_BITS 13, PASS1_BITS 2)
const FIX_0_298631336: i64 = 2446;
const FIX_0_390180644: i64 = 3196;
const FIX_0_541196100: i64 = 4433;
const FIX_0_765366865: i64 = 6270;
const FIX_0_899976223: i64 = 7373;
const FIX_1_175875602: i64 = 9633;
const FIX_1_501321110: i64 = 12299;
const FIX_1_847759065: i64 = 15137;
const FIX_1_961570560: i64 = 16069;
const FIX_2_053119869: i64 = 16819;
const FIX_2_562915447: i64 = 20995;
const FIX_3_072711026: i64 = 25172;
const CONST_BITS: i64 = 13;
const PASS1_BITS: i64 = 2;

/// jpeg_idct_islow: dequantize + transform one block into plane(row, col).
fn idct_islow(coef: &[i16; 64], quant: &[u16; 64], plane: &mut [u8], stride: usize, row: usize, col: usize, rl: &[u8; 1024]) {
    let mut ws = [0i64; 64];
    // Pass 1: columns (results scaled up by 2^PASS1_BITS)
    for c in 0..8 {
        let i = |r: usize| r * 8 + c;
        if coef[i(1)] == 0 && coef[i(2)] == 0 && coef[i(3)] == 0 && coef[i(4)] == 0
            && coef[i(5)] == 0 && coef[i(6)] == 0 && coef[i(7)] == 0 {
            let dcval = (coef[i(0)] as i64 * quant[i(0)] as i64) << PASS1_BITS;
            for r in 0..8 {
                ws[r * 8 + c] = dcval;
            }
            continue;
        }
        let dq = |r: usize| coef[i(r)] as i64 * quant[i(r)] as i64;
        let z2 = dq(2);
        let z3 = dq(6);
        let z1 = (z2 + z3) * FIX_0_541196100;
        let tmp2 = z1 + z3 * -FIX_1_847759065;
        let tmp3 = z1 + z2 * FIX_0_765366865;
        let z2 = dq(0);
        let z3 = dq(4);
        let tmp0 = (z2 + z3) << CONST_BITS;
        let tmp1 = (z2 - z3) << CONST_BITS;
        let tmp10 = tmp0 + tmp3;
        let tmp13 = tmp0 - tmp3;
        let tmp11 = tmp1 + tmp2;
        let tmp12 = tmp1 - tmp2;
        let t0 = dq(7);
        let t1 = dq(5);
        let t2 = dq(3);
        let t3 = dq(1);
        let z1 = t0 + t3;
        let z2 = t1 + t2;
        let z3 = t0 + t2;
        let z4 = t1 + t3;
        let z5 = (z3 + z4) * FIX_1_175875602;
        let t0 = t0 * FIX_0_298631336;
        let t1 = t1 * FIX_2_053119869;
        let t2 = t2 * FIX_3_072711026;
        let t3 = t3 * FIX_1_501321110;
        let z1 = z1 * -FIX_0_899976223;
        let z2 = z2 * -FIX_2_562915447;
        let z3 = z3 * -FIX_1_961570560;
        let z4 = z4 * -FIX_0_390180644;
        let z3 = z3 + z5;
        let z4 = z4 + z5;
        let t0 = t0 + z1 + z3;
        let t1 = t1 + z2 + z4;
        let t2 = t2 + z2 + z3;
        let t3 = t3 + z1 + z4;
        let d = CONST_BITS - PASS1_BITS;
        let half = 1i64 << (d - 1);
        ws[0 * 8 + c] = (tmp10 + t3 + half) >> d;
        ws[7 * 8 + c] = (tmp10 - t3 + half) >> d;
        ws[1 * 8 + c] = (tmp11 + t2 + half) >> d;
        ws[6 * 8 + c] = (tmp11 - t2 + half) >> d;
        ws[2 * 8 + c] = (tmp12 + t1 + half) >> d;
        ws[5 * 8 + c] = (tmp12 - t1 + half) >> d;
        ws[3 * 8 + c] = (tmp13 + t0 + half) >> d;
        ws[4 * 8 + c] = (tmp13 - t0 + half) >> d;
    }
    // Pass 2: rows → samples (descale by 8, undo PASS1_BITS, range-limit)
    for r in 0..8 {
        let w = |c: usize| ws[r * 8 + c];
        let base = (row + r) * stride + col;
        if w(1) == 0 && w(2) == 0 && w(3) == 0 && w(4) == 0 && w(5) == 0 && w(6) == 0 && w(7) == 0 {
            let d = PASS1_BITS + 3;
            let dcval = rl[(((w(0) + (1i64 << (d - 1))) >> d) & 1023) as usize];
            for c in 0..8 {
                plane[base + c] = dcval;
            }
            continue;
        }
        let z2 = w(2);
        let z3 = w(6);
        let z1 = (z2 + z3) * FIX_0_541196100;
        let tmp2 = z1 + z3 * -FIX_1_847759065;
        let tmp3 = z1 + z2 * FIX_0_765366865;
        let tmp0 = (w(0) + w(4)) << CONST_BITS;
        let tmp1 = (w(0) - w(4)) << CONST_BITS;
        let tmp10 = tmp0 + tmp3;
        let tmp13 = tmp0 - tmp3;
        let tmp11 = tmp1 + tmp2;
        let tmp12 = tmp1 - tmp2;
        let t0 = w(7);
        let t1 = w(5);
        let t2 = w(3);
        let t3 = w(1);
        let z1 = t0 + t3;
        let z2 = t1 + t2;
        let z3 = t0 + t2;
        let z4 = t1 + t3;
        let z5 = (z3 + z4) * FIX_1_175875602;
        let t0 = t0 * FIX_0_298631336;
        let t1 = t1 * FIX_2_053119869;
        let t2 = t2 * FIX_3_072711026;
        let t3 = t3 * FIX_1_501321110;
        let z1 = z1 * -FIX_0_899976223;
        let z2 = z2 * -FIX_2_562915447;
        let z3 = z3 * -FIX_1_961570560;
        let z4 = z4 * -FIX_0_390180644;
        let z3 = z3 + z5;
        let z4 = z4 + z5;
        let t0 = t0 + z1 + z3;
        let t1 = t1 + z2 + z4;
        let t2 = t2 + z2 + z3;
        let t3 = t3 + z1 + z4;
        let d = CONST_BITS + PASS1_BITS + 3;
        let half = 1i64 << (d - 1);
        let put = |plane: &mut [u8], c: usize, v: i64| {
            plane[base + c] = rl[(((v + half) >> d) & 1023) as usize];
        };
        put(plane, 0, tmp10 + t3);
        put(plane, 7, tmp10 - t3);
        put(plane, 1, tmp11 + t2);
        put(plane, 6, tmp11 - t2);
        put(plane, 2, tmp12 + t1);
        put(plane, 5, tmp12 - t1);
        put(plane, 3, tmp13 + t0);
        put(plane, 4, tmp13 - t0);
    }
}

// ---------------------------------------------------------------- huffman

struct HuffTbl {
    bits: [u8; 17],
    vals: Vec<u8>,
}
/// jpeg_make_d_derived_tbl's decoding arrays (mincode = maxcode per length).
struct Derived {
    mincode: [i64; 18],
    valoffset: [i64; 18],
    vals: Vec<u8>,
}
fn derive(t: &HuffTbl) -> Result<Derived, String> {
    // Figure C.2: code validity (no oversubscription, no all-ones code)
    let mut code: i64 = 0;
    let mut k = 0usize;
    let mut si = 1i64;
    for l in 1..=16 {
        let n = t.bits[l] as i64;
        if n < 0 || k as i64 + n > 256 {
            return Err("JPEG: bad huffman table (too many symbols)".into());
        }
        k += n as usize;
        code += n;
        if code >= (1i64 << si) {
            return Err("JPEG: bad huffman table (oversubscribed)".into());
        }
        code <<= 1;
        si += 1;
    }
    // Figure F.15: mincode / valoffset per length
    let mut d = Derived { mincode: [-1; 18], valoffset: [0; 18], vals: t.vals.clone() };
    let mut code: i64 = 0;
    let mut k = 0usize;
    for l in 1..=16usize {
        if t.bits[l] != 0 {
            d.valoffset[l] = k as i64 - code;
            for _ in 0..t.bits[l] {
                code += 1;
                k += 1;
            }
            d.mincode[l] = code - 1;
        }
        code <<= 1;
    }
    Ok(d)
}

/// Bit reader with jpeg_fill_bit_buffer semantics: FF/00 unstuffing, marker
/// latching, and zero-fill once the segment ends (the C stuffs zero bits —
/// corrupt streams keep decoding with zeroes, and so does this).
struct Bits<'a> {
    b: &'a [u8],
    p: usize,
    acc: u64,
    n: u32,
    marker: u8,
}
impl<'a> Bits<'a> {
    fn new(b: &'a [u8], p: usize) -> Self {
        Bits { b, p, acc: 0, n: 0, marker: 0 }
    }
    fn fill(&mut self) {
        while self.n < 32 {
            if self.marker != 0 || self.p >= self.b.len() {
                if self.p >= self.b.len() {
                    self.marker = 0xd9;
                }
                // zero-stuff the rest of the register
                self.acc = if self.n >= 32 { self.acc } else { self.acc << (32 - self.n) };
                self.n = 32;
                return;
            }
            let mut c = self.b[self.p];
            if c == 0xff {
                let mut q = self.p + 1;
                while q < self.b.len() && self.b[q] == 0xff {
                    q += 1;
                }
                let c2 = if q < self.b.len() { self.b[q] } else { 0xd9 };
                if c2 == 0 {
                    self.p = q + 1;
                    c = 0xff; // FF/00 = one data FF
                } else {
                    self.marker = c2; // real marker ends the segment
                    self.p = q;
                    self.acc = if self.n >= 32 { self.acc } else { self.acc << (32 - self.n) };
                    self.n = 32;
                    return;
                }
            } else {
                self.p += 1;
            }
            self.acc = (self.acc << 8) | c as u64;
            self.n += 8;
        }
    }
    fn get(&mut self, k: u32) -> i32 {
        if k == 0 {
            return 0;
        }
        self.fill();
        let v = ((self.acc >> (self.n - k)) & ((1u64 << k) - 1)) as i32;
        self.n -= k;
        v
    }
    /// jpeg_huff_decode's 1-bit walk (same symbols as the LUT fast path)
    fn huff(&mut self, d: &Derived) -> u8 {
        self.fill();
        let mut code: i64 = 0;
        for l in 1..=17usize {
            code = (code << 1) | self.get(1) as i64;
            if l <= 16 && d.mincode[l] >= 0 && code <= d.mincode[l] {
                let idx = (code + d.valoffset[l]) as usize;
                return *d.vals.get(idx).unwrap_or(&0);
            }
            if l > 16 {
                return 0; // garbage: fake a zero symbol (the C warns and does this)
            }
        }
        0
    }
}

/// Figure F.12 sign extension.
#[inline]
fn huff_extend(x: i32, s: i32) -> i32 {
    if x < (1 << (s - 1)) {
        x + (-1i32 << s) + 1
    } else {
        x
    }
}

// ---------------------------------------------------------------- frame

struct Comp {
    id: u8,
    h: usize,
    v: usize,
    tq: usize,
    wib: usize,       // width_in_blocks (useful blocks)
    hib: usize,
    dsw: usize,       // downsampled_width — real sample columns
    dsh: usize,       // downsampled_height — real sample rows
    pw: usize,        // padded coef-plane width (dummy MCU writes land here)
    quant: [u16; 64], // natural order
    plane: Vec<u8>,   // samples, stride = wib*8 (tails exist, never read)
    stride: usize,
    coef: Vec<i16>,   // progressive storage, row stride = pw*64
    cstride: usize,
}

pub struct Jpeg {
    pub width: usize,
    pub height: usize,
    pub rgb: Vec<u8>,
}

pub fn decode_jpeg(bytes: &[u8]) -> Result<Jpeg, String> {
    if bytes.len() < 4 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return Err("JPEG: not a JPEG file".into());
    }
    let mut quants: [Option<[u16; 64]>; 4] = [None, None, None, None];
    let mut dcs: [Option<HuffTbl>; 4] = Default::default();
    let mut acs: [Option<HuffTbl>; 4] = Default::default();
    let (mut w, mut h) = (0usize, 0usize);
    let mut progressive = false;
    let mut restart_interval = 0usize;
    let mut adobe_transform: Option<u8> = None;
    let mut comps: Vec<Comp> = vec![];
    let mut scans: Vec<(Vec<(usize, usize, usize)>, usize, usize, usize, usize)> = vec![]; // (comps, Ss, Se, Ah, Al)
    let mut scan_starts: Vec<usize> = vec![];

    let mut i = 2usize;
    while i + 3 < bytes.len() {
        if bytes[i] != 0xff {
            i += 1;
            continue;
        }
        let m = bytes[i + 1];
        // FF/00 inside entropy data is byte stuffing, not a marker — skipping
        // it as a segment would swallow later SOS markers (progressive files
        // walk entropy between every scan; baseline hid this behind one scan)
        if m == 0x00 {
            i += 2;
            continue;
        }
        if m == 0xd8 || m == 0x01 || (0xd0..=0xd7).contains(&m) {
            i += 2;
            continue;
        }
        if m == 0xd9 {
            break;
        }
        let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
        let end = (i + 2 + len).min(bytes.len());
        let seg = &bytes[(i + 4).min(end)..end];
        match m {
            0xdb => {
                // DQT: (precision<<4 | id), then 64 zigzag values
                let mut p = 0usize;
                while p < seg.len() {
                    let pq = seg[p] >> 4;
                    let tq = (seg[p] & 15) as usize;
                    if tq > 3 {
                        return Err("JPEG: bad DQT id".into());
                    }
                    let mut t = [0u16; 64];
                    let step = if pq == 1 { 2 } else { 1 };
                    if p + 1 + 64 * step > seg.len() {
                        break;
                    }
                    for k in 0..64 {
                        let v = if pq == 1 {
                            let o = p + 1 + k * 2;
                            u16::from_be_bytes([seg[o], seg[o + 1]])
                        } else {
                            seg[p + 1 + k] as u16
                        };
                        t[NATURAL_ORDER[k]] = v; // zigzag → natural
                    }
                    quants[tq] = Some(t);
                    p += 1 + 64 * step;
                }
            }
            0xc0 | 0xc1 | 0xc2 => {
                progressive = m == 0xc2;
                if seg.len() < 6 {
                    return Err("JPEG: short SOF".into());
                }
                if seg[0] != 8 {
                    return Err(format!("JPEG: {}-bit precision unsupported", seg[0]));
                }
                h = u16::from_be_bytes([seg[1], seg[2]]) as usize;
                w = u16::from_be_bytes([seg[3], seg[4]]) as usize;
                let n = seg[5] as usize;
                if w == 0 || h == 0 {
                    return Err("JPEG: zero-sized image".into());
                }
                if n != 1 && n != 3 {
                    return Err(format!("JPEG: {n}-component (Adobe CMYK/YCCK) needs its own characterized gate — refused"));
                }
                for c in 0..n {
                    let o = 6 + c * 3;
                    if o + 2 >= seg.len() {
                        return Err("JPEG: short SOF component".into());
                    }
                    let (ch, cv) = ((seg[o + 1] >> 4) as usize, (seg[o + 1] & 15) as usize);
                    if ch == 0 || ch > 4 || cv == 0 || cv > 4 {
                        return Err("JPEG: bad sampling factors".into());
                    }
                    comps.push(Comp {
                        id: seg[o],
                        h: ch,
                        v: cv,
                        tq: (seg[o + 2] & 3) as usize,
                        wib: 0, hib: 0, dsw: 0, dsh: 0, pw: 0,
                        quant: [0; 64],
                        plane: vec![], stride: 0,
                        coef: vec![], cstride: 0,
                    });
                }
            }
            0xc4 => {
                let mut p = 0usize;
                while p + 17 <= seg.len() {
                    let tc = seg[p] >> 4;
                    let th = (seg[p] & 15) as usize;
                    if th > 3 {
                        return Err("JPEG: bad DHT id".into());
                    }
                    let mut bits = [0u8; 17];
                    bits[1..].copy_from_slice(&seg[p + 1..p + 17]);
                    let total: usize = bits[1..].iter().map(|&b| b as usize).sum();
                    if p + 17 + total > seg.len() {
                        break;
                    }
                    let vals = seg[p + 17..p + 17 + total].to_vec();
                    let t = HuffTbl { bits, vals };
                    if tc == 0 { dcs[th] = Some(t); } else { acs[th] = Some(t); }
                    p += 17 + total;
                }
            }
            0xdd => {
                if seg.len() >= 2 {
                    restart_interval = u16::from_be_bytes([seg[0], seg[1]]) as usize;
                }
            }
            0xee => {
                // APP14 Adobe — the transform flag selects RGB (0) / YCbCr (1)
                if seg.len() >= 12 && seg.starts_with(b"Adobe") {
                    adobe_transform = Some(seg[11]);
                }
            }
            0xda => {
                if comps.is_empty() || seg.is_empty() {
                    return Err("JPEG: SOS before SOF".into());
                }
                let ns = seg[0] as usize;
                let mut sc = vec![];
                for c in 0..ns {
                    let o = 1 + c * 2;
                    if o + 1 >= seg.len() {
                        return Err("JPEG: short SOS component".into());
                    }
                    let cs = seg[o];
                    let idx = comps.iter().position(|x| x.id == cs)
                        .ok_or_else(|| format!("JPEG: SOS component {cs} not in frame"))?;
                    sc.push((idx, (seg[o + 1] >> 4) as usize & 3, (seg[o + 1] & 15) as usize & 3));
                }
                let o = 1 + ns * 2;
                if o + 2 >= seg.len() {
                    return Err("JPEG: short SOS tail".into());
                }
                scans.push((sc, seg[o] as usize, seg[o + 1] as usize, (seg[o + 2] >> 4) as usize, (seg[o + 2] & 15) as usize));
                scan_starts.push(i + 2 + len);
            }
            _ => {} // APPn / COM / DNL … skipped
        }
        i += 2 + len;
    }
    if comps.is_empty() || scans.is_empty() {
        return Err("JPEG: no frame or no scan".into());
    }

    // geometry (jdinput.c initial_setup) + quant latch
    let hmax = comps.iter().map(|c| c.h).max().unwrap();
    let vmax = comps.iter().map(|c| c.v).max().unwrap();
    let mcus_x = (w + hmax * 8 - 1) / (hmax * 8);
    let mcus_y = (h + vmax * 8 - 1) / (vmax * 8);
    for c in comps.iter_mut() {
        c.wib = (w * c.h + hmax * 8 - 1) / (hmax * 8);
        c.hib = (h * c.v + vmax * 8 - 1) / (vmax * 8);
        c.dsw = (w * c.h + hmax - 1) / hmax;
        c.dsh = (h * c.v + vmax - 1) / vmax;
        c.pw = ((c.wib + c.h - 1) / c.h) * c.h;
        c.quant = *quants.get(c.tq).and_then(|q| q.as_ref())
            .ok_or_else(|| format!("JPEG: missing quant table {}", c.tq))?;
        c.stride = c.wib * 8;
        c.plane = vec![0u8; c.stride * (c.hib * 8)];
        c.cstride = c.pw * 64;
        let crows = ((c.hib + c.v - 1) / c.v) * c.v;
        c.coef = vec![0i16; c.cstride * crows];
    }
    let ncomp = comps.len();
    let jpeg_cs_rgb = ncomp == 3 && adobe_transform == Some(0);

    fn derive_all(tbls: &[Option<HuffTbl>; 4]) -> Result<Vec<Option<Derived>>, String> {
        let mut v: Vec<Option<Derived>> = vec![None, None, None, None];
        for i in 0..4 {
            if let Some(t) = &tbls[i] {
                v[i] = Some(derive(t)?);
            }
        }
        Ok(v)
    }
    let derived_dc = derive_all(&dcs)?;
    let derived_ac = derive_all(&acs)?;
    if std::env::var("COMPO_JPEG_DBG").is_ok() {
        if let Some(d) = &derived_dc[0] {
            eprintln!("dc tbl0 mincode[1..7] {:?} valoffset {:?} vals {:?} bits {:?}",
                &d.mincode[1..7], &d.valoffset[1..7], &d.vals[..8], &dcs[0].as_ref().unwrap().bits[1..7]);
        }
    }

    let rl = post_idct_table();

    // ------------------------------------------------------------ scans
    for (scan_no, (sc_comps, ss, se, ah, al)) in scans.iter().enumerate() {
        let dbg_scan = std::env::var("COMPO_JPEG_DBG").is_ok();
        let mut br = Bits::new(bytes, scan_starts[scan_no]);
        let single = sc_comps.len() == 1;
        let mut restarts_to_go = restart_interval;
        let mut rst = 0usize;
        let is_dc_band = *ss == 0;

        macro_rules! process_restart {
            () => {{
                br.n = 0; // discard buffered bits (partial byte + read-ahead)
                if (0xd0..=0xd7).contains(&br.marker) {
                    // fill() already latched the RST; p sits on its code byte
                    rst = (br.marker - 0xd0) as usize;
                    br.p += 1;
                    br.marker = 0;
                } else {
                    // read_restart_marker: scan forward for FF D0+n (resync)
                    let b = br.b;
                    let mut p = br.p;
                    let mut found = false;
                    while p + 1 < b.len() {
                        if b[p] == 0xff && (0xd0..=0xd7).contains(&b[p + 1]) {
                            rst = (b[p + 1] - 0xd0) as usize;
                            br.p = p + 2;
                            br.marker = 0;
                            found = true;
                            break;
                        }
                        p += 1;
                    }
                    if !found {
                        br.marker = 0xd9;
                        br.p = b.len();
                    }
                }
            }};
        }

        if !progressive {
            // ---- baseline, decompress_onepass: full MCU grid; dummy blocks
            // at the right/bottom edges decode (DC prediction continues)
            // but never reach the IDCT
            let mut last_dc = [0i32; 4];
            let dcd_for = |td: usize| derived_dc[td].as_ref().ok_or("JPEG: missing DC huffman table".to_string());
            let acd_for = |ta: usize| derived_ac[ta].as_ref().ok_or("JPEG: missing AC huffman table".to_string());
            // decode one block into `blk` (None = dummy: consume, DC only)
            fn decode_blk(br: &mut Bits, dcd: &Derived, acd: &Derived, pred: &mut i32, mut blk: Option<&mut [i16; 64]>) {
                let mut s = br.huff(dcd) as i32;
                if s != 0 {
                    let r = br.get(s as u32);
                    s = huff_extend(r, s);
                }
                s += *pred;
                *pred = s;
                if let Some(b) = blk.as_deref_mut() {
                    b[0] = s as i16; // jpeg_natural_order[0] = 0
                }
                let mut k = 1usize;
                while k < 64 {
                    let sym = br.huff(acd) as i32;
                    let r = sym >> 4;
                    let sz = sym & 15;
                    if sz != 0 {
                        k += r as usize;
                        let bits = br.get(sz as u32);
                        let val = huff_extend(bits, sz);
                        if let Some(b) = blk.as_deref_mut() {
                            b[NATURAL_ORDER[k.min(79)]] = val as i16;
                        }
                        k += 1;
                    } else if r == 15 {
                        k += 16;
                    } else {
                        break;
                    }
                }
            }
            if single {
                // non-interleaved: MCUs = useful blocks in raster order
                let (ci, td, ta) = sc_comps[0];
                let dcd = dcd_for(td)?;
                let acd = acd_for(ta)?;
                let (wib, hib) = (comps[ci].wib, comps[ci].hib);
                for by in 0..hib {
                    for bx in 0..wib {
                        if restart_interval != 0 && restarts_to_go == 0 {
                            process_restart!();
                            last_dc[ci] = 0;
                            restarts_to_go = restart_interval;
                        }
                        let mut blk = [0i16; 64];
                        decode_blk(&mut br, dcd, acd, &mut last_dc[ci], Some(&mut blk));
                        if std::env::var("COMPO_JPEG_DBG").is_ok() && by == 0 && bx == 0 {
                            eprintln!("rs blk0: {:?}", &blk[..16]);
                        }
                        let c = &mut comps[ci];
                        idct_islow(&blk, &c.quant, &mut c.plane, c.stride, by * 8, bx * 8, &rl);
                        if restart_interval != 0 {
                            restarts_to_go -= 1;
                        }
                    }
                }
            } else {
                for my in 0..mcus_y {
                    for mx in 0..mcus_x {
                        if restart_interval != 0 && restarts_to_go == 0 {
                            process_restart!();
                            last_dc = [0; 4];
                            restarts_to_go = restart_interval;
                        }
                        let last_col = mx == mcus_x - 1;
                        let last_row = my == mcus_y - 1;
                        for &(ci, td, ta) in sc_comps {
                            let dcd = dcd_for(td)?;
                            let acd = acd_for(ta)?;
                            let (ch, cv) = (comps[ci].h, comps[ci].v);
                            let useful = if last_col {
                                let t = comps[ci].wib % ch;
                                if t == 0 { ch } else { t }
                            } else { ch };
                            let last_row_h = if last_row {
                                let t = comps[ci].hib % cv;
                                if t == 0 { cv } else { t }
                            } else { cv };
                            for yy in 0..cv {
                                for xx in 0..ch {
                                    let do_idct = xx < useful && (!last_row || yy < last_row_h);
                                    if do_idct {
                                        let mut blk = [0i16; 64];
                                        decode_blk(&mut br, dcd, acd, &mut last_dc[ci], Some(&mut blk));
                                        let c = &mut comps[ci];
                                        idct_islow(&blk, &c.quant, &mut c.plane, c.stride,
                                            (my * cv + yy) * 8, (mx * ch + xx) * 8, &rl);
                                    } else {
                                        decode_blk(&mut br, dcd, acd, &mut last_dc[ci], None);
                                    }
                                }
                            }
                        }
                        if restart_interval != 0 {
                            restarts_to_go -= 1;
                        }
                    }
                }
            }
            continue;
        }

        // ---- progressive (jdphuff.c)
        if is_dc_band && *ah == 0 {
            // decode_mcu_DC_first — interleaved over the full MCU grid;
            // dummy blocks store into the padded coef plane
            let dcd_for = |td: usize| derived_dc[td].as_ref().ok_or("JPEG: missing DC huffman table".to_string());
            let mut last_dc = [0i32; 4];
            for my in 0..mcus_y {
                for mx in 0..mcus_x {
                    if restart_interval != 0 && restarts_to_go == 0 {
                        process_restart!();
                        last_dc = [0; 4];
                        restarts_to_go = restart_interval;
                    }
                    for &(ci, td, _ta) in sc_comps {
                        let dcd = dcd_for(td)?;
                        let (ch, cv) = (comps[ci].h, comps[ci].v);
                        for yy in 0..cv {
                            for xx in 0..ch {
                                let mut s = br.huff(dcd) as i32;
                                if s != 0 {
                                    let r = br.get(s as u32);
                                    s = huff_extend(r, s);
                                }
                                s += last_dc[ci];
                                last_dc[ci] = s;
                                let c = &mut comps[ci];
                                let bx = (mx * ch + xx).min(c.pw - 1);
                                let by = (my * cv + yy).min(c.coef.len() / c.cstride - 1);
                                c.coef[by * c.cstride + bx * 64] = ((s as i64) << *al) as i16;
                            }
                        }
                    }
                    if restart_interval != 0 {
                        restarts_to_go -= 1;
                    }
                }
            }
        } else if is_dc_band {
            // decode_mcu_DC_refine — one raw bit per block, OR'd into bit Al
            for my in 0..mcus_y {
                for mx in 0..mcus_x {
                    for &(ci, _td, _ta) in sc_comps {
                        let (ch, cv) = (comps[ci].h, comps[ci].v);
                        for yy in 0..cv {
                            for xx in 0..ch {
                                let bit = br.get(1);
                                let c = &mut comps[ci];
                                let bx = (mx * ch + xx).min(c.pw - 1);
                                let by = (my * cv + yy).min(c.coef.len() / c.cstride - 1);
                                let at = by * c.cstride + bx * 64;
                                if bit != 0 {
                                    c.coef[at] |= 1 << *al;
                                }
                            }
                        }
                    }
                }
            }
        } else if *ah == 0 {
            // decode_mcu_AC_first — non-interleaved, EOB runs, point transform
            let (ci, _td, ta) = sc_comps[0];
            let acd = derived_ac[ta].as_ref().ok_or("JPEG: missing AC huffman table")?;
            let mut eobrun: u32 = 0;
            let (wib, hib, cstride) = (comps[ci].wib, comps[ci].hib, comps[ci].cstride);
            for by in 0..hib {
                for bx in 0..wib {
                    if restart_interval != 0 && restarts_to_go == 0 {
                        process_restart!();
                        eobrun = 0;
                        restarts_to_go = restart_interval;
                    }
                    if eobrun > 0 {
                        eobrun -= 1;
                        continue;
                    }
                    let base = by * cstride + bx * 64;
                    let mut k = *ss;
                    while k <= *se {
                        let sym = br.huff(acd) as i32;
                        let r = sym >> 4;
                        let sz = sym & 15;
                        if sz != 0 {
                            k += r as usize;
                            let bits = br.get(sz as u32);
                            let val = huff_extend(bits, sz);
                            comps[ci].coef[base + NATURAL_ORDER[k.min(79)]] = ((val as i64) << *al) as i16;
                            k += 1;
                        } else if r == 15 {
                            k += 16; // ZRL: 15 skipped here + the loop's advance
                        } else {
                            eobrun = 1u32 << r;
                            if r > 0 {
                                eobrun += br.get(r as u32) as u32;
                            }
                            eobrun -= 1; // this block consumed the first
                            break;
                        }
                    }
                    if restart_interval != 0 {
                        restarts_to_go -= 1;
                    }
                }
            }
        } else {
            // decode_mcu_AC_refine — run codes interleave with correction
            // bits for the already-nonzero coefficients
            let (ci, _td, ta) = sc_comps[0];
            let acd = derived_ac[ta].as_ref().ok_or("JPEG: missing AC huffman table")?;
            let p1: i16 = 1 << *al;
            let m1: i16 = -1i16 << *al;
            let mut eobrun: u32 = 0;
            let (wib, hib, cstride) = (comps[ci].wib, comps[ci].hib, comps[ci].cstride);
            for by in 0..hib {
                for bx in 0..wib {
                    if restart_interval != 0 && restarts_to_go == 0 {
                        process_restart!();
                        eobrun = 0;
                        restarts_to_go = restart_interval;
                    }
                    let base = by * cstride + bx * 64;
                    let mut k = *ss;
                    if eobrun == 0 {
                        while k <= *se {
                            let sym = br.huff(acd) as i32;
                            let mut r = sym >> 4;
                            let sz = sym & 15;
                            let s: i16;
                            if sz != 0 {
                                // size must be 1 in refinement; the C warns on
                                // other values and uses the bit anyway
                                // (wire sign: 1 = positive — jdphuff.c
                                // GET_BITS(1) ? p1 : m1)
                                s = if br.get(1) != 0 { p1 } else { m1 };
                            } else if r != 15 {
                                eobrun = 1u32 << r;
                                if r > 0 {
                                    eobrun += br.get(r as u32) as u32;
                                }
                                break;
                            } else {
                                s = 0; // ZRL
                            }
                            // walk over old coefs (correction bits) and r zeros
                            loop {
                                if k > *se {
                                    break;
                                }
                                let pos = base + NATURAL_ORDER[k];
                                let t = comps[ci].coef[pos];
                                if t != 0 {
                                    if br.get(1) != 0 && t & p1 == 0 {
                                        if t >= 0 {
                                            comps[ci].coef[pos] = t + p1;
                                        } else {
                                            comps[ci].coef[pos] = t + m1;
                                        }
                                    }
                                } else {
                                    r -= 1;
                                    if r < 0 {
                                        break;
                                    }
                                }
                                k += 1;
                            }
                            if s != 0 {
                                comps[ci].coef[base + NATURAL_ORDER[k.min(79)]] = s;
                            }
                            k += 1;
                        }
                    }
                    if eobrun > 0 {
                        // correction bits for the remaining old coefficients
                        while k <= *se {
                            let pos = base + NATURAL_ORDER[k];
                            let t = comps[ci].coef[pos];
                            if t != 0 && br.get(1) != 0 && t & p1 == 0 {
                                if t >= 0 {
                                    comps[ci].coef[pos] = t + p1;
                                } else {
                                    comps[ci].coef[pos] = t + m1;
                                }
                            }
                            k += 1;
                        }
                        eobrun -= 1;
                    }
                    if restart_interval != 0 {
                        restarts_to_go -= 1;
                    }
                }
            }
        }
        if dbg_scan {
            eprintln!("scan {scan_no} (Ss {ss} Se {se} Ah {ah} Al {al}) blk0: {:?}", &comps[0].coef[..10]);
        }
    }

    // --------------------------------------------------- output pass
    if progressive {
        if std::env::var("COMPO_JPEG_DBG").is_ok() {
            eprintln!("prog coef blk0..2 (nat): {:?}", &comps[0].coef[..3 * 64]);
        }
        // decompress_data: every useful block from the coef buffers
        for c in comps.iter_mut() {
            for by in 0..c.hib {
                for bx in 0..c.wib {
                    let base = by * c.cstride + bx * 64;
                    let mut blk = [0i16; 64];
                    blk.copy_from_slice(&c.coef[base..base + 64]);
                    idct_islow(&blk, &c.quant, &mut c.plane, c.stride, by * 8, bx * 8, &rl);
                }
            }
        }
    }

    // ------------------------------------ upsampling (jdsample.c) + color
    for c in comps.iter() {
        if hmax % c.h != 0 || vmax % c.v != 0 {
            return Err("JPEG: fractional sampling ratios unsupported".into());
        }
    }
    let ups: Vec<(Vec<u8>, usize)> = comps.iter()
        .map(|c| upsample_comp(c, hmax, vmax, h))
        .collect();
    let mut rgb = vec![0u8; w * h * 3];
    let ycc = ycc_tables();
    let cl = clamp_table();
    if ncomp == 1 {
        let (p, st) = (&ups[0].0, ups[0].1);
        for y in 0..h {
            for x in 0..w {
                let g = p[y * st + x];
                let o = (y * w + x) * 3;
                rgb[o] = g;
                rgb[o + 1] = g;
                rgb[o + 2] = g;
            }
        }
    } else {
        let (p0, s0) = (&ups[0].0, ups[0].1);
        let (p1, s1) = (&ups[1].0, ups[1].1);
        let (p2, s2) = (&ups[2].0, ups[2].1);
        for y in 0..h {
            for x in 0..w {
                let o = (y * w + x) * 3;
                if jpeg_cs_rgb {
                    rgb[o] = p0[y * s0 + x];
                    rgb[o + 1] = p1[y * s1 + x];
                    rgb[o + 2] = p2[y * s2 + x];
                } else {
                    let (yy, cb, cr) = (p0[y * s0 + x] as i32, p1[y * s1 + x] as usize, p2[y * s2 + x] as usize);
                    rgb[o] = cl[(yy + ycc.cr_r[cr] + 384) as usize];
                    let g = yy as i64 + ((ycc.cb_g[cb] + ycc.cr_g[cr]) >> SCALEBITS);
                    rgb[o + 1] = cl[(g + 384) as usize];
                    rgb[o + 2] = cl[(yy + ycc.cb_b[cb] + 384) as usize];
                }
            }
        }
    }
    Ok(Jpeg { width: w, height: h, rgb })
}

/// One component's plane → full-resolution plane. Method selection mirrors
/// jinit_upsampler with do_fancy_upsampling = TRUE: fullsize pass-through,
/// h2v1/h2v2 fancy (when downsampled_width > 2), h1v2 fancy, and
/// box/int replication otherwise (4:1:1 lands in int_upsample). Context
/// rows clamp to the first/last REAL row (jdmainct's duplication).
fn upsample_comp(c: &Comp, hmax: usize, vmax: usize, out_h: usize) -> (Vec<u8>, usize) {
    let h_exp = hmax / c.h;
    let v_exp = vmax / c.v;
    let st = c.stride;
    let plane = &c.plane;

    // fullsize: the C reuses the input buffer; we clone (same bytes)
    if h_exp == 1 && v_exp == 1 {
        return (plane.clone(), st);
    }

    // h2v1 fancy (jdsample.c): triangle filter, ordered-dither biases 1/2
    if h_exp == 2 && v_exp == 1 && c.dsw > 2 {
        let ow = 2 * c.dsw;
        let mut out = vec![0u8; ow * c.dsh];
        for y in 0..c.dsh {
            let inp = &plane[y * st..];
            let o = &mut out[y * ow..];
            let iv = inp[0] as i32;
            o[0] = iv as u8;
            o[1] = ((iv * 3 + inp[1] as i32 + 2) >> 2) as u8;
            for i in 1..c.dsw - 1 {
                let v = inp[i] as i32 * 3;
                o[2 * i] = ((v + inp[i - 1] as i32 + 1) >> 2) as u8;
                o[2 * i + 1] = ((v + inp[i + 1] as i32 + 2) >> 2) as u8;
            }
            let i = c.dsw - 1;
            let v = inp[i] as i32 * 3;
            o[2 * i] = ((v + inp[i - 1] as i32 + 1) >> 2) as u8;
            o[2 * i + 1] = inp[i];
        }
        return (out, ow);
    }

    // h2v2 fancy: separable triangle — 9/16, 3/16, 3/16, 1/16 overall
    if h_exp == 2 && v_exp == 2 && c.dsw > 2 {
        let ow = 2 * c.dsw;
        let rows = (out_h + 1) / 2; // emitted row pairs (tails never read)
        let mut out = vec![0u8; ow * rows * 2];
        for g in 0..rows {
            let above = g.saturating_sub(1);
            let below = (g + 1).min(c.dsh - 1);
            for v in 0..2 {
                // nearest row = g, next nearest = above (v=0) / below (v=1)
                let near = &plane[g * st..];
                let far = &plane[if v == 0 { above } else { below } * st..];
                let o = &mut out[(2 * g + v) * ow..];
                // column sums: 3*near + far, then the h2v1 pattern over them
                let csum = |i: usize| near[i] as i32 * 3 + far[i] as i32;
                let this = csum(0);
                let next = csum(1);
                o[0] = ((this * 4 + 8) >> 4) as u8;
                o[1] = ((this * 3 + next + 7) >> 4) as u8;
                let mut last = this;
                let mut cur = next;
                for i in 1..c.dsw - 1 {
                    let next2 = csum(i + 1);
                    o[2 * i] = ((cur * 3 + last + 8) >> 4) as u8;
                    o[2 * i + 1] = ((cur * 3 + next2 + 7) >> 4) as u8;
                    last = cur;
                    cur = next2;
                }
                let i = c.dsw - 1;
                o[2 * i] = ((cur * 3 + last + 8) >> 4) as u8;
                o[2 * i + 1] = ((cur * 4 + 7) >> 4) as u8;
            }
        }
        return (out, ow);
    }

    // h1v2 fancy: vertical-only triangle with biases 1 (above) / 2 (below)
    if h_exp == 1 && v_exp == 2 {
        let ow = c.dsw;
        let rows = (out_h + 1) / 2;
        let mut out = vec![0u8; ow * rows * 2];
        for g in 0..rows {
            let above = g.saturating_sub(1);
            let below = (g + 1).min(c.dsh - 1);
            for v in 0..2 {
                let near = &plane[g * st..];
                let far = &plane[if v == 0 { above } else { below } * st..];
                let bias = if v == 0 { 1 } else { 2 };
                let o = &mut out[(2 * g + v) * ow..];
                for i in 0..c.dsw {
                    o[i] = ((near[i] as i32 * 3 + far[i] as i32 + bias) >> 2) as u8;
                }
            }
        }
        return (out, ow);
    }

    // box h2v1 / h2v2 (downsampled_width ≤ 2)
    if h_exp == 2 && v_exp == 1 {
        let ow = 2 * c.dsw;
        let mut out = vec![0u8; ow * c.dsh];
        for y in 0..c.dsh {
            let inp = &plane[y * st..];
            let o = &mut out[y * ow..];
            for i in 0..c.dsw {
                o[2 * i] = inp[i];
                o[2 * i + 1] = inp[i];
            }
        }
        return (out, ow);
    }
    if h_exp == 2 && v_exp == 2 {
        let ow = 2 * c.dsw;
        let rows = (out_h + 1) / 2;
        let mut out = vec![0u8; ow * rows * 2];
        for g in 0..rows {
            let inp = &plane[g.min(c.dsh - 1) * st..];
            for v in 0..2 {
                let o = &mut out[(2 * g + v) * ow..];
                for i in 0..c.dsw {
                    o[2 * i] = inp[i];
                    o[2 * i + 1] = inp[i];
                }
            }
        }
        return (out, ow);
    }

    // int_upsample: plain replication (4:1:1 chroma, exotic ratios)
    let ow = h_exp * c.dsw;
    let oh = (c.dsh * v_exp).max(out_h);
    let mut out = vec![0u8; ow * oh];
    for y in 0..c.dsh {
        let inp = &plane[y * st..];
        for dup in 0..v_exp {
            let o = &mut out[(y * v_exp + dup) * ow..];
            let mut oi = 0usize;
            for i in 0..c.dsw {
                for _ in 0..h_exp {
                    o[oi] = inp[i];
                    oi += 1;
                }
            }
        }
    }
    (out, ow)
}
