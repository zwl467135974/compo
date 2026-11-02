//! gif — a verbatim port of src/gif.ts's decoder (decodeGif + lzwDecode)
//! and encoder (encodeGif + medianCut + lzwEncode). The TS is hand-rolled,
//! dual-target and canvas-free — pure byte arithmetic, so the port is exact
//! by construction. Straight RGBA throughout: the moment a canvas touches
//! these bytes, alpha-0 pixels lose the colour they carry (why staging
//! writes PNGs, not canvas encodes).

use crate::fail;
use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

pub struct GifFrame {
    /// straight RGBA, width×height of the logical screen
    pub rgba: Vec<u8>,
    pub delay_ms: u32,
}

pub struct DecodedGif {
    pub width: usize,
    pub height: usize,
    /// 0 = loop forever (NETSCAPE semantics); 1 = play once
    pub loop_count: u32,
    pub frames: Vec<GifFrame>,
}

/// The import limits (src/types.ts LIMITS).
const MAX_FRAMES: usize = 1024;
const MAX_TOTAL_PIXELS: u64 = 268_435_456;
/// ANIM_DELAY_MS.min — the staging clamp on each frame's delayMs
const DELAY_MS_MIN: u32 = 20;

struct R<'a> {
    b: &'a [u8],
    pos: usize,
}

impl<'a> R<'a> {
    fn u8(&mut self) -> Result<u8, String> {
        if self.pos >= self.b.len() {
            return Err("GIF: unexpected end of file".into());
        }
        let v = self.b[self.pos];
        self.pos += 1;
        Ok(v)
    }
    fn u16(&mut self) -> Result<usize, String> {
        let lo = self.u8()? as usize;
        Ok(lo | ((self.u8()? as usize) << 8))
    }
    /// JS subarray semantics: a read past EOF yields the SHORTER slice and
    /// callers advance by the taken length (gif.ts relies on both).
    fn take(&mut self, n: usize) -> &'a [u8] {
        let end = (self.pos + n).min(self.b.len());
        let s = &self.b[self.pos..end];
        self.pos = end;
        s
    }
    fn ascii(&mut self, n: usize) -> Result<String, String> {
        // fromCharCode: bytes map to U+0000..U+00FF — `byte as char` is the
        // same Latin-1 mapping; only ASCII comparisons ever run on it
        (0..n).map(|_| self.u8().map(|b| b as char)).collect()
    }
}

