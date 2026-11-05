//! psd/reader.rs — the PSD binary reader, ported from ag-psd 31's
//! psdReader.js (behavior-parity: its quirks are the spec — 1-byte-shift
//! compression recovery, non-padded Pascal names, RLE byte writes into the
//! pixel type, 32-bit byte reversal, 16-bit endian swaps). PSB = version 2
//! with 8-byte section lengths (`large`).

use crate::fail;

pub struct Reader<'a> {
    pub b: &'a [u8],
    pub p: usize,
    pub large: bool,
    pub global_alpha: bool,
}

impl<'a> Reader<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Reader { b, p: 0, large: false, global_alpha: false }
    }
    pub fn u8(&mut self) -> u8 {
        let v = *self.b.get(self.p).unwrap_or_else(|| fail(&format!("PSD: unexpected end of file at {}/{}", self.p, self.b.len())));
        self.p += 1;
        v
    }
    pub fn u16(&mut self) -> u16 {
        let v = u16::from_be_bytes([self.u8(), self.u8()]);
        v
    }
    pub fn i16(&mut self) -> i16 {
        self.u16() as i16
    }
    pub fn u32(&mut self) -> u32 {
        u32::from_be_bytes([self.u8(), self.u8(), self.u8(), self.u8()])
    }
    pub fn i32(&mut self) -> i32 {
        self.u32() as i32
    }
    /// PSB 8-byte length: high u32 must be 0 (ag-psd throws otherwise)
    pub fn u64_len(&mut self) -> usize {
        let hi = self.u32();
        let lo = self.u32();
        if hi != 0 {
            if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("guard: u64_len hi={} lo={} at {}", hi, lo, self.p); }
            fail("PSD: sizes larger than 4GB are not supported");
        }
        lo as usize
    }
    pub fn f32(&mut self) -> f32 {
        f32::from_bits(self.u32())
    }
    pub fn f64(&mut self) -> f64 {
        let mut b = [0u8; 8];
        for i in 0..8 {
            b[i] = self.u8();
        }
        f64::from_be_bytes(b)
    }
    pub fn sig(&mut self) -> String {
        (0..4).map(|_| self.u8() as char).collect()
    }
    pub fn bytes(&mut self, n: usize) -> &'a [u8] {
        let end = (self.p + n).min(self.b.len());
        let s = &self.b[self.p..end];
        self.p = end;
        s
    }
    pub fn skip(&mut self, n: usize) {
        self.p = (self.p + n).min(self.b.len());
    }
    pub fn left_in(&self, end: usize) -> usize {
        end.saturating_sub(self.p)
    }
    pub fn valid_sig_at(&self, at: usize) -> bool {
        let s = self.b.get(at..at + 4).map(|s| std::str::from_utf8(s).unwrap_or(""));
        matches!(s, Some("8BIM") | Some("8B64"))
    }
    /// Unicode string: u32 length, then UTF-16BE code units. ag-psd drops
    /// trailing NULs (the writer pads to +1 with one).
    pub fn unicode(&mut self) -> String {
        let n = self.u32() as usize;
        let mut units: Vec<u16> = Vec::with_capacity(n);
        for i in 0..n {
            let v = self.u16();
            if v != 0 || i + 1 < n {
                units.push(v);
            }
        }
        String::from_utf16_lossy(&units)
    }
    /// Pascal string padded to a multiple of `pad` (length byte included).
    pub fn pascal(&mut self, pad: usize) -> String {
        let n = self.u8() as usize;
        let s: String = (0..n).map(|_| self.u8() as char).collect();
        let total = (n + 1).div_ceil(pad.max(1)) * pad.max(1);
        self.skip(total.saturating_sub(n + 1));
        s
    }
    /// A length-prefixed section: returns the section end offset.
    /// `round` = pad section length to a multiple of 2 (most sections).
    pub fn section(&mut self, round: bool, eight: bool) -> usize {
        let mut len = self.u32() as usize;
        if eight {
            if len != 0 {
                if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("guard: section(eight) len={len} at {}", self.p); }
                fail("PSD: sizes larger than 4GB are not supported");
            }
            len = self.u32() as usize;
        }
        let mut end = self.p + len;
        if round && len % 2 == 1 {
            end += 1;
        }
        end.min(self.b.len())
    }
}

