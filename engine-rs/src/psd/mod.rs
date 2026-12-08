//! psd — the PSD/PSB import port (R5). Structure mirrors ag-psd's reader:
//! mod.rs = document walk (header, resources, layer info, composite);
//! reader.rs = binary primitives + channel decode; descriptor.rs = the
//! OSType tree; info.rs = additional-info handlers; convert.rs = psd.ts's
//! conversion to a compo project. ag-psd's quirks are the spec.

pub mod convert;
pub mod cmyk;
pub mod descriptor;
pub mod icc;
pub mod info;
pub mod model;
pub mod reader;
pub mod warp;
pub mod write;

use crate::fail;
use model::*;
use descriptor::{Desc, DescObj};
use reader::{read_data_raw, read_data_rle};
use reader::*;
use reader::{offset_for_channel, setup_grayscale};

pub fn parse(bytes: &[u8], skip_layer_image_data: bool) -> Psd {
    let mut r = Reader::new(bytes);
    let sig = r.sig();
    if sig != "8BPS" {
        fail("PSD: not a PSD file");
    }
    let version = r.u16();
    if version != 1 && version != 2 {
        fail(&format!("PSD: unknown version {version}"));
    }
    r.large = version == 2;
    r.skip(6); // reserved
    let channels = r.u16() as usize;
    let height = r.u32() as usize;
    let width = r.u32() as usize;
    let depth = r.u16();
    let color_mode = r.u16();
    if width == 0 || height == 0 {
        fail("PSD: zero-sized canvas");
    }
    let mut psd = Psd { large: version == 2, width, height, channels, bits_per_channel: depth, color_mode, ..Default::default() };

    // color mode data (gray dot-gain/ICC, RGB ICC — skipped: the section
    // length must be consumed or every later offset lands in it)
    let cm_len = r.u32() as usize;
    r.skip(cm_len);
    // image resources
    {
        let end = r.section(false, false); // resources stay 4-byte (ag-psd)
        read_resources(&mut r, end, &mut psd);
        r.p = end;
    }
    // layer and mask information
    let had_layers = {
        let end = r.section(false, r.large);
        if end > r.p {
            read_layer_and_mask(&mut r, end, &mut psd, skip_layer_image_data);
            true
        } else {
            false
        }
    };
    // composite image data (ag-psd's canvas) — raw + RLE only
    let composite_at = r.p;
    if r.p < bytes.len() {
        psd.canvas = read_composite(&mut r, &psd);
        read_spot_planes_at(&mut r, composite_at, &mut psd);
    }
    if !had_layers && psd.children.is_empty() && psd.canvas.is_none() {
        fail("PSD: no layers and no composite");
    }
    // the info-block walk parks patterns in the thread-local (the layer walk
    // holds &mut PsdLayer) — thread them onto the document here
    psd.patterns = take_patterns();
    psd
}

fn read_resources(r: &mut Reader, end: usize, psd: &mut Psd) {
    while r.left_in(end) >= 12 {
        let sig = r.sig();
        if sig != "8BIM" {
            break;
        }
        let _id = r.u16();
        let _name = r.pascal(2);
        let len = (r.u32() as usize + 1) & !1;
        let data_end = (r.p + len).min(end);
        if len > r.left_in(end) {
            break;
        }
        // 0x0421/0x0422: layer group info (visibility states) — the corpus
        // reader reads them; psd.ts ignores them, so we skip everything.
        // 1039: the embedded ICC profile — the document's own separation
        // truth (the CMYK bake re-separates through IT, not the installed
        // default)
        if _id == 1039 {
            psd.icc_profile = Some(r.b[r.p..data_end].to_vec());
        } else if _id == 1006 {
            // alpha channel names (Pascal strings: u8 char count + ASCII,
            // back-to-back to the block end) — what PS writes for the
            // spot/extra channels (this file carries no 1045)
            psd.spot_names.clear();
            while r.p < data_end {
                let chars = r.b[r.p] as usize;
                r.p += 1;
                if r.p + chars > data_end {
                    break; // garbage guard
                }
                let name = String::from_utf8_lossy(&r.b[r.p..r.p + chars]).to_string();
                r.p += chars;
                if !name.is_empty() {
                    psd.spot_names.push(name);
                }
            }
            r.p = data_end;
        }
        r.p = data_end;
    }
}

fn read_layer_and_mask(r: &mut Reader, end: usize, psd: &mut Psd, skip_pixels: bool) {
    // layer info section
    if r.left_in(end) < 4 {
        return;
    }
    let li_end = r.section(true, r.large);
    if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("layer-info section end {li_end}"); }
    
    if li_end > r.p {
        read_layer_info_body(r, li_end, psd, skip_pixels, false);
    }
    // the global layer mask info rides between the layer info and the
    // file-level additional info — but some writers OMIT it entirely, and
    // its length width is PSB-ambiguous. Pick the interpretation that lands
    // the additional info on its signature: (a) mask absent — the additional
    // info starts right here; (b) mask present, 8-byte length; (c) 4-byte
    // length; (d) bounded forward scan.
    if r.left_in(end) >= 12 && r.valid_sig_at(r.p) {
        // (a) no global mask — already at the additional info
    } else if r.left_in(end) >= 4 {
        // (b)/(c): mask present, and its length width is ambiguous — a real
        // 消除星星 psb writes a 4-byte length where the 8-byte reading takes
        // the mask's own content as the high word and hard-fails. Keep the
        // interpretation that lands the additional info on its signature;
        // (d) bounded scan otherwise (the junk region can be large).
        let saved = r.p;
        let mut landed = false;
        for eight in [r.large, false] {
            let probe = r.p;
            if r.left_in(end) >= 8 {
                let hi = r.u32() as usize;
                if hi == 0 {
                    let lo = r.u32() as usize;
                    let glm_end = (probe + 8 + lo).min(end);
                    if glm_end + 12 <= end && r.valid_sig_at(glm_end) {
                        r.p = glm_end;
                        landed = true;
                    }
                }
            }
            if landed { break; }
            r.p = probe;
        }
        if !landed {
            r.p = saved;
            let limit = (r.p + 8_388_608).min(end.saturating_sub(12));
            while r.p < limit && !r.valid_sig_at(r.p) {
                r.skip(1);
            }
        }
    }
    // file-level additional info: deep documents (16/32-bit) keep an EMPTY
    // main layer info and carry the real records in an 'Lr16'/'Lr32' block —
    // ag-psd's handlers re-run readLayerInfo into the same children
    if std::env::var("COMPO_PAT_DEBUG").is_ok() {
        eprintln!("file-level info walk: p={} end={} left={}", r.p, end, r.left_in(end));
    }
    while r.left_in(end) >= 12 {
        while r.left_in(end) > 0 && r.b.get(r.p) == Some(&0) {
            r.skip(1);
        }
        if r.left_in(end) < 12 || !r.valid_sig_at(r.p) {
            if std::env::var("COMPO_PAT_DEBUG").is_ok() {
                let hex: Vec<String> = r.b[r.p..(r.p + 12).min(r.b.len())].iter().map(|b| format!("{:02x}", b)).collect();
                eprintln!("walk break at p={}: {} | left={}", r.p, hex.join(" "), r.left_in(end));
            }
            break;
        }
        let sig = r.sig();
        let key = r.sig();
        if std::env::var("COMPO_PAT_DEBUG").is_ok() {
            eprintln!("file-level info key: {} (p={} left={})", key, r.p, r.left_in(end));
        }
        let four = r.u32() as usize;
        let eight = sig == "8B64" || (r.large && large_additional_key(&key));
        let mut len = if eight {
            if four != 0 {
                if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("guard: file-level info '{}' four {four} at {}", key, r.p); }
                fail("PSD: sizes larger than 4GB are not supported");
            }
            r.u32() as usize
        } else {
            four
        };
        if len % 2 == 1 {
            len += 1;
        }
        let block_end = (r.p + len).min(end);
        if key == "Lr16" || key == "Lr32" {
            read_layer_info_body(r, block_end, psd, skip_pixels, true);
        } else if key == "lnk2" || key == "lnkD" || key == "lnkE" {
            // embedded smart objects live at the FILE level (ag-psd's
            // additionalInfo) — the layer-level lnk2 arm never fires here
            read_linked_files(r, block_end, psd);
        } else if key == "Patt" || key == "Pat2" || key == "Pat3" {
            // patterns ride the FILE-level additional info too (PSB saves
            // them here; the layer-level arm never fires for them)
            while r.left_in(block_end) > 8 {
                match read_pattern(r) {
                    Some(p) => psd_patterns_push(p),
                    None => break,
                }
            }
        }
        r.p = block_end;
    }
    r.p = end;
}

