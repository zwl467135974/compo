//! 16-bit PNG codec (src/png16.ts verbatim): the platform canvases only
//! expose 8-bit surfaces, so deep pixels need our own container I/O.
//! Color types 0/2/4/6 at bit depth 16, no interlace (Adam7 16-bit is
//! vanishingly rare — rejected loudly, not mis-decoded). Straight
//! (non-premultiplied) big-endian samples, sRGB.

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::Read;

fn crc_table() -> [u32; 256] {
    let mut t = [0u32; 256];
    for (n, e) in t.iter_mut().enumerate() {
        let mut c = n as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
        }
        *e = c;
    }
    t
}

pub fn crc32(bytes: &[u8]) -> u32 {
    let table = crc_table();
    let mut c = 0xffff_ffffu32;
    for &b in bytes {
        c = table[((c ^ b as u32) & 0xff) as usize] ^ (c >> 8);
    }
    c ^ 0xffff_ffff
}

pub struct PngInfo {
    pub width: u32,
    pub height: u32,
    pub bit_depth: u8,
    pub color_type: u8,
    pub interlaced: bool,
}

/// Reads the IHDR — enough to route a file between the 8-bit canvas path and
/// the deep codec without touching IDAT. Returns None for non-PNG bytes.
pub fn png_info(png: &[u8]) -> Option<PngInfo> {
    if png.len() < 33 {
        return None;
    }
    if png[0..4] != [0x89, 0x50, 0x4e, 0x47] || png[4..8] != [0x0d, 0x0a, 0x1a, 0x0a] {
        return None;
    }
    let len = u32::from_be_bytes([png[8], png[9], png[10], png[11]]);
    if len != 13 || png[12..16] != *b"IHDR" {
        return None;
    }
    let be32 = |o: usize| u32::from_be_bytes([png[o], png[o + 1], png[o + 2], png[o + 3]]);
    Some(PngInfo {
        width: be32(16),
        height: be32(20),
        bit_depth: png[24],
        color_type: png[25],
        interlaced: png[28] != 0,
    })
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let (ia, ib, ic) = (a as i32, b as i32, c as i32);
    let p = ia + ib - ic;
    let (pa, pb, pc) = ((p - ia).abs(), (p - ib).abs(), (p - ic).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Unfilters one scanline in place. bpp = bytes per pixel.
fn unfilter(row: &mut [u8], prev: Option<&[u8]>, filter: u8, bpp: usize) -> Result<(), String> {
    match filter {
        0 => Ok(()),
        1 => {
            for i in bpp..row.len() {
                row[i] = row[i].wrapping_add(row[i - bpp]);
            }
            Ok(())
        }
        2 => {
            if let Some(prev) = prev {
                for i in 0..row.len() {
                    row[i] = row[i].wrapping_add(prev[i]);
                }
            }
            Ok(())
        }
        3 => {
            for i in 0..row.len() {
                let left = if i >= bpp { row[i - bpp] as i32 } else { 0 };
                let up = prev.map(|p| p[i] as i32).unwrap_or(0);
                row[i] = (row[i] as i32 + ((left + up) >> 1)) as u8;
            }
            Ok(())
        }
        4 => {
            for i in 0..row.len() {
                let left = if i >= bpp { row[i - bpp] } else { 0 };
                let up = prev.map(|p| p[i]).unwrap_or(0);
                let ul = prev.and_then(|p| if i >= bpp { Some(p[i - bpp]) } else { None }).unwrap_or(0);
                row[i] = row[i].wrapping_add(paeth(left, up, ul));
            }
            Ok(())
        }
        f => Err(format!("PNG: unknown filter {f}")),
    }
}

pub struct DeepRaster16 {
    /// straight RGBA, 16 bits per sample
    pub rgba16: Vec<u16>,
    pub width: u32,
    pub height: u32,
}

/// Decodes a 16-bit PNG (color types 0/2/4/6) to straight RGBA uint16.
pub fn decode_png16(png: &[u8]) -> Result<DeepRaster16, String> {
    let info = png_info(png).ok_or_else(|| "not a PNG".to_string())?;
    if info.bit_depth != 16 {
        return Err(format!("PNG: expected 16-bit depth (found {})", info.bit_depth));
    }
    if info.interlaced {
        return Err("PNG: interlaced 16-bit images are not supported".to_string());
    }
    let channels: i32 = match info.color_type {
        6 => 4,
        2 => 3,
        4 => 2,
        0 => 1,
        _ => -1,
    };
    if channels < 0 {
        return Err(format!("PNG: color type {} has no 16-bit variant", info.color_type));
    }
    let (w, h) = (info.width as usize, info.height as usize);
    if w == 0 || h == 0 {
        return Err("PNG: empty image".to_string());
    }
    let channels = channels as usize;
    let bpp = channels * 2;
    let mut idat: Vec<u8> = Vec::new();
    let mut at = 8usize;
    while at + 12 <= png.len() {
        let len = u32::from_be_bytes([png[at], png[at + 1], png[at + 2], png[at + 3]]) as usize;
        let ctype = &png[at + 4..at + 8];
        let end = at + 12 + len;
        if end > png.len() {
            return Err("PNG: truncated chunk".to_string());
        }
        let body = &png[at + 4..at + 8 + len];
        let stored = u32::from_be_bytes([png[at + 8 + len], png[at + 9 + len], png[at + 10 + len], png[at + 11 + len]]);
        if crc32(body) != stored {
            let name = String::from_utf8_lossy(ctype);
            return Err(format!("PNG: CRC mismatch in {name}"));
        }
        let data = &png[at + 8..at + 8 + len];
        if ctype == b"IDAT" {
            idat.extend_from_slice(data);
        } else if ctype == b"PLTE" {
            return Err("PNG: palette color type has no 16-bit variant".to_string());
        }
        at = end;
        if ctype == b"IEND" {
            break;
        }
    }
    let mut inflated = Vec::new();
    ZlibDecoder::new(&idat[..])
        .read_to_end(&mut inflated)
        .map_err(|e| format!("PNG: {e}"))?;
    let stride = w * bpp;
    let raw_size = h * (1 + stride);
    if inflated.len() < raw_size {
        return Err("PNG: IDAT too short".to_string());
    }
    let mut prev: Option<Vec<u8>> = None;
    for y in 0..h {
        let row_start = y * (1 + stride);
        let filter = inflated[row_start];
        let row = &mut inflated[row_start + 1..row_start + 1 + stride];
        unfilter(row, prev.as_deref(), filter, bpp)?;
        prev = Some(row.to_vec());
    }
    // assemble straight RGBA
    let mut rgba16 = vec![0u16; w * h * 4];
    for y in 0..h {
        let row_off = y * (1 + stride) + 1;
        for x in 0..w {
            let s = row_off + x * bpp;
            let d = (y * w + x) * 4;
            let be16 = |o: usize| ((inflated[o] as u16) << 8) | inflated[o + 1] as u16;
            match channels {
                4 => {
                    rgba16[d] = be16(s);
                    rgba16[d + 1] = be16(s + 2);
                    rgba16[d + 2] = be16(s + 4);
                    rgba16[d + 3] = be16(s + 6);
                }
                3 => {
                    rgba16[d] = be16(s);
                    rgba16[d + 1] = be16(s + 2);
                    rgba16[d + 2] = be16(s + 4);
                    rgba16[d + 3] = 65535;
                }
                2 => {
                    let g = be16(s);
                    rgba16[d] = g;
                    rgba16[d + 1] = g;
                    rgba16[d + 2] = g;
                    rgba16[d + 3] = be16(s + 2);
                }
                _ => {
                    let g = be16(s);
                    rgba16[d] = g;
                    rgba16[d + 1] = g;
                    rgba16[d + 2] = g;
                    rgba16[d + 3] = 65535;
                }
            }
        }
    }
    Ok(DeepRaster16 { rgba16, width: info.width, height: info.height })
}

/// Filter cost in the libpng signed-sum heuristic.
fn cost(bytes: &[u8]) -> f64 {
    let mut sum = 0.0f64;
    for &b in bytes {
        sum += if b < 128 { b as f64 } else { (256 - b as i32) as f64 };
    }
    sum
}

/// Encodes straight RGBA uint16 as a 16-bit PNG (color type 6, adaptive
/// filters, zlib IDAT).
pub fn encode_png16(rgba16: &[u16], width: u32, height: u32) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    let bpp = 8;
    let stride = w * bpp;
    let mut raw = vec![0u8; h * (1 + stride)];
    let mut trial = vec![0u8; stride];
    let mut prev: Option<Vec<u8>> = None;
    for y in 0..h {
        let row_start = y * (1 + stride);
        let mut straight = vec![0u8; stride];
        for x in 0..w {
            let s = (y * w + x) * 4;
            let d = x * bpp;
            straight[d] = (rgba16[s] >> 8) as u8;
            straight[d + 1] = (rgba16[s] & 0xff) as u8;
            straight[d + 2] = (rgba16[s + 1] >> 8) as u8;
            straight[d + 3] = (rgba16[s + 1] & 0xff) as u8;
            straight[d + 4] = (rgba16[s + 2] >> 8) as u8;
            straight[d + 5] = (rgba16[s + 2] & 0xff) as u8;
            straight[d + 6] = (rgba16[s + 3] >> 8) as u8;
            straight[d + 7] = (rgba16[s + 3] & 0xff) as u8;
        }
        let mut best_filter = 0u8;
        let mut best_cost = f64::INFINITY;
        let mut best_row = straight.clone();
        for f in 0..5u8 {
            let target: Vec<u8> = if f == 0 {
                straight.clone()
            } else {
                let mut t = vec![0u8; stride];
                for i in 0..stride {
                    let left = if i >= bpp { straight[i - bpp] as i32 } else { 0 };
                    let up = prev.as_ref().map(|p| p[i] as i32).unwrap_or(0);
                    let ul = prev
                        .as_ref()
                        .and_then(|p| if i >= bpp { Some(p[i - bpp] as i32) } else { None })
                        .unwrap_or(0);
                    let predictor = match f {
                        1 => left,
                        2 => up,
                        3 => (left + up) >> 1,
                        _ => paeth(left as u8, up as u8, ul as u8) as i32,
                    };
                    t[i] = (straight[i] as i32 - predictor) as u8;
                }
                t
            };
            let c = cost(&target);
            if c < best_cost {
                best_cost = c;
                best_filter = f;
                best_row = target;
            }
        }
        raw[row_start] = best_filter;
        raw[row_start + 1..row_start + 1 + stride].copy_from_slice(&best_row);
        prev = Some(straight);
    }
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
    let _ = std::io::Write::write_all(&mut enc, &raw);
    let idat = enc.finish().unwrap_or_default();
    let chunk = |ctype: &[u8; 4], data: &[u8]| -> Vec<u8> {
        let mut out = vec![0u8; 12 + data.len()];
        out[0..4].copy_from_slice(&(data.len() as u32).to_be_bytes());
        out[4..8].copy_from_slice(ctype);
        out[8..8 + data.len()].copy_from_slice(data);
        let crc = crc32(&out[4..8 + data.len()]);
        out[8 + data.len()..12 + data.len()].copy_from_slice(&crc.to_be_bytes());
        out
    };
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 16; // bit depth
    ihdr[9] = 6; // RGBA
    let parts: [Vec<u8>; 4] = [
        vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        chunk(b"IHDR", &ihdr),
        chunk(b"IDAT", &idat),
        chunk(b"IEND", &[]),
    ];
    let mut out = Vec::new();
    for p in &parts {
        out.extend_from_slice(p);
    }
    out
}
