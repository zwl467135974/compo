//! psd/write.rs — the PSD writer behind `export-psd`: the container ag-psd's
//! writer emits (header / resources / layer-info / composite, RLE channel
//! data, section dividers for groups), the 12 live adjustment records, and
//! the merged composite with ag-psd's white matte. The trust gate is
//! round-trip: what our importer (and Photoshop's) reads back must
//! composite identically — byte identity with ag-psd's writer is NOT the
//! bar, the pixels are.

use serde_json::Value;

pub struct ExportReport {
    pub layers_written: usize,
    pub baked_adjustments: Vec<String>,
    pub skipped: Vec<String>,
}

/// One export record, precomputed: pixels are cropped to ink bounds and
/// document-absolute. `blocks` are the layer's additional-info records as
/// (key, section-round, body) triples.
pub struct ExportRec {
    pub name: String,
    pub kind: RecKind,
    pub left: i32,
    pub top: i32,
    pub opacity: f64,
    pub blend_sig: &'static str,
    pub hidden: bool,
    pub clipping: bool,
    /// RGBA8 pixels cropped to the ink bounds, pixel layers only
    pub pixels: Option<(usize, usize, Vec<u8>)>,
    pub blocks: Vec<(&'static str, usize, Vec<u8>)>,
}

pub enum RecKind {
    Pixel,
    Adjustment,
    /// section divider: 3 = bounding record (no lsct key), 1/2 = open/closed
    /// group folder (lsct carries 8BIM + the blend key + subType 0)
    Divider(u32),
}

/// compo blend name → the 4-char PS signature (helpers fromBlendMode, the
/// compo aliases from psd-write.ts's BLEND_TO_PS folded in).
pub fn blend_sig(name: &str) -> &'static str {
    match name {
        "multiply" => "mul ",
        "screen" => "scrn",
        "overlay" => "over",
        "darken" | "darken-color" => "dark",
        "lighten" | "lighten-color" => "lite",
        "color-dodge" => "div ",
        "color-burn" => "idiv",
        "soft-light" => "sLit",
        "hard-light" => "hLit",
        "vivid-light" => "vLit",
        "linear-light" => "lLit",
        "pin-light" => "pLit",
        "hard-mix" => "hMix",
        "difference" => "diff",
        "exclusion" => "smud",
        "dissolve" => "diss",
        "linear-dodge" => "lddg",
        "linear-burn" => "lbrn",
        "subtract" => "fsub",
        "divide" => "fdiv",
        "hue" => "hue ",
        "saturation" => "sat ",
        "color" => "colr",
        "luminosity" => "lum ",
        _ => "norm",
    }
}

// ------------------------------------------------------------------ cursor

struct W {
    b: Vec<u8>,
}

impl W {
    fn new() -> W {
        W { b: Vec::with_capacity(1 << 20) }
    }
    fn u8(&mut self, v: u8) {
        self.b.push(v);
    }
    fn i16(&mut self, v: i16) {
        self.b.extend_from_slice(&v.to_be_bytes());
    }
    fn u16(&mut self, v: u16) {
        self.b.extend_from_slice(&v.to_be_bytes());
    }
    fn i32(&mut self, v: i32) {
        self.b.extend_from_slice(&v.to_be_bytes());
    }
    fn u32(&mut self, v: u32) {
        self.b.extend_from_slice(&v.to_be_bytes());
    }
    fn f32(&mut self, v: f32) {
        self.b.extend_from_slice(&v.to_be_bytes());
    }
    fn bytes(&mut self, v: &[u8]) {
        self.b.extend_from_slice(v);
    }
    fn zeros(&mut self, n: usize) {
        self.b.resize(self.b.len() + n, 0);
    }
    fn sig(&mut self, s: &str) {
        self.b.extend_from_slice(s.as_bytes());
    }
    fn pascal(&mut self, s: &str, pad_to: usize) {
        let bytes: Vec<u8> = s.chars().map(|c| if (c as u32) < 128 { c as u8 } else { b'?' }).take(255).collect();
        let mut len = bytes.len();
        self.u8(len as u8);
        self.bytes(&bytes);
        loop {
            len += 1;
            if len % pad_to == 0 {
                break;
            }
            self.u8(0);
        }
    }
    fn unicode(&mut self, s: &str) {
        let chars: Vec<u16> = s.encode_utf16().collect();
        self.u32(chars.len() as u32);
        for c in chars {
            self.u16(c);
        }
    }
    /// ag-psd writeSection: u32 placeholder, body, pad to `round`, store
    /// the padded length when `write_total` (else the unpadded one).
    fn section(&mut self, round: usize, write_total: bool, f: impl FnOnce(&mut W)) {
        self.u32(0);
        let start = self.b.len();
        f(self);
        let unpadded = (self.b.len() - start) as u32;
        let mut len = unpadded;
        while len % round as u32 != 0 {
            self.u8(0);
            len += 1;
        }
        let stored = if write_total { len } else { unpadded };
        let at = start - 4;
        self.b[at..at + 4].copy_from_slice(&stored.to_be_bytes());
    }
    /// asciiStringOrClassId: a 4-char id writes length 0 followed by the raw
    /// signature (the reader's convention); others write the byte length.
    fn ascii_or_class(&mut self, s: &str) {
        if s.len() == 4 {
            self.u32(0);
            self.sig(s);
        } else {
            self.u32(s.len() as u32);
            self.sig(s);
        }
    }
}

