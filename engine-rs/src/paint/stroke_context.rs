//! What a stroke was painted under: the layer's transparency lock, and the
//! selection it was clipped to. The engine's core has taken both since it was
//! ported (`op_core::stroke_core_sym`); this module is the form they travel in —
//! on a stroke record, so that a replay under the same context is the same
//! pixels, and over the wasm ABI, so that a live stroke is gated as it is
//! painted.
//!
//! The selection is a layer-local plane, one byte 0..255 per pixel. On a record
//! it rides as `{ w, h, enc: "delta1", data }`, `data` the base64 of the plane
//! under [`encode_plane`] — a record is JSON that travels through a journal, a
//! revision and an export. The live paths hand the plane over as bytes instead
//! (`wasm_stroke_safe_ctx`, `wasm_renderer_context`): nothing is encoded and
//! decoded on a stroke's way. `src/paint/stroke-context.ts` is the other
//! encoder; the two are held to the same vectors by `test/stroke-context.test.ts`.

use crate::paint::surface::GraySelection;
use crate::paint::tile::{b64_decode, b64_encode};

pub const SELECTION_ENC: &str = "delta1";
pub const SELECTION_ZLIB_ENC: &str = "zlib";
/// A plane that encodes to more than this is not carried: the caller paints the
/// stroke another way (the editor falls back to the legacy brush).
pub const SELECTION_MAX_BYTES: usize = 262_144;
/// The ceiling on a plane's zlib stream: the larger of [`SELECTION_MAX_BYTES`]
/// and an eighth of the plane — the twin of `selectionZlibMaxBytes` in
/// `src/paint/stroke-context.ts`. The fixed cap alone stopped at about a 2 MP
/// document; a stream past an eighth of its plane is noise no encoding carries
/// at a record's size.
pub fn selection_zlib_max_bytes(w: usize, h: usize) -> usize {
    SELECTION_MAX_BYTES.max((w * h + 7) / 8)
}
/// The format version a document needs to hold a record with a context.
pub const CONTEXT_VERSION: u64 = 27;
/// …and to hold a mask stroke's record (`target: "mask"`).
pub const MASK_VERSION: u64 = 28;
/// …and to hold a zlib-compressed selection plane.
pub const ZLIB_VERSION: u64 = 29;
/// …and to hold a stroke record with canvas grain (`grain`).
pub const GRAIN_VERSION: u64 = 30;

/// A plane as the engine reads it: 0..1 per pixel.
pub fn from_plane(mask: &[u8], w: i32, h: i32) -> GraySelection {
    GraySelection { w, h, buf: mask.iter().map(|&b| f32::from(b) / 255.0).collect() }
}

/// The plane behind an engine selection, to the nearest byte.
pub fn to_plane(sel: &GraySelection) -> Vec<u8> {
    sel.buf.iter().map(|&f| (f * 255.0).round().clamp(0.0, 255.0) as u8).collect()
}

fn put_varint(out: &mut Vec<u8>, mut n: u64) {
    loop {
        let b = (n & 0x7f) as u8;
        n >>= 7;
        if n == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

fn zig(d: i32) -> u64 {
    ((d << 1) ^ (d >> 31)) as u64
}

fn unzig(v: u64) -> Result<i32, String> {
    if v > u64::from(u32::MAX) {
        return Err("selection: a delta is out of range".to_string());
    }
    let w = v as u32;
    Ok(((w >> 1) as i32) ^ -((w & 1) as i32))
}

struct Reader<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Reader<'a> {
    fn u8(&mut self) -> Result<u8, String> {
        match self.b.get(self.i) {
            Some(&v) => {
                self.i += 1;
                Ok(v)
            }
            None => Err("selection: the data ends early".to_string()),
        }
    }

    /// LEB128: seven bits per byte, low group first, the high bit says more.
    fn varint(&mut self) -> Result<u64, String> {
        let mut n = 0u64;
        let mut shift = 0u32;
        loop {
            let byte = self.u8()?;
            n |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Ok(n);
            }
            shift += 7;
            if shift > 63 {
                return Err("selection: a varint is too long".to_string());
            }
        }
    }
}

