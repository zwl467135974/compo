//! Radiance HDR (.hdr) — 32-bit RLE RGBE (src/hdr.ts verbatim), hand-rolled
//! like png16/exr so the engine keeps zero image-library deps.
//!
//! The format stores linear-light RGB as shared-exponent bytes (mantissa
//! 0..255 + one exponent per pixel); there is no alpha channel (we fill 1).
//! Files may store scanlines flat (legacy) or per-component RLE (the
//! standard layout); both are read, RLE is written. PRMAMRIES/EXPOSURE
//! header lines: only EXPOSURE is honored (a multiply factor, 1.0 in
//! virtually every file).

pub struct HdrRaster {
    pub width: u32,
    pub height: u32,
    /// Straight-alpha LINEAR-light floats, rgba layout, alpha 1.
    pub rgba: Vec<f32>,
}

/// Math.round: half toward +∞ (f64::round goes half away from zero).
#[inline]
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Decodes .hdr bytes to linear floats. Err(message) on anything malformed.
pub fn read_hdr(bytes: &[u8]) -> Result<HdrRaster, String> {
    let why = |m: &str| format!("bad .hdr file: {m}");
    if bytes.len() < 10 || bytes[0] != 0x23 || bytes[1] != 0x3f {
        return Err(why("missing \"#?\" magic"));
    }
    let mut pos = 0usize;
    let line = |pos: &mut usize| -> String {
        let mut end = *pos;
        while end < bytes.len() && bytes[end] != 10 {
            end += 1;
        }
        let text = String::from_utf8_lossy(&bytes[*pos..end]).trim().to_string();
        *pos = if end < bytes.len() { end + 1 } else { end };
        text
    };

    // ---- header lines until the resolution line, which ends the block ----
    let (mut width, mut height) = (0u32, 0u32);
    let (mut flip_y, mut flip_x) = (false, false);
    let mut exposure = 1.0f64;
    let mut resolution: Option<String> = None;
    while pos < bytes.len() && resolution.is_none() {
        let text = line(&mut pos);
        if text.is_empty() || text.starts_with('#') {
            continue; // leading comments / stray blanks
        }
        if let Some(v) = text.strip_prefix("EXPOSURE=") {
            let n = v.trim().parse::<f64>().unwrap_or(0.0);
            if n.is_finite() && n > 0.0 {
                exposure = n;
            }
            continue;
        }
        let head = text.chars().take(2).collect::<String>().to_uppercase();
        // /^[+-][XY]\s/i — the whitespace after the axis is part of the test
        let ws_after = text.chars().nth(2).map(|c| c.is_whitespace()).unwrap_or(false);
        if head.len() == 2 && ws_after && matches!(head.as_str(), "+X" | "-X" | "+Y" | "-Y") {
            resolution = Some(text.clone());
        }
        // FORMAT=, PRIMARIES=, and comments after the first line are accepted silently
    }
    let resolution = resolution.ok_or_else(|| why("no resolution line (-Y H +X W)"))?;
    // "-Y 1024 +X 768" — pairs of signed axis + count; Y may come in either order
    let parts: Vec<&str> = resolution.split_whitespace().collect();
    let mut i = 0usize;
    while i + 1 < parts.len() {
        let axis = parts[i].to_uppercase();
        let count: f64 = parts[i + 1].parse().unwrap_or(-1.0);
        if !count.is_finite() || count.fract() != 0.0 || count <= 0.0 || count > 46340.0 {
            return Err(why(&format!("bad axis count \"{}\"", parts[i + 1])));
        }
        let count = count as u32;
        match axis.as_str() {
            "-Y" => height = count,
            "+Y" => {
                height = count;
                flip_y = true;
            }
            "+X" => width = count,
            "-X" => {
                width = count;
                flip_x = true;
            }
            other => return Err(why(&format!("unknown axis \"{other}\""))),
        }
        i += 2;
    }
    if width == 0 || height == 0 {
        return Err(why("resolution needs both an X and a Y axis"));
    }

    // ---- pixel data: per scanline, RLE (2,2,w>>8,w&255 marker) or legacy flat ----
    let (w, h) = (width as usize, height as usize);
    let mut rgba = vec![0f32; w * h * 4];
    let mut comp = [vec![0u8; w], vec![0u8; w], vec![0u8; w], vec![0u8; w]];
    for y in 0..h {
        let rle = pos + 4 <= bytes.len()
            && bytes[pos] == 2
            && bytes[pos + 1] == 2
            && (((bytes[pos + 2] as usize) << 8) | bytes[pos + 3] as usize) == w
            && w < 32768;
        if rle {
            pos += 4;
            for c in 0..4 {
                let mut x = 0usize;
                while x < w {
                    if pos >= bytes.len() {
                        return Err(why("truncated RLE scanline"));
                    }
                    let code = bytes[pos];
                    pos += 1;
                    if code > 128 {
                        let run = (code - 128) as usize;
                        if pos >= bytes.len() || x + run > w {
                            return Err(why("RLE run overflows the scanline"));
                        }
                        let value = bytes[pos];
                        pos += 1;
                        comp[c][x..x + run].fill(value);
                        x += run;
                    } else {
                        if code == 0 || pos + code as usize > bytes.len() || x + code as usize > w {
                            return Err(why("bad RLE literal block"));
                        }
                        comp[c][x..x + code as usize].copy_from_slice(&bytes[pos..pos + code as usize]);
                        pos += code as usize;
                        x += code as usize;
                    }
                }
            }
        } else {
            if pos + w * 4 > bytes.len() {
                return Err(why("truncated flat scanline"));
            }
            // legacy layout interleaves rgbe per pixel
            for x in 0..w {
                comp[0][x] = bytes[pos + x * 4];
                comp[1][x] = bytes[pos + x * 4 + 1];
                comp[2][x] = bytes[pos + x * 4 + 2];
                comp[3][x] = bytes[pos + x * 4 + 3];
            }
            pos += w * 4;
        }
        let out_y = if flip_y { h - 1 - y } else { y };
        for x in 0..w {
            let e = comp[3][x];
            let p = (out_y * w + if flip_x { w - 1 - x } else { x }) * 4;
            if e == 0 {
                rgba[p] = 0.0;
                rgba[p + 1] = 0.0;
                rgba[p + 2] = 0.0;
            } else {
                let scale = (2.0f64.powf(e as f64 - 136.0) * exposure) as f32; // (mantissa + 0.5)/256 · 2^(e-128)
                rgba[p] = (comp[0][x] as f32 + 0.5) * scale;
                rgba[p + 1] = (comp[1][x] as f32 + 0.5) * scale;
                rgba[p + 2] = (comp[2][x] as f32 + 0.5) * scale;
            }
            rgba[p + 3] = 1.0;
        }
    }
    Ok(HdrRaster { width, height, rgba })
}