/// Decodes a GIF87a/89a byte stream to full-canvas RGBA frames.
pub fn decode_gif(bytes: &[u8]) -> Result<DecodedGif, String> {
    let mut r = R { b: bytes, pos: 0 };
    let magic = r.ascii(6)?;
    if magic != "GIF87a" && magic != "GIF89a" {
        return Err("GIF: not a GIF file".into());
    }
    let w = r.u16()?;
    let h = r.u16()?;
    if w == 0 || h == 0 {
        return Err("GIF: zero-sized canvas".into());
    }
    let lsd = r.u8()?;
    r.u8()?; // background color index — viewers composite over transparency, not bg
    r.u8()?; // pixel aspect ratio
    let mut gct: Option<&[u8]> = None;
    if lsd & 0x80 != 0 {
        // an empty-but-present table stays Some (a TS subarray is truthy)
        gct = Some(r.take(3 * (2usize << (lsd & 7))));
    }

    let mut canvas = vec![0u8; w * h * 4];
    let mut frames: Vec<GifFrame> = Vec::new();
    let mut loop_count: u32 = 1; // no NETSCAPE block = play once
    let mut gce: Option<(u8, usize, i32)> = None; // (disposal, delayCs, transIdx)

    // Reads one sub-block chain into a fresh buffer (LZW data / app payloads).
    let mut sub_blocks = |r: &mut R| -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        loop {
            let n = r.u8()? as usize;
            if n == 0 {
                break;
            }
            let chunk = r.take(n);
            if chunk.len() != n {
                return Err("GIF: truncated sub-block".into());
            }
            out.extend_from_slice(chunk);
        }
        Ok(out)
    };

    loop {
        let block_type = r.u8()?;
        if block_type == 0x3b {
            break; // trailer
        }
        if block_type == 0x21 {
            let label = r.u8()?;
            if label == 0xf9 {
                // graphic control: disposal<<2 | userInput<<1 | transparentFlag, delay, index
                let data = sub_blocks(&mut r)?;
                if data.len() >= 4 {
                    gce = Some(((data[0] >> 2) & 7, (data[1] as usize) | ((data[2] as usize) << 8),
                        if data[0] & 1 != 0 { data[3] as i32 } else { -1 }));
                }
            } else if label == 0xff {
                let size = r.u8()? as usize; // application block: an 11-byte identifier (spec)
                let app = r.ascii(size.min(11))?;
                if size > 11 {
                    r.pos += size - 11; // lenient: some writers pad the id
                }
                let data = sub_blocks(&mut r)?;
                if app.starts_with("NETSCAPE") && data.len() >= 3 && data[0] == 1 {
                    loop_count = (data[1] as u32) | ((data[2] as u32) << 8);
                }
            } else {
                sub_blocks(&mut r)?; // comment / plain text — skipped
            }
            continue;
        }
        if block_type != 0x2c {
            return Err(format!("GIF: unknown block 0x{:x}", block_type));
        }

        // image descriptor
        let ix = r.u16()?;
        let iy = r.u16()?;
        let iw = r.u16()?;
        let ih = r.u16()?;
        if iw == 0 || ih == 0 {
            return Err("GIF: zero-sized frame".into());
        }
        let packed = r.u8()?;
        let mut table = gct;
        if packed & 0x80 != 0 {
            table = Some(r.take(3 * (2usize << (packed & 7))));
        }
        let table = match table {
            Some(t) => t,
            None => return Err("GIF: no color table for frame".into()),
        };
        let min_code_size = r.u8()?;
        if !(2..=11).contains(&min_code_size) {
            return Err("GIF: bad LZW code size".into());
        }
        let indices = lzw_decode(min_code_size, &sub_blocks(&mut r)?, iw * ih)?;

        // totalPixelCap — before the frame is composited
        if frames.len() + 1 > MAX_FRAMES {
            return Err(format!("GIF: too many frames ({} > {})", frames.len() + 1, MAX_FRAMES));
        }
        if (frames.len() + 1) as u64 * (w as u64) * (h as u64) > MAX_TOTAL_PIXELS {
            return Err("GIF: animation exceeds the total-pixel budget".into());
        }
        let saved = if gce.map(|g| g.0) == Some(3) { Some(canvas.clone()) } else { None };
        // interlace: stored rows arrive in four passes (0/8, 4/8, 2/4, 1/2)
        let pass1 = ih.div_ceil(8);
        let pass2 = ih.saturating_sub(4).div_ceil(8);
        let pass3 = ih.saturating_sub(2).div_ceil(4);
        let dest_row = |mut stored: usize| -> usize {
            if stored < pass1 {
                return stored * 8;
            }
            stored -= pass1;
            if stored < pass2 {
                return 4 + stored * 8;
            }
            stored -= pass2;
            if stored < pass3 {
                return 2 + stored * 4;
            }
            1 + (stored - pass3) * 2
        };
        // map indices onto the compositing canvas; transparent pixels leave the
        // underlying canvas untouched (that IS transparency in GIF)
        for row in 0..ih {
            let y = if packed & 0x40 != 0 { dest_row(row) } else { row };
            if y >= ih {
                break;
            }
            let cy = iy + y;
            if cy >= h {
                continue;
            }
            for x in 0..iw {
                let cx = ix + x;
                if cx >= w {
                    continue;
                }
                let idx = indices[y * iw + x];
                if let Some((_, _, ti)) = gce {
                    if idx as i32 == ti {
                        continue;
                    }
                }
                let t = idx as usize * 3;
                if t + 2 >= table.len() {
                    continue; // index beyond the table: skip (viewer behavior)
                }
                let o = (cy * w + cx) * 4;
                canvas[o] = table[t];
                canvas[o + 1] = table[t + 1];
                canvas[o + 2] = table[t + 2];
                canvas[o + 3] = 255;
            }
        }
        frames.push(GifFrame {
            rgba: canvas.clone(),
            delay_ms: match gce {
                Some((_, delay_cs, _)) => (delay_cs as i64).max(0) as u32 * 10,
                None => 100,
            },
        });
        if let Some((disposal, _, _)) = gce {
            if disposal == 2 {
                // restore to background: viewers clear the frame rect to transparent
                let y0 = iy;
                let y1 = (iy + ih).min(h);
                let x0 = ix;
                let x1 = (ix + iw).min(w);
                for y in y0..y1 {
                    // TS TypedArray.fill with begin > end fills nothing — the
                    // fully-offscreen rect must not panic here
                    if x1 > x0 {
                        let s = (y * w + x0) * 4;
                        let e = (y * w + x1) * 4;
                        canvas[s..e].fill(0);
                    }
                }
            } else if disposal == 3 {
                if let Some(sv) = saved {
                    canvas.copy_from_slice(&sv);
                }
            }
        }
        gce = None;
    }
    if frames.is_empty() {
        return Err("GIF: no frames".into());
    }
    Ok(DecodedGif { width: w, height: h, loop_count, frames })
}

