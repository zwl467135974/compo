//! gif — a verbatim port of src/gif.ts's decoder (decodeGif + lzwDecode).
//! The TS is hand-rolled, dual-target and canvas-free — pure byte
//! arithmetic, so the port is exact by construction. Straight RGBA
//! throughout: the moment a canvas touches these bytes, alpha-0 pixels lose
//! the colour they carry (why staging writes PNGs, not canvas encodes).
//! gif.ts's encoder half has no engine-side caller and stays TS-only.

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