/* ------------------------------------------------------------- descriptor */

enum DescriptorValue {
    Int(i32),
    Bool(bool),
}

/// ag-psd writeVersionAndDescriptor for the small all-int/bool descriptors
/// (CgEd, vibA): u32 16, padded name, class id, key count, per key
/// asciiOrClass key + OSType ('long' i32 / 'bool' u8).
fn write_version_and_descriptor(pairs: &[(&str, DescriptorValue)]) -> Vec<u8> {
    let mut w = W::new();
    w.u32(16);
    // unicodeStringWithPadding(""): doubles as the reader's version+padding
    // pair — u32(1) char + the 0 terminator
    w.u32(1);
    w.u16(0);
    w.ascii_or_class("null");
    w.u32(pairs.len() as u32);
    for (key, v) in pairs {
        w.ascii_or_class(key);
        match v {
            DescriptorValue::Int(i) => {
                w.sig("long");
                w.i32(*i);
            }
            DescriptorValue::Bool(b) => {
                w.sig("bool");
                w.u8(*b as u8);
            }
        }
    }
    w.b
}

/* -------------------------------------------------------------- RLE pack */

/// helpers.writeDataRLE ported exactly (the 128-sample decision rules): one
/// call packs every channel in `offsets`, interleaved RGBA rows, u16 BE
/// per-row counts.
fn write_data_rle(data: &[u8], width: usize, height: usize, offsets: &[usize]) -> Vec<u8> {
    let stride = width * 4;
    let counts_len = offsets.len() * height * 2;
    let mut out = vec![0u8; counts_len];
    let mut ol = counts_len;
    let mut counts_off = 0usize;
    for &offset in offsets {
        for y in 0..height {
            let stride_start = y * stride;
            let stride_end = stride_start + stride;
            let last_index = stride_end + offset - 4;
            let last_index2 = last_index - 4;
            let start = ol;
            // rolling last three samples (value1/2/3 in the source)
            let mut v1 = 0u8;
            let mut v2 = 0u8;
            let mut v3 = 0u8;
            let mut p = stride_start + offset;
            while p < stride_end {
                if p < last_index2 {
                    v1 = data[p];
                    p += 4;
                    v2 = data[p];
                    p += 4;
                    v3 = data[p];
                    if v1 == v2 && v1 == v3 {
                        let mut count = 3usize;
                        while count < 128 && p < last_index && data[p + 4] == v1 {
                            count += 1;
                            p += 4;
                        }
                        out.push((1i32 - count as i32) as u8);
                        ol += 1;
                        out.push(v1);
                        ol += 1;
                    } else {
                        let count_index = ol;
                        let mut write_last = true;
                        let mut count = 1usize;
                        out.push(0);
                        ol += 1;
                        out.push(v1);
                        ol += 1;
                        let mut run1 = v1;
                        let mut run2 = v2;
                        let mut run3 = v3;
                        while p < last_index && count < 128 {
                            p += 4;
                            run1 = run2;
                            run2 = run3;
                            run3 = data[p];
                            if run1 == run2 && run1 == run3 {
                                p -= 12;
                                write_last = false;
                                break;
                            } else {
                                count += 1;
                                out.push(run1);
                                ol += 1;
                            }
                        }
                        if write_last {
                            if count < 127 {
                                out.push(run2);
                                ol += 1;
                                out.push(run3);
                                ol += 1;
                                count += 2;
                            } else if count < 128 {
                                out.push(run2);
                                ol += 1;
                                count += 1;
                                p -= 4;
                            } else {
                                p -= 8;
                            }
                        }
                        out[count_index] = (count - 1) as u8;
                    }
                } else if p == last_index {
                    out.push(0);
                    ol += 1;
                    out.push(data[p]);
                    ol += 1;
                } else {
                    // p === lastIndex2
                    out.push(1);
                    ol += 1;
                    out.push(data[p]);
                    ol += 1;
                    p += 4;
                    out.push(data[p]);
                    ol += 1;
                }
                p += 4;
            }
            let length = ol - start;
            out[counts_off] = (length >> 8) as u8;
            out[counts_off + 1] = (length & 0xff) as u8;
            counts_off += 2;
        }
    }
    out
}