/// ag-psd toBlendMode (helpers.js)
pub fn to_blend_mode(sig: &str) -> Option<&'static str> {
    Some(match sig {
        "pass" => "pass through",
        "norm" => "normal",
        "diss" => "dissolve",
        "dark" => "darken",
        "mul " => "multiply",
        "idiv" => "color burn",
        "lbrn" => "linear burn",
        "dkCl" => "darker color",
        "lite" => "lighten",
        "scrn" => "screen",
        "div " => "color dodge",
        "lddg" => "linear dodge",
        "lgCl" => "lighter color",
        "over" => "overlay",
        "sLit" => "soft light",
        "hLit" => "hard light",
        "vLit" => "vivid light",
        "lLit" => "linear light",
        "pLit" => "pin light",
        "hMix" => "hard mix",
        "diff" => "difference",
        "smud" => "exclusion",
        "fsub" => "subtract",
        "fdiv" => "divide",
        "hue " => "hue",
        "sat " => "saturation",
        "colr" => "color",
        "lum " => "luminosity",
        _ => return None,
    })
}

/// One raw channel of a layer (length = the on-disk byte count).
#[derive(Clone)]
pub struct ChannelData {
    pub id: i16,
    pub compression: u16,
    pub data: Vec<u8>,
    pub length: usize,
}

/// The pixel image of a layer/mask/composite in ag-psd's three depth forms.
#[derive(Clone)]
pub enum Pixels {
    U8 { w: usize, h: usize, data: Vec<u8> },     // RGBA
    U16 { w: usize, h: usize, data: Vec<u16> },   // RGBA
    F32 { w: usize, h: usize, data: Vec<f32> },   // RGBA linear samples
}

impl Pixels {
    pub fn dims(&self) -> (usize, usize) {
        match self {
            Pixels::U8 { w, h, .. } | Pixels::U16 { w, h, .. } | Pixels::F32 { w, h, .. } => (*w, *h),
        }
    }
}

pub fn create_pixels(depth: u16, w: usize, h: usize) -> Pixels {
    match depth {
        16 => Pixels::U16 { w, h, data: vec![0; w * h * 4] },
        32 => Pixels::F32 { w, h, data: vec![0.0; w * h * 4] },
        _ => Pixels::U8 { w, h, data: vec![0; w * h * 4] },
    }
}

fn reset_alpha(px: &mut Pixels, cmyk: bool) {
    let a: f64 = match px {
        Pixels::U8 { .. } => 255.0,
        Pixels::U16 { .. } => 65535.0,
        Pixels::F32 { .. } => 1.0,
    };
    let (offset, step) = if cmyk { (4usize, 5usize) } else { (3usize, 4usize) };
    match px {
        Pixels::U8 { data, .. } => {
            let mut p = offset;
            while p < data.len() {
                data[p] = a as u8;
                p += step;
            }
        }
        Pixels::U16 { data, .. } => {
            let mut p = offset;
            while p < data.len() {
                data[p] = a as u16;
                p += step;
            }
        }
        Pixels::F32 { data, .. } => {
            let mut p = offset;
            while p < data.len() {
                data[p] = a as f32;
                p += step;
            }
        }
    }
}