/// ag-psd largeAdditionalInfoKeys — the 8-byte-length keys inside a
/// large document (some lack the 8B64 signature even then).
fn large_additional_key(key: &str) -> bool {
    matches!(key, "LMsk" | "Lr16" | "Lr32" | "Layr" | "Mt16" | "Mt32" | "Mtrn" | "Alph" | "FMsk" | "lnk2" | "FEid" | "FXid" | "PxSD" | "cinf")
}

/// The layer-info section body: count, records, channel data, pixel decode,
/// tree assembly. Shared by the main section and the nested Lr16/Lr32
/// content. `nested` prepends the assembled tree to the existing children
/// (ag-psd's stack unshifts against the live psd).
fn read_layer_info_body(r: &mut Reader, li_end: usize, psd: &mut Psd, skip_pixels: bool, nested: bool) {
    if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("layer-info body: nested {nested} li_end {li_end} start {}", r.p); }
    let mut layer_count = r.i16() as i32;
    if layer_count < 0 {
        r.global_alpha = true;
        layer_count = -layer_count;
    }
    let mut raw: Vec<RawLayer> = Vec::with_capacity(layer_count as usize);
    for i in 0..layer_count {
        raw.push(read_layer_record(r, psd));
    }
    if !skip_pixels {
        for rl in raw.iter_mut() {
                read_layer_channels(r, rl, psd);
        }
    } else {
        // still must consume the channel bytes to keep offsets right
        for rl in raw.iter_mut() {
            for ch in rl.channels.iter_mut() {
                r.skip(ch.length);
            }
        }
    }
    // the section boundary is the truth — a real 消除星星 psb leaves the
    // channel walk a few bytes short of it, and the global-mask read that
    // follows lands mid-RLE without this (ag-psd skips its section
    // leftover the same way)
    r.p = li_end;
    // decode pixels per layer (ag-psd decodeLayerImageData)
    if !skip_pixels {
        for rl in raw.iter_mut() {
            decode_layer_pixels(rl, psd);
        }
    }
    // assemble the tree: file order is bottom-to-top with the group's
    // BOUNDING divider before its children and its OPEN record after them
    // (verified against ag-psd's writer) — a forward accumulator stack
    // reproduces ag-psd's reverse-unshift result
    let mut root = assemble_tree(raw);
    if nested {
        root.extend(psd.children.drain(..));
    }
    psd.children = root;
}

fn assemble_tree(raw: Vec<RawLayer>) -> Vec<PsdLayer> {
    let mut root: Vec<PsdLayer> = Vec::new();
    let mut stack: Vec<Vec<PsdLayer>> = Vec::new();
    for rl in raw {
        let t = rl.record.divider_type;
        if t == 3 {
            stack.push(Vec::new());
            continue;
        }
        let is_group = t == 1 || t == 2;
        let mut l = rl.record;
        if is_group {
            l.children = Some(stack.pop().unwrap_or_default());
            l.opened = t == 1;
        }
        match stack.last_mut() {
            Some(frame) => frame.push(l),
            None => root.push(l),
        }
    }
    root
}

fn layer_name_for_dbg(_psd: &Psd) -> Option<String> {
    std::env::var("COMPO_PSD_DBG_NAME").ok()
}

fn read_layer_record(r: &mut Reader, psd: &Psd) -> RawLayer {
    let top = r.i32();
    let left = r.i32();
    let bottom = r.i32();
    let right = r.i32();
    let width = (right - left).max(0) as usize;
    let height = (bottom - top).max(0) as usize;
    let max_side = if r.large { 300000 } else { 30000 };
    if width > max_side || height > max_side {
        fail("PSD: invalid layer size");
    }
    let channel_count = r.u16() as usize;
    let mut channels = Vec::with_capacity(channel_count);
    for _ in 0..channel_count {
        let id = r.i16();
        let mut length = r.u32() as usize;
        if r.large {
            if length != 0 {
                if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("guard: record channel table hi={} at {}", length, r.p); }
                fail("PSD: sizes larger than 4GB are not supported");
            }
            length = r.u32() as usize;
        }
        channels.push(ChannelData { id, compression: 0, data: vec![], length });
    }
    let sig = r.sig();
    if sig != "8BIM" && sig != "8B64" {
        fail(&format!("PSD: invalid blend-mode signature '{sig}'"));
    }
    if std::env::var("COMPO_PSD_DBG").is_ok() {
        eprintln!("record top {top} left {left} bottom {bottom} right {right} ch {channel_count} at {}", r.p);
    }
    let blend_sig = r.sig();
    let blend_mode = to_blend_mode(&blend_sig).unwrap_or_else(|| fail(&format!("PSD: invalid blend mode '{blend_sig}'"))).to_string();
    let opacity = r.u8() as f64 / 255.0;
    let clipping = r.u8() == 1;
    let flags = r.u8();
    let hidden = (flags & 0x02) != 0;
    if std::env::var("COMPO_PSD_DBG").is_ok() && top == 0 && left == 0 && bottom == 1195 {
        eprintln!("flags debug: rect 0,0,1195,1000 opacity {opacity} clipping {clipping} flags {flags:#04x} at {}", r.p);
    }
    r.skip(1);
    // extra data section
    let extra_end = r.section(true, false);
    
    // layer mask data
    let mut mask: Option<LayerMask> = None;
    {
        let mend = r.section(true, false);
        if r.left_in(mend) > 0 {
            let mut m = LayerMask {
                top: r.i32(), left: r.i32(), bottom: r.i32(), right: r.i32(),
                default_color: 0, disabled: false,
                canvas: None,
            };
            let mw = (m.right - m.left).max(0) as usize;
            let mh = (m.bottom - m.top).max(0) as usize;
            if mw > max_side || mh > max_side {
                fail("PSD: invalid layer mask size");
            }
            m.default_color = r.u8();
            let mflags = r.u8();
            m.disabled = (mflags & 2) != 0;
            if std::env::var("COMPO_PSD_DBG").is_ok() && layer_name_for_dbg(psd).map(|n| n.contains("矩形 5")).unwrap_or(false) {
                eprintln!("mask section: rect {} {} {} {} default {} flags {mflags:#04x} left_in {}", m.top, m.left, m.bottom, m.right, m.default_color, r.left_in(mend));
            }
            if r.left_in(mend) >= 18 {
                // real mask: flags + defaultColor + rect (unused downstream)
                r.skip(2 + 16);
            }
            if mflags & 0x10 != 0 {
                let params = r.u8();
                if params & 1 != 0 {
                    r.u8();
                }
                if params & 2 != 0 {
                    r.f64();
                }
                if params & 4 != 0 {
                    r.u8();
                }
                if params & 8 != 0 {
                    r.f64();
                }
            }
            mask = Some(m);
        }
        r.p = mend;
    }
    // blending ranges: composite gray src/dst (8 bytes), followed by per-channel pairs
    let mut blending_ranges: Option<BlendingRanges> = None;
    {
        let bend = r.section(true, false);
        if r.p + 8 <= bend {
            let mut read4 = |r: &mut Reader| [r.u8(), r.u8(), r.u8(), r.u8()];
            let gray_src = read4(r);
            let gray_dst = read4(r);
            let mut channels = Vec::new();
            while r.p + 8 <= bend {
                let src = read4(r);
                let dst = read4(r);
                channels.push((src, dst));
            }
            blending_ranges = Some(BlendingRanges { gray_src, gray_dst, channels });
        }
        r.p = bend;
    }
    // Pascal name (padded to 4, sometimes not)
    let short_name = r.pascal(4);
    // ag-psd's fix: scan forward to the next valid signature
    while r.left_in(extra_end) > 4 && !r.valid_sig_at(r.p) {
        r.p += 1;
    }
        let mut layer = PsdLayer {
        name: short_name,
        left, top, right, bottom,
        blend_mode,
        opacity,
        clipping,
        hidden,
        ..Default::default()
    };
    layer.mask = mask;
    layer.blending_ranges = blending_ranges;
    // additional layer info blocks
    while r.left_in(extra_end) >= 12 {
        let sig = r.sig();
        if sig != "8BIM" && sig != "8B64" {
            break;
        }
        let key = r.sig();
        let four = r.u32() as usize;
        let key_is_len = matches!(key.as_str(), "LMsk" | "Lr16" | "Lr32" | "Layr" | "Mt16" | "Mt32" | "Mtrn" | "Alph" | "FMsk" | "lnk2" | "FEid" | "FXid" | "PxSD" | "cinf");
        let mut len = if key_is_len {
            // the 8-byte form is [hi][lo]: hi must be 0, lo carries the length
            if four != 0 {
                if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("guard: layer info '{}' four {four} at {}", key, r.p); }
                fail("PSD: sizes larger than 4GB are not supported");
            }
            r.u32() as usize
        } else {
            four
        };
        if len % 2 == 1 {
            len += 1;
        }
        let data_end = (r.p + len).min(extra_end);
        read_info_block(&key, r, data_end, &mut layer, psd);
        r.p = data_end;
    }
    r.p = extra_end;
    // ISSUES #9: resolve the vscg-carried shape fill now that the whole
    // block walk has run (the vector mask may parse AFTER the vscg block)
    // — only simple classified shapes; boolean combos keep the fallback
    if layer.vector_fill.is_none()
        && layer.vector_mask.as_ref().and_then(|vm| classify_shape_geometry(&vm.paths)).is_some()
    {
        layer.vector_fill = layer.pending_shape_fill.take();
    }
    RawLayer { record: layer, channels }
}

