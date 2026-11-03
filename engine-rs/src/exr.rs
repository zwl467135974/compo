//! OpenEXR scanline codec (src/exr.ts verbatim) — the HDR container for
//! deep layers. Conventions: pixels are LINEAR-light (EXR's own
//! convention), straight alpha, this file is container-only — sRGB
//! encode/decode for the deep plane happens in the caller.
//!
//! Read: NONE / RLE / ZIPS / ZIP compression, HALF and FLOAT channels,
//! RGB(A) and luminance. Write: ZIPS (zlib per scanline + predictor), HALF.
//! Tiled, multipart, deep and PIZ/PXR/B44 variants are rejected loudly.

use crate::halffloat::{float_to_half, half_to_float};
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::Read;

const EXR_MAGIC: [u8; 4] = [0x76, 0x2f, 0x31, 0x01];
const NO: i32 = 0;
const RLE: i32 = 1;
const ZIPS: i32 = 2;
const ZIP: i32 = 3;

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Reader<'a> {
    fn i32(&mut self) -> i32 {
        let n = i32::from_le_bytes([self.b[self.p], self.b[self.p + 1], self.b[self.p + 2], self.b[self.p + 3]]);
        self.p += 4;
        n
    }
    fn u64(&mut self) -> u64 {
        let n = u64::from_le_bytes([
            self.b[self.p],
            self.b[self.p + 1],
            self.b[self.p + 2],
            self.b[self.p + 3],
            self.b[self.p + 4],
            self.b[self.p + 5],
            self.b[self.p + 6],
            self.b[self.p + 7],
        ]);
        self.p += 8;
        n
    }
    fn cstring(&mut self, max: usize) -> Result<String, String> {
        let start = self.p;
        while self.p < self.b.len() && self.b[self.p] != 0 && self.p - start < max {
            self.p += 1;
        }
        if self.p >= self.b.len() {
            return Err("EXR: unterminated string".to_string());
        }
        let s = String::from_utf8_lossy(&self.b[start..self.p]).to_string();
        self.p += 1;
        Ok(s)
    }
}

struct Channel {
    name: String,
    pixel_type: u8, // 1 = half | 2 = float
    offset: usize,  // byte offset of this channel within one pixel
}

pub struct ExrRaster {
    /// straight RGBA, LINEAR light (EXR convention)
    pub rgba: Vec<f32>,
    pub width: u32,
    pub height: u32,
}

fn rle_decompress(input: &[u8], expected: usize) -> Vec<u8> {
    let mut out = vec![0u8; expected];
    let (mut ip, mut op) = (0usize, 0usize);
    while ip < input.len() && op < expected {
        let count = input[ip];
        ip += 1;
        if count <= 127 {
            let n = count as usize + 1;
            for _ in 0..n {
                if op >= expected || ip >= input.len() {
                    break;
                }
                out[op] = input[ip];
                op += 1;
                ip += 1;
            }
        } else {
            let n = 257 - count as usize;
            let value = if ip < input.len() {
                let v = input[ip];
                ip += 1;
                v
            } else {
                0
            };
            for _ in 0..n {
                if op >= expected {
                    break;
                }
                out[op] = value;
                op += 1;
            }
        }
    }
    out
}

/// Undoes the ZIP-family vertical predictor over `rows` scanlines of `stride` bytes.
fn unpredict_rows(bytes: &mut [u8], rows: usize, stride: usize) {
    for y in 1..rows {
        let (row, above) = (y * stride, (y - 1) * stride);
        for i in 0..stride {
            bytes[row + i] = bytes[row + i].wrapping_add(bytes[above + i]);
        }
    }
}

/// Undoes the ZIP 16-scanline interleave: even flattened indices → first half.
fn uninterleave(bytes: &[u8]) -> Vec<u8> {
    let n = bytes.len();
    let mut out = vec![0u8; n];
    let half = (n + 1) >> 1;
    for i in 0..half {
        out[2 * i] = bytes[i];
    }
    for i in half..n {
        out[2 * (i - half) + 1] = bytes[i];
    }
    out
}