fn push_zeros(zeros: &mut u64, body: &mut Vec<u8>) {
    if *zeros > 0 {
        body.push(0x00);
        put_varint(body, *zeros);
        *zeros = 0;
    }
}

fn push_literals(lit: &mut Vec<u8>, lit_n: &mut usize, body: &mut Vec<u8>) {
    if *lit_n > 0 {
        body.push(*lit_n as u8);
        body.append(lit);
        *lit_n = 0;
    }
}

/// The plane under `enc: "delta1"`, row by row. A row's header is its body's
/// length as a varint; `0` says the row equals the one above it (the row above
/// the first is zero). A body is the row's first value, then tokens that give
/// the row's `w - 1` deltas in order: `0x00, varint k` is `k` zero deltas; `c`
/// (1..=127) followed by `c` deltas, each a zigzag varint, is `c` deltas as they
/// come. One canonical walk, so that two encoders of one plane agree: zeros
/// gather into one run, non-zero deltas into runs of at most 127.
pub fn encode_plane(mask: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut prev: Vec<u8> = vec![0; w];
    for y in 0..h {
        let row = &mask[y * w..y * w + w];
        if row == prev.as_slice() {
            out.push(0);
            continue;
        }
        let mut body = vec![row[0]];
        let mut lit: Vec<u8> = Vec::new();
        let mut lit_n = 0usize;
        let mut zeros = 0u64;
        for x in 1..w {
            let d = i32::from(row[x]) - i32::from(row[x - 1]);
            if d == 0 {
                push_literals(&mut lit, &mut lit_n, &mut body);
                zeros += 1;
            } else {
                push_zeros(&mut zeros, &mut body);
                put_varint(&mut lit, zig(d));
                lit_n += 1;
                if lit_n == 127 {
                    push_literals(&mut lit, &mut lit_n, &mut body);
                }
            }
        }
        push_literals(&mut lit, &mut lit_n, &mut body);
        push_zeros(&mut zeros, &mut body);
        put_varint(&mut out, body.len() as u64);
        out.extend_from_slice(&body);
        prev.clear();
        prev.extend_from_slice(row);
    }
    out
}

/// The plane under `enc: "zlib"`: a zlib stream, decoded with an output limit
/// one byte past the expected plane so an expanding stream is refused.
fn decode_zlib_plane(data: &[u8], w: usize, h: usize) -> Result<Vec<u8>, String> {
    if w == 0 || h == 0 {
        return Err("selection: w and h must be positive".to_string());
    }
    let plane = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(data, w * h + 1)
        .map_err(|e| format!("selection: the zlib stream is invalid: {e:?}"))?;
    if plane.len() != w * h {
        return Err("selection: the zlib plane has the wrong size".to_string());
    }
    Ok(plane)
}

/// [`encode_plane`]'s inverse. Every way the bytes can be wrong is an error that
/// says which.
pub fn decode_plane(data: &[u8], w: usize, h: usize) -> Result<Vec<u8>, String> {
    if w == 0 || h == 0 {
        return Err("selection: w and h must be positive".to_string());
    }
    let mut plane = Vec::with_capacity(w * h);
    let mut prev: Vec<u8> = vec![0; w];
    let mut r = Reader { b: data, i: 0 };
    for _ in 0..h {
        let n = r.varint()? as usize;
        if n == 0 {
            plane.extend_from_slice(&prev);
            continue;
        }
        let end = r.i.checked_add(n).filter(|&e| e <= data.len()).ok_or("selection: a row's body ends early")?;
        let body = &data[r.i..end];
        r.i = end;
        let mut br = Reader { b: body, i: 0 };
        let mut row = Vec::with_capacity(w);
        row.push(br.u8()?);
        while row.len() < w {
            let left = w - row.len();
            let t = br.u8()?;
            if t == 0 {
                let k = br.varint()? as usize;
                if k == 0 || k > left {
                    return Err("selection: a zero run is empty or runs past the row".to_string());
                }
                let last = *row.last().expect("the first value is in");
                row.resize(row.len() + k, last);
            } else {
                let c = t as usize;
                if c > left {
                    return Err("selection: a literal run runs past the row".to_string());
                }
                for _ in 0..c {
                    let d = unzig(br.varint()?)?;
                    let last = i32::from(*row.last().expect("the first value is in"));
                    let v = last + d;
                    if !(0..=255).contains(&v) {
                        return Err("selection: a delta leaves 0..255".to_string());
                    }
                    row.push(v as u8);
                }
            }
        }
        if br.i != body.len() {
            return Err("selection: a row's body has bytes left over".to_string());
        }
        plane.extend_from_slice(&row);
        prev = row;
    }
    if r.i != data.len() {
        return Err("selection: the data has bytes left over".to_string());
    }
    Ok(plane)
}