/// Shared-exponent encoding of one linear rgb triple into rgbe bytes.
fn to_rgbe(r: f32, g: f32, b: f32, out: &mut [u8], at: usize) {
    let max = r.max(g).max(b);
    if !(max > 1e-38) {
        out[at] = 0;
        out[at + 1] = 0;
        out[at + 2] = 0;
        out[at + 3] = 0;
        return;
    }
    // e = ceil(log2(max)) puts the brightest channel's mantissa in (0.5, 1] → 128..255
    let mut e = (max as f64).log2().ceil() as i32;
    if e < -127 {
        e = -127;
    }
    if e > 126 {
        e = 126;
    }
    let scale = (2.0f64.powf(-e as f64) * 256.0) as f32;
    out[at] = js_round(r as f64 * scale as f64 - 0.5).clamp(0.0, 255.0) as u8;
    out[at + 1] = js_round(g as f64 * scale as f64 - 0.5).clamp(0.0, 255.0) as u8;
    out[at + 2] = js_round(b as f64 * scale as f64 - 0.5).clamp(0.0, 255.0) as u8;
    out[at + 3] = (e + 128) as u8;
}

/// Encodes linear rgba floats as a 32-bit_rle_rgbe .hdr file (alpha ignored).
pub fn write_hdr(rgba: &[f32], width: u32, height: u32) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    let head = format!("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\nEXPOSURE=1.0\n\n-Y {height} +X {width}\n");
    let mut row = vec![0u8; w * 4]; // r,g,b,e planes, rgbe layout per pixel
    let mut enc = vec![0u8; w + 2]; // one encoded component plane, worst case
    let mut out = head.into_bytes();
    for y in 0..h {
        for x in 0..w {
            let p = (y * w + x) * 4;
            to_rgbe(rgba[p], rgba[p + 1], rgba[p + 2], &mut row, x * 4);
        }
        out.extend_from_slice(&[2, 2, (w >> 8) as u8, (w & 255) as u8]);
        for c in 0..4 {
            let mut n = 0usize;
            let mut x = 0usize;
            while x < w {
                // a run of ≥4 equal bytes becomes a repeat block, everything else literals
                let mut run = 1usize;
                while x + run < w && row[x * 4 + c] == row[(x + run) * 4 + c] && run < 127 {
                    run += 1;
                }
                if run >= 4 {
                    enc[n] = 128 + run as u8;
                    enc[n + 1] = row[x * 4 + c];
                    n += 2;
                    x += run;
                } else {
                    let mut lit = 0usize;
                    while lit < 127 && x + lit < w {
                        let mut next = 1usize;
                        while x + lit + next < w && row[(x + lit) * 4 + c] == row[(x + lit + next) * 4 + c] && next < 4 {
                            next += 1;
                        }
                        if next >= 4 {
                            break;
                        }
                        lit += 1;
                    }
                    enc[n] = lit as u8;
                    n += 1;
                    for k in 0..lit {
                        enc[n] = row[(x + k) * 4 + c];
                        n += 1;
                    }
                    x += lit;
                }
            }
            out.extend_from_slice(&enc[..n]);
        }
    }
    out
}