pub fn read_exr(bytes: &[u8]) -> Result<ExrRaster, String> {
    if bytes.len() < 8 || bytes[0..4] != EXR_MAGIC {
        return Err("not an EXR file".to_string());
    }
    let mut r = Reader { b: bytes, p: 4 };
    let version = r.i32();
    if (version & 0xff) != 2 {
        return Err(format!("EXR: unsupported version {}", version & 0xff));
    }
    let tiled = (version & 0x200) != 0;
    let long_names = (version & 0x400) != 0;
    let non_image = (version & 0x800) != 0;
    let multipart = (version & 0x1000) != 0;
    if tiled {
        return Err("EXR: tiled images are not supported".to_string());
    }
    if non_image || multipart {
        return Err("EXR: non-image / multipart files are not supported".to_string());
    }

    let mut channels: Vec<Channel> = Vec::new();
    let mut compression: i32 = -1;
    let mut data_window = (0i32, 0i32, 0i32, 0i32);
    let name_max = if long_names { 255 } else { 31 };
    loop {
        let name = r.cstring(name_max)?;
        if name.is_empty() {
            break;
        }
        let attr_type = r.cstring(name_max)?;
        let size = r.i32() as usize;
        let at = r.p;
        match attr_type.as_str() {
            "chlist" => {
                channels.clear();
                let mut offset = 0usize;
                loop {
                    let cname = r.cstring(65535)?;
                    if cname.is_empty() {
                        break;
                    }
                    let pixel_type = r.i32();
                    r.p += 4; // pLinear uchar + 3 reserved
                    let xs = r.i32();
                    let ys = r.i32();
                    if xs != 1 || ys != 1 {
                        return Err(format!("EXR: subsampled channel {cname} is not supported"));
                    }
                    if pixel_type != 1 && pixel_type != 2 {
                        return Err(format!("EXR: channel {cname} is not half/float"));
                    }
                    channels.push(Channel { name: cname, pixel_type: pixel_type as u8, offset });
                    offset += if pixel_type == 1 { 2 } else { 4 };
                }
            }
            "compression" => {
                compression = bytes[r.p] as i32;
                r.p += 1;
            }
            "box2i" => {
                let box4 = (r.i32(), r.i32(), r.i32(), r.i32());
                if name == "dataWindow" {
                    data_window = box4;
                }
            }
            "lineOrder" => r.p += 1, // any order works — chunks place by y
            "float" => r.p += 4,     // pixelAspectRatio / screenWindowWidth
            "v2f" => r.p += 8,       // screenWindowCenter
            _ => r.p += size,        // unknown attribute — skip by declared size
        }
        if r.p != at + size {
            r.p = at + size; // honor the declared size over parsed slack
        }
    }
    if channels.is_empty() {
        return Err("EXR: no channels".to_string());
    }
    if !(NO..=ZIP).contains(&compression) {
        return Err(format!("EXR: compression method {compression} (PIZ/PXR/B44…) is not supported"));
    }

    let (x_min, y_min, x_max, y_max) = data_window;
    let width = (x_max - x_min + 1) as usize;
    let height = (y_max - y_min + 1) as usize;
    let bytes_per_pixel: usize = channels.iter().map(|c| if c.pixel_type == 1 { 2 } else { 4 }).sum();
    let stride = width * bytes_per_pixel;
    let lines_per_chunk = if compression == ZIP { 16 } else { 1 };
    let num_chunks = (height + lines_per_chunk - 1) / lines_per_chunk;
    let mut offsets = vec![0u64; num_chunks];
    for off in offsets.iter_mut() {
        *off = r.u64();
    }

    let mut flat = vec![0u8; stride * height];
    for (c, off) in offsets.iter().enumerate() {
        r.p = *off as usize;
        let y = r.i32();
        let data_size = r.i32() as usize;
        let data = &bytes[r.p..(r.p + data_size).min(bytes.len())];
        if data.len() < data_size {
            return Err("EXR: truncated chunk".to_string());
        }
        let chunk_lines = lines_per_chunk.min(height - (y - y_min) as usize);
        let raw_size = stride * chunk_lines;
        let mut raw: Vec<u8> = match compression {
            NO => data.to_vec(),
            RLE => rle_decompress(data, raw_size),
            _ => {
                let mut inflated = Vec::new();
                ZlibDecoder::new(data).read_to_end(&mut inflated).map_err(|e| format!("EXR: {e}"))?;
                if compression == ZIP {
                    let mut rows = uninterleave(&inflated);
                    unpredict_rows(&mut rows, chunk_lines, stride);
                    rows
                } else {
                    // ZIPS: one scanline per chunk, predictor only
                    let mut rows = inflated;
                    unpredict_rows(&mut rows, 1, stride);
                    rows
                }
            }
        };
        if raw.len() < raw_size {
            return Err("EXR: chunk decompressed too short".to_string());
        }
        let row_start = (y - y_min) as usize * stride;
        flat[row_start..row_start + raw_size].copy_from_slice(&raw[..raw_size]);
    }

    // pull R/G/B/A (or luminance Y) out of the interleaved channel layout
    let find = |names: &[&str]| -> Option<&Channel> {
        channels
            .iter()
            .find(|c| names.iter().any(|n| c.name.to_lowercase() == *n))
    };
    let r_c = find(&["r", "red"]);
    let g_c = find(&["g", "green"]);
    let b_c = find(&["b", "blue"]);
    let y_c = find(&["y", "luminance"]);
    let a_c = find(&["a", "alpha"]);
    let mut rgba = vec![0f32; width * height * 4];
    for (i, px) in rgba.chunks_exact_mut(4).enumerate() {
        let base = i * bytes_per_pixel;
        let sample = |c: Option<&Channel>| -> f32 {
            match c {
                None => 0.0,
                Some(c) => {
                    let at = base + c.offset;
                    if c.pixel_type == 1 {
                        half_to_float(u16::from_le_bytes([flat[at], flat[at + 1]]))
                    } else {
                        f32::from_le_bytes([flat[at], flat[at + 1], flat[at + 2], flat[at + 3]])
                    }
                }
            }
        };
        let l = if y_c.is_some() { sample(y_c) } else { 0.0 };
        px[0] = sample(r_c);
        px[1] = sample(g_c);
        px[2] = sample(b_c);
        px[3] = if a_c.is_some() { sample(a_c) } else { 1.0 };
    }
    Ok(ExrRaster { rgba, width: width as u32, height: height as u32 })
}