pub fn setup_grayscale(px: &mut Pixels) {
    match px {
        Pixels::U8 { data, .. } => {
            for i in (0..data.len()).step_by(4) {
                data[i + 1] = data[i];
                data[i + 2] = data[i];
            }
        }
        Pixels::U16 { data, .. } => {
            for i in (0..data.len()).step_by(4) {
                data[i + 1] = data[i];
                data[i + 2] = data[i];
            }
        }
        Pixels::F32 { data, .. } => {
            for i in (0..data.len()).step_by(4) {
                data[i + 1] = data[i];
                data[i + 2] = data[i];
            }
        }
    }
}

/// helpers.offsetForChannel
pub fn offset_for_channel(id: i16, cmyk: bool) -> i32 {
    match id {
        0 => 0,
        1 => 1,
        2 => 2,
        3 => {
            if cmyk {
                3
            } else {
                id as i32 + 1
            }
        }
        -1 => {
            if cmyk {
                4
            } else {
                3
            }
        }
        other => other as i32 + 1,
    }
}

/// readDataRaw: bytes → pixel slots at `offset`, every `step`.
pub fn read_data_raw(buffer: &[u8], px: &mut Option<Pixels>, depth: u16, step: usize, offset: usize) {
    if depth == 32 {
        // ag-psd reverses the byte order in place before the Float32 view
        // (BE float bytes → LE) — here: build LE f32s directly from BE bytes
        if let Some(Pixels::F32 { data, .. }) = px {
            let n = (buffer.len() / 4).min(data.len());
            for i in 0..n {
                data[i] = f32::from_bits(u32::from_be_bytes([
                    buffer[i * 4], buffer[i * 4 + 1], buffer[i * 4 + 2], buffer[i * 4 + 3],
                ]));
            }
            return;
        }
    }
    let arr: Vec<f64> = match depth {
        16 => {
            let mut v = Vec::with_capacity(buffer.len() / 2);
            for c in buffer.chunks_exact(2) {
                v.push(u16::from_be_bytes([c[0], c[1]]) as f64);
            }
            v
        }
        32 => {
            let mut v = Vec::with_capacity(buffer.len() / 4);
            for c in buffer.chunks_exact(4) {
                v.push(f32::from_bits(u32::from_le_bytes([c[0], c[1], c[2], c[3]])) as f64);
            }
            v
        }
        _ => buffer.iter().map(|&b| b as f64).collect(),
    };
    copy_channel(px, &arr, offset, step);
}

fn copy_channel(px: &mut Option<Pixels>, channel: &[f64], offset: usize, step: usize) {
    let Some(p) = px else { return };
    if offset >= step {
        return;
    }
    let size = p.dims().0 * p.dims().1;
    match p {
        Pixels::U8 { data, .. } => {
            for (i, slot) in data.iter_mut().skip(offset).step_by(step).take(size).enumerate() {
                *slot = channel.get(i).copied().unwrap_or(0.0) as u8;
            }
        }
        Pixels::U16 { data, .. } => {
            for (i, slot) in data.iter_mut().skip(offset).step_by(step).take(size).enumerate() {
                *slot = channel.get(i).copied().unwrap_or(0.0) as u16;
            }
        }
        Pixels::F32 { data, .. } => {
            for (i, slot) in data.iter_mut().skip(offset).step_by(step).take(size).enumerate() {
                *slot = channel.get(i).copied().unwrap_or(0.0) as f32;
            }
        }
    }
}