fn read_info_block(key: &str, r: &mut Reader, end: usize, layer: &mut PsdLayer, psd: &Psd) {
    if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("info block {key} at {} end {end}", r.p); }
    match key {
        "luni" => {
            layer.name = r.unicode();
        }
        "lsct" | "lsdk" => {
            let t = r.u32();
            layer.divider_type = t;
            if r.left_in(end) >= 4 {
                let sig = r.sig();
                if sig == "8BIM" {
                    // ag-psd: toBlendMode[key] overrides whenever a key exists
                    // ('pass' → "pass through", 'norm' → "normal")
                    let k = r.sig();
                    if let Some(m) = to_blend_mode(&k) {
                        layer.blend_mode = m.to_string();
                    }
                }
            }
        }
        "SoLd" | "SoLE" => {
            layer.sold = Some(r.b[r.p..end].to_vec());
        }
        "iOpa" => {
            let f = r.u8() as f64 / 255.0;
            if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("iOpa '{}': fill_opacity {f}", layer.name); }
            layer.fill_opacity = Some(f);
        }
        "lfx2" => {
            if r.u32() != 0 {
                // ag-psd throws; swallowed → effects stay as lrFX set them
                return;
            }
            let desc = info::read_version_and_descriptor(r);
            layer.effects = Some(info::parse_effects(&desc));
        }
        "lmfx" => {
            let _version = r.u32();
            let desc = info::read_version_and_descriptor(r);
            layer.effects = Some(info::parse_effects(&desc));
        }
        "lrFX" => {
            if layer.effects.is_none() {
                if let Some(e) = info::read_effects(r) {
                    layer.effects = Some(e);
                }
            }
        }
        "TySh" => {
            if r.i16() != 1 {
                fail("PSD: invalid TySh version");
            }
            let mut t = TextLayer::default();
            for i in 0..6 {
                t.transform[i] = r.f64();
            }
            if r.i16() != 50 {
                fail("PSD: invalid TySh text version");
            }
            let text_desc = info::read_version_and_descriptor(r);
            if r.i16() != 1 {
                fail("PSD: invalid TySh warp version");
            }
            let _warp = info::read_version_and_descriptor(r);
            t.left = r.f32() as f64;
            t.top = r.f32() as f64;
            t.right = r.f32() as f64;
            t.bottom = r.f32() as f64;
            if let Some(Desc::Text(txt)) = text_desc.get("Txt ") {
                t.text = txt.replace('\r', "\n");
            }
            if let Some(Desc::Raw(ed)) = text_desc.get("EngineData") {
                let parsed = info::parse_ed(ed);
                info::decode_text_fields(&parsed, &mut t);
            }
            layer.text = Some(t);
        }
        "SoCo" => {
            let desc = info::read_version_and_descriptor(r);
            if let Some(clr) = desc.get("Clr ") {
                layer.vector_fill = Some(VectorFill::Color { color: info::parse_color(clr) });
            }
        }
        "GdFl" => {
            let desc = info::read_version_and_descriptor(r);
            layer.vector_fill = Some(vector_fill_from_gradient(&desc));
        }
        "PtFl" => {
            let desc = info::read_version_and_descriptor(r);
            if let Some(p) = desc.obj("Ptrn") {
                layer.vector_fill = Some(VectorFill::Pattern {
                    pattern_id: p.text("Idnt").unwrap_or("").to_string(),
                    scale: desc.get("Scl ").map(|v| match v {
                        Desc::UnitFloat(_, val) => *val * 100.0,
                        Desc::Float(f) => *f,
                        _ => 100.0,
                    }).unwrap_or(100.0),
                });
            }
        }
        "vstk" => {
            let desc = info::read_version_and_descriptor(r);
            let st = parse_vector_stroke(&desc);
            if std::env::var("COMPO_PSD_DBG").is_ok() {
                eprintln!(
                    "vstk '{}': enabled {} width {:.2} align {} opacity {:.2} content {}",
                    layer.name, st.enabled, st.width, st.alignment, st.opacity,
                    match &st.content {
                        Some(VectorFill::Color { color }) => format!("solid {:?}", color.as_ref().map(|c| format!("{c:?}")).unwrap_or_default()),
                        Some(VectorFill::Gradient { stops, pub_style, angle, .. }) => format!("gradient({}, {angle:.0}°, {} stops)", pub_style, stops.len()),
                        Some(VectorFill::Pattern { .. }) => "pattern".to_string(),
                        None => "none".to_string(),
                    }
                );
            }
            // vstk carries only the stroke paint — the shape's FILL rides
            // the vscg arm's geometry-aware promotion below
            layer.vector_stroke = Some(st);
        }
        "vscg" => {
            // the shape's paint when a vector stroke is present (ag-psd maps
            // it to vectorFill the same way — SoCo/GdFl don't fire on these
            // layers). The fill-layer path re-renders the shape live, which
            // replaces the stale cached raster (消除星星's bright bands).
            let ckey = r.sig();
            let desc = info::read_version_and_descriptor(r);
            // geometry-aware promotion (ISSUES #9): the vscg content fill
            // joins the fill-layer path ONLY for the simple classified
            // shapes — boolean path combos keep the pixel fallback (the
            // 消除星星 lesson above)
            layer.pending_shape_fill = parse_vector_content(&desc);
        }
        "vmsk" | "vsms" => {
            if r.u32() != 3 {
                fail("PSD: invalid vmsk version");
            }
            let flags = r.u32();
            let disable = (flags & 4) != 0;
            let vm = info::read_vector_mask(r, psd.width, psd.height, end);
            if std::env::var("COMPO_PSD_DBG").is_ok() && (layer.name.contains("矩形 10") || layer.name.contains("mask1") || layer.name.contains("矩形 5")) {
                for p in &vm.paths {
                    let xs: Vec<f64> = p.knots.iter().flat_map(|k| k.points.iter().map(|pt| pt.0)).collect();
                    let ys: Vec<f64> = p.knots.iter().flat_map(|k| k.points.iter().map(|pt| pt.1)).collect();
                    eprintln!(
                        "vmsk '{}': invert {} disable {} | {} paths, this one {} knots op {:?} bbox x {:?} y {:?}",
                        layer.name, flags & 1 != 0, disable, vm.paths.len(), p.knots.len(), p.operation,
                        if xs.is_empty() { None } else { Some((xs.iter().cloned().fold(f64::INFINITY, f64::min), xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max))) },
                        if ys.is_empty() { None } else { Some((ys.iter().cloned().fold(f64::INFINITY, f64::min), ys.iter().cloned().fold(f64::NEG_INFINITY, f64::max))) },
                    );
                }
            }
            layer.vector_mask = Some(VectorMask { invert: flags & 1 != 0, disable, paths: vm.paths });
        }
        "Patt" | "Pat2" | "Pat3" => {
            while r.left_in(end) > 8 {
                let pat = read_pattern(r);
                match pat {
                    Some(p) => psd_patterns_push(p),
                    None => break,
                }
            }
        }
        "lnk2" | "lnkD" | "lnkE" => {
            read_linked_files(r, end, psd);
        }
        "PlLd" | "SoLd" => {
            let inner_sig = r.sig();
            if inner_sig == "plcL" {
                if r.i32() == 3 {
                    let id = r.pascal(1);
                    let _page = r.i32();
                    let _pages = r.i32();
                    r.i32(); // anti-alias policy
                    let _placed_type = r.i32();
                    let mut transform = [0.0f64; 8];
                    for i in 0..8 {
                        transform[i] = r.f64();
                    }
                    let warp_version = r.i32();
                    if warp_version == 0 {
                        let _warp = info::read_version_and_descriptor(r);
                    }
                    layer.placed_layer = Some(PlacedLayer { id, placed: String::new(), transform, filter_mask_enabled: false });
                }
            } else if inner_sig == "soLD" {
                // the descriptor form (CS3+): Idnt/placed GUIDs + the filterFX
                // block carries maskEnabled
                let version = r.i32();
                if version != 4 && version != 5 {
                    fail("PSD: invalid SoLd version");
                }
                let desc = info::read_version_and_descriptor(r);
                let mut transform = [0.0f64; 8];
                if let Some(Desc::List(l)) = desc.get("Trnf") {
                    for (i, v) in l.iter().take(8).enumerate() {
                        transform[i] = match v {
                            Desc::Float(f) => *f,
                            Desc::Int(n) => f64::from(*n),
                            _ => 0.0,
                        };
                    }
                }
                layer.placed_layer = Some(PlacedLayer {
                    id: desc.text("Idnt").unwrap_or_default().to_string(),
                    placed: desc.text("placed").unwrap_or_default().to_string(),
                    transform,
                    // parseFilterFX: maskEnabled = filterFX.filterMaskEnable
                    filter_mask_enabled: desc.obj("filterFX").map(|f| f.boolean("filterMaskEnable")).unwrap_or(false),
                });
            }
        }
        "CgEd" => {
            // CS3+ modern correction: replaces brit's raw legacy values
            // (ag-psd's CgEd handler — brit only fills in when no adjustment
            // exists yet, so stream order resolves to CgEd winning)
            let desc = info::read_version_and_descriptor(r);
            let int_of = |k: &str| desc.get(k).and_then(|v| match v {
                Desc::Int(i) => Some(*i as i32),
                _ => None,
            }).unwrap_or(0);
            if int_of("Vrsn") != 1 {
                fail("PSD: invalid CgEd version");
            }
            if desc.get("presetFileName").is_none()
                && desc.get("curvesPresetFileName").is_none()
                && desc.get("mixerPresetFileName").is_none()
            {
                let mut adj = Adjustment::default();
                adj.kind = "brightness/contrast".into();
                adj.brightness = int_of("Brgh");
                adj.contrast = int_of("Cntr");
                adj.use_legacy = desc.boolean("useLegacy");
                layer.adjustment = Some(adj);
            }
        }
        "brit" | "levl" | "curv" | "expA" | "vibA" | "hue2" | "blnc" | "blwh" | "phfl"
        | "mixr" | "clrL" | "nvrt" | "post" | "thrs" | "grdm" | "selc" => {
            let adj = info::read_adjustment(key, r, end);
            if layer.adjustment.is_none() || key != "brit" {
                layer.adjustment = Some(adj);
            }
        }
        _ => {} // everything else the conversion ignores
    }
}