struct Writer {
    b: Vec<u8>,
}

impl Writer {
    fn new(size: usize) -> Self {
        Writer { b: vec![0u8; size] }
    }
    fn u8(&mut self, n: u8) {
        self.b.push(n);
    }
    fn i32(&mut self, n: i32) {
        self.b.extend_from_slice(&n.to_le_bytes());
    }
    fn u64(&mut self, n: u64) {
        self.b.extend_from_slice(&n.to_le_bytes());
    }
    fn f32(&mut self, n: f32) {
        self.b.extend_from_slice(&n.to_le_bytes());
    }
    fn cstring(&mut self, s: &str) {
        for b in s.bytes() {
            self.b.push(b);
        }
        self.b.push(0);
    }
    fn set(&mut self, at: usize, bytes: &[u8]) {
        self.b[at..at + bytes.len()].copy_from_slice(bytes);
    }
}

fn write_header(w: &mut Writer, width: u32, height: u32, order: &[&str]) {
    let chlist_size: usize = order.iter().map(|name| name.len() + 1 + 16).sum::<usize>() + 1;
    w.b.clear();
    w.b.extend_from_slice(&EXR_MAGIC);
    w.i32(2); // version 2, no flags
    w.cstring("channels");
    w.cstring("chlist");
    w.i32(chlist_size as i32);
    for name in order {
        w.cstring(name);
        w.i32(1); // HALF
        w.u8(0);
        w.u8(0);
        w.u8(0);
        w.u8(0); // pLinear + reserved
        w.i32(1);
        w.i32(1); // sampling
    }
    w.u8(0); // chlist terminator
    w.cstring("compression");
    w.cstring("compression");
    w.i32(1);
    w.u8(ZIPS as u8);
    w.cstring("lineOrder");
    w.cstring("lineOrder");
    w.i32(1);
    w.u8(0);
    w.cstring("pixelAspectRatio");
    w.cstring("float");
    w.i32(4);
    w.f32(1.0);
    w.cstring("screenWindowCenter");
    w.cstring("v2f");
    w.i32(8);
    w.f32(0.0);
    w.f32(0.0);
    w.cstring("screenWindowWidth");
    w.cstring("float");
    w.i32(4);
    w.f32(1.0);
    w.cstring("displayWindow");
    w.cstring("box2i");
    w.i32(16);
    w.i32(0);
    w.i32(0);
    w.i32(width as i32 - 1);
    w.i32(height as i32 - 1);
    w.cstring("dataWindow");
    w.cstring("box2i");
    w.i32(16);
    w.i32(0);
    w.i32(0);
    w.i32(width as i32 - 1);
    w.i32(height as i32 - 1);
    w.u8(0); // header terminator
}