/// readDataZip with optional horizontal prediction.
fn read_data_zip(compressed: &[u8], px: &mut Option<Pixels>, w: usize, h: usize, depth: u16, step: usize, offset: usize, prediction: bool) {
    let Ok(decompressed) = inflate(compressed) else { return };
    match depth {
        8 => {
            let mut d = decompressed;
            if prediction {
                decode_predicted_u8(&mut d, w, h, 0x100);
            }
            copy_channel(px, &d.iter().map(|&b| b as f64).collect::<Vec<_>>(), offset, step);
        }
        16 => {
            let mut be: Vec<u8> = decompressed;
            let mut arr: Vec<f64> = Vec::with_capacity(be.len() / 2);
            for c in be.chunks_exact(2) {
                arr.push(u16::from_be_bytes([c[0], c[1]]) as f64);
            }
            if prediction {
                decode_predicted_u16(&mut arr, w, h, 0x10000);
            }
            copy_channel(px, &arr, offset, step);
        }
        32 => {
            // ag-psd: horizontal prediction over the BYTE stream at width*4
            // per row, then BE byte assembly into f32 bits
            let mut d = decompressed;
            if prediction {
                decode_predicted_u8(&mut d, w * 4, h, 0x100);
            }
            let Some(Pixels::F32 { data, .. }) = px else { return };
            let size = (w * h).min(data.len());
            let mut di = offset;
            for y in 0..h {
                let a = w * 4 * y;
                for x in 0..w {
                    if di >= data.len() {
                        return;
                    }
                    let b = a + w;
                    let c = b + w;
                    let dd = c + w;
                    let g = |i: usize| *d.get(i).unwrap_or(&0) as u32;
                    data[di] = f32::from_bits(((g(a + x) << 24) | (g(b + x) << 16) | (g(c + x) << 8) | g(dd + x)) as u32);
                    di += step;
                }
            }
            let _ = size;
        }
        _ => fail("PSD: invalid bitDepth"),
    }
}

fn decode_predicted_u8(data: &mut [u8], w: usize, h: usize, _mod: u32) {
    for y in 0..h {
        let offset = y * w;
        for x in 1..w {
            let o = offset + x;
            if o < data.len() && o >= 1 {
                data[o] = data[o - 1].wrapping_add(data[o]);
            }
        }
    }
}

fn decode_predicted_u16(data: &mut [f64], w: usize, h: usize, m: u32) {
    for y in 0..h {
        let offset = y * w;
        for x in 1..w {
            let o = offset + x;
            if o < data.len() && o >= 1 {
                data[o] = ((data[o - 1] as u64 + data[o] as u64) % m as u64) as f64;
            }
        }
    }
}

fn inflate(b: &[u8]) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut d = flate2::read::ZlibDecoder::new(b);
    let mut out = Vec::new();
    d.read_to_end(&mut out).map_err(|e| format!("PSD: zip: {e}"))?;
    Ok(out)
}

/// readDataRLE — byte-level PackBits rows into the pixel slots (the JS
/// writes bytes into the typed array whatever its width; parity kept).
pub fn read_data_rle(r: &mut Reader, px: &mut Option<Pixels>, w: usize, h: usize, step: usize, offsets: &[usize], large: bool) {
    let row_len_size = if large { 4 } else { 2 };
    let mut lengths = vec![0usize; offsets.len() * h];
    for li in lengths.iter_mut() {
        *li = if large { r.u32() as usize } else { r.u16() as usize };
    }
    let extra_limit = step - 1;
    let mut li = 0;
    for (c, &offset) in offsets.iter().enumerate() {
        let extra = c > extra_limit || offset > extra_limit;
        // ag-psd initializes p in the ROW loop header — it carries across rows
        let mut p = offset;
        for y in 0..h {
            let length = lengths[li];
            li += 1;
            if extra || px.is_none() {
                r.skip(length);
                continue;
            }
            let buffer = r.bytes(length);
            let mut x = 0usize;
            let mut i = 0usize;
            while i < buffer.len() {
                let mut header = buffer[i] as i32;
                if header > 128 {
                    i += 1;
                    let value = *buffer.get(i).unwrap_or(&0);
                    header = 256i32 - header as i32;
                    let mut j = 0;
                    while j <= header as usize && x < w {
                        put_byte(px, p, value);
                        p += step;
                        j += 1;
                        x += 1;
                    }
                    i += 1;
                } else if header < 128 {
                    let mut j = 0;
                    while j <= header as usize && x < w {
                        i += 1;
                        let value = *buffer.get(i).unwrap_or(&0);
                        put_byte(px, p, value);
                        p += step;
                        j += 1;
                        x += 1;
                    }
                    i += 1;
                } else {
                    i += 1; // 128: no-op
                }
            }
        }
    }
}