/// One record's four channel streams (alpha, R, G, B). Layer channel data
/// carries a PER-CHANNEL count table (unlike the composite's shared one),
/// so each channel packs in its own call — its block is [table + rows].
struct ChanPack {
    bufs: [Vec<u8>; 4],
}

fn pack_channels(px: &[u8], pw: usize, ph: usize) -> ChanPack {
    let mut bufs = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    for (slot, off) in [3usize, 0, 1, 2].into_iter().enumerate() {
        bufs[slot] = write_data_rle(px, pw, ph, &[off]);
    }
    ChanPack { bufs }
}

/* --------------------------------------------------- adjustment blocks */

/// The live set — everything else bakes into the composite (toAgAdjustment's
/// same list).
pub fn adjustment_live(adj: &Value) -> bool {
    matches!(
        adj.get("type").and_then(|v| v.as_str()),
        Some("exposure" | "levels" | "curves" | "hue-saturation" | "vibrance" | "brightness-contrast" | "invert" | "threshold" | "posterize" | "channel-mixer" | "photo-filter" | "selective-color")
    )
}

/// compo adjustment JSON → the live PSD adjustment records
/// (psd-write.ts's toAgAdjustment mapping, the write handlers' layouts).
pub fn adjustment_blocks(adj: &Value) -> Option<Vec<(&'static str, usize, Vec<u8>)>> {
    let ty = adj.get("type")?.as_str()?;
    let num = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let i = |v: &Value, k: &str| num(v, k) as i32;
    let mut out: Vec<(&'static str, usize, Vec<u8>)> = Vec::new();
    match ty {
        "brightness-contrast" => {
            let legacy = adj.get("legacy").and_then(|v| v.as_bool()).unwrap_or(false);
            let bright = i(adj, "brightness");
            let contrast = i(adj, "contrast");
            let mut w = W::new();
            w.i16(bright as i16);
            w.i16(contrast as i16);
            w.i16(127);
            w.u8(0);
            w.zeros(1);
            out.push(("brit", 2, w.b));
            if !legacy {
                let body = write_version_and_descriptor(&[
                    ("Vrsn", DescriptorValue::Int(1)),
                    ("Brgh", DescriptorValue::Int(bright)),
                    ("Cntr", DescriptorValue::Int(contrast)),
                    ("means", DescriptorValue::Int(127)),
                    ("useLegacy", DescriptorValue::Bool(false)),
                    ("Lab ", DescriptorValue::Bool(false)),
                    ("Auto", DescriptorValue::Bool(false)),
                ]);
                out.push(("CgEd", 4, body));
            }
        }
        "levels" => {
            // the file's midtone field IS gamma×100 (the corpus reader maps
            // gamma = midtoneInput and Photoshop-authored levels files pass
            // the oracle gate) — writing 1/gamma would quantize the round
            // trip (psd-write.ts's 1/gamma drifts its own export)
            let gamma = num(adj, "gamma").max(0.01);
            let def = [0i16, 255, 0, 255, 100];
            let main = [
                i(adj, "inBlack") as i16,
                i(adj, "inWhite") as i16,
                i(adj, "outBlack") as i16,
                i(adj, "outWhite") as i16,
                (gamma * 100.0).round() as i16,
            ];
            let mut ch = |w: &mut W, c: [i16; 5]| {
                for v in c {
                    w.i16(v);
                }
            };
            let mut w = W::new();
            w.u16(2);
            ch(&mut w, main);
            for _ in 0..28 {
                ch(&mut w, def);
            }
            w.sig("Lvls");
            w.u16(3);
            w.u16(62);
            for _ in 0..33 {
                ch(&mut w, def);
            }
            out.push(("levl", 4, w.b));
        }
        "curves" => {
            let pts = |key: &str| -> Vec<(i32, i32)> {
                adj.get(key)
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|p| Some((p.get("x")?.as_f64()? as i32, p.get("y")?.as_f64()? as i32)))
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let rgb = pts("points");
            let chans_json = adj.get("channels");
            let red = chans_json.and_then(|c| c.get("red")).map(|_| pts("red")).unwrap_or_default();
            let green = chans_json.and_then(|c| c.get("green")).map(|_| pts("green")).unwrap_or_default();
            let blue = chans_json.and_then(|c| c.get("blue")).map(|_| pts("blue")).unwrap_or_default();
            let mut set: Vec<(u16, Vec<(i32, i32)>)> = Vec::new();
            if !rgb.is_empty() {
                set.push((0, rgb));
            }
            if !red.is_empty() {
                set.push((1, red));
            }
            if !green.is_empty() {
                set.push((2, green));
            }
            if !blue.is_empty() {
                set.push((3, blue));
            }
            let write_curve = |w: &mut W, c: &[(i32, i32)]| {
                w.u16(c.len() as u16);
                for (input, output) in c {
                    w.i16(*output as i16);
                    w.i16(*input as i16);
                }
            };
            let mut w = W::new();
            w.u8(0);
            w.u16(1);
            w.u16(0);
            let mut mask = 0u16;
            for (id, c) in &set {
                mask |= match id {
                    0 => 1,
                    1 => 2,
                    2 => 4,
                    _ => 8,
                };
                let _ = c;
            }
            w.u16(mask);
            for (_, c) in &set {
                write_curve(&mut w, c);
            }
            w.sig("Crv ");
            w.u16(4);
            w.u16(0);
            w.u16(set.len() as u16);
            for (id, c) in &set {
                w.u16(*id);
                write_curve(&mut w, c);
            }
            out.push(("curv", 4, w.b));
        }
        "exposure" => {
            // toAgAdjustment: offset ?? 0, gamma ?? 1 — zeros here would read
            // back as a live 0-gamma (clamped 0.1) on the Rust side
            let opt = |k: &str| adj.get(k).and_then(|v| v.as_f64());
            let mut w = W::new();
            w.u16(1);
            w.f32(num(adj, "exposure") as f32);
            w.f32(opt("offset").unwrap_or(0.0) as f32);
            w.f32(opt("gamma").unwrap_or(1.0) as f32);
            w.zeros(2);
            out.push(("expA", 2, w.b));
        }
        "hue-saturation" => {
            // psd-write.ts writes the master channel with a=-1 and the H/S/L
            // fields (colorize doesn't survive the export — the same loss TS
            // has); the six hue bands carry their range quadruples
            let mut w = W::new();
            w.u16(2);
            let master = [
                -1i16, 0, 0, 0, num(adj, "hue") as i16, num(adj, "saturation") as i16, num(adj, "lightness") as i16,
            ];
            for c in [master, [0, 0, 0, 0, 0, 0, 0], [15, 45, 75, 105, 0, 0, 0], [75, 105, 135, 165, 0, 0, 0], [135, 165, 195, 225, 0, 0, 0], [195, 225, 255, 285, 0, 0, 0], [255, 285, 315, 345, 0, 0, 0]] {
                for v in c {
                    w.i16(v);
                }
            }
            out.push(("hue2", 2, w.b));
        }
        "vibrance" => {
            let mut pairs = Vec::new();
            pairs.push(("vibrance", DescriptorValue::Int(i(adj, "vibrance"))));
            if let Some(s) = adj.get("saturation") {
                pairs.push(("Strt", DescriptorValue::Int(s.as_f64().unwrap_or(0.0) as i32)));
            }
            out.push(("vibA", 4, write_version_and_descriptor(&pairs)));
        }
        "color-balance" => {
            let band = |w: &mut W, key: &str| {
                let v = adj.get(key).and_then(|v| v.as_array()).cloned().unwrap_or_default();
                for k in 0..3 {
                    w.i16(v.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0) as i16);
                }
            };
            let mut w = W::new();
            band(&mut w, "shadow");
            band(&mut w, "mid");
            band(&mut w, "highlight");
            w.u8(adj.get("preserveLuminosity").and_then(|v| v.as_bool()).unwrap_or(false) as u8);
            out.push(("blnc", 2, w.b));
        }
        "channel-mixer" => {
            let mono = adj.get("monochrome").and_then(|v| v.as_bool()).unwrap_or(false);
            let chan = |w: &mut W, key: &str| {
                let c = adj.get(key);
                w.i16(c.and_then(|c| c.get("red")).and_then(|v| v.as_f64()).unwrap_or(0.0) as i16);
                w.i16(c.and_then(|c| c.get("green")).and_then(|v| v.as_f64()).unwrap_or(0.0) as i16);
                w.i16(c.and_then(|c| c.get("blue")).and_then(|v| v.as_f64()).unwrap_or(0.0) as i16);
                w.zeros(2);
                w.i16(c.and_then(|c| c.get("const")).and_then(|v| v.as_f64()).unwrap_or(0.0) as i16);
            };
            let mut w = W::new();
            w.u16(1);
            w.u16(mono as u16);
            if mono {
                chan(&mut w, "gray");
                w.zeros(30);
            } else {
                chan(&mut w, "red");
                chan(&mut w, "green");
                chan(&mut w, "blue");
                chan(&mut w, "gray");
            }
            out.push(("mixr", 2, w.b));
        }
        "invert" => out.push(("nvrt", 2, Vec::new())),
        "posterize" => {
            let mut w = W::new();
            w.u16(num(adj, "levels") as u16);
            w.zeros(2);
            out.push(("post", 2, w.b));
        }
        "threshold" => {
            let mut w = W::new();
            w.u16(num(adj, "level") as u16);
            w.zeros(2);
            out.push(("thrs", 2, w.b));
        }
        "photo-filter" => {
            let mut w = W::new();
            w.u16(2);
            let c = adj.get("color").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            w.u16(0);
            for k in 0..3 {
                w.u16((c.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0) * 257.0).round() as u16);
            }
            w.u16(0);
            w.u32((num(adj, "density") * 100.0) as u32);
            w.u8(adj.get("preserveLuminosity").and_then(|v| v.as_bool()).unwrap_or(false) as u8);
            w.zeros(3);
            out.push(("phfl", 2, w.b));
        }
        "selective-color" => {
            let cmyk = |w: &mut W, key: &str| {
                let v = adj.get("ranges").and_then(|r| r.get(key)).and_then(|v| v.as_array()).cloned().unwrap_or_default();
                for k in 0..4 {
                    w.i16(v.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0) as i16);
                }
            };
            let mut w = W::new();
            w.u16(1);
            w.u16(if adj.get("relative").and_then(|v| v.as_bool()).unwrap_or(true) { 0 } else { 1 });
            w.zeros(8);
            for key in ["reds", "yellows", "greens", "cyans", "blues", "magentas", "whites", "neutrals", "blacks"] {
                cmyk(&mut w, key);
            }
            out.push(("selc", 2, w.b));
        }
        _ => return None,
    }
    Some(out)
}