// patterns/linked files attach to the document — the reader threads them
// through thread-locals because the info-block walk holds &mut PsdLayer
use std::cell::RefCell;
thread_local! {
    static PATTERNS: RefCell<Vec<Pattern>> = const { RefCell::new(Vec::new()) };
    static LINKED: RefCell<Vec<LinkedFile>> = const { RefCell::new(Vec::new()) };
}

fn psd_patterns_push(p: Pattern) {
    PATTERNS.with(|ps| ps.borrow_mut().push(p));
}

pub fn take_patterns() -> Vec<Pattern> {
    PATTERNS.with(|ps| std::mem::take(&mut *ps.borrow_mut()))
}

pub fn take_linked() -> Vec<LinkedFile> {
    LINKED.with(|ls| std::mem::take(&mut *ls.borrow_mut()))
}

// ------------------------------------------------------ smart filter masks

/// psd-planes.ts readFilterEffectMasks — the file-level 'FEid' blocks carry
/// each smart object's filter mask (the trailing "extra" plane, keyed by the
/// object's GUID). A byte scan for the signature is the robust locator; each
/// hit is structurally validated before use.
pub fn read_filter_effect_masks(buf: &[u8]) -> Vec<FilterMask> {
    let mut out = Vec::new();
    let mut p = 0usize;
    loop {
        let Some(hit) = find_bytes(buf, p, b"FEid") else { break };
        if hit < 4 || hit + 8 > buf.len() {
            break;
        }
        let sig = &buf[hit - 4..hit];
        if sig != b"8BIM" && sig != b"8B64" {
            p = hit + 1;
            continue;
        }
        if let Some(m) = read_one_filter_effect(buf, hit - 4) {
            out.push(m);
        }
        p = hit + 4;
    }
    out
}

fn find_bytes(buf: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    (from..buf.len().saturating_sub(needle.len()) + 1).find(|&i| &buf[i..i + needle.len()] == needle)
}

/// Bounds-checked big-endian cursor over the FEid block.
struct FeidR<'a> {
    b: &'a [u8],
    p: usize,
}

impl FeidR<'_> {
    fn u8(&mut self) -> Option<u8> {
        let v = *self.b.get(self.p)?;
        self.p += 1;
        Some(v)
    }
    fn u16(&mut self) -> Option<u16> {
        let s = self.b.get(self.p..self.p + 2)?;
        self.p += 2;
        Some(u16::from_be_bytes([s[0], s[1]]))
    }
    fn u32(&mut self) -> Option<u32> {
        let s = self.b.get(self.p..self.p + 4)?;
        self.p += 4;
        Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
    }
    fn i32(&mut self) -> Option<i32> {
        self.u32().map(|v| v as i32)
    }
    fn u64(&mut self) -> Option<u64> {
        let s = self.b.get(self.p..self.p + 8)?;
        self.p += 8;
        Some(u64::from_be_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
    }
    fn skip(&mut self, n: usize) -> Option<()> {
        if self.p + n <= self.b.len() {
            self.p += n;
            Some(())
        } else {
            None
        }
    }
}

/// psd-planes.ts readOneFilterEffect.
fn read_one_filter_effect(buf: &[u8], base: usize) -> Option<FilterMask> {
    let mut r = FeidR { b: buf, p: base + 12 };
    let version = r.u32()?;
    if !(1..=3).contains(&version) {
        return None;
    }
    // one length-prefixed item per smart object (u64, padded to 4)
    let item_len = r.u64()?;
    if item_len == 0 || r.p + item_len as usize > buf.len() + 8 {
        return None;
    }
    let item_end = r.p + item_len as usize;
    let uuid_len = r.u8()?;
    if uuid_len > 64 {
        return None;
    }
    let uuid_bytes = r.b.get(r.p..r.p + uuid_len as usize)?;
    r.p += uuid_len as usize;
    let uuid = String::from_utf8_lossy(uuid_bytes).to_string();
    let item_version = r.u32()?;
    if item_version > 1 {
        return None;
    }
    let _body_len = r.u64()?;
    let top = r.i32()?;
    let left = r.i32()?;
    let bottom = r.i32()?;
    let right = r.i32()?;
    let depth = r.u32()?;
    let max_channels = r.u32()?;
    let w = (right - left).max(0) as usize;
    let h = (bottom - top).max(0) as usize;
    if depth != 8 || w == 0 || h == 0 || w > 300000 || h > 300000 || max_channels > 56 {
        return None;
    }
    // (maxChannels + 2) channel slots: 0..2 hold the RGB PREVIEW of the
    // filtered result; the mask is the trailing "extra" plane
    let mut decode = |r: &mut FeidR| -> Option<Vec<u8>> {
        let compression = r.u16()?;
        if compression == 0 {
            let s = r.b.get(r.p..r.p + w * h)?;
            r.p += w * h;
            return Some(s.to_vec());
        }
        if compression != 1 {
            return None;
        }
        let mut total = 0usize;
        let mut counts = Vec::with_capacity(h);
        for _ in 0..h {
            let c = r.u16()? as usize;
            total += c;
            counts.push(c);
        }
        let mut o = vec![0u8; w * h];
        let mut p = r.p;
        for (y, clen) in counts.iter().enumerate() {
            let mut x = 0usize;
            let row_end = p + *clen;
            while x < w && p < row_end {
                let b = *buf.get(p)?;
                p += 1;
                if b < 128 {
                    for _ in 0..=u32::from(b) {
                        if x < w {
                            o[y * w + x] = *buf.get(p)?;
                            p += 1;
                            x += 1;
                        }
                    }
                } else if b > 128 {
                    let v = *buf.get(p)?;
                    p += 1;
                    for _ in 0..=(255 - u32::from(b)) {
                        if x < w {
                            o[y * w + x] = v;
                            x += 1;
                        }
                    }
                }
            }
            p = row_end;
        }
        r.p += total;
        Some(o)
    };
    for _ in 0..max_channels + 2 {
        let written = r.u32()?;
        if written == 0 {
            continue;
        }
        let clen = r.u64()?;
        let cend = r.p + clen as usize;
        let _ = decode(&mut r); // preview channels are skipped
        r.p = cend;
    }
    if r.p >= item_end {
        return None;
    }
    let extra_written = r.u8()?;
    if extra_written == 0 {
        return None;
    }
    r.skip(16)?; // extra rect (same size as the item rect)
    let _elen = r.u64()?;
    let plane = decode(&mut r)?;
    let nonzero = plane.iter().filter(|&&v| v > 8).count();
    if nonzero == 0 {
        return None; // Photoshop writes empty extras when there is no mask
    }
    Some(FilterMask { uuid, left, top, width: w, height: h, plane })
}