/// The plane as a record carries it; `None` over [`SELECTION_MAX_BYTES`] as
/// delta1 and over [`selection_zlib_max_bytes`] as zlib. Delta1 stays the
/// compact form for small planes; zlib is tried when delta1 passes the cap,
/// before the caller has to fall back to another brush.
pub fn selection_json(mask: &[u8], w: i32, h: i32) -> Option<serde_json::Value> {
    let mut data = encode_plane(mask, w as usize, h as usize);
    let mut enc = SELECTION_ENC;
    if data.len() > SELECTION_MAX_BYTES {
        data = miniz_oxide::deflate::compress_to_vec_zlib(mask, 6);
        enc = SELECTION_ZLIB_ENC;
    }
    if data.len() > selection_zlib_max_bytes(w as usize, h as usize) {
        return None;
    }
    Some(serde_json::json!({ "w": w, "h": h, "enc": enc, "data": b64_encode(&data) }))
}

/// The selection behind a record's `selection`, for a `w`×`h` layer. An `enc`
/// this build does not know is refused by name: the record needs a newer compo.
pub fn selection_from_json(v: &serde_json::Value, w: i32, h: i32) -> Result<GraySelection, String> {
    let obj = v.as_object().ok_or("selection: must be an object { w, h, enc, data }")?;
    let gw = obj.get("w").and_then(|q| q.as_i64()).ok_or("selection: w must be an integer")?;
    let gh = obj.get("h").and_then(|q| q.as_i64()).ok_or("selection: h must be an integer")?;
    if gw != i64::from(w) || gh != i64::from(h) {
        return Err(format!("selection: it is {gw}x{gh}; the layer is {w}x{h}"));
    }
    let enc = obj.get("enc").and_then(|q| q.as_str()).ok_or("selection: enc must be a string")?;
    let data = obj.get("data").and_then(|q| q.as_str()).ok_or("selection: data must be a base64 string")?;
    let bytes = b64_decode(data).ok_or("selection: data is not base64")?;
    let plane = match enc {
        SELECTION_ENC => decode_plane(&bytes, w as usize, h as usize)?,
        SELECTION_ZLIB_ENC => decode_zlib_plane(&bytes, w as usize, h as usize)?,
        _ => return Err(format!("selection: enc {enc:?} is not known here — this record needs a newer compo ({SELECTION_ENC} and {SELECTION_ZLIB_ENC} are what it can read)")),
    };
    Ok(from_plane(&plane, w, h))
}

/// What an op or a record says it was painted under.
#[derive(Clone, Debug, Default)]
pub struct StrokeContext {
    pub lock_alpha: bool,
    pub selection: Option<GraySelection>,
}

impl StrokeContext {
    /// Read off an op or a record's own `lockAlpha` and `selection` fields.
    pub fn from_value(v: &serde_json::Value, w: i32, h: i32) -> Result<Self, String> {
        let lock_alpha = match v.get("lockAlpha") {
            None | Some(serde_json::Value::Null) => false,
            Some(q) => q.as_bool().ok_or("lockAlpha must be true or false")?,
        };
        let selection = match v.get("selection") {
            None | Some(serde_json::Value::Null) => None,
            Some(q) => Some(selection_from_json(q, w, h)?),
        };
        Ok(StrokeContext { lock_alpha, selection })
    }
}

/// Does this op or record carry a context — the test both validators and the
/// record writers go by for the version? Only the engine's record (no `kind`)
/// carries one: a `density` record has a `lockAlpha` and a `selection` of its
/// own, booleans under its own rules (`src/paint/stroke-context.ts`).
pub fn carries_context(v: &serde_json::Value) -> bool {
    if v.get("kind").is_some() {
        return false;
    }
    v.get("lockAlpha").and_then(|q| q.as_bool()).unwrap_or(false)
        || v.get("selection").map(|q| !q.is_null()).unwrap_or(false)
}