/// GIF LZW expand: variable-width codes, LSB-first, dictionary via flat arrays.
fn lzw_decode(min_code_size: u8, data: &[u8], expected: usize) -> Result<Vec<u8>, String> {
    let mut out = vec![0u8; expected];
    let clear = 1usize << min_code_size;
    let eoi = clear + 1;
    let mut prefix = [0i32; 4096];
    let mut suffix = [0u8; 4096];
    let mut stack = [0u8; 4097];
    let mut code_size = min_code_size as usize + 1;
    let mut next = eoi + 1;
    let mut bit_buf = 0u32;
    let mut bit_cnt = 0u32;
    let mut dp = 0usize;
    let mut op = 0usize;
    let mut prev: i32 = -1;
    loop {
        while bit_cnt < code_size as u32 {
            if dp >= data.len() {
                // truncated stream: viewers fill with color 0 (out is
                // zero-initialized — the tail already reads 0)
                return Ok(out);
            }
            bit_buf |= (data[dp] as u32) << bit_cnt;
            dp += 1;
            bit_cnt += 8;
        }
        let code = (bit_buf & ((1u32 << code_size) - 1)) as usize;
        bit_buf >>= code_size;
        bit_cnt -= code_size as u32;
        if code == eoi {
            break;
        }
        if code == clear {
            next = eoi + 1;
            code_size = min_code_size as usize + 1;
            prev = -1;
            continue;
        }
        if prev == -1 {
            if code >= clear {
                return Err("GIF: bad first LZW code".into());
            }
            // TS stores into Uint8Array: literals truncate mod 256 (a malformed
            // code size > 8 can emit codes past 255)
            out[op] = (code & 0xff) as u8;
            op += 1;
            prev = code as i32;
            continue;
        }
        let mut sp = 0usize;
        let root: i32;
        if code < next {
            let mut c = code as i32;
            while c >= clear as i32 && sp <= 4096 {
                stack[sp] = suffix[c as usize];
                sp += 1;
                c = prefix[c as usize];
            }
            if sp > 4096 {
                return Err("GIF: LZW dictionary cycle".into());
            }
            stack[sp] = (c & 0xff) as u8;
            sp += 1;
            root = c;
        } else if code == next {
            // KwKwK: the previous string plus its own first byte
            let mut c = prev;
            while c >= clear as i32 && sp <= 4096 {
                stack[sp] = suffix[c as usize];
                sp += 1;
                c = prefix[c as usize];
            }
            if sp > 4096 {
                return Err("GIF: LZW dictionary cycle".into());
            }
            stack[sp] = (c & 0xff) as u8;
            sp += 1;
            root = c;
            // the string is prevString FOLLOWED BY its own first byte — emit the
            // stack (prevString reversed → right order) then repeat the root
            while sp > 0 {
                if op >= expected {
                    break;
                }
                sp -= 1;
                out[op] = stack[sp];
                op += 1;
            }
            if op < expected {
                out[op] = (root & 0xff) as u8;
                op += 1;
            }
        } else {
            return Err("GIF: LZW code out of range".into());
        }
        while sp > 0 {
            if op >= expected {
                break; // some encoders pad the final codes
            }
            sp -= 1;
            out[op] = stack[sp];
            op += 1;
        }
        if op > expected {
            return Err("GIF: LZW output overflow".into());
        }
        if next < 4096 {
            prefix[next] = prev;
            suffix[next] = (root & 0xff) as u8;
            next += 1;
            if next == 1 << code_size && code_size < 12 {
                code_size += 1;
            }
        }
        prev = code as i32;
    }
    Ok(out)
}