/// Writes straight RGBA linear-light float as a ZIPS-compressed HALF EXR.
pub fn write_exr(rgba: &[f32], width: u32, height: u32) -> Vec<u8> {
    // channels written A,B,G,R (the file-format convention), half, interleaved per pixel
    let order = ["A", "B", "G", "R"];
    let (w, h) = (width as usize, height as usize);
    let stride = w * 8; // 4 half channels
    // original (un-predicted) lines first — the predictor diffs against these
    let mut zipped_lines: Vec<Vec<u8>> = Vec::with_capacity(h);
    for y in 0..h {
        let mut line = vec![0u8; stride];
        for x in 0..w {
            let s = (y * w + x) * 4; // straight RGBA source
            for (c, ch_name) in order.iter().enumerate() {
                let src = match *ch_name {
                    "R" => s,
                    "G" => s + 1,
                    "B" => s + 2,
                    _ => s + 3,
                };
                let bits = float_to_half(rgba[src]).to_le_bytes();
                line[x * 8 + c * 2] = bits[0];
                line[x * 8 + c * 2 + 1] = bits[1];
            }
        }
        // ZIPS: one scanline per chunk — the predictor never fires inside a
        // single-line chunk (it diffs within the chunk, not across chunks)
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        let _ = std::io::Write::write_all(&mut enc, &line);
        zipped_lines.push(enc.finish().unwrap_or_default());
    }

    // header + offset table (placeholders) + chunks, patching the table in place
    let mut w = Writer::new(0);
    write_header(&mut w, width, height, &order);
    let table_start = w.b.len();
    for _ in 0..h {
        w.u64(0);
    }
    let mut at = w.b.len();
    for (y, zipped) in zipped_lines.iter().enumerate() {
        let off = (at as u64).to_le_bytes();
        w.b[table_start + y * 8..table_start + y * 8 + 8].copy_from_slice(&off);
        let mut chunk = vec![0u8; 8 + zipped.len()];
        chunk[0..4].copy_from_slice(&(y as i32).to_le_bytes()); // the scanline's y
        chunk[4..8].copy_from_slice(&(zipped.len() as i32).to_le_bytes());
        chunk[8..].copy_from_slice(zipped);
        w.b.extend_from_slice(&chunk);
        at += chunk.len();
    }
    w.b
}