/// The engine's record of a stroke that painted a layer mask (format v28): it
/// says so with `target: "mask"`. Its raster is a mask, not the layer's pixels;
/// its brush is gray — the colour's luma — and its eraser a black brush.
pub fn is_mask_record(v: &serde_json::Value) -> bool {
    v.get("kind").is_none() && v.get("target").and_then(|q| q.as_str()) == Some("mask")
}

/// A zlib selection is the one context field an older reader cannot decode.
pub fn selection_is_zlib(v: &serde_json::Value) -> bool {
    v.get("enc").and_then(|q| q.as_str()) == Some(SELECTION_ZLIB_ENC)
}

/// A stroke record with canvas grain on it (format v30): only the engine's
/// record (no `kind`) carries it.
pub fn carries_grain(v: &serde_json::Value) -> bool {
    v.get("kind").is_none() && v.get("grain").map(|g| !g.is_null()).unwrap_or(false)
}

/// A record's `grain` by its shape alone, as the TS `grainProblem` words it:
/// an object whose optional `style` is one the engine knows, whose optional
/// `size` and `seed` are non-negative integers, and whose `depth` is a number
/// in 0..1. `None` when it would read; else the message.
pub fn grain_shape_problem(v: &serde_json::Value, what: &str) -> Option<String> {
    if !v.is_object() {
        return Some(format!("{what} must be an object {{ style?, size?, seed?, depth }}"));
    }
    let present = |key: &str| v.get(key).map(|q| !q.is_null()).unwrap_or(false);
    if present("style") && !matches!(v.get("style").and_then(|q| q.as_str()), Some("noise" | "canvas" | "paper" | "dots")) {
        return Some(format!("{what}.style must be noise, canvas, paper or dots"));
    }
    for key in ["size", "seed"] {
        if present(key) && v.get(key).and_then(|q| q.as_u64()).is_none() {
            return Some(format!("{what}.{key} must be a non-negative integer"));
        }
    }
    match v.get("depth").and_then(|q| q.as_f64()) {
        Some(d) if (0.0..=1.0).contains(&d) => None,
        _ => Some(format!("{what}.depth must be a number in 0..1")),
    }
}

/// The highest format version one record needs: grain 30, zlib selection 29,
/// mask target 28, other context 27, or 0 when it carries none of them.
pub fn record_version_required(v: &serde_json::Value) -> u64 {
    let mut need = 0;
    if v.get("selection").map(selection_is_zlib).unwrap_or(false) {
        need = ZLIB_VERSION;
    }
    if is_mask_record(v) {
        need = need.max(MASK_VERSION);
    }
    if carries_context(v) {
        need = need.max(CONTEXT_VERSION);
    }
    if carries_grain(v) {
        need = need.max(GRAIN_VERSION);
    }
    need
}

pub fn records_version_required<'a>(recs: impl IntoIterator<Item = &'a serde_json::Value>) -> u64 {
    recs.into_iter().map(record_version_required).max().unwrap_or(0)
}