/// Decodes a GIF into per-frame full-canvas PNGs under `images/<id>.f<k>.png`
/// and returns the animation block (the staging half of TS importGifFrames).
/// Single-frame GIFs come back without one — a still image needs no timeline.
pub fn import_gif_frames(root: &Path, id: &str, source: &str) -> (String, Option<Value>) {
    let bytes = fs::read(source).unwrap_or_else(|e| fail(&format!("{source}: {e}")));
    let gif = decode_gif(&bytes).unwrap_or_else(|e| fail(&format!("GIF 导入失败：{e}")));
    fs::create_dir_all(root.join("images")).unwrap_or_else(|e| fail(&format!("images/: {e}")));
    let mut files: Vec<(String, u32)> = Vec::new();
    for (k, f) in gif.frames.iter().enumerate() {
        let rel = format!("images/{id}.f{k}.png");
        crate::encode_png(&root.join(&rel), gif.width as u32, gif.height as u32, &f.rgba);
        // Math.max(ANIM_DELAY_MS.min, delayMs || 100): 0 (no GCE delay) reads as 100
        let d = if f.delay_ms == 0 { 100 } else { f.delay_ms };
        files.push((rel, d.max(DELAY_MS_MIN)));
    }
    let first = files[0].0.clone();
    let animation = if gif.frames.len() > 1 {
        let mut frames_arr = Vec::with_capacity(files.len());
        for (file, delay) in &files {
            let mut o = Map::new();
            o.insert("file".into(), Value::String(file.clone()));
            o.insert("delayMs".into(), Value::from(*delay));
            frames_arr.push(Value::Object(o));
        }
        let mut a = Map::new();
        a.insert("frames".into(), Value::Array(frames_arr));
        a.insert("loopCount".into(), Value::from(gif.loop_count));
        Some(Value::Object(a))
    } else {
        None
    };
    (first, animation)
}
// -------------------------------------------------------------- encode half

/// encodeGif's options (the renderer only ever uses the defaults, but the
/// knobs port so the gate can exercise them).
pub struct GifEncodeOpts {
    pub max_colors: usize,
    pub per_frame: bool,
    pub dither: bool,
    pub refine: usize,
    pub loop_count: u32,
}

impl Default for GifEncodeOpts {
    fn default() -> Self {
        GifEncodeOpts { max_colors: 256, per_frame: false, dither: false, refine: 0, loop_count: 0 }
    }
}