fn put_byte(px: &mut Option<Pixels>, p: usize, v: u8) {
    match px {
        Some(Pixels::U8 { data, .. }) => {
            if p < data.len() {
                data[p] = v;
            }
        }
        Some(Pixels::U16 { data, .. }) => {
            if p < data.len() {
                data[p] = v as u16;
            }
        }
        Some(Pixels::F32 { data, .. }) => {
            if p < data.len() {
                data[p] = v as f32;
            }
        }
        None => {}
    }
}

/// getDataFromLayer's channel assembly for one layer record's raw channels.
/// `kind`: 0 = layer pixels, 1 = user mask, 2 = real mask.
pub fn layer_pixels(
    color_mode: u16,
    depth: u16,
    large: bool,
    channels: &[ChannelData],
    lw: usize,
    lh: usize,
    mask: Option<(usize, usize)>, // (mw, mh) when a mask record exists
    kind: u8,
) -> Option<Pixels> {
    let cmyk = color_mode == 4;
    let mut image: Option<Pixels> = if kind == 0 && lw > 0 && lh > 0 {
        Some(create_pixels(depth, lw, lh))
    } else {
        None
    };
    let mut mask_px: Option<Pixels> = if kind > 0 {
        mask.and_then(|(mw, mh)| {
            if mw > 0 && mh > 0 {
                Some(create_pixels(depth, mw, mh))
            } else {
                None
            }
        })
    } else {
        None
    };
    let mut initialized_alpha = false;
    for ch in channels {
        if ch.data.is_empty() {
            continue;
        }
        let mut dr = Reader::new(&ch.data);
        dr.large = large;
        if ch.id == -2 || ch.id == -3 {
            let want = if ch.id == -2 { 1u8 } else { 2u8 };
            if kind != want {
                continue;
            }
            let Some((mw, mh)) = mask else { fail("PSD: missing layer mask data") };
            if mw == 0 || mh == 0 {
                continue;
            }
            let mut target = mask_px.take();
            read_channel_into(&mut dr, ch, &mut target, mw, mh, depth, 0, 4);
            if let Some(p) = target.as_mut() {
                setup_grayscale(p);
                reset_alpha(p, false);
            }
            mask_px = target;
        } else {
            if kind != 0 {
                continue;
            }
            let offset = offset_for_channel(ch.id, cmyk) as usize;
            if offset >= 5 {
                continue; // not a supported slot
            }
            read_channel_into(&mut dr, ch, &mut image, lw, lh, depth, offset, if cmyk { 5 } else { 4 });
            if color_mode == 1 && offset < 4 {
                setup_grayscale(image.as_mut().unwrap());
            }
        }
        if ch.id == -1 {
            initialized_alpha = true;
        }
    }
    let mut px = if kind > 0 { mask_px } else { image };
    if kind == 0 && !initialized_alpha {
        if let Some(p) = px.as_mut() {
            reset_alpha(p, cmyk);
        }
    }
    px
}

pub fn read_channel_into(
    r: &mut Reader,
    ch: &ChannelData,
    px: &mut Option<Pixels>,
    w: usize,
    h: usize,
    depth: u16,
    offset: usize,
    step: usize,
) {
    match ch.compression {
        0 => {
            let n = w * h * (depth as usize / 8).max(1);
            let data = r.bytes(n).to_vec();
            read_data_raw(&data, px, depth, step, offset);
        }
        1 => {
            read_data_rle(r, px, w, h, step, &[offset], r.large);
        }
        2 => {
            let data = &ch.data;
            read_data_zip(data, px, w, h, depth, step, offset, false);
        }
        3 => {
            let data = &ch.data;
            read_data_zip(data, px, w, h, depth, step, offset, true);
        }
        _ => {}
    }
}