/// psd.ts applySmartFilterMasks: Photoshop stores the layer's pixels ALREADY
/// FILTERED and keeps the smart object's ORIGINAL in the embedded linked
/// file (8BPB); the FEid mask says where the filter applied — mix the
/// original back in under the mask (corpus-measured to 1/255).
pub fn apply_smart_filter_masks(psd: &mut Psd, raw: &[u8]) {
    if psd.linked_files.is_empty() {
        return;
    }
    // with one linked file per masked object the pairing is unambiguous
    let Some(linked) = psd.linked_files.iter().find(|f| f.file_type == "8BPB" && !f.data.is_empty()) else {
        return;
    };
    // our parse exits the process on malformed input (the TS port try/catches)
    // — the 8BPS/v2 header check is the cheap guard before committing
    if linked.data.len() < 26 || linked.data[0..4] != *b"8BPS" {
        return;
    }
    let inner = parse(&linked.data, false);
    let Some(original) = inner.children.iter().find(|l| l.canvas.is_some()) else {
        return;
    };
    let Some(Pixels::U8 { w: ow, h: oh, data: o }) = &original.canvas else {
        return;
    };
    let masks = read_filter_effect_masks(raw);
    if std::env::var("COMPO_PSD_DBG").is_ok() {
        eprintln!("filter masks: {} found, uuids {:?}", masks.len(), masks.iter().map(|m| m.uuid.as_str()).collect::<Vec<_>>());
    }
    if masks.is_empty() {
        return;
    }
    apply_mask_walk(&mut psd.children, &masks, o, *ow, *oh);
}