/// Palette from packed-RGB samples: exact when the colors fit, weighted
/// median cut otherwise, optionally refined by weighted k-means passes.
/// Deterministic (sorted splits at the lower weighted median).
fn median_cut(samples: &[u32], max_colors: usize, refine: usize) -> Vec<[u8; 3]> {
    let mut counts: std::collections::HashMap<u32, u32> = std::collections::HashMap::new();
    for &s in samples {
        *counts.entry(s).or_insert(0) += 1;
    }
    let mut unique: Vec<u32> = counts.keys().copied().collect();
    if unique.len() <= max_colors {
        unique.sort_unstable();
        return unique.iter().map(|&c| [((c >> 16) & 255) as u8, ((c >> 8) & 255) as u8, (c & 255) as u8]).collect();
    }
    struct Box_ { colors: Vec<u32> } // occurrence weights live in `counts`
    let mut boxes: Vec<Box_> = vec![Box_ { colors: unique.clone() }];
    while boxes.len() < max_colors {
        // split the box with the largest channel range (ties: the first)
        let (mut pick, mut pick_range, mut pick_channel) = (-1i64, 1.0f64, 0usize);
        for (i, b) in boxes.iter().enumerate() {
            let (mut lo_r, mut hi_r, mut lo_g, mut hi_g, mut lo_b, mut hi_b) = (255u32, 0u32, 255u32, 0u32, 255u32, 0u32);
            for &c in &b.colors {
                let (r, g, bl) = ((c >> 16) & 255, (c >> 8) & 255, c & 255);
                lo_r = lo_r.min(r); hi_r = hi_r.max(r);
                lo_g = lo_g.min(g); hi_g = hi_g.max(g);
                lo_b = lo_b.min(bl); hi_b = hi_b.max(bl);
            }
            let ranges = [(hi_r - lo_r) as f64, (hi_g - lo_g) as f64, (hi_b - lo_b) as f64];
            // JS ranges.indexOf(max) picks the FIRST max channel
            let mut channel = 0usize;
            let mut mv = ranges[0];
            for (ci, &v) in ranges.iter().enumerate() {
                if v > mv { mv = v; channel = ci; }
            }
            if ranges[channel] + 1.0 > pick_range {
                pick_range = ranges[channel] + 1.0;
                pick_channel = channel;
                pick = i as i64;
            }
        }
        if pick < 0 {
            break; // every box is a single color already
        }
        let mut sorted = boxes[pick as usize].colors.clone();
        let shift = pick_channel * 8;
        sorted.sort_by_key(|&c| (c >> shift) & 255);
        // weighted median: half the box's pixel mass on each side
        let total: u32 = sorted.iter().map(|c| counts.get(c).copied().unwrap_or(0)).sum();
        let mut acc = 0u32;
        let mut mid = sorted.len() >> 1;
        for (i, c) in sorted.iter().enumerate() {
            acc += counts.get(c).copied().unwrap_or(0);
            if acc as f64 >= total as f64 / 2.0 {
                mid = (i + 1).max(1);
                break;
            }
        }
        if mid == 0 || mid >= sorted.len() {
            break;
        }
        let right = sorted.split_off(mid);
        boxes[pick as usize] = Box_ { colors: sorted };
        boxes.insert(pick as usize + 1, Box_ { colors: right });
    }
    let mut palette: Vec<[u8; 3]> = boxes.iter().map(|b| {
        let (mut r, mut g, mut bl, mut w) = (0f64, 0f64, 0f64, 0f64);
        for &c in &b.colors {
            let n = counts.get(&c).copied().unwrap_or(1) as f64;
            r += ((c >> 16) & 255) as f64 * n;
            g += ((c >> 8) & 255) as f64 * n;
            bl += (c & 255) as f64 * n;
            w += n;
        }
        [(r / w).round() as u8, (g / w).round() as u8, (bl / w).round() as u8]
    }).collect();
    if refine > 0 {
        // Lloyd iterations weighted by occurrence: re-assign every unique
        // color to its nearest centroid, re-average. Deterministic, and heavy
        // regions keep their dedicated entries.
        for _ in 0..refine {
            let mut sum_r = vec![0f64; palette.len()];
            let mut sum_g = vec![0f64; palette.len()];
            let mut sum_b = vec![0f64; palette.len()];
            let mut sum_w = vec![0f64; palette.len()];
            for &c in &unique {
                let (r, g, bl) = ((c >> 16) & 255, (c >> 8) & 255, c & 255);
                let w = counts.get(&c).copied().unwrap_or(1) as f64;
                let mut best = 0usize;
                let mut best_d = f64::INFINITY;
                for (k, p) in palette.iter().enumerate() {
                    let (dr, dg, db) = (r as f64 - p[0] as f64, g as f64 - p[1] as f64, bl as f64 - p[2] as f64);
                    let d = dr * dr + dg * dg + db * db;
                    if d < best_d {
                        best_d = d;
                        best = k;
                    }
                }
                sum_r[best] += r as f64 * w;
                sum_g[best] += g as f64 * w;
                sum_b[best] += bl as f64 * w;
                sum_w[best] += w;
            }
            palette = palette.iter().enumerate().map(|(k, &p)| {
                if sum_w[k] > 0.0 {
                    [(sum_r[k] / sum_w[k]).round() as u8, (sum_g[k] / sum_w[k]).round() as u8, (sum_b[k] / sum_w[k]).round() as u8]
                } else {
                    p
                }
            }).collect();
        }
    }
    palette
}