/* ------------------------------------------------------------- container */

/// Assembles the PSD bytes: header, empty color-mode + resources sections,
/// the layer records (dividers/groups/pixels/adjustments) with RLE channel
/// data, the global-mask section, and the RLE composite with ag-psd's
/// white matte. `composite` is the full-canvas RGBA render.
pub fn export_psd(width: usize, height: usize, recs: &[ExportRec], composite: &[u8]) -> Vec<u8> {
    let global_alpha = composite.iter().skip(3).step_by(4).any(|&a| a != 255);
    let mut w = W::new();
    // header
    w.sig("8BPS");
    w.u16(1);
    w.zeros(6);
    w.u16(if global_alpha { 4 } else { 3 });
    w.u32(height as u32);
    w.u32(width as u32);
    w.u16(8);
    w.u16(3); // RGB
    // color mode data (empty)
    w.section(1, false, |_| {});
    // image resources (none)
    w.section(1, false, |_| {});
    // layer and mask info
    w.section(2, false, |w| {
        let packs: Vec<Option<ChanPack>> = recs
            .iter()
            .map(|rec| rec.pixels.as_ref().map(|(pw, ph, px)| pack_channels(px, *pw, *ph)))
            .collect();
        w.section(4, true, |w| {
            // negative when the composite carries alpha (ag-psd's convention,
            // and ours: the reader derives the composite channel count from it)
            w.i16(if global_alpha { -(recs.len() as i16) } else { recs.len() as i16 });
            // records
            for (rec, pack) in recs.iter().zip(&packs) {
                let (l, t, r, b) = if rec.pixels.is_some() {
                    // the caller supplies ink bounds in left/top and the
                    // cropped size encodes right/bottom
                    let (pw, ph, _) = rec.pixels.as_ref().unwrap();
                    (rec.left, rec.top, rec.left + *pw as i32, rec.top + *ph as i32)
                } else {
                    (0, 0, 0, 0) // canvas-less records: right=left, bottom=top
                };
                // the record order is top, left, bottom, right
                w.i32(t);
                w.i32(l);
                w.i32(b);
                w.i32(r);
                w.u16(4);
                for (id, len) in [(-1i16, 0usize), (0, 1), (1, 2), (2, 3)].into_iter() {
                    w.i16(id);
                    w.u32(match pack {
                        Some(p) => p.bufs[len].len() as u32 + 2,
                        None => 2,
                    });
                }
                w.sig("8BIM");
                w.sig(rec.blend_sig);
                w.u8((rec.opacity.clamp(0.0, 1.0) * 255.0).round() as u8);
                w.u8(rec.clipping as u8);
                let mut flags = 0x08u8;
                if rec.hidden {
                    flags |= 0x02;
                }
                if !rec.pixels.is_some() {
                    // dividers and adjustment layers: pixels irrelevant
                    flags |= 0x10;
                }
                w.u8(flags);
                w.u8(0); // filler
                w.section(1, false, |w| {
                    w.section(1, false, |_| {}); // mask data: none
                    w.section(1, false, |_| {}); // blending ranges: none
                    w.pascal(&rec.name, 4);
                    // additional layer info
                    w.section(4, true, |w| {
                        w.unicode(&rec.name); // luni
                    });
                    if let RecKind::Divider(t) = rec.kind {
                        w.section(4, true, |w| {
                            w.u32(t);
                            if t == 1 || t == 2 {
                                w.sig("8BIM");
                                w.sig(rec.blend_sig);
                                w.u32(0);
                            }
                        });
                    }
                    for (key, round, body) in &rec.blocks {
                        w.sig("8BIM");
                        w.sig(key);
                        w.section(*round, true, |w2| {
                            w2.bytes(body);
                        });
                    }
                });
            }
            // channel image data
            for (rec, pack) in recs.iter().zip(&packs) {
                match pack {
                    Some(p) => {
                        for buf in &p.bufs {
                            w.u16(1); // RLE
                            w.bytes(buf);
                        }
                    }
                    None => {
                        for _ in 0..4 {
                            w.u16(0); // raw, no data
                        }
                    }
                }
            }
        });
        // global layer mask info (empty)
        w.section(1, false, |_| {});
    });
    // composite: compression 1 + RLE, with ag-psd's white matte on partial alpha
    let mut matte = composite.to_vec();
    if global_alpha {
        for p in matte.chunks_exact_mut(4) {
            let pa = p[3];
            if pa != 0 && pa != 255 {
                let a = pa as f64 / 255.0;
                let ra = 255.0 * (1.0 - a);
                p[0] = (p[0] as f64 * a + ra) as u8;
                p[1] = (p[1] as f64 * a + ra) as u8;
                p[2] = (p[2] as f64 * a + ra) as u8;
            }
        }
    }
    let ids: &[usize] = if global_alpha { &[0, 1, 2, 3] } else { &[0, 1, 2] };
    w.u16(1);
    w.bytes(&write_data_rle(&matte, width, height, ids));
    w.b
}