fn apply_mask_walk(children: &mut [PsdLayer], masks: &[FilterMask], o: &[u8], ow: usize, oh: usize) {
    for l in children.iter_mut() {
        if let Some(kids) = l.children.as_mut() {
            apply_mask_walk(kids, masks, o, ow, oh);
            continue;
        }
        let (guid, enabled) = match &l.placed_layer {
            Some(p) => (p.placed.clone(), p.filter_mask_enabled),
            None => continue,
        };
        if !enabled || guid.is_empty() {
            continue;
        }
        let Some(Pixels::U8 { w, h, data: d }) = &mut l.canvas else {
            continue;
        };
        let Some(mask) = masks.iter().find(|m| m.uuid == guid) else {
            continue;
        };
        // the smart object's content may differ in size from the layer rect —
        // nearest-sample into place
        for y in 0..*h {
            let my = y as i64 - i64::from(mask.top);
            let sy: i64 = if (y as i64) < oh as i64 { y as i64 } else { -1 };
            for x in 0..*w {
                let i = (y * *w + x) * 4;
                let mx = x as i64 - i64::from(mask.left);
                let m = if mx >= 0 && my >= 0 && (mx as usize) < mask.width && (my as usize) < mask.height {
                    f64::from(mask.plane[my as usize * mask.width + mx as usize]) / 255.0
                } else {
                    1.0
                };
                if m >= 1.0 {
                    continue;
                }
                if sy < 0 || x as i64 >= ow as i64 {
                    continue;
                }
                let j = (sy as usize * ow + x) * 4;
                let la = f64::from(d[i + 3]) / 255.0;
                let oa = f64::from(o[j + 3]) / 255.0;
                let ma = la * m + oa * (1.0 - m);
                if ma <= 0.0 {
                    d[i + 3] = 0;
                    continue;
                }
                for (c, slot) in d[i..i + 3].iter_mut().enumerate() {
                    *slot = ((f64::from(*slot) * la * m + f64::from(o[j + c]) * oa * (1.0 - m)) / ma)
                        .round()
                        .clamp(0.0, 255.0) as u8;
                }
                d[i + 3] = (ma * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

fn read_pattern(r: &mut Reader) -> Option<Pattern> {
    let mut length = r.u32() as usize;
    while length % 4 != 0 {
        length += 1;
    }
    let end = r.p + length;
    if r.u32() != 1 {
        return None; // invalid pattern version
    }
    let color_mode = r.u32();
    if color_mode != 3 && color_mode != 1 && color_mode != 2 {
        return None;
    }
    let _x = r.i16();
    let _y = r.i16();
    let name = r.unicode();
    let id = r.pascal(1);
    if std::env::var("COMPO_PAT_DEBUG").is_ok() {
        eprintln!("read_pattern: ver-ok name={} id={} color_mode={}", name, id, color_mode);
    }
    if color_mode == 2 {
        r.skip(256 * 3 + 4);
    }
    if r.u32() != 3 {
        return None;
    }
    let _ = r.u32(); // length
    let top = r.u32();
    let left = r.u32();
    let bottom = r.u32();
    let right = r.u32();
    let channels_count = r.u32() as usize;
    let width = (right - left) as usize;
    let height = (bottom - top) as usize;
    let mut data = vec![0u8; width * height * 4];
    for i in (3..data.len()).step_by(4) {
        data[i] = 255;
    }
    for ch in 0..channels_count + 2 {
        let has = r.u32();
        if has == 0 {
            continue;
        }
        let plen = r.u32() as usize;
        let _depth = r.u32();
        let ctop = r.u32();
        let cleft = r.u32();
        let cbottom = r.u32();
        let cright = r.u32();
        let _depth2 = r.u16();
        let compression = r.u8();
        let data_len = plen.saturating_sub(4 + 16 + 2 + 1);
        let cdata = r.bytes(data_len).to_vec();
        if cdata.is_empty() {
            continue;
        }
        let cw = (cright - cleft) as usize;
        let chh = (cbottom - ctop) as usize;
        let ox = (cleft - left) as usize;
        let oy = (ctop - top) as usize;
        let plane: Vec<u8> = match compression {
            0 => cdata,
            1 => {
                let mut mr = Reader::new(&cdata);
                let mut lengths = vec![0usize; chh];
                for l in lengths.iter_mut() {
                    *l = mr.u16() as usize;
                }
                let mut out = vec![0u8; cw * chh];
                for (y, l) in lengths.iter().enumerate() {
                    let row = mr.bytes(*l);
                    rle_row(row, &mut out[y * cw..(y + 1) * cw]);
                }
                out
            }
            _ => continue,
        };
        // channel ch (0=R,1=G,2=B,3=A) into the RGBA tile
        let slot = match (color_mode, ch) {
            (3, 0..=2) => ch as usize,
            (3, _) if ch == channels_count => 3, // alpha channel comes last
            (1, 0) => 0,                         // gray → R,G,B
            (1, 1) => 3,                         // alpha
            _ => continue,
        };
        for y in 0..chh.min(height - oy.min(height)) {
            for x in 0..cw.min(width - ox.min(width)) {
                let s = y * cw + x;
                let d = ((oy + y) * width + ox + x) * 4 + slot;
                if d + 3 < data.len() {
                    if slot < 3 && color_mode == 1 {
                        data[d] = plane[s];
                        data[d + 1] = plane[s];
                        data[d + 2] = plane[s];
                    } else {
                        data[d] = plane[s];
                    }
                }
            }
        }
    }
    r.p = end;
    Some(Pattern { id, name, color_mode, top, left, bottom, right, data })
}

fn rle_row(row: &[u8], out: &mut [u8]) {
    let mut i = 0usize;
    let mut x = 0usize;
    while i < row.len() && x < out.len() {
        let mut header = row[i] as i32;
        if header > 128 {
            i += 1;
            let value = *row.get(i).unwrap_or(&0);
            header = 256i32 - header as i32;
            for _ in 0..=header as usize {
                if x < out.len() {
                    out[x] = value;
                    x += 1;
                }
            }
            i += 1;
        } else if header < 128 {
            for _ in 0..=header as usize {
                if x < out.len() {
                    out[x] = *row.get(i + 1).unwrap_or(&0);
                    x += 1;
                }
                i += 1;
            }
            i += 1;
        } else {
            i += 1;
        }
    }
}

fn read_linked_files(r: &mut Reader, end: usize, _psd: &Psd) {
    while r.left_in(end) > 8 {
        let size = r.u64_len();
        let start = r.p;
        let kind = r.sig();
        let version = r.i32();
        let id = r.pascal(1);
        let name = r.unicode();
        let file_type = r.sig().trim().to_string();
        let _creator = r.sig().trim().to_string();
        let data_size = r.u64_len();
        let has_desc = r.u8();
        if has_desc != 0 {
            let _ = info::read_version_and_descriptor(r);
        }
        if kind == "liFE" {
            let _ = info::read_version_and_descriptor(r);
            if version > 3 {
                r.skip(8 + 8); // date fields
                r.f64();
            }
        }
        let _file_size = if kind == "liFE" { r.u64_len() } else { 0 };
        if kind == "liFA" {
            r.skip(8);
        }
        let data = if kind == "liFD" {
            r.bytes(data_size).to_vec()
        } else {
            vec![]
        };
        if version >= 5 {
            let _ = r.unicode();
        }
        if version >= 6 {
            r.f64();
        }
        if version >= 7 {
            r.u8();
        }
        if kind == "liFE" && version == 2 {
            let _ = r.bytes(_file_size);
        }
        LINKED.with(|ls| ls.borrow_mut().push(LinkedFile { id, name, kind: kind.clone(), file_type, data, version }));
        let mut sz = size;
        while sz % 4 != 0 {
            sz += 1;
        }
        r.p = start + sz;
    }
}

/// ag-psd's strokeStyleLineAlignment enum: centreF/insF/outF.
fn stroke_alignment(desc: &DescObj) -> &'static str {
    match desc.get("strokeStyleLineAlignment") {
        Some(Desc::Enum(s)) => {
            let code = s.split_once('.').map(|(_, v)| v).unwrap_or(s);
            match code {
                "insF" => "inside",
                "outF" => "outside",
                _ => "center",
            }
        }
        _ => "center",
    }
}

/// A UnitFloat value (px; Points ride the file's 72dpi baseline = 1pt/1px).
fn unit_value(v: Option<&Desc>) -> f64 {
    match v {
        Some(Desc::UnitFloat(_, val)) => *val,
        Some(Desc::Float(f)) => *f,
        _ => 0.0,
    }
}

fn parse_vector_stroke(desc: &DescObj) -> VectorStroke {
    VectorStroke {
        enabled: desc.boolean("strokeEnabled"),
        fill_enabled: desc.boolean("fillEnabled"),
        width: unit_value(desc.get("strokeStyleLineWidth")),
        alignment: stroke_alignment(desc),
        content: desc.obj("strokeStyleContent").and_then(parse_vector_content),
        opacity: desc.get("strokeStyleOpacity").map(|v| match v {
            Desc::UnitFloat(_, val) => *val / 100.0,
            Desc::Float(f) => *f,
            _ => 1.0,
        }).unwrap_or(1.0),
    }
}

/// parseVectorContent: a paint descriptor ('SClr' solid / 'GdFl' gradient /
/// 'PtFl' pattern) as carried by SoCo/GdFl/PtFl and vscg.
/// ISSUES #9's geometry classification: 4 curved anchors = ellipse, 8
/// mixed = roundrect; anything else (boolean path combos, freeform pens)
/// has NO simple shape — the pixel fallback stands (the 消除星星 lesson:
/// the naive fill-layer re-render regressed the real file 21.50 →
/// 65/71/150; the boolean fill needs the orientation-aware pass first).
pub fn classify_shape_geometry(paths: &[BezierPath]) -> Option<&'static str> {
    let p = paths.first()?;
    if p.open {
        return None;
    }
    let n = p.knots.len();
    let curved = p.knots.iter().filter(|k| k.points[0] != k.points[2] || k.points[1] != k.points[2]).count();
    if n == 4 && curved == 4 {
        Some("ellipse")
    } else if n == 8 && curved >= 2 {
        Some("roundrect")
    } else {
        None
    }
}

fn parse_vector_content(desc: &DescObj) -> Option<VectorFill> {
    if desc.get("Clr ").is_some() {
        return Some(VectorFill::Color { color: desc.get("Clr ").and_then(info::parse_color) });
    }
    if desc.get("Grad").is_some() {
        return Some(vector_fill_from_gradient(desc));
    }
    if let Some(p) = desc.obj("Ptrn") {
        return Some(VectorFill::Pattern {
            pattern_id: p.text("Idnt").unwrap_or("").to_string(),
            scale: desc.get("Scl ").map(|v| match v {
                Desc::UnitFloat(_, val) => *val * 100.0,
                Desc::Float(f) => *f,
                _ => 100.0,
            }).unwrap_or(100.0),
        });
    }
    None
}

fn vector_fill_from_gradient(desc: &DescObj) -> VectorFill {
    let angle = desc.get("Angl").map(|v| match v {
        Desc::UnitFloat(_, val) => *val,
        Desc::Float(f) => *f,
        Desc::Int(i) => f64::from(*i),
        _ => 0.0,
    }).unwrap_or(0.0);
    let reverse = desc.boolean("Rvrs");
    let mut stops: Vec<GradientStop> = desc.obj("Grad")
        .and_then(|g| g.list("Clrs"))
        .map(|l| l.iter().filter_map(|s| match s {
            Desc::Desc(s) => Some(GradientStop {
                location: s.get("Lctn").map(|v| match v {
                    // percent-encoded locations (#Prc on 0..100) scale to
                    // 0..1 — the raw value leaked as pos 40.96 and tripped
                    // the schema's pos 0..1 rule
                    Desc::UnitFloat(unit, val) => {
                        if *unit == "percent" { *val / 100.0 } else { *val }
                    }
                    Desc::Float(f) => *f,
                    // vscg carries integer locations on the Intr scale (0..4096)
                    Desc::Int(i) => f64::from(*i) / 4096.0,
                    _ => 0.0,
                }).unwrap_or(0.0),
                midpoint: s.get("Mdt ").map(|v| match v {
                    Desc::UnitFloat(_, val) => *val,
                    Desc::Float(f) => *f,
                    _ => 0.5,
                }).unwrap_or(0.5),
                color: s.get("Clr ").and_then(info::parse_color),
            }),
            _ => None,
        }).collect())
        .unwrap_or_default();
    // psd.ts's fill-layer mapping normalizes locations ≤1 as fractions
    for s in stops.iter_mut() {
        if s.location > 1.0 {
            s.location /= 100.0;
        }
    }
    stops.sort_by(|a, b| a.location.partial_cmp(&b.location).unwrap_or(std::cmp::Ordering::Equal));
    let style = desc.text("Type").unwrap_or("linear").to_string();
    VectorFill::Gradient { angle, reverse, stops, pub_style: style }
}

fn read_layer_channels(r: &mut Reader, rl: &mut RawLayer, psd: &Psd) {
    if std::env::var("COMPO_PSD_DBG").is_ok() { eprintln!("channels for {:?} at {} ({} ch)", rl.record.name.chars().take(12).collect::<String>(), r.p, rl.channels.len()); }
    for ch in rl.channels.iter_mut() {
        let start = r.p;
        if std::env::var("COMPO_PSD_DBG").is_ok() && rl.record.name.contains("矩形 5") { eprintln!("  ch id {} len {} at {}", ch.id, ch.length, start); }
        if ch.length == 1 {
            fail("PSD: invalid channel length");
        }
        if ch.length != 0 {
            ch.compression = r.u16();
            // ag-psd's broken-file recovery: retry shifted by 1, then 3
            if ch.compression > 3 {
                r.p -= 1;
                ch.compression = r.u16();
            }
            if ch.compression > 3 {
                r.p -= 3;
                ch.compression = r.u16();
            }
            if ch.compression > 3 {
                fail(&format!("PSD: invalid compression {}", ch.compression));
            }
            if ch.length > 2 {
                ch.data = r.bytes(ch.length - 2).to_vec();
            }
        }
        r.p = start + ch.length;
    }
    let _ = psd;
}

fn decode_layer_pixels(rl: &mut RawLayer, psd: &Psd) {
    let lw = (rl.record.right - rl.record.left).max(0) as usize;
    let lh = (rl.record.bottom - rl.record.top).max(0) as usize;
    let (mw, mh) = rl.record.mask.as_ref()
        .map(|m| ((m.right - m.left).max(0) as usize, (m.bottom - m.top).max(0) as usize))
        .unwrap_or((0, 0));
    // 8-bit CMYK layers decode through the 5-slot layout then cmykToRgb;
    // 16-bit CMYK converts through the ICC pipeline (ag-psd refuses the
    // depth — psd-planes.ts's walker is the port). Both keep the normalized
    // stored-value planes (1 = paper) for the channel-native bake.
    if psd.color_mode == 4 {
        if psd.bits_per_channel == 32 {
            fail("PSD: 32-bit CMYK layers are not supported");
        }
        let depth = psd.bits_per_channel;
        let mut planes: Vec<Option<Vec<f32>>> = vec![None; 5];
        for ch in &rl.channels {
            if ch.data.is_empty() || lw == 0 || lh == 0 {
                continue;
            }
            let offset = offset_for_channel(ch.id, true) as usize;
            if offset >= 5 {
                continue;
            }
            let mut px = Some(match depth {
                16 => Pixels::U16 { w: lw, h: lh, data: vec![0; lw * lh * 5] },
                _ => Pixels::U8 { w: lw, h: lh, data: vec![0; lw * lh * 5] },
            });
            let mut dr = Reader::new(&ch.data);
            dr.large = psd.large;
            read_channel_into(&mut dr, ch, &mut px, lw, lh, depth, offset, 5);
            let plane: Vec<f32> = match px {
                Some(Pixels::U8 { data, .. }) => (0..lw * lh).map(|i| f32::from(data[i * 5 + offset]) / 255.0).collect(),
                Some(Pixels::U16 { data, .. }) => (0..lw * lh).map(|i| data[i * 5 + offset] as f32 / 65535.0).collect(),
                _ => continue,
            };
            planes[offset] = Some(plane);
        }
        let alpha = planes[4].clone();
        if planes[..4].iter().all(|p| p.is_some()) {
            rl.record.planes = Some(planes[..4].iter().map(|p| p.clone().unwrap()).collect());
        }
        if depth == 16 {
            rl.record.canvas = rl.record.planes.as_ref().map(|p| Pixels::U8 {
                w: lw,
                h: lh,
                data: crate::psd::cmyk::planes_to_rgba8(p, lw, lh, alpha.as_deref()),
            });
        } else {
            rl.record.canvas = decode_cmyk8(&rl.channels, lw, lh);
        }
    } else {
        rl.record.canvas = layer_pixels(psd.color_mode, psd.bits_per_channel, psd.large, &rl.channels, lw, lh, Some((mw, mh)), 0);
        if psd.color_mode == 9 {
            // keep the normalized channel planes — the native bake evaluates
            // adjustments in channel space before the sRGB conversion
            let mut planes: Vec<Option<Vec<f32>>> = vec![None; 3];
            for ch in &rl.channels {
                if ch.id < 0 || ch.id > 2 || lw == 0 || lh == 0 {
                    continue;
                }
                let mut px = Some(create_pixels(psd.bits_per_channel, lw, lh));
                let mut dr = Reader::new(&ch.data);
                dr.large = psd.large;
                read_channel_into(&mut dr, ch, &mut px, lw, lh, psd.bits_per_channel, ch.id as usize, 4);
                let slot = ch.id as usize;
                let plane = match px.as_ref().unwrap() {
                    Pixels::U8 { data, .. } => (0..lw * lh).map(|i| data[i * 4 + slot] as f32 / 255.0).collect::<Vec<f32>>(),
                    Pixels::U16 { data, .. } => (0..lw * lh).map(|i| data[i * 4 + slot] as f32 / 65535.0).collect::<Vec<f32>>(),
                    Pixels::F32 { data, .. } => (0..lw * lh).map(|i| data[i * 4 + slot]).collect::<Vec<f32>>(),
                };
                planes[ch.id as usize] = Some(plane);
            }
            if planes.iter().all(|p| p.is_some()) {
                rl.record.planes = Some(planes.into_iter().map(|p| p.unwrap()).collect());
            }
            fix_lab_pixels(&mut rl.record.canvas);
        }
    }
    if let Some(mask) = rl.record.mask.as_mut() {
        mask.canvas = layer_pixels(psd.color_mode, psd.bits_per_channel, psd.large, &rl.channels, mw, mh, Some((mw, mh)), 1);
    }
}

/// Lab planes land in the RGB slots raw (ag-psd stuffs them unconverted) —
/// run psd-planes.ts labToSrgb (D50 white, Bradford to D65, sRGB gamma), the
/// exact conversion the oracle's planesToCanvas applies to the Lab composite.
/// psd-planes.ts labToSrgb: normalized L/a/b planes (0.5 = neutral) →
/// linear sRGB 0..1 (D50 white, Bradford to D65, sRGB gamma).
pub fn lab_plane_to_srgb(l01: f64, a01: f64, b01: f64) -> (f64, f64, f64) {
    let fy = (l01 * 100.0 + 16.0) / 116.0;
    let fx = fy + ((a01 - 0.5) * 255.0) / 500.0;
    let fz = fy - ((b01 - 0.5) * 255.0) / 500.0;
    let d = 6.0 / 29.0;
    let f_inv = |t: f64| if t > d { t * t * t } else { 3.0 * d * d * (t - 4.0 / 29.0) };
    let x = f_inv(fx) * 0.9642;
    let y = f_inv(fy);
    let z = f_inv(fz) * 0.8249; // D50 white
    let r0 = 3.1338561 * x - 1.6168667 * y - 0.4906146 * z;
    let g0 = -0.9787684 * x + 1.9161415 * y + 0.0334540 * z;
    let b0 = 0.0719453 * x - 0.2289914 * y + 1.4052427 * z;
    let gam = |v: f64| if v <= 0.0031308 { 12.92 * v } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
    (gam(r0.max(0.0)), gam(g0.max(0.0)), gam(b0.max(0.0)))
}

fn fix_lab_pixels(px: &mut Option<Pixels>) {
    let Some(p) = px.as_mut() else { return };
    let lab = lab_plane_to_srgb;
    match p {
        Pixels::U8 { data, .. } => {
            for v in data.chunks_exact_mut(4) {
                let (r, g, b) = lab(v[0] as f64 / 255.0, v[1] as f64 / 255.0, v[2] as f64 / 255.0);
                v[0] = (r * 255.0).round().clamp(0.0, 255.0) as u8;
                v[1] = (g * 255.0).round().clamp(0.0, 255.0) as u8;
                v[2] = (b * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
        Pixels::U16 { data, .. } => {
            for v in data.chunks_exact_mut(4) {
                let (r, g, b) = lab(v[0] as f64 / 65535.0, v[1] as f64 / 65535.0, v[2] as f64 / 65535.0);
                v[0] = (r * 65535.0).round().clamp(0.0, 65535.0) as u16;
                v[1] = (g * 65535.0).round().clamp(0.0, 65535.0) as u16;
                v[2] = (b * 65535.0).round().clamp(0.0, 65535.0) as u16;
            }
        }
        Pixels::F32 { data, .. } => {
            for v in data.chunks_exact_mut(4) {
                let (r, g, b) = lab(v[0] as f64, v[1] as f64, v[2] as f64);
                v[0] = r as f32;
                v[1] = g as f32;
                v[2] = b as f32;
            }
        }
    }
}

/// ag-psd's CMYK8 layer path: 5-slot interleaved decode + naive cmyk→rgb.
fn decode_cmyk8(channels: &[ChannelData], w: usize, h: usize) -> Option<Pixels> {
    // decode each channel into its own plane
    let mut planes: Vec<Option<Vec<u8>>> = vec![None; 5];
    for ch in channels {
        if ch.data.is_empty() {
            continue;
        }
        let offset = offset_for_channel(ch.id, true) as usize;
        if offset >= 5 {
            continue;
        }
        let mut px = Some(Pixels::U8 { w, h, data: vec![0; w * h * 5] });
        let mut dr = Reader::new(&ch.data);
        read_channel_into(&mut dr, ch, &mut px, w, h, 8, offset, 5);
        if let Some(Pixels::U8 { data, .. }) = px {
            let mut plane = vec![255u8; w * h];
            for i in 0..w * h {
                plane[i] = data[i * 5 + offset];
            }
            planes[offset] = Some(plane);
        }
    }
    let c = planes[0].clone().unwrap_or_else(|| vec![0; w * h]);
    let m = planes[1].clone().unwrap_or_else(|| vec![0; w * h]);
    let y = planes[2].clone().unwrap_or_else(|| vec![0; w * h]);
    let k = planes[3].clone().unwrap_or_else(|| vec![0; w * h]);
    if std::env::var("COMPO_PSD_DBG").is_ok() {
        let stat = |v: &Vec<u8>, n: &str| { let mn = v.iter().min().unwrap(); let mx = v.iter().max().unwrap(); let nz = v.iter().filter(|&&b| b > 0).count(); eprintln!("cmyk8 plane {n}: min={mn} max={mx} nz={nz}/{}", v.len()); };
        stat(&c, "C"); stat(&m, "M"); stat(&y, "Y"); stat(&k, "K");
    }
    let a = planes[4].clone().unwrap_or_else(|| vec![255; w * h]);
    let mut out = vec![0u8; w * h * 4];
    for i in 0..w * h {
        // helpers cmykToRgb (naive, per-ag-psd)
        let (r, g, b) = crate::psd::convert::cmyk_to_rgb_naive_u8(c[i], m[i], y[i], k[i]);
        out[i * 4] = r;
        out[i * 4 + 1] = g;
        out[i * 4 + 2] = b;
        out[i * 4 + 3] = a[i];
    }
    Some(Pixels::U8 { w, h, data: out })
}

fn read_composite(r: &mut Reader, psd: &Psd) -> Option<Pixels> {
    let compression = r.u16();
    
    if compression > 1 {
        return None; // ag-psd reads raw/rle composites only
    }
    let w = psd.width;
    let h = psd.height;
    let depth = psd.bits_per_channel;
    if psd.color_mode != 1 && psd.color_mode != 3 {
        // CMYK/Lab/multichannel composites decode through the planes walker
        return None;
    }
    let cmyk = false;
    let mut ids: Vec<i16> = match psd.color_mode {
        1 => vec![0],
        _ => vec![0, 1, 2],
    };
    if (psd.color_mode == 1 && psd.channels > 2) || (psd.color_mode == 3 && psd.channels > 3) || r.global_alpha {
        ids.push(-1);
    }
    let mut wrapper: Option<Pixels> = Some(create_pixels(depth, w, h));
    if compression == 1 {
        // the composite's RLE count table is SHARED across all channels
        // (one nChannels×h block before any packed rows) — one call reads it
        let offsets: Vec<usize> = ids.iter().map(|&id| offset_for_channel(id, cmyk) as usize).collect();
        read_data_rle(r, &mut wrapper, w, h, 4, &offsets, r.large);
    } else {
        for id in ids {
            let offset = offset_for_channel(id, cmyk) as usize;
            let n = w * h * (depth as usize / 8).max(1);
            let data = r.bytes(n).to_vec();
            read_data_raw(&data, &mut wrapper, depth, 4, offset);
        }
    }
    if psd.color_mode == 1 {
        setup_grayscale(wrapper.as_mut().unwrap());
    }
    wrapper
}

/// The composite's extra (spot) planes — after RGB + optional transparency,
/// named by resource 1077 in id order. v1: 8-bit RGB documents; the planes
/// stay 255-scale gray. The extras are the LAST file planes (alpha, when
/// present, sits at 3): alpha count = channels - 3 - extras.
fn read_spot_planes_at(r: &mut Reader, at: usize, psd: &mut Psd) {
    if psd.spot_names.is_empty() {
        return;
    }
    if psd.bits_per_channel != 8 || psd.color_mode != 3 {
        psd.spot_names.clear();
        return;
    }
    let save = r.p;
    r.p = at;
    let alpha = psd.channels as i64 - 3 - psd.spot_names.len() as i64;
    if alpha < 0 {
        psd.spot_names.clear();
        r.p = save;
        return;
    }
    let skip_planes = (3 + alpha.max(0)) as usize;
    if psd.channels <= skip_planes {
        psd.spot_names.clear();
        r.p = save;
        return;
    }
    let compression = r.u16();
    if compression > 1 {
        psd.spot_names.clear();
        r.p = save;
        return;
    }
    let (w, h) = (psd.width, psd.height);
    let large = r.large;
    let row_len_size = if large { 4usize } else { 2usize };
    let mut planes: Vec<Vec<u8>> = Vec::new();
    if compression == 1 {
        // the count table covers ALL file channels (nChannels x h, shared)
        let total = psd.channels * h;
        let mut lengths = Vec::with_capacity(total);
        for _ in 0..total {
            lengths.push(if row_len_size == 4 { r.u32() as usize } else { r.u16() as usize });
        }
        for c in 0..psd.channels {
            let mut out = Vec::with_capacity(w);
            for y in 0..h {
                let len = lengths[c * h + y];
                let row_start = r.p;
                if c >= skip_planes {
                    let buffer = r.bytes(len).to_vec();
                    let mut i = 0usize;
                    let mut x = 0usize;
                    while i < buffer.len() && x < w {
                        let header = buffer[i] as i32;
                        if header > 128 {
                            i += 1;
                            let value = buffer.get(i).copied().unwrap_or(0);
                            let mut j = 0;
                            while j <= (256 - header as usize) && x < w {
                                out.push(value);
                                j += 1;
                                x += 1;
                            }
                            i += 1;
                        } else if header < 128 {
                            let mut j = 0;
                            while j <= header as usize && x < w {
                                i += 1;
                                out.push(buffer.get(i).copied().unwrap_or(0));
                                j += 1;
                                x += 1;
                            }
                            i += 1;
                        } else {
                            i += 1; // 128: no-op
                        }
                    }
                }
                r.p = row_start + len;
            }
            if c >= skip_planes {
                planes.push(out);
            }
        }
    } else {
        let plane_bytes = w * h;
        for c in 0..psd.channels {
            let start = r.p + c * plane_bytes;
            if c >= skip_planes && start + plane_bytes <= r.b.len() {
                planes.push(r.b[start..start + plane_bytes].to_vec());
            }
        }
        r.p += plane_bytes * psd.channels;
    }
    psd.spot_planes = planes;
    r.p = save;
}

pub use reader::{layer_pixels, read_channel_into, ChannelData as RawChannel, Pixels as PsdPixels};
pub use model::PsdLayer;

/// vectormask.ts rasterizeVectorMask — paths → a canvas-space white-on-black
/// RGBA raster. The bezier flattening + scanline fill port; returns None when
/// no path carries knots.
pub fn rasterize_vector_mask(paths: &[BezierPath], w: usize, h: usize) -> Option<Vec<u8>> {
    let mut rgba = vec![0u8; w * h * 4]; // black = conceal
    let mut any = false;
    // Flatten beziers to polylines and fill with the nonzero winding rule
    // (the compo shape rasterizer's convention; the vectormask port refines
    // fill-rule handling per path).
    struct Seg { x0: f64, y0: f64, x1: f64, y1: f64 }
    let mut segs: Vec<Seg> = vec![];
    for p in paths {
        for k in &p.knots {
            any = true;
            // anchor→next of the same knot, and prev knot's next→this anchor
        }
        let n = p.knots.len();
        for i in 0..n {
            let cur = &p.knots[i];
            let next = &p.knots[(i + 1) % n];
            let (ax, ay) = cur.points[1];
            let (cx, cy) = cur.points[2];
            let (bx, by) = next.points[0];
            let (dx, dy) = next.points[1];
            // cubic bezier (ax,ay)-(cx,cy)-(bx,by)-(dx,dy), 16 subdivisions
            let steps = 16;
            let (mut px, mut py) = (ax, ay);
            for s in 1..=steps {
                let t = s as f64 / steps as f64;
                let mt = 1.0 - t;
                let x = mt * mt * mt * ax + 3.0 * mt * mt * t * cx + 3.0 * mt * t * t * bx + t * t * t * dx;
                let y = mt * mt * mt * ay + 3.0 * mt * mt * t * cy + 3.0 * mt * t * t * by + t * t * t * dy;
                segs.push(Seg { x0: px, y0: py, x1: x, y1: y });
                px = x;
                py = y;
            }
            if p.open {
                // (open paths still contribute their outline segments)
            }
        }
    }
    if !any {
        return None;
    }
    // scanline even-odd fill. NOTE (消除星星): PS shape paths are boolean
    // combos (outer-add + inner-subtract frame rings) — this fill paints the
    // whole outer solid, which is why the shape re-render work item needs an
    // orientation-aware boolean fill first. A naive signed-winding swap
    // (dir by op, nonzero) regressed the file 21.50 → 150.90: the subtract
    // sub-paths alone read as painted regions, and overlapping add paths
    // changed ink. The correct form flips the subtract sub-path's segment
    // direction and keeps nonzero winding.
    for y in 0..h {
        let yc = y as f64 + 0.5;
        let mut xs: Vec<f64> = vec![];
        for s in &segs {
            let (y0, y1) = (s.y0.min(s.y1), s.y0.max(s.y1));
            if yc >= y0 && yc < y1 {
                let t = (yc - s.y0) / (s.y1 - s.y0);
                xs.push(s.x0 + t * (s.x1 - s.x0));
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mut i = 0;
        while i + 1 < xs.len() {
            let (xa, xb) = (xs[i], xs[i + 1]);
            let (x0, x1) = ((xa.max(0.0) as usize), (xb.min(w as f64).ceil() as usize).min(w));
            for x in x0..x1 {
                let o = (y * w + x) * 4;
                rgba[o] = 255;
                rgba[o + 1] = 255;
                rgba[o + 2] = 255;
                rgba[o + 3] = 255;
            }
            i += 2;
        }
    }
    Some(rgba)
}