/// A record's `selection` by its shape alone — no layer to be the plane of:
/// an object with positive integer `w` and `h`, an `enc` this build knows, and
/// `data` that decodes to `w`×`h`. `None` when it would read; else the
/// message, as the TS `selectionProblem` words it.
pub fn selection_shape_problem(v: &serde_json::Value, what: &str) -> Option<String> {
    let obj = match v.as_object() {
        Some(o) => o,
        None => return Some(format!("{what} must be an object {{ w, h, enc, data }}")),
    };
    let dim = |k: &str| obj.get(k).and_then(|q| q.as_i64()).filter(|d| *d >= 1);
    let (Some(w), Some(h)) = (dim("w"), dim("h")) else {
        return Some(format!("{what}.w and .h must be positive integers"));
    };
    let unknown = |e: String| Some(format!("{what}.enc {e} is not known here — this record needs a newer compo ({SELECTION_ENC} and {SELECTION_ZLIB_ENC} are what it can read)"));
    let enc = match obj.get("enc").and_then(|q| q.as_str()) {
        Some(e) if e == SELECTION_ENC => SELECTION_ENC,
        Some(e) if e == SELECTION_ZLIB_ENC => SELECTION_ZLIB_ENC,
        Some(e) => return unknown(serde_json::to_string(e).unwrap_or_default()),
        None => return unknown("null".to_string()),
    };
    let data = match obj.get("data").and_then(|q| q.as_str()) {
        Some(d) => d,
        None => return Some(format!("{what}.data must be a base64 string")),
    };
    let bytes = match b64_decode(data) {
        Some(b) => b,
        None => return Some(format!("{what}.data is not a {enc} plane: Invalid character")),
    };
    let decoded = if enc == SELECTION_ZLIB_ENC {
        decode_zlib_plane(&bytes, w as usize, h as usize)
    } else {
        decode_plane(&bytes, w as usize, h as usize)
    };
    decoded.err().map(|e| format!("{what}.data is not a {enc} plane: {e}"))
}