/// GIF LZW compress with dictionary reset at the 4096 cap.
fn lzw_encode(indices: &[u8], min_code_size: u8) -> Vec<u8> {
    let clear = 1u32 << min_code_size;
    let eoi = clear + 1;
    let mut code_size = min_code_size + 1;
    let mut next = eoi + 1;
    let mut dict: std::collections::HashMap<u32, u32> = std::collections::HashMap::new();
    let mut out: Vec<u8> = Vec::new();
    let mut bit_buf = 0u32;
    let mut bit_cnt = 0u32;
    fn emit(code: u32, bit_buf: &mut u32, bit_cnt: &mut u32, code_size: u32, out: &mut Vec<u8>) {
        *bit_buf |= code << *bit_cnt;
        *bit_cnt += code_size;
        while *bit_cnt >= 8 {
            out.push((*bit_buf & 0xff) as u8);
            *bit_buf >>= 8;
            *bit_cnt -= 8;
        }
    }
    emit(clear, &mut bit_buf, &mut bit_cnt, code_size as u32, &mut out);
    let mut prefix = indices[0] as u32;
    for &kk in &indices[1..] {
        let k = kk as u32;
        let key = (prefix << 8) | k;
        if let Some(&found) = dict.get(&key) {
            prefix = found;
            continue;
        }
        emit(prefix, &mut bit_buf, &mut bit_cnt, code_size as u32, &mut out);
        if next < 4096 {
            dict.insert(key, next);
            // the encoder's dictionary runs one entry AHEAD of the decoder's (it
            // knows the pixel the decoder will only see in the next code), so the
            // width widens when the entry being ADDED reaches 1<<codeSize — one
            // entry later than the decoder's own post-increment check
            if next == 1u32 << code_size && code_size < 12 {
                code_size += 1;
            }
            next += 1;
        } else {
            // table full: reset (viewers handle mid-stream clears)
            emit(clear, &mut bit_buf, &mut bit_cnt, code_size as u32, &mut out);
            dict.clear();
            next = eoi + 1;
            code_size = min_code_size + 1;
        }
        prefix = k;
    }
    emit(prefix, &mut bit_buf, &mut bit_cnt, code_size as u32, &mut out);
    emit(eoi, &mut bit_buf, &mut bit_cnt, code_size as u32, &mut out);
    if bit_cnt > 0 {
        out.push(bit_buf as u8);
    }
    out
}