/// A stroke record's context fields, their shape — what the validator and
/// the stroke-library ops (`setStrokes`, `addStrokes`) both check, as the TS
/// `contextProblem` does: `target` is written only as `"mask"`, `lockAlpha` is
/// written only as `true`, the selection is a plane this build can decode, and
/// the grain is one the engine can parse.
/// Only the engine's record (no `kind`) carries them. Empty when the record is
/// fine.
pub fn context_problems(rec: &serde_json::Value, what: &str) -> Vec<String> {
    let mut out = Vec::new();
    let Some(so) = rec.as_object() else { return out };
    if so.contains_key("kind") {
        return out;
    }
    if let Some(v) = so.get("target") {
        if v.as_str() != Some("mask") {
            out.push(format!("{what}.target must be \"mask\" (an engine record's target is written only for a mask stroke)"));
        }
    }
    if let Some(v) = so.get("lockAlpha") {
        if v != &serde_json::Value::Bool(true) {
            out.push(format!("{what}.lockAlpha must be true (it is written only when the stroke was painted under the lock)"));
        }
    }
    if let Some(p) = so.get("selection").filter(|q| !q.is_null()).and_then(|q| selection_shape_problem(q, &format!("{what}.selection"))) {
        out.push(p);
    }
    if let Some(p) = so.get("grain").filter(|q| !q.is_null()).and_then(|q| grain_shape_problem(q, &format!("{what}.grain"))) {
        out.push(p);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plane(w: usize, h: usize, f: impl Fn(usize, usize) -> u8) -> Vec<u8> {
        let mut v = vec![0u8; w * h];
        for y in 0..h {
            for x in 0..w {
                v[y * w + x] = f(x, y);
            }
        }
        v
    }

    /// (name, w, h, plane, the base64 the Rust and the TS encoders must both give)
    fn vectors() -> Vec<(&'static str, usize, usize, Vec<u8>, &'static str)> {
        vec![
            ("all zero", 4, 3, plane(4, 3, |_, _| 0), "AAAA"),
            ("left half", 4, 2, plane(4, 2, |x, _| if x < 2 { 255 } else { 0 }), "CP8AAQH9AwABAA=="),
            ("right half", 4, 2, plane(4, 2, |x, _| if x >= 2 { 255 } else { 0 }), "CAAAAQH+AwABAA=="),
            ("a ramp", 4, 2, plane(4, 2, |x, _| [0u8, 64, 128, 255][x]), "CAADgAGAAf4BAA=="),
            ("a full wide row", 300, 1, plane(300, 1, |_, _| 255), "BP8AqwI="),
            ("one pixel", 5, 5, plane(5, 5, |x, y| if (x, y) == (2, 3) { 255 } else { 0 }), "AAAACgAAAQL+A/0DAAEDAAAE"),
            ("alternating", 8, 1, plane(8, 1, |x, _| if x % 2 == 0 { 10 } else { 20 }), "CQoHFBMUExQTFA=="),
            ("a literal run split at 127", 130, 1, plane(130, 1, |x, _| x as u8), "hAEAfwICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="),
            ("two-byte deltas", 3, 1, vec![200, 100, 200], "BsgCxwHIAQ=="),
            ("two rows that differ", 3, 2, vec![1, 2, 3, 3, 2, 1], "BAECAgIEAwIBAQ=="),
        ]
    }

    #[test]
    fn both_ways_on_the_vectors() {
        for (name, w, h, p, gold) in vectors() {
            assert_eq!(b64_encode(&encode_plane(&p, w, h)), gold, "{name}: the encoder's bytes");
            assert_eq!(decode_plane(&b64_decode(gold).unwrap(), w, h).unwrap(), p, "{name}: the decoder's plane");
        }
    }

    #[test]
    fn every_wrong_way_of_the_bytes_is_an_error() {
        let full = encode_plane(&vec![200u8; 16], 4, 4);
        assert!((0..full.len()).all(|n| decode_plane(&full[..n], 4, 4).is_err()), "a truncated stream never decodes");
        assert!(decode_plane(&[1, 0], 4, 1).is_err(), "a body one byte long for a row of four");
        assert!(decode_plane(&[3, 7, 0, 0], 4, 1).is_err(), "a zero run that is empty");
        assert!(decode_plane(&[3, 7, 0, 5], 4, 1).is_err(), "a zero run past the row");
        assert!(decode_plane(&[2, 7, 5], 4, 1).is_err(), "a literal run past the row");
        assert!(decode_plane(&[6, 7, 3, 2, 2, 2, 9], 4, 1).is_err(), "a row with bytes left over");
        assert!(decode_plane(&[3, 250, 1, 20], 2, 1).is_err(), "a delta that leaves 0..255");
        assert!(decode_plane(&[0, 0, 0, 9], 2, 3).is_err(), "bytes left over after the rows");
        assert!(decode_plane(&[], 0, 1).is_err(), "no width");
    }

    #[test]
    fn the_record_form_round_trips_and_refuses_by_name() {
        let p = plane(8, 6, |x, y| ((x * 30 + y * 7) % 256) as u8);
        let v = selection_json(&p, 8, 6).unwrap();
        assert_eq!(v["enc"], "delta1");
        assert_eq!(to_plane(&selection_from_json(&v, 8, 6).unwrap()), p);
        assert!(selection_from_json(&v, 9, 6).unwrap_err().contains("the layer is 9x6"));
        let mut unknown = v.clone();
        unknown["enc"] = serde_json::json!("brotli");
        assert!(selection_from_json(&unknown, 8, 6).unwrap_err().contains("needs a newer compo"));
        let mut broken = v.clone();
        broken["data"] = serde_json::json!("!!!!");
        assert!(selection_from_json(&broken, 8, 6).unwrap_err().contains("base64"));
        // the cap: incompressible noise is not carried by delta1 or zlib
        let mut seed = 0x1234_5678u32;
        let noise: Vec<u8> = (0..600 * 600).map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as u8
        }).collect();
        assert!(encode_plane(&noise, 600, 600).len() > SELECTION_MAX_BYTES, "the noise encodes over the cap");
        assert!(selection_json(&noise, 600, 600).is_none());
    }

    #[test]
    fn the_zlib_cap_grows_with_the_plane() {
        assert_eq!(selection_zlib_max_bytes(1, 1), SELECTION_MAX_BYTES);
        assert_eq!(selection_zlib_max_bytes(2000, 1500), 375_000);
        assert_eq!(selection_zlib_max_bytes(3000, 2000), 750_000);
        // the round-trip fixture's ellipse on three times the area: past the
        // fixed cap, inside the plane's eighth
        let p = plane(3000, 2000, |x, y| {
            let u = ((x as f64 - 1350.0).powi(2) + ((y as f64 - 1000.0) * 1.3).powi(2)).sqrt();
            let v = ((780.0 - u) / 60.0).max(0.0).min(1.0);
            (v * (0.6 + 0.4 * (x as f64 / 37.3).sin().abs() * (y as f64 / 51.7).cos().abs()) * 255.0) as u8
        });
        let v = selection_json(&p, 3000, 2000).unwrap();
        assert_eq!(v["enc"], SELECTION_ZLIB_ENC);
        let len = b64_decode(v["data"].as_str().unwrap()).unwrap().len();
        assert!(len > SELECTION_MAX_BYTES && len <= selection_zlib_max_bytes(3000, 2000), "{len} bytes of zlib");
        assert_eq!(to_plane(&selection_from_json(&v, 3000, 2000).unwrap()), p);
        // noise past an eighth of its plane is not carried
        let mut seed = 0x1234_5678u32;
        let noise: Vec<u8> = (0..3000 * 2000).map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as u8
        }).collect();
        assert!(selection_json(&noise, 3000, 2000).is_none());
    }

    #[test]
    fn zlib_selection_round_trips_and_needs_v29() {
        let p = plane(2000, 1500, |x, y| {
            let u = ((x as f64 - 900.0).powi(2) + ((y as f64 - 750.0) * 1.3).powi(2)).sqrt();
            let v = ((520.0 - u) / 60.0).max(0.0).min(1.0);
            (v * (0.6 + 0.4 * (x as f64 / 37.3).sin().abs() * (y as f64 / 51.7).cos().abs()) * 255.0) as u8
        });
        let v = selection_json(&p, 2000, 1500).unwrap();
        assert_eq!(v["enc"], SELECTION_ZLIB_ENC);
        assert!(b64_decode(v["data"].as_str().unwrap()).unwrap().len() <= SELECTION_MAX_BYTES);
        assert_eq!(to_plane(&selection_from_json(&v, 2000, 1500).unwrap()), p);
        assert!(selection_shape_problem(&v, "selection").is_none());
        let rec = serde_json::json!({ "selection": v });
        assert_eq!(record_version_required(&rec), ZLIB_VERSION);
        assert_eq!(records_version_required([&rec]), ZLIB_VERSION);
    }

    #[test]
    fn a_grain_record_needs_v30_and_is_checked_by_its_shape() {
        let grain = serde_json::json!({ "style": "canvas", "size": 64, "seed": 3, "depth": 1.0 });
        let rec = serde_json::json!({ "brush": {}, "points": [], "grain": grain });
        assert_eq!(GRAIN_VERSION, 30);
        assert!(carries_grain(&rec), "an engine record with a grain carries it");
        assert!(!carries_grain(&serde_json::json!({ "brush": {}, "points": [] })), "no grain, nothing carried");
        assert!(!carries_grain(&serde_json::json!({ "brush": {}, "grain": null })), "a null grain is off");
        assert!(!carries_grain(&serde_json::json!({ "kind": "density", "grain": grain })), "a density record's grain is not carried");
        assert_eq!(record_version_required(&rec), GRAIN_VERSION);
        // grain under a mask stroke and a zlib selection: the highest of what it carries
        let plane = selection_json(&vec![255u8; 16], 4, 4).unwrap();
        let both = serde_json::json!({ "brush": {}, "points": [], "target": "mask", "selection": plane, "grain": grain });
        assert_eq!(record_version_required(&both), GRAIN_VERSION);
        assert_eq!(records_version_required([&rec]), GRAIN_VERSION);
        // the shape, in the words the TS twin writes
        assert!(context_problems(&rec, "strokes[0]").is_empty());
        assert!(context_problems(&serde_json::json!({ "brush": {}, "grain": null }), "strokes[0]").is_empty(), "a null grain is no grain");
        assert!(context_problems(&serde_json::json!({ "brush": {}, "grain": { "depth": 0.5, "style": null, "size": null, "seed": null } }), "strokes[0]").is_empty(), "a null field is an absent one");
        assert!(context_problems(&serde_json::json!({ "brush": {}, "grain": { "depth": 0 } }), "strokes[0]").is_empty(), "depth 0 is in range");
        let problem = |g: serde_json::Value| context_problems(&serde_json::json!({ "brush": {}, "grain": g }), "strokes[0]").join(" | ");
        assert_eq!(problem(serde_json::json!("canvas")), "strokes[0].grain must be an object { style?, size?, seed?, depth }");
        assert_eq!(problem(serde_json::json!({ "style": "silk", "depth": 0.5 })), "strokes[0].grain.style must be noise, canvas, paper or dots");
        assert_eq!(problem(serde_json::json!({ "depth": 0.5, "size": 64.5 })), "strokes[0].grain.size must be a non-negative integer");
        assert_eq!(problem(serde_json::json!({ "depth": 0.5, "seed": -1 })), "strokes[0].grain.seed must be a non-negative integer");
        assert_eq!(problem(serde_json::json!({ "style": "noise" })), "strokes[0].grain.depth must be a number in 0..1");
        assert_eq!(problem(serde_json::json!({ "depth": 1.5 })), "strokes[0].grain.depth must be a number in 0..1");
        // every style the engine parses passes the shape
        for style in ["noise", "canvas", "paper", "dots"] {
            assert_eq!(problem(serde_json::json!({ "style": style, "depth": 1 })), "", "{style}");
        }
    }

    #[test]
    fn the_context_reads_off_a_record() {
        let locked = serde_json::json!({ "brush": {}, "points": [], "lockAlpha": true });
        assert!(carries_context(&locked));
        assert!(StrokeContext::from_value(&locked, 4, 4).unwrap().lock_alpha);
        let plain = serde_json::json!({ "brush": {} });
        assert!(!carries_context(&plain));
        assert!(!StrokeContext::from_value(&plain, 4, 4).unwrap().lock_alpha);
        let bad = serde_json::json!({ "lockAlpha": "yes" });
        assert!(StrokeContext::from_value(&bad, 4, 4).unwrap_err().contains("true or false"));
        let s = selection_json(&vec![255u8; 16], 4, 4).unwrap();
        assert!(carries_context(&serde_json::json!({ "selection": s })));
    }

    #[test]
    fn a_record_is_checked_by_its_shape_and_only_the_engines_carries_a_context() {
        let good = selection_json(&vec![255u8; 16], 4, 4).unwrap();
        let locked = serde_json::json!({ "brush": {}, "points": [], "lockAlpha": true, "selection": good });
        assert!(context_problems(&locked, "r.strokes[0]").is_empty());
        // a density record's own booleans are not a carried context, nor the shape's business
        let density = serde_json::json!({ "kind": "density", "lockAlpha": true });
        assert!(!carries_context(&density));
        assert!(context_problems(&density, "r.strokes[0]").is_empty());
        let p = context_problems(&serde_json::json!({ "lockAlpha": false }), "r.strokes[0]");
        assert_eq!(p.len(), 1);
        assert!(p[0].starts_with("r.strokes[0].lockAlpha must be true"), "{}", p[0]);
        // the selection by its shape, with no layer to be the plane of
        let sel = |w: i32, h: i32, enc: &str, data: &str| context_problems(&serde_json::json!({ "selection": { "w": w, "h": h, "enc": enc, "data": data } }), "r.strokes[0]");
        let torn = sel(4, 4, "delta1", "!!!!");
        assert_eq!(torn.len(), 1);
        assert!(torn[0].starts_with("r.strokes[0].selection.data is not a delta1 plane"), "{}", torn[0]);
        let short = sel(4, 4, "delta1", "A/8AAwAA");
        assert!(short[0].contains("is not a delta1 plane"), "three rows of four: {}", short[0]);
        let unknown = sel(4, 4, "zip", "AAAA");
        assert!(unknown[0].contains("enc \"zip\" is not known here"), "{}", unknown[0]);
        let dims = sel(0, 4, "delta1", "AAAA");
        assert!(dims[0].contains("positive integers"), "{}", dims[0]);
        assert!(sel(4, 4, "delta1", "A/8AAwAAAA==").is_empty(), "a plane that reads");
        assert!(context_problems(&serde_json::json!("not an object"), "x").is_empty());
        // a mask stroke's record (format v28): recognized, its target written one way
        assert_eq!(MASK_VERSION, 28);
        let mask = serde_json::json!({ "brush": {}, "points": [], "target": "mask" });
        assert!(is_mask_record(&mask) && !is_mask_record(&locked), "what a mask record is");
        assert!(context_problems(&mask, "strokes[0]").is_empty());
        let other = context_problems(&serde_json::json!({ "target": "pixels" }), "strokes[0]");
        assert_eq!(other[0], "strokes[0].target must be \"mask\" (an engine record's target is written only for a mask stroke)");
    }
}