/// encodeGif — width×height straight-RGBA frames in, GIF89a bytes out.
pub fn encode_gif(
    width: usize,
    height: usize,
    frames: &[(&[u8], u32)], // (rgba, delayMs)
    opts: &GifEncodeOpts,
) -> Vec<u8> {
    if frames.is_empty() {
        fail("GIF encode: no frames");
    }
    let max_colors = opts.max_colors.clamp(2, 256);
    let per_frame = opts.per_frame;
    let dither = opts.dither;
    let refine = opts.refine.min(16);
    let np = width * height;

    let sample_frame = |rgba: &[u8]| -> Vec<u32> {
        let mut samples = Vec::new();
        let stride = ((np / 65536) as f64).floor().max(1.0) as usize;
        let mut p = 0usize;
        while p < np {
            let i = p * 4;
            if rgba[i + 3] < 128 {
                p += stride;
                continue;
            }
            samples.push(((rgba[i] as u32) << 16) | ((rgba[i + 1] as u32) << 8) | rgba[i + 2] as u32);
            p += stride;
        }
        samples
    };
    let frame_has_alpha = |rgba: &[u8]| -> bool {
        rgba.chunks_exact(4).any(|px| px[3] < 128)
    };

    // ---- palette(s): one shared table by default, a local table per frame
    // when asked (sample opaque pixels; the cap keeps big GIFs quick)
    let mut global_palette: Vec<[u8; 3]> = Vec::new();
    let mut global_trans: i64 = -1;
    let mut has_transparency = false;
    if !per_frame {
        let total_pixels = np * frames.len();
        let stride = ((total_pixels / 65536) as f64).floor().max(1.0) as usize;
        let mut samples: Vec<u32> = Vec::new();
        for (rgba, _) in frames {
            let mut p = 0usize;
            while p < np {
                let i = p * 4;
                if rgba[i + 3] < 128 {
                    has_transparency = true;
                    p += stride;
                    continue;
                }
                samples.push(((rgba[i] as u32) << 16) | ((rgba[i + 1] as u32) << 8) | rgba[i + 2] as u32);
                p += stride;
            }
        }
        global_palette = median_cut(&samples, if has_transparency { max_colors - 1 } else { max_colors }, refine);
        global_trans = if has_transparency { global_palette.len() as i64 } else { -1 };
    }

    /// palette lookup with a coarse nearest-color cache. 5-bit/channel by
    /// default; dithering needs 6-bit — FS diffusion amplifies the coarser
    /// cache's mis-picks into visible noise (an exact-palette staircase must
    /// round-trip at ~0).
    fn nearest_lookup(palette: &[[u8; 3]], bits: u32, r: f64, g: f64, b: f64, cache: &mut Vec<i32>) -> usize {
        if cache.len() != 1usize << (bits * 3) {
            *cache = vec![-1; 1usize << (bits * 3)];
        }
        let shift = 8 - bits;
        let key = (((r as i32) >> shift) << (bits * 2)) | (((g as i32) >> shift) << bits) | ((b as i32) >> shift);
        let idx = cache[key as usize];
        if idx < 0 {
            let mut best = 0usize;
            let mut best_d = f64::INFINITY;
            for (c, p) in palette.iter().enumerate() {
                let (dr, dg, db) = (r - p[0] as f64, g - p[1] as f64, b - p[2] as f64);
                let d = dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11;
                if d < best_d {
                    best_d = d;
                    best = c;
                }
            }
            cache[key as usize] = best as i32;
            best
        } else {
            idx as usize
        }
    }

    /// palette indices for one frame — straight nearest, or Floyd–Steinberg
    /// (error diffused 7/16 →, 3/16 ↙, 5/16 ↓, 1/16 ↘)
    let quantize = |rgba: &[u8], palette: &[[u8; 3]], trans_idx: i64| -> Vec<u8> {
        let mut indices = vec![0u8; np];
        let bits: u32 = if dither { 6 } else { 5 };
        let mut cache: Vec<i32> = Vec::new();
        let mut nearest = |r: f64, g: f64, b: f64| nearest_lookup(palette, bits, r, g, b, &mut cache);
        if !dither {
            for p in 0..np {
                let i = p * 4;
                indices[p] = if rgba[i + 3] < 128 { trans_idx as u8 } else { nearest(rgba[i] as f64, rgba[i + 1] as f64, rgba[i + 2] as f64) as u8 };
            }
            return indices;
        }
        // two error rows (current diffuses into the next), 1px guard each side
        let row_bytes = width + 2;
        let mut cur = vec![0f32; row_bytes * 3];
        let mut next = vec![0f32; row_bytes * 3];
        let clamp255 = |v: f32| -> f32 { if v < 0.0 { 0.0 } else if v > 255.0 { 255.0 } else { v } };
        for y in 0..height {
            for x in 0..width {
                let i = (y * width + x) * 4;
                let o = (x + 1) * 3;
                if rgba[i + 3] < 128 {
                    indices[y * width + x] = trans_idx as u8;
                    continue; // transparent pixels carry no error
                }
                let r = clamp255(rgba[i] as f32 + cur[o]);
                let g = clamp255(rgba[i + 1] as f32 + cur[o + 1]);
                let b = clamp255(rgba[i + 2] as f32 + cur[o + 2]);
                let idx = nearest(r as f64, g as f64, b as f64);
                indices[y * width + x] = idx as u8;
                let (er, eg, eb) = (r - palette[idx][0] as f32, g - palette[idx][1] as f32, b - palette[idx][2] as f32);
                cur[o + 3] += er * 7.0 / 16.0;
                cur[o + 4] += eg * 7.0 / 16.0;
                cur[o + 5] += eb * 7.0 / 16.0;
                next[o - 3] += er * 3.0 / 16.0;
                next[o - 2] += eg * 3.0 / 16.0;
                next[o - 1] += eb * 3.0 / 16.0;
                next[o] += er * 5.0 / 16.0;
                next[o + 1] += eg * 5.0 / 16.0;
                next[o + 2] += eb * 5.0 / 16.0;
                next[o + 3] += er * 1.0 / 16.0;
                next[o + 4] += eg * 1.0 / 16.0;
                next[o + 5] += eb * 1.0 / 16.0;
            }
            // JS: cur = next; next = a fresh zero row
            std::mem::swap(&mut cur, &mut next);
            next.iter_mut().for_each(|v| *v = 0.0);
        }
        indices
    };

    let mut out: Vec<u8> = Vec::new();
    out.extend_from_slice(b"GIF89a");
    out.push((width & 0xff) as u8); out.push((width >> 8) as u8);
    out.push((height & 0xff) as u8); out.push((height >> 8) as u8);
    let mut global_field = 0i64;
    if per_frame {
        // a 2-entry placeholder GCT (max compatibility — some viewers dislike a
        // table-less header); every frame then carries its real local table
        out.push(0x80); // GCT present, 2 entries
        out.push(0); // background
        out.push(0); // aspect
        out.extend_from_slice(&[0, 0, 0, 255, 255, 255]);
    } else {
        let palette = &global_palette;
        // GCT field stores log2(count) - 1; count is a power of two ≥ 2
        let gct_count = (1usize << ((palette.len() + if has_transparency { 1 } else { 0 }) as f64).log2().ceil() as u32).max(2);
        global_field = (gct_count as f64).log2().round() as i64 - 1;
        out.push(0x80 | global_field as u8); // GCT present
        out.push(0); // background
        out.push(0); // aspect
        for px in palette {
            out.extend_from_slice(px);
        }
        for _ in palette.len()..gct_count {
            out.extend_from_slice(&[0, 0, 0]);
        }
    }

    out.push(0x21); out.push(0xff); out.push(11);
    out.extend_from_slice(b"NETSCAPE2.0");
    out.push(3); out.push(1);
    out.push((opts.loop_count & 0xff) as u8); out.push(((opts.loop_count >> 8) & 0xff) as u8); out.push(0);

    for (rgba, delay_ms) in frames {
        let owned_pal;
        let (palette, trans_idx, local_field): (&[[u8; 3]], i64, i64) = if per_frame {
            let alpha = frame_has_alpha(rgba);
            owned_pal = median_cut(&sample_frame(rgba), if alpha { max_colors - 1 } else { max_colors }, refine);
            let t = if alpha { owned_pal.len() as i64 } else { -1 };
            let count = (1usize << ((owned_pal.len() + if alpha { 1 } else { 0 }) as f64).log2().ceil() as u32).max(2);
            let lf = (count as f64).log2().round() as i64 - 1;
            (&owned_pal[..], t, lf)
        } else {
            (&global_palette[..], global_trans, -1)
        };
        let indices = quantize(rgba, palette, trans_idx);
        // graphic control: disposal 2 (each frame independent), delay, transparency
        let delay_cs = ((*delay_ms as f64 / 10.0).round() as i64).clamp(0, 65535) as u32;
        out.push(0x21); out.push(0xf9);
        out.push(4);
        out.push((if trans_idx >= 0 { 1 } else { 0 }) | (2 << 2));
        out.push((delay_cs & 0xff) as u8); out.push(((delay_cs >> 8) & 0xff) as u8);
        out.push(trans_idx.max(0) as u8);
        out.push(0);
        out.push(0x2c); // image descriptor
        out.push(0); out.push(0); out.push(0); out.push(0); // at 0,0
        out.push((width & 0xff) as u8); out.push((width >> 8) as u8);
        out.push((height & 0xff) as u8); out.push((height >> 8) as u8);
        if local_field >= 0 {
            out.push(0x80 | local_field as u8); // local color table
            let slots = 1usize << (local_field as usize + 1);
            for px in palette {
                out.extend_from_slice(px);
            }
            for _ in palette.len()..slots {
                out.extend_from_slice(&[0, 0, 0]);
            }
        } else {
            out.push(0); // global table, no interlace
        }
        let min_code_size = 2u32.max((if local_field >= 0 { local_field } else { global_field }) as u32 + 1) as u8;
        out.push(min_code_size);
        let lzw = lzw_encode(&indices, min_code_size);
        let mut at = 0usize;
        while at < lzw.len() {
            let n = (lzw.len() - at).min(255);
            out.push(n as u8);
            out.extend_from_slice(&lzw[at..at + n]);
            at += n;
        }
        out.push(0); // end of sub-block chain
    }
    out.push(0x3b); // trailer
    out
}
