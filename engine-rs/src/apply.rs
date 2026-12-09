// apply — the op surface (R2). The manifest mutates as a JSON Value with
// insertion-order preservation, mirroring TS's structuredClone +
// Object.assign semantics; unknown fields pass through untouched.
use crate::fail;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

fn layers_mut(m: &mut serde_json::Value) -> &mut Vec<serde_json::Value> {
    m.as_object_mut().expect("manifest is an object")
        .entry("layers").or_insert(serde_json::Value::Array(vec![]))
        .as_array_mut().expect("layers is an array")
}

fn find_idx(layers: &[serde_json::Value], id: &str) -> usize {
    layers.iter().position(|l| l.get("id").and_then(|v| v.as_str()) == Some(id))
        .unwrap_or_else(|| fail(&format!("no layer \"{id}\"")))
}

/// A layer's parent — `""` at the top level, so siblings compare by string.
fn parent_of(layer: &serde_json::Value) -> &str {
    layer.get("parentId").and_then(|v| v.as_str()).unwrap_or("")
}

/// The layers of each parent in stack order (bottom first), as indexes into
/// `layers`: the stacks `settle_clipping` reads (`src/clip-stack.ts`). A
/// stack is read among siblings, so a layer inside a folder is not held by
/// one outside it.
fn clip_stacks(layers: &[serde_json::Value]) -> Vec<Vec<usize>> {
    let mut order: Vec<&str> = Vec::new();
    let mut by_parent: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, layer) in layers.iter().enumerate() {
        let key = parent_of(layer);
        if !by_parent.contains_key(key) { order.push(key); }
        by_parent.entry(key).or_default().push(i);
    }
    order.into_iter().filter_map(|key| by_parent.remove(key)).collect()
}

/// `heldClips`: the ids of the layers whose clip holds. What lies under a
/// layer is its base and every layer clipped into that base so far, and a
/// clip to one of them holds — so a chain inside one stack survives too. An
/// unclipped layer is the base of what lies above it, and so is a clipped
/// layer nothing holds up; a group never is.
fn held_clips(layers: &[serde_json::Value]) -> HashSet<String> {
    let mut held: HashSet<String> = HashSet::new();
    for stack in clip_stacks(layers) {
        let mut under: HashSet<String> = HashSet::new();
        for i in stack {
            let id = layers[i].get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let to = layers[i].get("clipTo").and_then(|v| v.as_str()).map(str::to_string);
            if let Some(to) = to {
                if under.contains(&to) {
                    under.insert(id.clone());
                    held.insert(id);
                    continue;
                }
            }
            let is_group = layers[i].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false);
            under = if is_group { HashSet::new() } else { HashSet::from([id]) };
        }
    }
    held
}

/// `settleClipping(layers, was)`: releases the clips a change broke — every
/// clip whose base is gone, and every clip that held before the change (`was`)
/// and does not now — and returns the ids released. A clip already off its
/// base before the change is left as written: it holds by id, and what the
/// change did not cut is not its business.
fn settle_clipping(layers: &mut [serde_json::Value], was: &HashSet<String>) -> Vec<String> {
    let now = held_clips(layers);
    let present: HashSet<String> = layers.iter()
        .filter_map(|l| l.get("id").and_then(|v| v.as_str()).map(str::to_string)).collect();
    let mut released = Vec::new();
    for i in 0..layers.len() {
        let Some(to) = layers[i].get("clipTo").and_then(|v| v.as_str()).map(str::to_string) else { continue };
        let id = layers[i].get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if now.contains(&id) || (!was.contains(&id) && present.contains(&to)) { continue; }
        if let Some(obj) = layers[i].as_object_mut() { obj.remove("clipTo"); }
        released.push(id);
    }
    released
}

/// `removalClosure`: the layers a removal of `ids` takes off the document —
/// themselves, and through `parentId` everything under them at any depth: a
/// folder goes with its contents, as Photoshop's "group and contents" does.
/// In stack order among each other, the ids given first. Until 2026-12-09 a
/// folder left its children behind on a `parentId` that named no layer, and
/// validation refused what the batch left.
fn removal_closure(layers: &[serde_json::Value], ids: &[String]) -> Vec<String> {
    let mut gone: Vec<String> = Vec::new();
    for id in ids {
        if !gone.iter().any(|g| g == id) { gone.push(id.clone()); }
    }
    loop {
        let mut grew = false;
        for l in layers {
            let Some(parent) = l.get("parentId").and_then(|v| v.as_str()) else { continue };
            if !gone.iter().any(|g| g == parent) { continue; }
            let id = l.get("id").and_then(|v| v.as_str()).unwrap_or("");
            if !id.is_empty() && !gone.iter().any(|g| g == id) {
                gone.push(id.to_string());
                grew = true;
            }
        }
        if !grew { return gone; }
    }
}

/// `adoptClipping`: a layer dropped inside a clipping stack joins it — a
/// clipped layer lies right above it, and right below it that layer's base
/// or another layer clipped to the same base. What it was clipped to before
/// does not matter. Returns whether it joined; `settle_clipping` runs after
/// this, over what the move cut.
fn adopt_clipping(layers: &mut [serde_json::Value], id: &str) -> bool {
    let Some(i) = layers.iter().position(|l| l.get("id").and_then(|v| v.as_str()) == Some(id)) else { return false };
    if layers[i].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) { return false; }
    let sibling = |step: isize| -> Option<usize> {
        let mut j = i as isize + step;
        while j >= 0 && (j as usize) < layers.len() {
            if parent_of(&layers[j as usize]) == parent_of(&layers[i]) { return Some(j as usize); }
            j += step;
        }
        None
    };
    let source = sibling(1)
        .and_then(|j| layers[j].get("clipTo").and_then(|v| v.as_str()).map(str::to_string));
    let (Some(source), Some(below)) = (source, sibling(-1)) else { return false };
    if source == id || layers[below].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) { return false; }
    let below_id = layers[below].get("id").and_then(|v| v.as_str()).unwrap_or("");
    let below_to = layers[below].get("clipTo").and_then(|v| v.as_str());
    if below_id != source && below_to != Some(source.as_str()) { return false; }
    if let Some(obj) = layers[i].as_object_mut() { obj.insert("clipTo".into(), serde_json::Value::String(source)); }
    true
}

/// Normalize 8-bit (0..255) or 3-channel `[r, g, b]` brush colours in a v2
/// stroke op/record into the engine's straight RGBA 0..1 floats, matching TS
/// `replayStrokes` / `forwardStrokeV2`.
fn normalize_brush_colors(rec: &mut serde_json::Value) {
    let Some(b) = rec.get_mut("brush").and_then(|v| v.as_object_mut()) else { return };
    for key in ["color", "background"] {
        let Some(c) = b.get(key).and_then(|v| v.as_array()).cloned() else { continue };
        let n = |i: usize| c.get(i).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let v = if c.iter().any(|q| q.as_f64().map(|x| x > 1.0).unwrap_or(false)) {
            let a = if c.len() > 3 { n(3) } else { 1.0 };
            [n(0) / 255.0, n(1) / 255.0, n(2) / 255.0, if a > 1.0 { a / 255.0 } else { a }]
        } else if c.len() == 3 {
            [n(0), n(1), n(2), 1.0]
        } else {
            continue;
        };
        b.insert(key.to_string(), serde_json::json!(v));
    }
}

/// Materialize a stroke-library slice onto the layer PNG (P1.4 / item 3.13):
/// Materialize a stroke-library slice onto the layer PNG and/or its mask PNG
/// per record target (P1.4 / 3.13 / 3.16):
/// - Pixel records (`!is_mask_record`): `clear_first = true` clears to
///   transparent at the layer's own dimensions; `false` replays onto the
///   existing PNG; creates blank canvas-sized `images/<id>.png` if absent.
/// - Mask records (`is_mask_record`): `clear_first = true` resets to opaque
///   full-white at the mask's own dimensions; `false` replays onto the
///   existing mask; creates full-white canvas-sized `images/<id>.mask.png`
///   and attaches `layer.mask` if absent.
fn replay_strokes_onto(m: &mut serde_json::Value, root: &Path, id: &str, records: &[serde_json::Value], clear_first: bool) {
    let cw = m["canvas"]["width"].as_u64().unwrap_or(0) as u32;
    let ch = m["canvas"]["height"].as_u64().unwrap_or(0) as u32;
    let pixel_recs: Vec<&serde_json::Value> = records.iter().filter(|r| !crate::paint::stroke_context::is_mask_record(r)).collect();
    let mask_recs: Vec<&serde_json::Value> = records.iter().filter(|r| crate::paint::stroke_context::is_mask_record(r)).collect();
    let ident = |p: (f64, f64)| -> (f64, f64) { p };

    if !pixel_recs.is_empty() {
        let li = find_idx(layers_mut(m), id);
        let existing_rel = layers_mut(m)[li].get("imageFile").and_then(|v| v.as_str()).map(|s| s.to_string());
        let (rel, w, h, mut px) = if let Some(rf) = existing_rel {
            let abs = root.join(&rf);
            let bytes = fs::read(&abs).unwrap_or_else(|e| fail(&format!("replayStrokes: {rf}: {e}")));
            let img = crate::decode_png(&bytes, &rf);
            let (w, h) = (img.w as i32, img.h as i32);
            let px = if clear_first { vec![0u8; (w as usize) * (h as usize) * 4] } else { img.px };
            (rf, w, h, px)
        } else {
            let rf = format!("images/{id}.png");
            let li2 = find_idx(layers_mut(m), id);
            layers_mut(m)[li2].as_object_mut().unwrap().insert("imageFile".into(), serde_json::Value::String(rf.clone()));
            (rf, cw as i32, ch as i32, vec![0u8; (cw as usize) * (ch as usize) * 4])
        };
        for (i, rec) in pixel_recs.iter().enumerate() {
            crate::paint_v2::stroke_v2_execute(&mut px, w, h, rec, &ident, 1.0, None, false)
                .unwrap_or_else(|e| fail(&format!("replayStrokes: stroke {i}: {e}")));
        }
        let abs = root.join(&rel);
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).unwrap_or_else(|e| fail(&format!("images/: {e}")));
        }
        crate::hygiene::encode_png_kept(root, &abs, w as u32, h as u32, &px);
    }

    if !mask_recs.is_empty() {
        let li = find_idx(layers_mut(m), id);
        let (existing_mask, is_group) = {
            let layers = layers_mut(m);
            (
                layers[li].get("mask").and_then(|v| v.get("file")).and_then(|v| v.as_str()).map(|s| s.to_string()),
                layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false),
            )
        };
        let (rel, w, h, mut px) = if let Some(rf) = existing_mask {
            let abs = root.join(&rf);
            let bytes = fs::read(&abs).unwrap_or_else(|e| fail(&format!("replayStrokes: {rf}: {e}")));
            let img = crate::decode_png(&bytes, &rf);
            let (w, h) = (img.w as i32, img.h as i32);
            let px = if clear_first { vec![255u8; (w as usize) * (h as usize) * 4] } else { img.px };
            (rf, w, h, px)
        } else {
            let rf = format!("images/{id}.mask.png");
            let li2 = find_idx(layers_mut(m), id);
            layers_mut(m)[li2].as_object_mut().unwrap().insert(
                "mask".into(),
                serde_json::json!({ "file": rf, "enabled": true, "linked": true }),
            );
            if is_group && m.get("version").and_then(|v| v.as_u64()).unwrap_or(0) < 3 {
                m.as_object_mut().unwrap().insert("version".into(), serde_json::json!(3));
            }
            (rf, cw as i32, ch as i32, vec![255u8; (cw as usize) * (ch as usize) * 4])
        };
        crate::paint_v2::mask_plane(&mut px);
        for (i, rec) in mask_recs.iter().enumerate() {
            crate::paint_v2::stroke_v2_execute_mask_plane(&mut px, w, h, rec, &ident, 1.0, None)
                .unwrap_or_else(|e| fail(&format!("replayStrokes (mask): stroke {i}: {e}")));
        }
        crate::paint_v2::mask_plane(&mut px);
        let abs = root.join(&rel);
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).unwrap_or_else(|e| fail(&format!("images/: {e}")));
        }
        crate::hygiene::encode_png_kept(root, &abs, w as u32, h as u32, &px);
    }
}

/// Stage an external image into the project (R2 scope: .png verbatim —
/// decoded re-encodes for jpg/webp land with the colour-management
/// characterization; deep/GIF formats refuse loudly).
fn stage_external(root: &Path, name: &str, source: &str) -> String {
    // the TS stages the COPYABLE set verbatim (decode happens at render:
    // .jpg via the ported jpeg.rs decoder, .webp/.svg pending theirs);
    // 16-bit PNG takes the deep path in the caller
    const COPYABLE: [&str; 5] = ["png", "jpg", "jpeg", "webp", "svg"];
    let ext = source.rsplit('.').next().unwrap_or("").to_lowercase();
    if !COPYABLE.contains(&ext.as_str()) {
        fail(&format!("imageSource .{ext} — R2 stages the copyable set (.png/.jpg/.jpeg/.webp/.svg); RAW/HEIF land with the resample/CM increment"));
    }
    let bytes = fs::read(source).unwrap_or_else(|e| fail(&format!("{source}: {e}")));
    let rel = format!("images/{name}.{ext}");
    let abs = root.join(&rel);
    fs::create_dir_all(abs.parent().unwrap()).unwrap_or_else(|e| fail(&format!("images/: {e}")));
    crate::hygiene::write_kept(root, &abs, &bytes);
    rel
}

pub fn apply_command(dir: &Path, ops_path: &Path) {
    let raw = fs::read(dir.join("manifest.json")).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let mut m: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest parse: {e}")));
    // the project as it stands is validated first, as the TS engine loads it
    // (`loadProject` in applyOps): a batch does not start from a manifest that would not load
    crate::validate::validate_project(dir, &m);
    let ops_raw = fs::read(ops_path).unwrap_or_else(|e| fail(&format!("{}: {e}", ops_path.display())));
    let ops: Vec<serde_json::Value> = serde_json::from_slice(&ops_raw).unwrap_or_else(|e| fail(&format!("ops parse: {e}")));

    for op in &ops {
        // locks and provenance gate (item 3.5 / 3.15 — mirror of guard() in ops.ts)
        guard(&m, op).unwrap_or_else(|e| fail(&e));
        // what the op writes is read off the manifest as it is now, as the TS
        // engine reads it (ops.ts: `written` and `known`)
        let targets = op_targets(op, &m);
        let known: Vec<String> = layers_mut(&mut m).iter().filter_map(|l| l.get("id").and_then(|v| v.as_str()).map(String::from)).collect();
        // what a raster transform reads, as it is now — its recipe keeps it
        let read = raster_input_of(op, &m, dir);
        crate::hygiene::begin_op();
        apply_one(&mut m, dir, op);
        stamp_after_op(&mut m, op, &known, &targets, read.as_ref());
    }
    // validate-lite: the deep validator ports with R2's later increments;
    // these checks guard the invariants the structural family can break
    {
        let layers = layers_mut(&mut m);
        let mut ids: Vec<&str> = vec![];
        for l in layers {
            let id = l.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("layer without id"));
            if ids.contains(&id) { fail(&format!("duplicate layer id \"{id}\"")); }
            ids.push(id);
            // a group is an image layer with no pixels of its own (format v2):
            // without the exemption every project that holds one was refused
            let is_group = l.get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false);
            if l.get("kind").and_then(|v| v.as_str()) == Some("image") && !is_group && l.get("imageFile").is_none() {
                fail(&format!("layer {id}: image layers need imageFile"));
            }
        }
    }
    // the full validator on what the batch leaves, as the TS engine runs it on
    // its draft (`validateProject` in applyOps): a batch that would leave an
    // invalid manifest writes none
    crate::validate::validate_project(dir, &m);

    let mp = dir.join("manifest.json");
    let tmp = dir.join("manifest.json.tmp");
    let mut out = serde_json::to_string_pretty(&m).unwrap_or_else(|e| fail(&format!("serialize: {e}")));
    out.push('\n');
    fs::write(&tmp, out).unwrap_or_else(|e| fail(&format!("{}: {e}", tmp.display())));
    fs::rename(&tmp, &mp).unwrap_or_else(|e| fail(&format!("rename: {e}")));

    let ids: Vec<String> = layers_mut(&mut m).iter()
        .filter_map(|l| l.get("id").and_then(|v| v.as_str()).map(String::from)).collect();
    println!("{{\"applied\":{},\"layerIds\":{}}}", ops.len(),
        serde_json::to_string(&ids).unwrap());
}

/// TS: `randomUUID()` — a UUID-v4-shaped id; ids only need to be unique
/// within the project (no cryptographic contract), so SplitMix64 over
/// time/pid/counter entropy is enough without pulling a dep.
fn uuid_v4() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let mut z = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64).unwrap_or(0)
        ^ ((std::process::id() as u64) << 32)
        ^ SEQ.fetch_add(0x9E37_79B9_7F4A_7C15, Ordering::Relaxed);
    let mut bytes = [0u8; 16];
    for b in bytes.iter_mut() {
        z = z.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut x = z;
        x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        x ^= x >> 31;
        *b = x as u8;
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
    let h: Vec<String> = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("{}-{}-{}-{}-{}",
        h[0..4].concat(), h[4..6].concat(), h[6..8].concat(), h[8..10].concat(), h[10..16].concat())
}

fn apply_one(m: &mut serde_json::Value, root: &Path, op: &serde_json::Value) {
    let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or_else(|| fail("op without kind"));
    match kind {
        "addLayer" => {
            let mut layer = op.get("layer").cloned().unwrap_or_else(|| fail("addLayer without layer"));
            // TS: if (!layer.id) layer.id = randomUUID()
            let id = match layer.get("id").and_then(|v| v.as_str()) {
                Some(s) if !s.is_empty() => s.to_string(),
                _ => uuid_v4(),
            };
            layer.as_object_mut().unwrap().insert("id".into(), serde_json::Value::String(id.clone()));
            let lkind = layer.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if lkind != "image" && lkind != "adjustment" && lkind != "solid" {
                fail("addLayer: layer.kind must be \"image\", \"adjustment\" or \"solid\"");
            }
            if lkind == "solid" {
                let ok_color = layer
                    .get("solid")
                    .and_then(|s| s.get("color"))
                    .and_then(|c| c.as_array())
                    .map(|a| {
                        a.len() == 3
                            && a.iter()
                                .all(|v| v.as_f64().is_some_and(|x| x.is_finite() && (0.0..=255.0).contains(&x)))
                    })
                    .unwrap_or(false);
                if !ok_color {
                    fail("addLayer: a solid layer needs solid.color: [r, g, b] in 0..255");
                }
                layer.as_object_mut().unwrap().remove("imageFile");
                let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                if ver < 25 {
                    m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(25));
                }
            }
            if layers_mut(m).iter().any(|l| l.get("id").and_then(|v| v.as_str()) == Some(&id)) {
                fail(&format!("addLayer: duplicate id \"{id}\""));
            }
            if lkind == "image" {
                if let Some(src) = op.get("imageSource").and_then(|v| v.as_str()) {
                    let ext = src.rsplit('.').next().unwrap_or("").to_lowercase();
                    if ext == "gif" {
                        // GIF stages as per-frame PNGs + the v7 animation block
                        let (rel, animation) = crate::gif::import_gif_frames(root, &id, src);
                        layer.as_object_mut().unwrap().insert("imageFile".into(), serde_json::Value::String(rel));
                        if let Some(anim) = animation {
                            layer.as_object_mut().unwrap().insert("animation".into(), anim);
                            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                            if ver < 7 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(7)); }
                        }
                    } else {
                        let rel = stage_external(root, &id, src);
                        layer.as_object_mut().unwrap().insert("imageFile".into(), serde_json::Value::String(rel));
                        // 16-bit PNG stages verbatim as a deep layer (v5) — the
                        // deep float compositor is its own campaign increment
                        let bytes = fs::read(src).unwrap_or_default();
                        if bytes.len() > 24 && bytes[24] == 16 {
                            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                            if ver < 5 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(5)); }
                        }
                    }
                }
                if layer.get("imageFile").is_none() {
                    if layer.get("text").is_some() {
                        // F11: rasterize the live text spec to images/{id}.png
                        // (the TS rides napi's fillText; DirectWrite here —
                        // text has no cross-surface bit-parity contract)
                        let id = layer.get("id").and_then(|v| v.as_str()).unwrap_or("layer").to_string();
                        let rel = format!("images/{id}.png");
                        let cw = m.get("canvas").and_then(|c| c.get("width")).and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                        crate::text::rasterize_text_png(&root.join(&rel), layer.get("text").unwrap(), cw);
                        layer.as_object_mut().unwrap().insert("imageFile".into(), serde_json::Value::String(rel));
                    } else {
                        fail("addLayer: image layers need imageFile or imageSource");
                    }
                }
            }
            let at = match op.get("above").and_then(|v| v.as_str()) {
                Some(above) => find_idx(layers_mut(m), above) + 1,
                None => layers_mut(m).len(),
            };
            layers_mut(m).insert(at, layer);
        }
        "updateLayer" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("updateLayer without id"));
            let patch = op.get("patch").cloned().unwrap_or_else(|| fail("updateLayer without patch"));
            let layers = layers_mut(m);
            let i = find_idx(layers, id);
            let obj = layers[i].as_object_mut().unwrap();
            for (k, v) in patch.as_object().unwrap_or_else(|| fail("updateLayer: patch must be an object")) {
                if k == "imageFile" || k == "animation" { continue; } // TS deletes these from the patch
                if v.is_null() {
                    // a null patch value CLEARS the optional field (TS ops.ts) —
                    // `clipTo: null` releases a clip; undefined cannot be sent
                    obj.remove(k);
                    continue;
                }
                obj.insert(k.clone(), v.clone());
            }
        }
        "removeLayer" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("removeLayer without id"));
            let layers = layers_mut(m);
            // an id that names no layer fails the batch, before anything is read off it
            find_idx(layers, id);
            // the layer, and with a folder everything under it
            let gone = removal_closure(layers, &[id.to_string()]);
            let was = held_clips(layers);
            layers.retain(|l| {
                let Some(lid) = l.get("id").and_then(|v| v.as_str()) else { return true };
                !gone.iter().any(|g| g == lid)
            });
            // a clip whose base left with the layer, or that the gap left behind cut off
            // from its base, is released — and nothing else is touched (src/clip-stack.ts)
            settle_clipping(layers, &was);
        }
        "reorderLayer" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("reorderLayer without id"));
            let layers = layers_mut(m);
            let was = held_clips(layers);
            let i = find_idx(layers, id);
            let layer = layers.remove(i);
            let at = match op.get("above").and_then(|v| v.as_str()) {
                Some(above) => find_idx(layers, above) + 1,
                None => 0,
            };
            layers.insert(at, layer);
            // dropped inside a clipping stack it joins that stack; a clip the move
            // cut off from its base is released (src/clip-stack.ts)
            adopt_clipping(layers, id);
            settle_clipping(layers, &was);
        }
        "setMask" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("setMask without id")).to_string();
            let given = ["file", "source", "fill", "region", "keyColor", "colorRange", "luminosity"].iter()
                .filter(|k| op.get(**k).map(|v| !v.is_null()).unwrap_or(false)).count();
            if given != 1 { fail("setMask: needs exactly one of file / source / fill / region / keyColor / colorRange / luminosity"); }
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let (lkind, lfile) = {
                let l = &layers[li];
                (l.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            let rel = format!("images/{id}.mask.png");
            let abs = root.join(&rel);
            let mut file: Option<String> = None;
            if let Some(src) = op.get("source").and_then(|v| v.as_str()) {
                let ext = src.rsplit('.').next().unwrap_or("").to_lowercase();
                if ext != "png" { fail("setMask: masks are 8-bit grayscale PNG — R2 stages .png verbatim"); }
                let bytes = fs::read(src).unwrap_or_else(|e| fail(&format!("{src}: {e}")));
                fs::create_dir_all(abs.parent().unwrap()).unwrap_or_else(|e| fail(&format!("images/: {e}")));
                crate::hygiene::write_kept(root, &abs, &bytes);
                file = Some(rel.clone());
            }
            if op.get("file").and_then(|v| v.as_str()).is_some() {
                file = Some(op.get("file").and_then(|v| v.as_str()).unwrap().to_string());
            }
            if let Some(fill) = op.get("fill").and_then(|v| v.as_array()) {
                // fill shapes validate minimally here; the deep validator lands later
                let (cw, ch) = (m.get("canvas").and_then(|c| c.get("width")).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                                m.get("canvas").and_then(|c| c.get("height")).and_then(|v| v.as_u64()).unwrap_or(0) as u32);
                synthesize_mask(root, &abs, cw, ch, "#000000", fill);
                file = Some(rel.clone());
            }
            if let Some(r) = op.get("region") {
                if lkind != "image" || lfile.is_empty() {
                    fail("setMask region: needs an image layer with pixels to snap/erase against");
                }
                let (cw, ch) = (m.get("canvas").and_then(|c| c.get("width")).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                                m.get("canvas").and_then(|c| c.get("height")).and_then(|v| v.as_u64()).unwrap_or(0) as u32);
                region_mask(&abs, root, &lfile, (cw, ch), r,
                    op.get("contract").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    op.get("snap").and_then(|v| v.as_bool()).unwrap_or(false),
                    op.get("invert").and_then(|v| v.as_bool()).unwrap_or(false));
                file = Some(rel.clone());
            }
            if let Some(kc) = op.get("keyColor") {
                if lkind != "image" || lfile.is_empty() {
                    fail("setMask keyColor: needs an image layer with pixels to key against");
                }
                let kv = kc.as_array().cloned().unwrap_or_else(|| fail("setMask keyColor must be [r,g,b]"));
                let key = [kv.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0),
                           kv.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0),
                           kv.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0)];
                key_color_mask(&abs, root, &lfile, key,
                    op.get("keyTolerance").and_then(|v| v.as_f64()).unwrap_or(40.0),
                    op.get("invert").and_then(|v| v.as_bool()).unwrap_or(false));
                file = Some(rel.clone());
            }
            if let Some(cr) = op.get("colorRange") {
                if lkind != "image" || lfile.is_empty() {
                    fail("setMask colorRange: needs an image layer with pixels to sample");
                }
                let has_color = cr.get("color").map(|v| v.is_array()).unwrap_or(false);
                let has_at = cr.get("sampleAt").map(|v| v.is_object()).unwrap_or(false);
                if has_color == has_at { fail("setMask colorRange: give exactly one of color / sampleAt"); }
                let fuzz = cr.get("fuzziness").and_then(|v| v.as_f64()).unwrap_or(40.0).clamp(0.0, 100.0);
                let invert = op.get("invert").and_then(|v| v.as_bool()).unwrap_or(false);
                let color: Option<[f64; 3]> = if has_color {
                    let c = cr.get("color").and_then(|v| v.as_array()).unwrap_or_else(|| fail("setMask colorRange.color must be [r,g,b]"));
                    Some([c.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0),
                          c.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0),
                          c.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0)])
                } else {
                    None
                };
                let sample_at: Option<(i64, i64)> = cr.get("sampleAt").map(|sa| {
                    (sa.get("x").and_then(|v| v.as_i64()).unwrap_or(0),
                     sa.get("y").and_then(|v| v.as_i64()).unwrap_or(0))
                });
                crate::ops2::color_range_mask(&abs, root, &lfile, color, sample_at, fuzz, invert);
                file = Some(rel.clone());
            }
            if let Some(_lum) = op.get("luminosity") {
                if lkind != "image" || lfile.is_empty() {
                    fail("setMask luminosity: needs an image layer with pixels to read");
                }
                crate::ops2::op_luminosity_mask(root, &lfile, op);
                file = Some(rel.clone());
            }
            let file = file.unwrap_or_else(|| fail("setMask: unreachable — exactly-one-of guarantees a source"));
            if let Some(mp) = op.get("maskPlacement") {
                let g = |k: &str| mp.get(k).and_then(|v| v.as_f64());
                if !(g("x").is_some() && g("y").is_some() && g("width").unwrap_or(0.0) > 0.0 && g("height").unwrap_or(0.0) > 0.0) {
                    fail("setMask maskPlacement: {x, y, width, height} with width/height > 0");
                }
            }
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let is_group = layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut mask = serde_json::json!({ "file": file, "enabled": op.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true), "linked": true });
            if let Some(mp) = op.get("maskPlacement") {
                mask.as_object_mut().unwrap().insert("maskLinked".into(), serde_json::Value::Bool(false));
                mask.as_object_mut().unwrap().insert("maskPlacement".into(), mp.clone());
            }
            layers[li].as_object_mut().unwrap().insert("mask".into(), mask);
            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            if (is_group || op.get("maskPlacement").is_some()) && ver < 3 {
                m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(3));
            }
        }
        "clearMask" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("clearMask without id"));
            let layers = layers_mut(m);
            let li = find_idx(layers, id);
            layers[li].as_object_mut().unwrap().remove("mask");
        }
        "strokePath" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("strokePath without id")).to_string();
            let (lkind, lmask_file, limage, lis_group) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, &id);
                (layers[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 layers[li].get("mask").and_then(|v| v.get("file")).and_then(|v| v.as_str()).map(String::from),
                 layers[li].get("imageFile").and_then(|v| v.as_str()).map(String::from),
                 layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false))
            };
            if lkind != "image" {
                fail("strokePath: needs an image layer");
            }
            let target = op.get("target").and_then(|v| v.as_str()).unwrap_or("pixels").to_string();
            if target != "pixels" && target != "mask" { fail("strokePath: target must be pixels or mask"); }
            let tool = op.get("tool").and_then(|v| v.as_str()).unwrap_or("brush").to_string();
            if target == "mask" && tool != "brush" && tool != "eraser" {
                fail("strokePath: target mask accepts brush/eraser only");
            }
            if tool == "clone" && op.get("source").is_none() {
                fail("strokePath clone: needs source {x, y}");
            }
            let points: Vec<(f64, f64)> = op.get("points").and_then(|v| v.as_array()).map(|arr|
                arr.iter().map(|p| (p.get("x").and_then(|v| v.as_f64()).unwrap_or(f64::NAN),
                                    p.get("y").and_then(|v| v.as_f64()).unwrap_or(f64::NAN))).collect()
            ).unwrap_or_default();
            if points.is_empty() { fail("strokePath: needs points or pathId"); }
            if op.get("pathId").is_some() { fail("strokePath pathId — lands with the path ops increment"); }
            if points.iter().any(|p| !p.0.is_finite() || !p.1.is_finite()) {
                fail("strokePath: non-finite coordinate in points");
            }
            let size = op.get("size").and_then(|v| v.as_f64()).unwrap_or(40.0);
            if !(1.0..=5000.0).contains(&size) { fail("strokePath: size must be in [1, 5000]"); }
            let (cw, ch) = (m.get("canvas").and_then(|c| c.get("width")).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                            m.get("canvas").and_then(|c| c.get("height")).and_then(|v| v.as_u64()).unwrap_or(0) as u32);
            let sel_doc: Option<Vec<u8>> = op.get("selection").map(|r| {
                let g = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
                let (rx, ry, rw, rh) = (g("x"), g("y"), g("w"), g("h"));
                if !(rx.is_finite() && ry.is_finite() && rw > 0.0 && rh > 0.0) {
                    fail("strokePath selection: {x, y, w, h} with w/h > 0");
                }
                let mut sel = vec![0u8; (cw * ch) as usize];
                let x0 = rx.floor().max(0.0) as i64;
                let y0 = ry.floor().max(0.0) as i64;
                let x1 = ((rx + rw).ceil() as i64).min(cw as i64);
                let y1 = ((ry + rh).ceil() as i64).min(ch as i64);
                for y in y0..y1 { for x in x0..x1 { sel[(y * cw as i64 + x) as usize] = 255; } }
                sel
            });
            let rel_file: String;
            {
                if target == "mask" {
                    match &lmask_file {
                        Some(f) => rel_file = f.clone(),
                        None => {
                            let rf = format!("images/{id}.mask.png");
                            let abs = root.join(&rf);
                            let mut white = vec![255u8; (cw * ch * 4) as usize];
                            for p in white.chunks_exact_mut(4) { p[3] = 255; }
                            crate::hygiene::encode_png_kept(root, &abs, cw, ch, &white);
                            let li2 = find_idx(layers_mut(m), &id);
                            let lobj = layers_mut(m)[li2].as_object_mut().unwrap();
                            lobj.insert("mask".into(), serde_json::json!({"file": rf, "enabled": true, "linked": true}));
                            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                            if lis_group && ver < 3 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(3)); }
                            rel_file = rf;
                        }
                    }
                } else {
                    rel_file = limage.unwrap_or_else(|| fail("strokePath: needs an image layer"));
                }
            }
            let bytes = fs::read(root.join(&rel_file)).unwrap_or_else(|e| fail(&format!("{rel_file}: {e}")));
            let mut img = crate::decode_png(&bytes, &rel_file);
            // every TS pixel op reads through getImageData (measured T_read)
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ);
            let (nw, nh) = (img.w as usize, img.h as usize);
            let li_t = find_idx(layers_mut(m), &id);
            let t = layers_mut(m)[li_t].get("transform").cloned();
            let gt = |k: &str| t.as_ref().and_then(|tt| tt.get(k)).and_then(|v| v.as_f64());
            let gb = |k: &str| t.as_ref().and_then(|tt| tt.get(k)).and_then(|v| v.as_bool()).unwrap_or(false);
            let mask_doc_space = target == "mask" && nw == cw as usize && nh == ch as usize;
            let (mut sx, mut sy) = (1.0f64, 1.0f64);
            let flip_x = gb("flipX");
            let flip_y = gb("flipY");
            if !(target == "mask" && mask_doc_space) {
                if gt("rotation").map(|v| v != 0.0).unwrap_or(false) {
                    fail("strokePath: rotated layers are not stroke-targetable");
                }
                sx = gt("width").unwrap_or(nw as f64) / nw as f64;
                sy = gt("height").unwrap_or(nh as f64) / nh as f64;
                if target == "mask" {
                    if (sx / sy - 1.0).abs() > 1e-3 { fail("strokePath: anisotropic transform"); }
                    let sm = (sx + sy) / 2.0; sx = sm; sy = sm;
                } else if (sx - sy).abs() > 1e-6 {
                    fail("strokePath: anisotropic transform");
                }
            }
            let to_local = |p: (f64, f64)| -> (f64, f64) {
                let mut lx = (p.0 - gt("x").unwrap_or(0.0)) / sx;
                let mut ly = (p.1 - gt("y").unwrap_or(0.0)) / sy;
                if flip_x { lx = nw as f64 - lx; }
                if flip_y { ly = nh as f64 - ly; }
                (lx, ly)
            };
            let sel_local: Option<Vec<u8>> = if target == "mask" && mask_doc_space {
                sel_doc
            } else {
                sel_doc.map(|sd| {
                    let mut sl = vec![0u8; nw * nh];
                    for y in 0..nh {
                        for x in 0..nw {
                            let dx = (if flip_x { nw as f64 - (x as f64 + 0.5) } else { x as f64 + 0.5 }) * sx + gt("x").unwrap_or(0.0);
                            let dy = (if flip_y { nh as f64 - (y as f64 + 0.5) } else { y as f64 + 0.5 }) * sy + gt("y").unwrap_or(0.0);
                            if dx < 0.0 || dy < 0.0 || dx >= cw as f64 || dy >= ch as f64 { continue; }
                            sl[y * nw + x] = sd[((dy as i64) * cw as i64 + dx as i64) as usize];
                        }
                    }
                    sl
                })
            };
            let local: Vec<(f64, f64)> = if mask_doc_space { points.clone() } else { points.iter().map(|p| to_local(*p)).collect() };
            // ---- strokePath v2 (`brush` spec): the paint/ engine (coverage-with-cap,
            // stylus channels, seed protocol). D1/D2: the legacy tools below keep their
            // density-integration semantics untouched. The recording (`record: true`)
            // appends the stroke to the layer's `strokes` (format v13) — pixels only.
            if op.get("brush").is_some() {
                if op.get("discrete").is_some() { fail("strokePath v2: discrete is legacy-tool semantics"); }
                // the engine's colour fields are straight RGBA in 0..1 floats; agents write
                // 0..255 8-bit channels and a 3-channel [r, g, b]. Normalized here as the
                // TS forwarder normalizes them before it calls the native entry, so the two
                // engines take one op the same way (the mirror used to refuse such a colour)
                let mut op_norm = op.clone();
                normalize_brush_colors(&mut op_norm);
                let sel: Option<crate::paint::surface::GraySelection> = sel_local.map(|sl| crate::paint::surface::GraySelection {
                    w: nw as i32,
                    h: nh as i32,
                    buf: sl.iter().map(|&v| v as f32 / 255.0).collect(),
                });
                // 锁定透明像素 (T14): the layer flag rides the engine's
                // atop composite — ink lands only on already-opaque pixels
                let li0 = find_idx(layers_mut(m), &id);
                let lock_alpha = layers_mut(m)[li0].get("lockAlpha").and_then(|v| v.as_bool()).unwrap_or(false);
                // the execution core is SHARED with the paint-stroke
                // rasterizer subcommand (paint_v2::stroke_v2_execute) — one
                // implementation, the two entry points cannot drift (P0.2).
                // A mask is an opaque gray plane (paint_v2::mask_plane): read
                // as one, painted under the lock with the colour's luma, and
                // written back as one
                let mut record = if target == "mask" {
                    crate::paint_v2::stroke_v2_execute_mask(&mut img.px, nw as i32, nh as i32, &op_norm, &to_local, sx, sel)
                        .unwrap_or_else(|e| fail(&e))
                } else {
                    crate::paint_v2::stroke_v2_execute(&mut img.px, nw as i32, nh as i32, &op_norm, &to_local, sx, sel, lock_alpha)
                        .unwrap_or_else(|e| fail(&e))
                };
                // Recording: append the executed stroke to the layer's `strokes`
                // (format v13 for plain pixels, v27 for context, v28 for mask records — item 3.16).
                if op.get("record").and_then(|v| v.as_bool()).unwrap_or(false) {
                    if let Some(ro) = record.as_object_mut() {
                        if !ro.contains_key("by") {
                            ro.insert("by".into(), serde_json::json!("agent"));
                        }
                    }
                    let want = crate::paint::stroke_context::record_version_required(&record).max(13);
                    let li2 = find_idx(layers_mut(m), &id);
                    let lobj = layers_mut(m)[li2].as_object_mut().unwrap();
                    let strokes = lobj.entry("strokes".to_string()).or_insert_with(|| serde_json::Value::Array(vec![]));
                    if let Some(arr) = strokes.as_array_mut() {
                        arr.push(record);
                    }
                    let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                    if ver < want { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(want)); }
                }
                // The paint engine quantises through its own ties_even_u8; the legacy
                // SKIA premultiply-round boundary tables are a TS-canvas emulation the
                // native paint engine does not pass through (D1).
                crate::hygiene::encode_png_kept(root, &root.join(&rel_file), nw as u32, nh as u32, &img.px);
            } else {
            let discrete = op.get("discrete").and_then(|v| v.as_bool()).unwrap_or(false);
            let local_size = size / sx;
            let hardness = op.get("hardness").and_then(|v| v.as_f64()).unwrap_or(0.65).clamp(0.0, 1.0);
            let opacity = op.get("opacity").and_then(|v| v.as_f64()).unwrap_or(1.0);
            let tip = crate::stroke::Tip { diameter: local_size, hardness };
            let dynamics = op.get("dynamics").and_then(|v| v.as_object()).map(|dv| crate::stroke::Dyn {
                size_jitter: dv.get("sizeJitter").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0),
                min_size: dv.get("minSize").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0),
                opacity_jitter: dv.get("opacityJitter").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(0.0, 1.0),
                seed: dv.get("seed").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
            });
            let sel_ref = sel_local.as_deref();
            match tool.as_str() {
                "brush" | "eraser" => {
                    let mut color = op.get("color").and_then(|v| v.as_array()).map(|a|
                        [a.get(0).and_then(|v| v.as_u64()).unwrap_or(0) as u8,
                         a.get(1).and_then(|v| v.as_u64()).unwrap_or(0) as u8,
                         a.get(2).and_then(|v| v.as_u64()).unwrap_or(0) as u8]).unwrap_or([0, 0, 0]);
                    if target == "mask" {
                        let luma = (0.2126 * color[0] as f64 + 0.7152 * color[1] as f64 + 0.0722 * color[2] as f64).round() as u8;
                        color = [luma, luma, luma];
                    }
                    let mut st = crate::stroke::Stroke::with_dynamics(&mut img.px, nw, nh, tip, opacity,
                        tool == "eraser", color, sel_ref, dynamics);
                    if discrete {
                        for p in &local { st.stamp_at(p.0, p.1); }
                    } else {
                        for p in &local { st.line_to(p.0, p.1); }
                    }
                    st.render();
                }
                "clone" => {
                    let srcv = op.get("source").unwrap();
                    let src_anchor = (srcv.get("x").and_then(|v| v.as_f64()).unwrap_or(f64::NAN),
                                      srcv.get("y").and_then(|v| v.as_f64()).unwrap_or(f64::NAN));
                    if !src_anchor.0.is_finite() || !src_anchor.1.is_finite() { fail("strokePath clone: needs source {x, y}"); }
                    let orig = img.px.clone();
                    let ls = to_local(src_anchor);
                    crate::stroke::clone_stroke(&mut img.px, &orig, nw, nh, &local, (ls.0, ls.1),
                        &tip, opacity, hardness, sel_ref, discrete);
                }
                "color-replace" => {
                    let pre = img.px.clone();
                    let mode = op.get("mode").and_then(|v| v.as_str()).unwrap_or("color").to_string();
                    let sampling = op.get("sampling").and_then(|v| v.as_str()).unwrap_or("continuous").to_string();
                    let limits = op.get("limits").and_then(|v| v.as_str()).unwrap_or("contiguous").to_string();
                    let tolerance = op.get("tolerance").and_then(|v| v.as_f64()).unwrap_or(0.3);
                    let col = op.get("color").and_then(|v| v.as_array()).map(|a|
                        [a.get(0).and_then(|v| v.as_u64()).unwrap_or(255) as u8,
                         a.get(1).and_then(|v| v.as_u64()).unwrap_or(0) as u8,
                         a.get(2).and_then(|v| v.as_u64()).unwrap_or(0) as u8]).unwrap_or([255, 0, 0]);
                    let bgs = op.get("background").and_then(|v| v.as_array()).map(|a|
                        [a.get(0).and_then(|v| v.as_u64()).unwrap_or(255) as u8,
                         a.get(1).and_then(|v| v.as_u64()).unwrap_or(255) as u8,
                         a.get(2).and_then(|v| v.as_u64()).unwrap_or(255) as u8]).unwrap_or([255, 255, 255]);
                    let mut once: Option<[f64; 3]> = None;
                    let spacing = (local_size * 0.15).max(1.0);
                    if discrete {
                        for p in &local {
                            crate::stroke::replace_stamp(&mut img.px, &pre, nw, nh, p.0, p.1, &tip,
                                opacity, hardness, &mode, &sampling, &limits, tolerance, col, bgs,
                                &mut once, sel_ref);
                        }
                    } else {
                        crate::stroke::walk_poly(&local, spacing, |x, y| {
                            crate::stroke::replace_stamp(&mut img.px, &pre, nw, nh, x, y, &tip,
                                opacity, hardness, &mode, &sampling, &limits, tolerance, col, bgs,
                                &mut once, sel_ref);
                        });
                    }
                }
                "stamp" => {
                    let has_image = op.get("image").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
                    let pattern_rel = op.get("pattern").and_then(|v| v.as_str());
                    if has_image && pattern_rel.is_some() {
                        fail("strokePath stamp: takes `image` (1:1 aligned source) or `pattern` (repeating tile), not both");
                    }
                    if !has_image && pattern_rel.is_none() {
                        fail("strokePath stamp: needs image (1:1 aligned source) or pattern (repeating tile) — stage one with importImage");
                    }
                    let src_rel = if has_image {
                        op.get("image").and_then(|v| v.as_str()).unwrap().to_string()
                    } else {
                        pattern_rel.unwrap().to_string()
                    };
                    let sbytes = fs::read(root.join(&src_rel)).unwrap_or_else(|e| fail(&format!("{src_rel}: {e}")));
                    let mut simg = crate::decode_png(&sbytes, &src_rel);
                    crate::canvas_boundary(&mut simg.px, crate::SKIA_READ); // TS: getImageData
                    let mut src = vec![0u8; nw * nh * 4];
                    if let Some(_prel) = pattern_rel {
                        // the pattern stamp: the tile repeats in DOC space —
                        // the layer transform maps local px to doc (flips
                        // included; rotation/aniso rejected above). Aligned
                        // anchors at the doc origin, unaligned at the stroke's
                        // first point; nearest doc px samples the tile.
                        let (tw, th) = (simg.w as usize, simg.h as usize);
                        let aligned = op.get("aligned").and_then(|v| v.as_bool()).unwrap_or(true);
                        let to_doc_x = |lx: f64| -> f64 {
                            (if flip_x { nw as f64 - (lx + 0.5) } else { lx + 0.5 }) * sx + gt("x").unwrap_or(0.0)
                        };
                        let to_doc_y = |ly: f64| -> f64 {
                            (if flip_y { nh as f64 - (ly + 0.5) } else { ly + 0.5 }) * sy + gt("y").unwrap_or(0.0)
                        };
                        let (mut ax, mut ay) = (0.0f64, 0.0f64);
                        if !aligned {
                            ax = crate::stroke::js_round(to_doc_x(local[0].0));
                            ay = crate::stroke::js_round(to_doc_y(local[0].1));
                        }
                        for y in 0..nh {
                            let row = ((crate::stroke::js_round(to_doc_y(y as f64)) as i64 - ay as i64).rem_euclid(th as i64)) as usize;
                            for x in 0..nw {
                                let col = ((crate::stroke::js_round(to_doc_x(x as f64)) as i64 - ax as i64).rem_euclid(tw as i64)) as usize;
                                src[((y * nw) + x) * 4..((y * nw) + x) * 4 + 4]
                                    .copy_from_slice(&simg.px[((row * tw) + col) * 4..((row * tw) + col) * 4 + 4]);
                            }
                        }
                    } else {
                        let cw2 = nw.min(simg.w as usize);
                        let ch2 = nh.min(simg.h as usize);
                        for y in 0..ch2 {
                            src[y * nw * 4..y * nw * 4 + cw2 * 4]
                                .copy_from_slice(&simg.px[y * simg.w as usize * 4..y * simg.w as usize * 4 + cw2 * 4]);
                        }
                    }
                    let smode = op.get("stampMode").and_then(|v| v.as_str()).unwrap_or("normal").to_string();
                    let tolerance = op.get("tolerance").and_then(|v| v.as_f64())
                        .filter(|t| t.is_finite() && *t > 0.0).map(|t| t.min(1.0));
                    let spacing = (local_size * 0.15).max(1.0);
                    crate::stroke::walk_poly(&local, spacing, |x, y| {
                        crate::stroke::restore_stamp(&mut img.px, &src, nw, nh, x, y, &tip,
                            opacity, hardness, &smode, sel_ref, tolerance);
                    });
                }
                "background-eraser" => {
                    if op.get("limits").and_then(|v| v.as_str()) == Some("find-edges") {
                        fail("strokePath background-eraser: limits 'find-edges' is the color-replace edge preview — accepts contiguous/discontiguous");
                    }
                    let sampling = match op.get("sampling").and_then(|v| v.as_str()) {
                        Some("once") => "once",
                        Some("background") => "background",
                        _ => "continuous",
                    }.to_string();
                    let limits = if op.get("limits").and_then(|v| v.as_str()) == Some("discontiguous") {
                        "discontiguous".to_string()
                    } else {
                        "contiguous".to_string()
                    };
                    let tolerance = op.get("tolerance").and_then(|v| v.as_f64()).unwrap_or(0.5);
                    let col = op.get("color").and_then(|v| v.as_array()).map(|a|
                        [a.get(0).and_then(|v| v.as_u64()).unwrap_or(0) as u8,
                         a.get(1).and_then(|v| v.as_u64()).unwrap_or(0) as u8,
                         a.get(2).and_then(|v| v.as_u64()).unwrap_or(0) as u8]).unwrap_or([0, 0, 0]);
                    let bgs = op.get("background").and_then(|v| v.as_array()).map(|a|
                        [a.get(0).and_then(|v| v.as_u64()).unwrap_or(255) as u8,
                         a.get(1).and_then(|v| v.as_u64()).unwrap_or(255) as u8,
                         a.get(2).and_then(|v| v.as_u64()).unwrap_or(255) as u8]).unwrap_or([255, 255, 255]);
                    let protect = op.get("protectForeground").and_then(|v| v.as_bool()).unwrap_or(false);
                    let pre = img.px.clone();
                    let mut once: Option<[f64; 3]> = None;
                    let spacing = (local_size * 0.15).max(1.0);
                    crate::stroke::walk_poly(&local, spacing, |x, y| {
                        crate::stroke::erase_stamp(&mut img.px, &pre, nw, nh, x, y, &tip,
                            opacity, hardness, &sampling, &limits, tolerance, col, bgs,
                            protect, &mut once, sel_ref);
                    });
                }
                "blur" | "smudge" | "warp" | "dodge" | "burn" | "sponge" => {
                    let mut st = crate::stroke::ConvState {
                        kind: tool.clone(), strength: op.get("strength").and_then(|v| v.as_f64()).unwrap_or(0.5).clamp(0.0, 1.0),
                        last: None, tip: None, tip_w: 0, tip_h: 0,
                    };
                    let spacing = (local_size * 0.15).max(2.0);
                    crate::stroke::walk_poly(&local, spacing, |x, y| {
                        crate::stroke::conv_stamp(&mut img.px, &mut st, nw, nh, x, y, (local_size / 2.0).max(1.0), sel_ref);
                    });
                }
                other => fail(&format!("strokePath: unknown tool {other:?}")),
            }
            crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE); // TS: putImageData + encode
            crate::hygiene::encode_png_kept(root, &root.join(&rel_file), nw as u32, nh as u32, &img.px);
            } // end legacy strokePath (else of v2)
        }
        "paintGradient" => {
            let (lkind, limage) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, op.get("id").and_then(|v| v.as_str()).unwrap_or(""));
                (layers[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 layers[li].get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            if lkind != "image" || limage.is_empty() { fail("paintGradient: needs an image layer"); }
            let li = find_idx(layers_mut(m), op.get("id").and_then(|v| v.as_str()).unwrap_or(""));
            let lclone = layers_mut(m)[li].clone();
            crate::ops2::op_paint_gradient(m, root, op, &lclone, &limage);
        }
        "paintProcedural" => {
            let (lkind, limage) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, op.get("id").and_then(|v| v.as_str()).unwrap_or(""));
                (layers[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 layers[li].get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            if lkind != "image" || limage.is_empty() { fail("paintProcedural: needs an image layer"); }
            let li = find_idx(layers_mut(m), op.get("id").and_then(|v| v.as_str()).unwrap_or(""));
            let lclone = layers_mut(m)[li].clone();
            crate::procedural::op_paint_procedural(m, root, op, &lclone, &limage);
        }
        "frequencySeparate" => {
            let (lkind, lname, limage) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, op.get("id").and_then(|v| v.as_str()).unwrap_or(""));
                let lo = layers[li].as_object().unwrap();
                (lo.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 lo.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 lo.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            let plain = {
                let layers = layers_mut(m);
                let li = find_idx(layers, op.get("id").and_then(|v| v.as_str()).unwrap_or(""));
                let lo = layers[li].as_object().unwrap();
                let mode = lo.get("blendMode").and_then(|v| v.as_str()).unwrap_or("normal");
                mode == "normal"
                    && lo.get("effects").is_none()
                    && lo.get("clipTo").is_none()
                    && lo.get("maskSourceId").is_none()
                    && lo.get("text").is_none()
                    && lo.get("shape").is_none()
                    && lo.get("animation").is_none()
            };
            if lkind != "image" || limage.is_empty() { fail("frequencySeparate: needs an image layer"); }
            if !plain { fail("frequencySeparate: flatten first — the layer must be a plain Normal-blend pixel layer (no effects/clip/live-mask/text/timeline)"); }
            {
                // deep layers refused: the PNG header's bit depth is IHDR byte 24
                let bytes = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
                if bytes.len() > 24 && bytes[24] == 16 { fail("frequencySeparate: deep layers refused — convert to 8-bit first"); }
            }
            let radius = op.get("radius").and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
            if !radius.is_finite() || !(0.5..=250.0).contains(&radius) {
                fail("frequencySeparate: radius must be a number in 0.5..250");
            }
            let layer_id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let base_name = if lname.is_empty() { layer_id.clone() } else { lname };
            let (low_rel, high_rel) =
                crate::ops2::op_frequency_separate(root, &layer_id, &limage, radius);
            let layers = layers_mut(m);
            let li = find_idx(layers, &layer_id);
            let base = layers[li].clone();
            let mut low = base.clone();
            {
                let lo = low.as_object_mut().unwrap();
                lo.insert("name".into(), serde_json::Value::String(format!("{base_name} 低频")));
                lo.insert("imageFile".into(), serde_json::Value::String(low_rel));
            }
            let mut high = base;
            {
                let ho = high.as_object_mut().unwrap();
                ho.insert("id".into(), serde_json::Value::String(format!("{layer_id}-high")));
                ho.insert("name".into(), serde_json::Value::String(format!("{base_name} 高频")));
                ho.insert("imageFile".into(), serde_json::Value::String(high_rel));
                ho.insert("blendMode".into(), serde_json::Value::String("linear-light".into()));
            }
            layers[li] = low;
            layers.insert(li + 1, high);
        }
        "applyImage" | "calculations" => {
            let is_calc = op.get("op").and_then(|v| v.as_str()) == Some("calculations");
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("applyImage/calculations without id")).to_string();
            // resolve the source specs first — each lookup takes its own
            // mutable manifest borrow and drops it before the target check
            let mut resolve_source = |key: &str, invert: bool| -> (String, String, bool) {
                let sp = op.get(key).unwrap_or_else(|| fail(&format!("{}: missing {key}", op.get("op").and_then(|v| v.as_str()).unwrap_or(""))));
                let lid = sp.get("layerId").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("{key}.layerId required"))).to_string();
                let channel = sp.get("channel").and_then(|v| v.as_str()).unwrap_or("luminosity").to_string();
                let layers = layers_mut(m);
                let si = find_idx(layers, &lid);
                let sf = layers[si].get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if sf.is_empty() { fail(&format!("applyImage: source layer \"{lid}\" must be an image layer")); }
                (channel, sf, invert)
            };
            let mut source_files: Vec<(String, String, bool)> = if is_calc {
                vec![
                    resolve_source("source1", op.get("invert1").and_then(|v| v.as_bool()).unwrap_or(false)),
                    resolve_source("source2", op.get("invert2").and_then(|v| v.as_bool()).unwrap_or(false)),
                ]
            } else {
                vec![resolve_source("source", op.get("invert").and_then(|v| v.as_bool()).unwrap_or(false))]
            };
            let blend_mode = op.get("blendMode").and_then(|v| v.as_str()).unwrap_or("multiply").to_string();
            let opacity = op.get("opacity").and_then(|v| v.as_f64()).unwrap_or(1.0).clamp(0.0, 1.0);
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let (lkind, limage, lmask_file) = {
                let l = &layers[li];
                (l.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("mask").and_then(|mk| mk.get("file")).and_then(|v| v.as_str()).map(|x| x.to_string()))
            };
            if lkind != "image" || limage.is_empty() { fail("applyImage: needs an image layer"); }
            if layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) {
                fail("applyImage: groups are not a channel target");
            }
            crate::ops2::op_apply_image_or_calculations(
                root, &id, &limage, &source_files, &blend_mode, opacity, lmask_file.as_deref(),
            );
            source_files.clear();
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let lobj = layers[li].as_object_mut().unwrap();
            lobj.insert("mask".into(), serde_json::json!({
                "file": format!("images/{id}.mask.png"), "enabled": true, "linked": true,
            }));
        }
        "cleanMatte" => {
            let (lkind, limage) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, op.get("id").and_then(|v| v.as_str()).unwrap_or(""));
                (layers[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 layers[li].get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            if lkind != "image" || limage.is_empty() { fail("cleanMatte: needs an image layer"); }
            crate::ops2::op_clean_matte(root, op, &limage);
        }
        "setLayerAnimation" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            if layers[li].get("kind").and_then(|v| v.as_str()) != Some("image")
                || layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) {
                fail("setLayerAnimation: the layer must be a plain image layer");
            }
            if op.get("animation").map(|v| v.is_null()).unwrap_or(false) {
                layers[li].as_object_mut().unwrap().remove("animation");
            } else {
                let anim = op.get("animation").cloned().unwrap_or_else(|| fail("setLayerAnimation without animation"));
                let frames = anim.get("frames").and_then(|v| v.as_array())
                    .unwrap_or_else(|| fail("setLayerAnimation: frames must hold 1..400 entries")).clone();
                if frames.is_empty() || frames.len() > 400 { fail("setLayerAnimation: frames must hold 1..400 entries"); }
                for (fi, f) in frames.iter().enumerate() {
                    let file = f.get("file").and_then(|v| v.as_str()).unwrap_or("");
                    if !file.starts_with("images/") || file.contains("..") || !file.ends_with(".png") {
                        fail(&format!("setLayerAnimation: frames[{fi}].file must be an images/*.png project path"));
                    }
                    let delay = f.get("delayMs").and_then(|v| v.as_i64()).unwrap_or(-1);
                    if !(50..=10000).contains(&delay) {
                        fail(&format!("setLayerAnimation: frames[{fi}].delayMs must be an integer in [50, 10000]"));
                    }
                }
                let loop_count = anim.get("loopCount").and_then(|v| v.as_i64()).unwrap_or(-1);
                if !(0..=65535).contains(&loop_count) { fail("setLayerAnimation: loopCount must be in [0, 65535]"); }
                let first = frames[0].get("file").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let lobj = layers[li].as_object_mut().unwrap();
                lobj.insert("animation".into(), anim);
                lobj.insert("imageFile".into(), serde_json::Value::String(first));
                let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                if ver < 7 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(7)); }
            }
        }
        "setTimeline" => {
            // v12 (Genesis 时间维) — full-block replace; null strips
            if op.get("timeline").map(|v| v.is_null()).unwrap_or(false) {
                m.as_object_mut().unwrap().remove("timeline");
            } else {
                let tl = op.get("timeline").cloned().unwrap_or_else(|| fail("setTimeline without timeline"));
                let fps = tl.get("fps").and_then(|v| v.as_i64()).unwrap_or(-1);
                if !(1..=120).contains(&fps) { fail("setTimeline: fps must be an integer in [1, 120]"); }
                let fc = tl.get("frameCount").and_then(|v| v.as_i64()).unwrap_or(-1);
                if !(1..=1024).contains(&fc) { fail("setTimeline: frameCount must be an integer in [1, 1024]"); }
                let lc = tl.get("loopCount").and_then(|v| v.as_i64()).unwrap_or(-1);
                if !(0..=65535).contains(&lc) { fail("setTimeline: loopCount must be in [0, 65535]"); }
                m.as_object_mut().unwrap().insert("timeline".into(), tl);
                let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                if ver < 12 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(12)); }
            }
        }
        "setKeyframes" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            // doc state reads first — layers_mut holds the only mutable borrow
            let has_timeline = m.get("timeline").is_some();
            let paths = m.get("paths").cloned().unwrap_or(serde_json::Value::Null);
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            if layers[li].get("kind").and_then(|v| v.as_str()) != Some("image")
                || layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) {
                fail("setKeyframes: the layer must be a plain image layer");
            }
            if op.get("keyframes").map(|v| v.is_null()).unwrap_or(false) {
                layers[li].as_object_mut().unwrap().remove("keyframes");
            } else {
                if !has_timeline {
                    fail("setKeyframes: the document has no timeline — setTimeline first");
                }
                let kfs = op.get("keyframes").and_then(|v| v.as_array()).cloned().unwrap_or_else(|| fail("setKeyframes: keyframes must be an array"));
                if kfs.is_empty() || kfs.len() > 1024 { fail("setKeyframes: keyframes must hold 1..1024 entries"); }
                let mut prev_t = -1.0f64;
                for (ki, k) in kfs.iter().enumerate() {
                    let t = k.get("t").and_then(|v| v.as_f64()).unwrap_or_else(|| fail(&format!("setKeyframes: keyframes[{ki}].t must be a number in 0..1")));
                    if !(0.0..=1.0).contains(&t) { fail(&format!("setKeyframes: keyframes[{ki}].t must be a number in 0..1")); }
                    if ki > 0 && t <= prev_t { fail(&format!("setKeyframes: keyframes[{ki}].t must be strictly ascending")); }
                    prev_t = t;
                    for key in ["x", "y", "width", "height", "rotation"] {
                        if let Some(v) = k.get(key) {
                            let f = v.as_f64().unwrap_or_else(|| fail(&format!("setKeyframes: keyframes[{ki}].{key} must be a finite number")));
                            if !f.is_finite() { fail(&format!("setKeyframes: keyframes[{ki}].{key} must be a finite number")); }
                        }
                    }
                    if let Some(w) = k.get("width").and_then(|v| v.as_f64()) {
                        if w < 1.0 { fail(&format!("setKeyframes: keyframes[{ki}].width must be ≥ 1")); }
                    }
                    if let Some(h) = k.get("height").and_then(|v| v.as_f64()) {
                        if h < 1.0 { fail(&format!("setKeyframes: keyframes[{ki}].height must be ≥ 1")); }
                    }
                    if let Some(o) = k.get("opacity").and_then(|v| v.as_f64()) {
                        if !(0.0..=1.0).contains(&o) { fail(&format!("setKeyframes: keyframes[{ki}].opacity must be 0..1")); }
                    }
                    if let Some(e) = k.get("easing").and_then(|v| v.as_str()) {
                        if !crate::timeline::EASING_NAMES.contains(&e) {
                            fail("setKeyframes: easing must be linear|hold|easeIn|easeOut|easeInOut");
                        }
                    }
                    if let Some(along) = k.get("along").and_then(|v| v.as_str()) {
                        let exists = paths.as_array().map(|ps| ps.iter().any(|p| p.get("id").and_then(|v| v.as_str()) == Some(along))).unwrap_or(false);
                        if !exists {
                            fail(&format!("setKeyframes: keyframes[{ki}].along must reference a saved doc path"));
                        }
                    }
                }
                let alongs: std::collections::HashSet<&str> = kfs.iter()
                    .filter_map(|k| k.get("along").and_then(|v| v.as_str())).collect();
                if alongs.len() > 1 {
                    fail("setKeyframes: every along on a layer must name the same doc path");
                }
                layers[li].as_object_mut().unwrap().insert("keyframes".into(), serde_json::Value::Array(kfs));
                let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                if ver < 12 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(12)); }
            }
        }
        "setStrokes" => {
            // v13 strokes-as-data: full-block replace of a paint layer's
            // stroke list (the pixels are the rasterization of the records).
            // Validation rides the same shape the loader checks: brush
            // deserialises onto BrushSettings, points carry the channels.
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("setStrokes without id")).to_string();
            let li = find_idx(layers_mut(m), &id);
            let lkind = layers_mut(m)[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if lkind != "image" { fail("setStrokes: needs an image layer"); }
            if op.get("strokes").map(|v| v.is_null()).unwrap_or(false) {
                let li2 = find_idx(layers_mut(m), &id);
                layers_mut(m)[li2].as_object_mut().unwrap().remove("strokes");
            } else {
                let mut arr = op.get("strokes").and_then(|v| v.as_array()).cloned().unwrap_or_else(|| fail("setStrokes: strokes must be an array or null"));
                crate::hygiene::stamp_records(&mut arr);
                if arr.len() > 10_000 { fail("setStrokes: at most 10_000 strokes per layer"); }
                for (si, st) in arr.iter_mut().enumerate() {
                    normalize_brush_colors(st);
                    let so = match st.as_object() {
                        Some(o) => o,
                        None => fail(&format!("setStrokes: strokes[{si}] must be an object")),
                    };
                    let brush: crate::paint::BrushSettings = match serde_json::from_value(so.get("brush").cloned().unwrap_or(serde_json::Value::Null)) {
                        Ok(b) => b,
                        Err(e) => fail(&format!("setStrokes: strokes[{si}].brush: {e}")),
                    };
                    if !(0.5..=5000.0).contains(&brush.size) { fail(&format!("setStrokes: strokes[{si}].brush.size must be in [0.5, 5000]")); }
                    let pts = match so.get("points").and_then(|v| v.as_array()) {
                        Some(a) => a,
                        None => fail(&format!("setStrokes: strokes[{si}].points required")),
                    };
                    if pts.is_empty() { fail(&format!("setStrokes: strokes[{si}].points must not be empty")); }
                    for (pi, pt) in pts.iter().enumerate() {
                        let num = |k: &str| pt.get(k).and_then(|v| v.as_f64());
                        if num("x").is_none() || num("y").is_none() { fail(&format!("setStrokes: strokes[{si}].points[{pi}] needs x and y")); }
                    }
                    if let Some(seed) = so.get("seed") {
                        if seed.as_u64().is_none() { fail(&format!("setStrokes: strokes[{si}].seed must be u64")); }
                    }
                    // the lock written only as true, the selection a plane the engine reads, target only "mask"
                    for p in crate::paint::stroke_context::context_problems(st, &format!("setStrokes: strokes[{si}]")) { fail(&p); }
                }
                // 29 for a zlib selection, 28 for mask records, 27 for context, else 13
                let want = crate::paint::stroke_context::records_version_required(arr.iter()).max(13);
                let li2 = find_idx(layers_mut(m), &id);
                layers_mut(m)[li2].as_object_mut().unwrap().insert("strokes".into(), serde_json::Value::Array(arr.clone()));
                let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                if ver < want { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(want)); }
                // P1.4 / 3.13: the PNG is the rasterization of the stroke list — re-materialize
                if !arr.is_empty() {
                    replay_strokes_onto(m, root, &id, &arr, true);
                }
            }
        }
        "exportStrokes" => {
            // v13: write a paint layer's stroke list to a JSON file (replay /
            // archive / the agent's stroke library half).
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("exportStrokes without id")).to_string();
            let out = op.get("out").and_then(|v| v.as_str()).unwrap_or_else(|| fail("exportStrokes: out required")).to_string();
            if !out.ends_with(".json") { fail("exportStrokes: out must be a .json path"); }
            let li = find_idx(layers_mut(m), &id);
            let strokes = layers_mut(m)[li].get("strokes").cloned();
            let Some(strokes) = strokes else { fail("exportStrokes: the layer carries no strokes") };
            let abs = if std::path::Path::new(&out).is_absolute() { out.clone() } else { root.join(&out).to_string_lossy().to_string() };
            let payload = serde_json::json!({ "format": "compo-strokes", "version": 1, "layerId": id, "strokes": strokes });
            fs::write(&abs, serde_json::to_vec_pretty(&payload).unwrap_or_else(|e| fail(&format!("exportStrokes: {e}"))))
                .unwrap_or_else(|e| fail(&format!("exportStrokes write: {e}")));
        }
        "addStrokes" => {
            // 笔画库追加 (T22): the append-only half of the stroke library —
            // same record validation as setStrokes, combined cap 10 000, and
            // incremental rasterization of the appended tail (P1.4 / 3.13).
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("addStrokes without id")).to_string();
            let li = find_idx(layers_mut(m), &id);
            let lkind = layers_mut(m)[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if lkind != "image" { fail("addStrokes: needs an image layer"); }
            let mut arr = op.get("strokes").and_then(|v| v.as_array()).cloned().unwrap_or_else(|| fail("addStrokes: strokes must be a non-empty array"));
            crate::hygiene::stamp_records(&mut arr);
            if arr.is_empty() { fail("addStrokes: strokes must be a non-empty array"); }
            let existing = layers_mut(m)[li].get("strokes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            if existing.len() + arr.len() > 10_000 { fail("addStrokes: at most 10_000 strokes per layer"); }
            for (si, st) in arr.iter_mut().enumerate() {
                normalize_brush_colors(st);
                let so = match st.as_object() {
                    Some(o) => o,
                    None => fail(&format!("addStrokes: strokes[{si}] must be an object")),
                };
                let brush: crate::paint::BrushSettings = match serde_json::from_value(so.get("brush").cloned().unwrap_or(serde_json::Value::Null)) {
                    Ok(b) => b,
                    Err(e) => fail(&format!("addStrokes: strokes[{si}].brush: {e}")),
                };
                if !(0.5..=5000.0).contains(&brush.size) { fail(&format!("addStrokes: strokes[{si}].brush.size must be in [0.5, 5000]")); }
                let pts = match so.get("points").and_then(|v| v.as_array()) {
                    Some(a) => a,
                    None => fail(&format!("addStrokes: strokes[{si}].points required")),
                };
                if pts.is_empty() { fail(&format!("addStrokes: strokes[{si}].points must not be empty")); }
                for (pi, pt) in pts.iter().enumerate() {
                    let num = |k: &str| pt.get(k).and_then(|v| v.as_f64());
                    if num("x").is_none() || num("y").is_none() { fail(&format!("addStrokes: strokes[{si}].points[{pi}] needs x and y")); }
                }
                if let Some(seed) = so.get("seed") {
                    if seed.as_u64().is_none() { fail(&format!("addStrokes: strokes[{si}].seed must be u64")); }
                }
                for p in crate::paint::stroke_context::context_problems(st, &format!("addStrokes: strokes[{si}]")) { fail(&p); }
            }
            // 29 for a zlib selection, 28 for mask records, 27 for context, else 13
            let want = crate::paint::stroke_context::records_version_required(arr.iter()).max(13);
            let li2 = find_idx(layers_mut(m), &id);
            let mut combined = layers_mut(m)[li].get("strokes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            combined.extend(arr.iter().cloned());
            layers_mut(m)[li2].as_object_mut().unwrap().insert("strokes".into(), serde_json::Value::Array(combined));
            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            if ver < want { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(want)); }
            // P1.4 / 3.13: incremental materialization — only the appended tail replays
            replay_strokes_onto(m, root, &id, &arr, false);
        }
        "replayRevision" => {
            let rev_id = op.get("revision").and_then(|v| v.as_str()).unwrap_or_else(|| fail("replayRevision without revision")).to_string();
            let rev = m.get("revisions").and_then(|v| v.as_array())
                .and_then(|rs| rs.iter().find(|r| r.get("id").and_then(|x| x.as_str()) == Some(rev_id.as_str())))
                .cloned()
                .unwrap_or_else(|| fail(&format!("replayRevision: no revision \"{rev_id}\"")));
            let id = op.get("id").and_then(|v| v.as_str())
                .or_else(|| rev.get("layer").and_then(|v| v.as_str()))
                .unwrap_or_else(|| fail("replayRevision: no target layer"))
                .to_string();
            let li = find_idx(layers_mut(m), &id);
            let lkind = layers_mut(m)[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if lkind != "image" { fail("replayRevision: needs an image layer"); }
            let raw_strokes = rev.get("strokes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let mut arr: Vec<serde_json::Value> = raw_strokes.iter()
                .filter(|r| r.is_object() && r.get("kind").is_none())
                .cloned()
                .collect();
            if arr.is_empty() {
                fail(&format!("replayRevision: revision \"{rev_id}\" has no replayable paint-engine strokes ({} total)", raw_strokes.len()));
            }
            let append = op.get("append").and_then(|v| v.as_bool()) != Some(false);
            let existing = if append {
                layers_mut(m)[li].get("strokes").and_then(|v| v.as_array()).cloned().unwrap_or_default()
            } else {
                Vec::new()
            };
            if existing.len() + arr.len() > 10_000 { fail("replayRevision: at most 10_000 strokes per layer"); }
            crate::hygiene::stamp_records(&mut arr);
            for (si, st) in arr.iter_mut().enumerate() {
                normalize_brush_colors(st);
                let so = match st.as_object() {
                    Some(o) => o,
                    None => fail(&format!("replayRevision: strokes[{si}] must be an object")),
                };
                let brush: crate::paint::BrushSettings = match serde_json::from_value(so.get("brush").cloned().unwrap_or(serde_json::Value::Null)) {
                    Ok(b) => b,
                    Err(e) => fail(&format!("replayRevision: strokes[{si}].brush: {e}")),
                };
                if !(0.5..=5000.0).contains(&brush.size) { fail(&format!("replayRevision: strokes[{si}].brush.size must be in [0.5, 5000]")); }
                let pts = match so.get("points").and_then(|v| v.as_array()) {
                    Some(a) if !a.is_empty() => a,
                    _ => fail(&format!("replayRevision: strokes[{si}].points must not be empty")),
                };
                for (pi, pt) in pts.iter().enumerate() {
                    if pt.get("x").and_then(|v| v.as_f64()).is_none() || pt.get("y").and_then(|v| v.as_f64()).is_none() {
                        fail(&format!("replayRevision: strokes[{si}].points[{pi}] needs x and y"));
                    }
                }
                for p in crate::paint::stroke_context::context_problems(st, &format!("replayRevision: strokes[{si}]")) { fail(&p); }
            }
            let want = crate::paint::stroke_context::records_version_required(arr.iter()).max(13);
            let mut combined = existing;
            combined.extend(arr.iter().cloned());
            let li2 = find_idx(layers_mut(m), &id);
            layers_mut(m)[li2].as_object_mut().unwrap().insert("strokes".into(), serde_json::Value::Array(combined));
            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            if ver < want { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(want)); }
            replay_strokes_onto(m, root, &id, &arr, !append);
        }

        "setSwatches" => {
            // v12 (Genesis): the color system as data — full-block replace
            if op.get("swatches").map(|v| v.is_null()).unwrap_or(false) {
                m.as_object_mut().unwrap().remove("swatches");
            } else {
                let sw = op.get("swatches").and_then(|v| v.as_array()).cloned().unwrap_or_else(|| fail("setSwatches: swatches must be an array"));
                if sw.len() > 256 { fail("setSwatches: swatches must be an array of at most 256 entries"); }
                let mut names = std::collections::HashSet::new();
                for (si, s) in sw.iter().enumerate() {
                    let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    if name.is_empty() || name.chars().count() > 80 {
                        fail(&format!("setSwatches: swatches[{si}].name must be 1..80 chars"));
                    }
                    if !names.insert(name.to_string()) {
                        fail(&format!("setSwatches: duplicate swatch name \"{name}\""));
                    }
                    let colors = s.get("colors").and_then(|v| v.as_array()).cloned().unwrap_or_else(|| fail(&format!("setSwatches: swatches[{si}].colors must hold 1..64 entries")));
                    if colors.is_empty() || colors.len() > 64 {
                        fail(&format!("setSwatches: swatches[{si}].colors must hold 1..64 entries"));
                    }
                    for (ci, c) in colors.iter().enumerate() {
                        let hex = c.as_str().unwrap_or("");
                        let h = hex.trim_start_matches('#');
                        if !hex.starts_with('#') || !(h.len() == 3 || h.len() == 6) || !h.chars().all(|ch| ch.is_ascii_hexdigit()) {
                            fail(&format!("setSwatches: swatches[{si}].colors[{ci}] must be #rgb or #rrggbb"));
                        }
                    }
                }
                m.as_object_mut().unwrap().insert("swatches".into(), serde_json::Value::Array(sw));
                let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                if ver < 12 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(12)); }
            }
        }
        "paletteApply" => {
            let swatch_name = op.get("swatch").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let index = op.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
            let target = op.get("target").and_then(|v| v.as_str()).unwrap_or("fill").to_string();
            let swatches = m.get("swatches").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let swatch = swatches.iter().find(|s| s.get("name").and_then(|v| v.as_str()) == Some(swatch_name.as_str()))
                .cloned().unwrap_or_else(|| fail(&format!("paletteApply: no swatch named \"{swatch_name}\" (setSwatches first)")));
            let colors = swatch.get("colors").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            if index < 0 || index as usize >= colors.len() {
                fail(&format!("paletteApply: index must be an integer in [0, {}]", colors.len().saturating_sub(1)));
            }
            let hex = colors[index as usize].as_str().unwrap_or("").to_string();
            let rgb = crate::ops2::hex_to_rgb(&hex);
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let lobj = layers[li].as_object_mut().unwrap();
            let color_val = serde_json::Value::Array(rgb.iter().map(|c| serde_json::Value::from(*c as i64)).collect());
            match target.as_str() {
                "text" => {
                    let has = lobj.get("text").map(|t| !t.is_null()).unwrap_or(false);
                    if !has { fail(&format!("paletteApply: \"{id}\" has no text spec")); }
                    lobj.get_mut("text").unwrap().as_object_mut().unwrap().insert("color".into(), color_val);
                }
                "stroke" => {
                    let has = lobj.get("shape").and_then(|s| s.get("stroke")).map(|s| !s.is_null()).unwrap_or(false);
                    if !has { fail(&format!("paletteApply: \"{id}\" has no shape stroke")); }
                    lobj.get_mut("shape").unwrap().get_mut("stroke").unwrap().as_object_mut().unwrap().insert("color".into(), color_val);
                }
                _ => {
                    let has = lobj.get("shape").map(|s| !s.is_null()).unwrap_or(false);
                    if !has { fail(&format!("paletteApply: \"{id}\" has no shape spec")); }
                    lobj.get_mut("shape").unwrap().as_object_mut().unwrap().insert("color".into(), color_val);
                }
            }
            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            if ver < 12 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(12)); }
        }
        "alignLayers" | "distributeLayers" => {
            let is_align = op.get("op").and_then(|v| v.as_str()) == Some("alignLayers");
            let ids: Vec<String> = op.get("ids").and_then(|v| v.as_array()).cloned().unwrap_or_default()
                .iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect();
            if is_align {
                if ids.is_empty() { fail("alignLayers: ids must be a non-empty array"); }
                let edge = op.get("edge").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if !["left", "hcenter", "right", "top", "vcenter", "bottom"].contains(&edge.as_str()) {
                    fail("alignLayers: edge must be left|hcenter|right|top|vcenter|bottom");
                }
                let to_canvas = op.get("to").and_then(|v| v.as_str()) == Some("canvas");
                let horizontal = matches!(edge.as_str(), "left" | "hcenter" | "right");
                // bounds reads first (immutable), then the mutation pass
                let layers_snapshot = layers_mut(m).clone();
                let mut targets: Vec<(usize, crate::ops2::FrameBounds)> = Vec::new();
                for id in &ids {
                    let li = find_idx(&layers_snapshot, id);
                    targets.push((li, crate::ops2::layer_bounds(root, &layers_snapshot[li])));
                }
                let (cw, chh) = (m.pointer("/canvas/width").and_then(|v| v.as_u64()).unwrap_or(0) as f64,
                    m.pointer("/canvas/height").and_then(|v| v.as_u64()).unwrap_or(0) as f64);
                if !to_canvas && op.get("to").and_then(|v| v.as_str()) != Some("group") {
                    fail("alignLayers: to must be \"canvas\" or \"group\"");
                }
                let rnd = |v: f64| -> f64 { (v + 0.5).floor() }; // JS Math.round — bounds are ≥ 0 in this domain
                let layers = layers_mut(m);
                for (li, b) in &targets {
                    let lobj = layers[*li].as_object_mut().unwrap();
                    let tr = lobj.entry("transform").or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
                    let tobj = tr.as_object_mut().unwrap();
                    if horizontal {
                        let nx = if to_canvas {
                            match edge.as_str() {
                                "left" => 0.0,
                                "right" => cw - b.w,
                                _ => rnd((cw - b.w) / 2.0),
                            }
                        } else {
                            let min_x = targets.iter().map(|(_, t)| t.x0).fold(f64::INFINITY, f64::min);
                            let max_x = targets.iter().map(|(_, t)| t.x0 + t.w).fold(f64::NEG_INFINITY, f64::max);
                            match edge.as_str() {
                                "left" => min_x,
                                "right" => max_x - b.w,
                                _ => rnd(min_x + (max_x - min_x - b.w) / 2.0),
                            }
                        };
                        tobj.insert("x".into(), serde_json::Value::Number(serde_json::Number::from_f64(rnd(nx)).unwrap_or_else(|| fail("x"))));
                    } else {
                        let ny = if to_canvas {
                            match edge.as_str() {
                                "top" => 0.0,
                                "bottom" => chh - b.h,
                                _ => rnd((chh - b.h) / 2.0),
                            }
                        } else {
                            let min_y = targets.iter().map(|(_, t)| t.y0).fold(f64::INFINITY, f64::min);
                            let max_y = targets.iter().map(|(_, t)| t.y0 + t.h).fold(f64::NEG_INFINITY, f64::max);
                            match edge.as_str() {
                                "top" => min_y,
                                "bottom" => max_y - b.h,
                                _ => rnd(min_y + (max_y - min_y - b.h) / 2.0),
                            }
                        };
                        tobj.insert("y".into(), serde_json::Value::Number(serde_json::Number::from_f64(rnd(ny)).unwrap_or_else(|| fail("y"))));
                    }
                }
            } else {
                if ids.len() < 3 { fail("distributeLayers: needs at least 3 ids (first/last hold still)"); }
                let axis = op.get("axis").and_then(|v| v.as_str()).unwrap_or("x").to_string();
                if axis != "x" && axis != "y" { fail("distributeLayers: axis must be \"x\" or \"y\""); }
                let layers_snapshot = layers_mut(m).clone();
                struct Entry { li: usize, id: String, x0: f64, y0: f64, w: f64, h: f64, c: f64 }
                let mut entries: Vec<Entry> = Vec::new();
                for id in &ids {
                    let li = find_idx(&layers_snapshot, id);
                    let b = crate::ops2::layer_bounds(root, &layers_snapshot[li]);
                    let c = if axis == "x" { b.x0 + b.w / 2.0 } else { b.y0 + b.h / 2.0 };
                    entries.push(Entry { li, id: id.clone(), x0: b.x0, y0: b.y0, w: b.w, h: b.h, c });
                }
                entries.sort_by(|a, b| a.c.partial_cmp(&b.c).unwrap_or(std::cmp::Ordering::Equal).then(a.id.cmp(&b.id)));
                let c0 = entries[0].c;
                let cn = entries[entries.len() - 1].c;
                let n = entries.len();
                let layers = layers_mut(m);
                for (r, e) in entries.iter().enumerate().skip(1).take(n.saturating_sub(2)) {
                    let center = c0 + (cn - c0) * (r as f64 / (n - 1) as f64);
                    let lobj = layers[e.li].as_object_mut().unwrap();
                    let tr = lobj.entry("transform").or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
                    let tobj = tr.as_object_mut().unwrap();
                    // JS Math.round(center − w/2)
                    let rounded = (center - if axis == "x" { e.w } else { e.h } / 2.0 + 0.5).floor();
                    if axis == "x" {
                        tobj.insert("x".into(), serde_json::Value::Number(serde_json::Number::from_f64(rounded).unwrap_or_else(|| fail("x"))));
                    } else {
                        tobj.insert("y".into(), serde_json::Value::Number(serde_json::Number::from_f64(rounded).unwrap_or_else(|| fail("y"))));
                    }
                }
            }
        }
        "setMaskSource" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            if layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) {
                fail("setMaskSource: group layers cannot carry a live mask");
            }
            let src_id = op.get("sourceLayerId").and_then(|v| v.as_str()).map(String::from);
            match src_id {
                None => { layers[li].as_object_mut().unwrap().remove("maskSourceId"); }
                Some(sid) => {
                    if sid == id { fail("setMaskSource: a layer cannot mask itself"); }
                    let src_ok = layers.iter().any(|l| l.get("id").and_then(|v| v.as_str()) == Some(&sid)
                        && l.get("kind").and_then(|v| v.as_str()) == Some("image")
                        && !l.get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false));
                    if !src_ok { fail(&format!("setMaskSource: unknown or invalid source layer \"{sid}\"")); }
                    let mut cur = sid.clone();
                    for _ in 0..256 {
                        let next = layers.iter().find(|l| l.get("id").and_then(|v| v.as_str()) == Some(&cur))
                            .and_then(|l| l.get("maskSourceId").and_then(|v| v.as_str()).map(String::from));
                        match next {
                            Some(n) => { if n == id { fail("setMaskSource: this link would form a mask cycle"); } cur = n; }
                            None => break,
                        }
                    }
                    layers[li].as_object_mut().unwrap().insert("maskSourceId".into(), serde_json::Value::String(sid));
                    let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                    if ver < 4 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(4)); }
                }
            }
        }
        "addPath" | "updatePath" | "deletePath" => {
            if kind == "addPath" {
                let path = op.get("path").cloned().unwrap_or_else(|| fail("addPath without path"));
                if path.get("id").and_then(|v| v.as_str()).is_none() { fail("addPath: path.id required"); }
                if path.get("subpaths").and_then(|v| v.as_array()).map(|s| s.is_empty()).unwrap_or(true) {
                    fail("addPath: subpaths required");
                }
                let obj = m.as_object_mut().unwrap();
                let mut list = obj.get("paths").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                if list.iter().any(|p| p.get("id") == path.get("id")) { fail("addPath: duplicate path id"); }
                list.push(path);
                obj.insert("paths".into(), serde_json::Value::Array(list));
                let ver = obj.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
                if ver < 10 { obj.insert("version".into(), serde_json::Value::from(10)); }
            } else if kind == "updatePath" {
                let pid = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let obj = m.as_object_mut().unwrap();
                let list = obj.get("paths").and_then(|v| v.as_array()).cloned()
                    .unwrap_or_else(|| fail(&format!("updatePath: no path \"{}\"", pid)));
                let i = list.iter().position(|p| p.get("id").and_then(|v| v.as_str()) == Some(&pid))
                    .unwrap_or_else(|| fail(&format!("updatePath: no path \"{}\"", pid)));
                let mut next = list[i].clone();
                if let Some(name) = op.get("name") { next.as_object_mut().unwrap().insert("name".into(), name.clone()); }
                if let Some(subs) = op.get("subpaths") { next.as_object_mut().unwrap().insert("subpaths".into(), subs.clone()); }
                let mut nl = list.clone();
                nl[i] = next;
                obj.insert("paths".into(), serde_json::Value::Array(nl));
            } else {
                let pid = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let obj = m.as_object_mut().unwrap();
                let list = obj.get("paths").and_then(|v| v.as_array()).cloned()
                    .unwrap_or_else(|| fail(&format!("deletePath: no path \"{}\"", pid)));
                let nl: Vec<serde_json::Value> = list.into_iter()
                    .filter(|p| p.get("id").and_then(|v| v.as_str()) != Some(&pid)).collect();
                if nl.is_empty() { obj.remove("paths"); } else { obj.insert("paths".into(), serde_json::Value::Array(nl)); }
            }
        }
        "pathToMask" => {
            let layer_id = op.get("layerId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (px, cw, ch) = crate::ops2::op_path_to_mask(m, op);
            let layers = layers_mut(m);
            let li = find_idx(layers, &layer_id);
            if layers[li].get("kind").and_then(|v| v.as_str()) != Some("image") {
                fail("pathToMask: needs an image layer");
            }
            let rel = format!("images/{layer_id}.mask.png");
            let abs = root.join(&rel);
            fs::create_dir_all(abs.parent().unwrap()).unwrap_or_else(|e| fail(&format!("images/: {e}")));
            crate::hygiene::encode_png_kept(root, &abs, cw, ch, &px);
            layers[li].as_object_mut().unwrap().insert("mask".into(),
                serde_json::json!({"file": rel, "enabled": true, "linked": true}));
            let is_group = layers[li].get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false);
            let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            if is_group && ver < 3 { m.as_object_mut().unwrap().insert("version".into(), serde_json::Value::from(3)); }
        }
        "refineMask" => {
            // the editor's selection kernels over a layer's mask, in place —
            // the TS engine's order and arithmetic (refine_mask.rs): Select ›
            // Modify → 选择并遮住's chain → Select › 羽化 → the edge-aware pass
            // → the snap → invert
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let (lgroup, lkind, limage, lmask, lrot) = {
                let l = &layers[li];
                (l.get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false),
                 l.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("mask").and_then(|mk| mk.get("file")).and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("transform").and_then(|t| t.get("rotation")).and_then(|v| v.as_f64()).unwrap_or(0.0))
            };
            if lgroup { fail("refineMask: a group carries no raster — setMask the group instead"); }
            let num = |k: &str| op.get(k).and_then(|v| v.as_f64());
            let (expand, smooth, shift_edge, contrast, feather_px) =
                (num("expand"), num("smooth"), num("shiftEdge"), num("contrast"), num("feather"));
            let guided = op.get("guided").filter(|v| v.is_object());
            let snap = op.get("snap").filter(|v| v.is_object());
            let invert = op.get("invert").and_then(|v| v.as_bool()).unwrap_or(false);
            if expand.is_none() && smooth.is_none() && shift_edge.is_none() && contrast.is_none()
                && feather_px.is_none() && guided.is_none() && snap.is_none() && !invert {
                fail("refineMask: nothing to do — give expand, smooth, shiftEdge, contrast, feather, guided, snap or invert");
            }
            let range = |v: Option<f64>, lo: f64, hi: f64, name: &str| {
                if let Some(v) = v {
                    if !v.is_finite() || v < lo || v > hi { fail(&format!("refineMask {name}: expected {lo}..{hi}, got {v}")); }
                }
            };
            range(expand, -500.0, 500.0, "expand");
            range(smooth, 0.0, 100.0, "smooth");
            range(shift_edge, -500.0, 500.0, "shiftEdge");
            range(contrast, 1.0, 20.0, "contrast");
            range(feather_px, 0.0, 200.0, "feather");
            // a guided or snap pass needs its radius; the threshold defaults
            let sub = |o: &serde_json::Value, name: &str, hi: f64| -> (f64, f64) {
                let radius = o.get("radius").and_then(|v| v.as_f64());
                range(radius, 1.0, hi, &format!("{name}.radius"));
                let radius = radius.unwrap_or_else(|| fail(&format!("refineMask {name}.radius: expected 1..{hi}")));
                let threshold = o.get("edgeThreshold").and_then(|v| v.as_f64());
                range(threshold, 0.0, 4000.0, &format!("{name}.edgeThreshold"));
                (radius, threshold.unwrap_or(120.0))
            };
            // the start: the layer's mask, or its own transparency when it has none
            let has_mask = !lmask.is_empty();
            let src_file = if has_mask { lmask.clone() } else { limage.clone() };
            if src_file.is_empty() { fail("refineMask: an adjustment layer without a mask has nothing to refine"); }
            let bytes = fs::read(root.join(&src_file)).unwrap_or_else(|e| fail(&format!("{src_file}: {e}")));
            let mut img = crate::decode_png(&bytes, &src_file);
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: drawImage + getImageData
            let (w, h) = (img.w as usize, img.h as usize);
            let mut mask: Vec<u8> = (0..w * h).map(|q| if has_mask { img.px[q * 4] } else { img.px[q * 4 + 3] }).collect();
            // The image the edges are read from, in the mask's space. TS draws
            // the layer into a canvas of the mask's size (resampled by Skia's
            // own filter where the sizes differ); here it is read 1:1, and a
            // layer of another size is refused rather than approximated.
            let pixels = || -> Vec<u8> {
                if lkind != "image" || limage.is_empty() { fail("refineMask guided/snap: needs an image layer with pixels to read edges from"); }
                if lrot != 0.0 { fail("refineMask guided/snap: layer rotation must be 0"); }
                let b = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
                let mut im = crate::decode_png(&b, &limage);
                crate::canvas_boundary(&mut im.px, crate::SKIA_READ);
                if im.w as usize != w || im.h as usize != h {
                    fail(&format!(
                        "refineMask guided/snap: the Rust engine reads the layer at its own size — the mask is {w}×{h} and the layer {}×{}; the TS engine resamples here (compo apply through the TS CLI)",
                        im.w, im.h));
                }
                im.px
            };
            if let Some(e) = expand {
                if e != 0.0 { mask = crate::refine_mask::expand_contract(&mask, w, h, e); }
            }
            if smooth.is_some() || shift_edge.is_some() || contrast.is_some() {
                mask = crate::refine_mask::refine_selection(&mask, w, h, smooth, shift_edge, contrast);
            }
            if let Some(f) = feather_px {
                if f >= 1.0 { mask = crate::refine_mask::feather(&mask, w, h, f); }
            }
            if let Some(g) = guided {
                let (radius, threshold) = sub(g, "guided", 200.0);
                mask = crate::refine_mask::guided_feather(&mask, &pixels(), w, h, radius, threshold);
            }
            if let Some(s) = snap {
                let (radius, threshold) = sub(s, "snap", 100.0);
                mask = crate::refine_mask::snap_to_edges(&mask, &pixels(), w, h, radius, threshold);
            }
            if invert {
                for v in mask.iter_mut() { *v = 255 - *v; }
            }
            let mut out = vec![0u8; w * h * 4];
            for (q, v) in mask.iter().enumerate() {
                out[q * 4] = *v;
                out[q * 4 + 1] = *v;
                out[q * 4 + 2] = *v;
                out[q * 4 + 3] = 255;
            }
            crate::canvas_boundary(&mut out, crate::SKIA_WRITE); // TS: putImageData + encode
            let rel = if has_mask { lmask.clone() } else { format!("images/{id}.mask.png") };
            let abs = root.join(&rel);
            fs::create_dir_all(abs.parent().unwrap()).unwrap_or_else(|e| fail(&format!("images/: {e}")));
            crate::hygiene::encode_png_kept(root, &abs, img.w, img.h, &out);
            if !has_mask {
                layers_mut(m)[li].as_object_mut().unwrap().insert("mask".into(),
                    serde_json::json!({"file": rel, "enabled": true, "linked": true}));
            }
        }
        "contentAwareScale" => {
            // seam carving (Avidan-Shamir): the natural raster carves to the
            // target size; the placed scale resets (transform.width/height
            // become the new size, x/y kept, flips stay in the transform).
            // Same guards as warp.
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (lkind, limage, ltransform) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, &id);
                let l = &layers[li];
                (l.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("transform").cloned())
            };
            if lkind != "image" || limage.is_empty() { fail("contentAwareScale: needs an image layer"); }
            let rot = ltransform.as_ref().and_then(|t| t.get("rotation")).and_then(|v| v.as_f64()).unwrap_or(0.0);
            if rot != 0.0 { fail("contentAwareScale: layer rotation must be 0 — bake the rotation first"); }
            if limage.to_lowercase().ends_with(".exr") || limage.to_lowercase().ends_with(".hdr") {
                fail("contentAwareScale: deep layers are not supported");
            }
            let out_w = op.get("width").and_then(|v| v.as_i64()).unwrap_or(-1);
            let out_h = op.get("height").and_then(|v| v.as_i64()).unwrap_or(-1);
            let bytes = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
            let mut img = crate::decode_png(&bytes, &limage);
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
            for (k, v, cur) in [("width", out_w, img.w as i64), ("height", out_h, img.h as i64)] {
                if v < 2 || v > 30000 { fail(&format!("contentAwareScale: {k} must be an integer in [2, 30000]")); }
                if (v - cur).abs() > cur * 2 {
                    fail(&format!("contentAwareScale: {k} {v} is beyond 2x of the current {cur} — the carving quality collapses past that"));
                }
            }
            let (out, ow, oh) = crate::cas::content_aware_scale(&img.px, img.w as usize, img.h as usize, out_w as usize, out_h as usize);
            let rel = limage.replace(".png", ".cas.png");
            let mut baked = out;
            crate::canvas_boundary(&mut baked, crate::SKIA_WRITE); // TS: putImageData + encode
            crate::hygiene::encode_png_kept(root, &root.join(&rel), ow as u32, oh as u32, &baked);
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let lobj = layers[li].as_object_mut().unwrap();
            lobj.insert("imageFile".into(), serde_json::Value::String(rel));
            let t = ltransform.unwrap_or_default();
            let gx = |k: &str| t.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
            lobj.insert("transform".into(), serde_json::json!({
                "x": gx("x"), "y": gx("y"), "width": ow, "height": oh,
            }));
        }
        "contentAwareMove" => {
            // PS's Content-Aware Move: the region's pixels paste at the
            // destination and the source hole content-aware fills — the fill
            // runs BEFORE the paste, so it never samples the moved object.
            // Layer-pixel coordinates; the transform stays untouched. Same
            // guards as warp.
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (lkind, limage, ltransform) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, &id);
                let l = &layers[li];
                (l.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("transform").cloned())
            };
            if lkind != "image" || limage.is_empty() { fail("contentAwareMove: needs an image layer"); }
            let rot = ltransform.as_ref().and_then(|t| t.get("rotation")).and_then(|v| v.as_f64()).unwrap_or(0.0);
            if rot != 0.0 { fail("contentAwareMove: layer rotation must be 0 — bake the rotation first"); }
            if limage.to_lowercase().ends_with(".exr") || limage.to_lowercase().ends_with(".hdr") || limage.to_lowercase().ends_with(".dpx") {
                fail("contentAwareMove: deep layers are not supported");
            }
            let gp = |k: &str, f: &str| op.pointer(&format!("/{k}/{f}")).and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
            let (rx, ry, rw, rh) = (gp("region", "x"), gp("region", "y"), gp("region", "w"), gp("region", "h"));
            let (tx, ty) = (gp("to", "x"), gp("to", "y"));
            for (k, v) in [("regionX", rx), ("regionY", ry), ("regionW", rw), ("regionH", rh), ("toX", tx), ("toY", ty)] {
                if v.fract() != 0.0 || v < -30000.0 || v > 30000.0 {
                    fail(&format!("contentAwareMove: {k} must be an integer (got {v})"));
                }
            }
            let (rx, ry, rw, rh) = (rx as i64, ry as i64, rw as i64, rh as i64);
            let (tx, ty) = (tx as i64, ty as i64);
            let bytes = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
            let mut img = crate::decode_png(&bytes, &limage);
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
            let iw = img.w as i64;
            let ih = img.h as i64;
            if rw < 1 || rh < 1 || rx < 0 || ry < 0 || rx + rw > iw || ry + rh > ih {
                fail(&format!("contentAwareMove: region must sit fully inside the {iw}×{ih} raster"));
            }
            // 1. the source block travels
            let mut block = vec![0u8; (rw * rh * 4) as usize];
            for y in 0..rh {
                for x in 0..rw {
                    let bi = ((y * rw + x) * 4) as usize;
                    let si = (((ry + y) * iw + rx + x) * 4) as usize;
                    block[bi..bi + 4].copy_from_slice(&img.px[si..si + 4]);
                }
            }
            // 2. the hole content-aware fills from the original surroundings
            let mut hole = vec![0u8; (iw * ih) as usize];
            for y in ry..ry + rh {
                for x in rx..rx + rw {
                    hole[(y * iw + x) as usize] = 255;
                }
            }
            let seed = op.get("seed").and_then(|v| v.as_i64()).unwrap_or(7).clamp(-2147483648, 2147483647) as i32;
            if !crate::patchfill::patch_fill(&mut img.px, iw as usize, ih as usize, &hole, seed as i32) {
                fail("contentAwareMove: the fill found no sources (region covers everything?)");
            }
            // 3. the block pastes at the destination, clipped at the raster
            for y in 0..rh {
                let dy = ty + y;
                if dy < 0 || dy >= ih { continue; }
                for x in 0..rw {
                    let dx = tx + x;
                    if dx < 0 || dx >= iw { continue; }
                    let bi = ((y * rw + x) * 4) as usize;
                    let di = ((dy * iw + dx) * 4) as usize;
                    img.px[di..di + 4].copy_from_slice(&block[bi..bi + 4]);
                }
            }
            crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE); // TS: putImageData + encode
            let rel = limage.replace(".png", ".moved.png");
            crate::hygiene::encode_png_kept(root, &root.join(&rel), img.w, img.h, &img.px);
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let lobj = layers[li].as_object_mut().unwrap();
            lobj.insert("imageFile".into(), serde_json::Value::String(rel));
        }
        "warp" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (lkind, limage, ltransform) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, &id);
                let l = &layers[li];
                (l.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 l.get("transform").cloned())
            };
            if lkind != "image" || limage.is_empty() { fail("warp: needs an image layer"); }
            let rot = ltransform.as_ref().and_then(|t| t.get("rotation")).and_then(|v| v.as_f64()).unwrap_or(0.0);
            if rot != 0.0 { fail("warp: layer rotation must be 0 — bake the rotation first"); }
            if limage.to_lowercase().ends_with(".exr") || limage.to_lowercase().ends_with(".hdr") {
                fail("warp: deep layers are not supported");
            }
            let corners_v = op.get("corners").and_then(|v| v.as_array()).cloned()
                .unwrap_or_else(|| fail("warp: needs exactly 4 corners (TL, TR, BR, BL)"));
            if corners_v.len() != 4 { fail("warp: needs exactly 4 corners (TL, TR, BR, BL)"); }
            let corners: [(f64, f64); 4] = std::array::from_fn(|i| {
                (corners_v[i].get("x").and_then(|v| v.as_f64()).unwrap_or(f64::NAN),
                 corners_v[i].get("y").and_then(|v| v.as_f64()).unwrap_or(f64::NAN))
            });
            let bytes = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
            let mut img = crate::decode_png(&bytes, &limage);
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
            let t = ltransform.unwrap_or_default();
            let gx = |k: &str| t.get(k).and_then(|v| v.as_f64());
            let (x0, y0) = (gx("x").unwrap_or(0.0), gx("y").unwrap_or(0.0));
            let target: [(f64, f64); 4] = std::array::from_fn(|i| {
                (corners[i].0 - x0, corners[i].1 - y0)
            });
            let flip_x = t.get("flipX").and_then(|v| v.as_bool()).unwrap_or(false);
            let flip_y = t.get("flipY").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut warped = crate::ops2::warp_pixels(&img.px, img.w as usize, img.h as usize, &target, flip_x, flip_y)
                .unwrap_or_else(|| fail("warp: corners are degenerate (zero area or non-finite)"));
            let rel = limage.replace(".png", ".warped.png");
            crate::canvas_boundary(&mut warped.rgba, crate::SKIA_WRITE); // TS: putImageData + encode
            crate::hygiene::encode_png_kept(root, &root.join(&rel), warped.w as u32, warped.h as u32, &warped.rgba);
            let layers = layers_mut(m);
            let li = find_idx(layers, &id);
            let lobj = layers[li].as_object_mut().unwrap();
            lobj.insert("imageFile".into(), serde_json::Value::String(rel));
            // whole values serialize as JS integers (TS warped dims are ints)
            let jn = |v: f64| if v.fract() == 0.0 { serde_json::Value::from(v as i64) } else { serde_json::Value::from(v) };
            lobj.insert("transform".into(), serde_json::json!({
                "x": jn(x0 + warped.x as f64), "y": jn(y0 + warped.y as f64),
                "width": jn(warped.w as f64), "height": jn(warped.h as f64)
            }));
        }
        "pathFromImage" => {
            let image_rel = op.get("image").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if !image_rel.starts_with("images/") || image_rel.contains("..") || !image_rel.ends_with(".png") {
                fail("pathFromImage: image must be an images/*.png project path");
            }
            if image_rel[7..].contains('/') || image_rel[7..].contains('\\') {
                fail("pathFromImage: image must be an images/*.png project path");
            }
            let threshold = op.get("threshold").and_then(|v| v.as_i64()).unwrap_or(128);
            if !(1..=254).contains(&threshold) { fail("pathFromImage: threshold must be an integer in 1..254"); }
            let tolerance = op.get("tolerance").and_then(|v| v.as_f64()).unwrap_or(2.0);
            if !(0.5..=20.0).contains(&tolerance) { fail("pathFromImage: tolerance must be in 0.5..20 px"); }
            let bytes = fs::read(root.join(&image_rel)).unwrap_or_else(|e| fail(&format!("{image_rel}: {e}")));
            let img = crate::decode_png(&bytes, &image_rel);
            let cw = m.get("canvas").and_then(|c| c.get("width")).and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            let ch = m.get("canvas").and_then(|c| c.get("height")).and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            if img.w as usize != cw || img.h as usize != ch {
                fail("pathFromImage: image must be canvas-sized (trace from a canvas-sized alpha)");
            }
            let alpha: Vec<u8> = img.px.chunks_exact(4).map(|p| p[3]).collect();
            let subs = crate::ops2::trace_mask_to_subpaths(&alpha, cw, ch, threshold as u8, tolerance);
            if subs.is_empty() { fail(&format!("pathFromImage: no area above threshold {threshold}")); }
            let obj = m.as_object_mut().unwrap();
            let mut list = obj.get("paths").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let used: Vec<String> = list.iter().filter_map(|p| p.get("id").and_then(|v| v.as_str()).map(String::from)).collect();
            let mut n = list.len() + 1;
            while used.contains(&format!("trace-{n}")) { n += 1; }
            let name = op.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let entry = serde_json::json!({ "id": format!("trace-{n}"), "name": if name.is_empty() { format!("描摹 {n}") } else { name }, "subpaths": subs });
            list.push(entry);
            obj.insert("paths".into(), serde_json::Value::Array(list));
            let ver = obj.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            if ver < 10 { obj.insert("version".into(), serde_json::Value::from(10)); }
        }
        "applyLensProfile" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (lkind, limage) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, &id);
                (layers[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 layers[li].get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            if lkind != "image" || limage.is_empty() { fail("applyLensProfile: needs an image layer"); }
            let model = op.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let maker = op.get("maker").and_then(|v| v.as_str()).map(String::from);
            let hits = crate::ops2::find_lens(&model, maker.as_deref());
            if hits.is_empty() { fail(&format!("applyLensProfile: no calibrated lens matches \"{model}\"")); }
            let entry = &hits[0];
            let focal_rows = entry.get("d").or_else(|| entry.get("v")).or_else(|| entry.get("t"))
                .and_then(|v| v.as_array()).cloned()
                .unwrap_or_else(|| fail("applyLensProfile: no calibrated rows"));
            let first = focal_rows[0].get(0).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let last = focal_rows[focal_rows.len() - 1].get(0).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let focal = op.get("focal").and_then(|v| v.as_f64()).unwrap_or((first + last) / 2.0);
            // profileAt: interp each row-set at the focal
            let interp = |key: &str| -> Option<Vec<f64>> {
                crate::ops2::interp_at(entry.get(key).and_then(|v| v.as_array()), focal)
            };
            let profile = serde_json::json!({
                "distortion": interp("d"),
                "tca": interp("t"),
                "vignette": interp("v"),
            });
            let bytes = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
            let mut img = crate::decode_png(&bytes, &limage);
            // the TS op reads/writes through the canvas (getImageData /
            // putImageData + encode) — apply its measured boundaries
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ);
            crate::ops2::apply_lens_profile_rgba(&mut img.px, img.w as usize, img.h as usize, &profile,
                op.get("parts"));
            crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE);
            crate::hygiene::encode_png_kept(root, &root.join(&limage), img.w, img.h, &img.px);
        }
        "heal" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (lkind, limage) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, &id);
                (layers[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 layers[li].get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            if lkind != "image" || limage.is_empty() { fail("heal: needs an image layer"); }
            let bytes = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
            let mut img = crate::decode_png(&bytes, &limage);
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
            let (w, h) = (img.w as usize, img.h as usize);
            let region = op.get("region").unwrap_or_else(|| fail("heal: needs region"));
            let g = |k: &str| region.get(k).and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
            let x0 = (g("x").round().max(0.0)) as usize;
            let y0 = (g("y").round().max(0.0)) as usize;
            let x1 = ((g("x") + g("w")).round() as usize).min(w);
            let y1 = ((g("y") + g("h")).round() as usize).min(h);
            if x1 <= x0 || y1 <= y0 { fail("heal: region does not intersect the layer"); }
            let seed = op.get("seed").and_then(|v| v.as_i64()).unwrap_or(7) as i32;
            let mut coverage = vec![0u8; w * h];
            for y in y0..y1 { for x in x0..x1 { coverage[y * w + x] = 255; } }
            let mode = op.get("mode").and_then(|v| v.as_str()).unwrap_or("content-aware").to_string();
            let mut healed = false;
            if mode == "content-aware" {
                healed = crate::patchfill::patch_fill(&mut img.px, w, h, &coverage, seed);
            }
            if !healed {
                // heal.ts is premultiplied; coverage carries the full rect.
                // Both conversions are Uint8ClampedArray stores in TS: f64,
                // ties-even — not truncating f32 casts
                let mut prem = vec![0u8; w * h * 4];
                for i in 0..w * h {
                    let a = img.px[i * 4 + 3] as f64 / 255.0;
                    prem[i * 4] = crate::ties_even_u8_f64(img.px[i * 4] as f64 * a);
                    prem[i * 4 + 1] = crate::ties_even_u8_f64(img.px[i * 4 + 1] as f64 * a);
                    prem[i * 4 + 2] = crate::ties_even_u8_f64(img.px[i * 4 + 2] as f64 * a);
                    prem[i * 4 + 3] = img.px[i * 4 + 3];
                }
                let sm: u32 = if mode == "texture" { 1 } else if mode == "proximity" { 2 } else { 0 };
                if crate::heal::spot_heal(&mut prem, &coverage, w, h, 1.0, sm, seed) {
                    for i in 0..w * h {
                        let a = prem[i * 4 + 3] as f64;
                        for c in 0..3 {
                            img.px[i * 4 + c] = if a > 0.0 {
                                crate::ties_even_u8_f64((prem[i * 4 + c] as f64 * 255.0 / a).min(255.0))
                            } else { 0 };
                        }
                        img.px[i * 4 + 3] = prem[i * 4 + 3];
                    }
                    healed = true;
                }
            }
            if !healed {
                fail("heal: no usable context around the region — erase instead");
            }
            crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE); // TS: putImageData + encode
            crate::hygiene::encode_png_kept(root, &root.join(&limage), img.w, img.h, &img.px);
        }
        "liquify" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (lkind, limage) = {
                let layers = layers_mut(m);
                let li = find_idx(layers, &id);
                (layers[li].get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                 layers[li].get("imageFile").and_then(|v| v.as_str()).unwrap_or("").to_string())
            };
            if lkind != "image" || limage.is_empty() { fail("liquify: needs an image layer"); }
            let strokes = op.get("strokes").and_then(|v| v.as_array()).cloned()
                .unwrap_or_else(|| fail("liquify: needs at least one stroke"));
            let bytes = fs::read(root.join(&limage)).unwrap_or_else(|e| fail(&format!("{limage}: {e}")));
            let mut img = crate::decode_png(&bytes, &limage);
            crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
            let (w, h) = (img.w as usize, img.h as usize);
            let cell = op.get("cell").and_then(|v| v.as_f64()).unwrap_or_else(|| crate::liquify::auto_cell(w, h));
            let mut field = crate::liquify::LiquifyField::new(0.0, 0.0, w, h, cell);
            for st in &strokes {
                let tool = st.get("tool").and_then(|v| v.as_str())
                    .unwrap_or_else(|| fail("liquify: every stroke needs a tool")).to_string();
                let size = st.get("size").and_then(|v| v.as_f64())
                    .unwrap_or_else(|| fail("liquify: stroke size must be > 0"));
                if !(size.is_finite() && size > 0.0) { fail("liquify: stroke size must be > 0"); }
                let pressure = st.get("pressure").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let pts = st.get("points").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                let points: Vec<(f64, f64, f64)> = pts.iter().map(|p| {
                    let arr = p.as_array().cloned().unwrap_or_default();
                    let g = |k: usize| arr.get(k).and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
                    (g(0), g(1), if arr.len() >= 3 { g(2) } else { 1.0 })
                }).collect();
                field.apply_stroke(&crate::ops2::LiquifyStrokeData {
                    tool, size, pressure,
                    rate: st.get("rate").and_then(|v| v.as_f64()),
                    density: st.get("density").and_then(|v| v.as_f64()),
                    amount: st.get("amount").and_then(|v| v.as_f64()),
                    points,
                });
            }
            if let Some(out) = crate::liquify::apply_liquify_to_rgba(&img.px, w, h, &field) {
                img.px = out;
            }
            crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE); // TS: putImageData + encode
            crate::hygiene::encode_png_kept(root, &root.join(&limage), img.w, img.h, &img.px);
        }
        "importImage" => {
            let as_name = op.get("as").and_then(|v| v.as_str()).unwrap_or_else(|| fail("importImage without as"));
            if let Some(fill) = op.get("fill") {
                synthesize_png(root, &format!("images/{as_name}.png"), fill);
            } else {
                let src = op.get("source").and_then(|v| v.as_str()).unwrap_or_else(|| fail("importImage needs exactly one of source / fill"));
                stage_external(root, as_name, src);
            }
        }
        "replaceImage" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("replaceImage without id"));
            if let Some(fill) = op.get("fill") {
                let layers = layers_mut(m);
                let i = find_idx(layers, id);
                let file = layers[i].get("imageFile").and_then(|v| v.as_str())
                    .unwrap_or_else(|| fail(&format!("replaceImage: \"{id}\" is not an image layer carrying pixels"))).to_string();
                synthesize_png(root, &file, fill);
            } else {
                let src = op.get("source").and_then(|v| v.as_str()).unwrap_or_else(|| fail("replaceImage needs exactly one of source / fill"));
                let layers = layers_mut(m);
                let i = find_idx(layers, id);
                let file = layers[i].get("imageFile").and_then(|v| v.as_str())
                    .unwrap_or_else(|| fail(&format!("replaceImage: \"{id}\" is not an image layer carrying pixels"))).to_string();
                // the TS copies the copyable set verbatim INTO the existing
                // file path (the container may legitimately keep a stale ext;
                // decoders sniff content, not names)
                let ext = src.rsplit('.').next().unwrap_or("").to_lowercase();
                if !["png", "jpg", "jpeg", "webp", "svg"].contains(&ext.as_str()) {
                    fail(&format!("replaceImage .{ext} — the copyable set is .png/.jpg/.jpeg/.webp/.svg"));
                }
                let bytes = fs::read(src).unwrap_or_else(|e| fail(&format!("{src}: {e}")));
                crate::hygiene::write_kept(root, &root.join(&file), &bytes);
            }
        }
        "faceParse" => crate::portrait::op_face_parse(m, root, op),
        "portraitTone" => crate::portrait::op_portrait_tone(m, root, op),
        "portraitGlaze" => crate::portrait::op_portrait_glaze(m, root, op),
        "portraitDetail" => crate::portrait::op_portrait_detail(m, root, op),
        "portraitFeatures" => fail("portraitFeatures: legacy Canvas2D/Skia vector path not carried in the Rust engine (superseded by portraitTone + fieldStrokes + portraitDetail + portraitGlaze) — take this op to the TS CLI (compo apply)"),
        "portraitInk" => fail("portraitInk: legacy Canvas2D/Skia vector path not carried in the Rust engine (superseded by portraitTone + fieldStrokes + portraitDetail + portraitGlaze) — take this op to the TS CLI (compo apply)"),
        "toneBands" => crate::tone_bands::op_tone_bands(m, root, op),
        "fieldStrokes" => crate::field_strokes::op_field_strokes(m, root, op),
        other => fail(&format!("unknown op: {other:?} — the op surface ports increment by increment (R2)")),
    }
}

// setMask family — masks synthesize from shapes (rect exact, ellipse by
// area coverage), snap against the layer's own alpha, or key a colour out.

use crate::{decode_png, encode_png, muldiv255round, ties_even_u8, Rgba};

/// CSS hex colour: #rgb / #rgba / #rrggbb / #rrggbbaa → straight RGBA
/// (the TS validates the same four forms)
fn hex_rgba(c: &str) -> [u8; 4] {
    let h = c.trim_start_matches('#');
    let nib = |i: usize| u8::from_str_radix(&h[i..i + 1], 16).unwrap_or(0);
    let byte = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).unwrap_or(0);
    match h.len() {
        3 => [nib(0) * 17, nib(1) * 17, nib(2) * 17, 255],
        4 => [nib(0) * 17, nib(1) * 17, nib(2) * 17, nib(3) * 17],
        6 => [byte(0), byte(2), byte(4), 255],
        8 => [byte(0), byte(2), byte(4), byte(6)],
        _ => [255, 255, 255, 255],
    }
}

fn hex(c: &str) -> [u8; 3] {
    let v = hex_rgba(c);
    [v[0], v[1], v[2]]
}

/// synthesizePng: a canvas filled with the background (optional) and the
/// shapes, encoded. The canvas is the premul STORE: a solid fill at alpha a
/// stores P(c,a); shapes source-over in u8 — rect coverage 1, ellipse
/// coverage from the ported Skia analytic-AA rasterizer (crate::aaa).
fn synthesize_png(root: &Path, rel: &str, fill: &serde_json::Value) {
    let w = fill.get("width").and_then(|v| v.as_u64()).unwrap_or_else(|| fail("fill.width")) as u32;
    let h = fill.get("height").and_then(|v| v.as_u64()).unwrap_or_else(|| fail("fill.height")) as u32;
    let mut store = vec![0u8; (w * h * 4) as usize];
    if let Some(bg) = fill.get("background").and_then(|v| v.as_str()) {
        let c = hex_rgba(bg);
        let a = c[3];
        let pm = [crate::sk_p_pub(c[0], a), crate::sk_p_pub(c[1], a), crate::sk_p_pub(c[2], a), a];
        for p in store.chunks_exact_mut(4) { p.copy_from_slice(&pm); }
    }
    let empty = Vec::new();
    for sh in fill.get("shapes").and_then(|v| v.as_array()).unwrap_or(&empty) {
        let c = hex_rgba(sh.get("color").and_then(|v| v.as_str()).unwrap_or("#ffffff"));
        let g = |k: &str| sh.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let (x, y, sw, shh) = (g("x"), g("y"), g("width"), g("height"));
        let is_ellipse = sh.get("shape").and_then(|v| v.as_str()) == Some("ellipse");
        let x0 = x.floor().max(0.0) as i64;
        let y0 = y.floor().max(0.0) as i64;
        let x1 = (x + sw).ceil().min(w as f64) as i64;
        let y1 = (y + shh).ceil().min(h as f64) as i64;
        let src_pm = [crate::sk_p_pub(c[0], c[3]), crate::sk_p_pub(c[1], c[3]), crate::sk_p_pub(c[2], c[3]), c[3]];
        // the canvas draw: ctx.ellipse(x+w/2, y+h/2, w/2, h/2, 0, 0, 2π)
        // with f64 args saturated to f32 — the AAA coverage reproduces it
        let oval = if is_ellipse {
            let (cov, cl, ct, cbw) = crate::aaa::aaa_oval_coverage(
                (x + sw / 2.0) as f32, (y + shh / 2.0) as f32, (sw / 2.0) as f32, (shh / 2.0) as f32,
                w as i32, h as i32,
            );
            Some((cov, cl, ct, cbw))
        } else { None };
        for py in y0..y1 {
            for pxx in x0..x1 {
                let cov_byte = if let Some((cov, cl, ct, cbw)) = &oval {
                    let (gx, gy) = (pxx as i32 - cl, py as i32 - ct);
                    if gx < 0 || gy < 0 || gx >= *cbw || (gy as usize) >= cov.len() / (*cbw as usize).max(1) { continue; }
                    cov[gy as usize * *cbw as usize + gx as usize]
                } else { 255u8 };
                if cov_byte == 0 { continue; }
                let i = ((py * w as i64 + pxx) * 4) as usize;
                // source-over at coverage: the src premul scales by the
                // coverage byte (div255), then the measured srcover
                let s: [u8; 4] = [crate::sk_d_pub(src_pm[0], cov_byte), crate::sk_d_pub(src_pm[1], cov_byte),
                                  crate::sk_d_pub(src_pm[2], cov_byte), crate::sk_d_pub(src_pm[3], cov_byte)];
                crate::sk_composite_pub(&mut store[i..i + 4], s);
            }
        }
    }
    // the encoder un-premultiplies the store
    let mut out = vec![0u8; store.len()];
    for (o, d) in out.chunks_exact_mut(4).zip(store.chunks_exact(4)) {
        let a = d[3];
        o[3] = a;
        o[0] = crate::sk_uenc_pub(a, d[0]); o[1] = crate::sk_uenc_pub(a, d[1]); o[2] = crate::sk_uenc_pub(a, d[2]);
    }
    let abs = root.join(rel);
    fs::create_dir_all(abs.parent().unwrap()).unwrap_or_else(|e| fail(&format!("images/: {e}")));
    crate::hygiene::encode_png_kept(root, &abs, w, h, &out);
}

/// rect: exact fillRect; ellipse: Skia's analytic AA (crate::aaa — the
/// ported rasterizer, matching the canvas ctx.ellipse fill).
fn draw_shape(px: &mut [u8], w: u32, h: u32, sh: &serde_json::Value) {
    let g = |k: &str| sh.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let color = hex(sh.get("color").and_then(|v| v.as_str()).unwrap_or("#ffffff"));
    let (x, y, sw, shh) = (g("x"), g("y"), g("width"), g("height"));
    let is_ellipse = sh.get("shape").and_then(|v| v.as_str()) == Some("ellipse");
    let x0 = x.floor().max(0.0) as i64;
    let y0 = y.floor().max(0.0) as i64;
    let x1 = (x + sw).ceil().min(w as f64) as i64;
    let y1 = (y + shh).ceil().min(h as f64) as i64;
    // the mask canvas is opaque (black bg): the shape colour simply blends
    // over it at the coverage — rect coverage is 1, ellipse is the AAA byte
    let oval = if is_ellipse {
        Some(crate::aaa::aaa_oval_coverage(
            (x + sw / 2.0) as f32, (y + shh / 2.0) as f32, (sw / 2.0) as f32, (shh / 2.0) as f32,
            w as i32, h as i32,
        ))
    } else { None };
    for py in y0..y1 {
        for pxx in x0..x1 {
            let (cov, covf) = if let Some((cv, cl, ct, cbw)) = &oval {
                let (gx, gy) = (pxx as i32 - cl, py as i32 - ct);
                if gx < 0 || gy < 0 || gx >= *cbw || (gy as usize) >= cv.len() / (*cbw as usize).max(1) { continue; }
                let b = cv[gy as usize * *cbw as usize + gx as usize];
                (b, b as f32 / 255.0)
            } else { (255u8, 1.0f32) };
            let _ = cov;
            let i = ((py * w as i64 + pxx) * 4) as usize;
            for c in 0..3 {
                px[i + c] = ties_even_u8(color[c] as f32 * covf + px[i + c] as f32 * (1.0 - covf));
            }
            px[i + 3] = 255;
        }
    }
}

fn synthesize_mask(root: &Path, abs: &std::path::Path, w: u32, h: u32, background: &str, shapes: &[serde_json::Value]) {
    let mut px = vec![0u8; (w * h * 4) as usize];
    let bg = hex(background);
    for p in px.chunks_exact_mut(4) { p[0] = bg[0]; p[1] = bg[1]; p[2] = bg[2]; p[3] = 255; }
    for sh in shapes { draw_shape(&mut px, w, h, sh); }
    crate::hygiene::encode_png_kept(root, abs, w, h, &px);
}

/// regionMaskPng: white inside the contracted rect; snap gates each pixel on
/// the layer's own alpha > 60 (unscaled 1:1 for R2 — the transform-aware
/// unscale is the resample increment's neighbour).
fn region_mask(abs: &std::path::Path, dir: &Path, layer_file: &str, canvas: (u32, u32),
               r: &serde_json::Value, contract: f64, snap: bool, invert: bool) {
    let g = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let (rx, ry, rw, rh) = (g("x"), g("y"), g("w"), g("h"));
    if rw <= 2.0 * contract || rh <= 2.0 * contract {
        fail("setMask region: contract eats the whole rect");
    }
    let alpha: Option<Rgba> = if snap {
        let bytes = fs::read(dir.join(layer_file)).unwrap_or_else(|e| fail(&format!("{layer_file}: {e}")));
        Some(decode_png(&bytes, layer_file))
    } else { None };
    let (cw, ch) = canvas;
    let x0 = (rx + contract).round().max(0.0) as i64;
    let y0 = (ry + contract).round().max(0.0) as i64;
    let x1 = ((rx + rw - contract).round() as i64).min(cw as i64);
    let y1 = ((ry + rh - contract).round() as i64).min(ch as i64);
    let on = if invert { 0u8 } else { 255u8 };
    let off = if invert { 255u8 } else { 0u8 };
    let mut px = vec![off; (cw * ch * 4) as usize];
    for p in px.chunks_exact_mut(4) { p[3] = 255; p[0] = off; p[1] = off; p[2] = off; }
    for py in y0..y1 {
        for pxx in x0..x1 {
            let inside = match &alpha {
                None => true,
                Some(a) => {
                    let lw = a.w as i64;
                    let lh = a.h as i64;
                    let lx = (pxx * lw / cw as i64).clamp(0, lw - 1);
                    let ly = (py * lh / ch as i64).clamp(0, lh - 1);
                    a.px[((ly * lw + lx) * 4 + 3) as usize] > 60
                }
            };
            if inside {
                let i = ((py * cw as i64 + pxx) * 4) as usize;
                px[i] = on; px[i + 1] = on; px[i + 2] = on;
            }
        }
    }
    crate::hygiene::encode_png_kept(dir, abs, cw, ch, &px);
}

fn key_color_mask(abs: &std::path::Path, dir: &Path, layer_file: &str,
                  key: [f64; 3], tol_in: f64, invert: bool) {
    let bytes = fs::read(dir.join(layer_file)).unwrap_or_else(|e| fail(&format!("{layer_file}: {e}")));
    let mut img = decode_png(&bytes, layer_file);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS keys the getImageData bytes
    let tol = tol_in.clamp(0.0, 255.0);
    let mut px = img.px.clone();
    for p in px.chunks_exact_mut(4) {
        let on_key = (p[0] as f64 - key[0]).abs() <= tol
            && (p[1] as f64 - key[1]).abs() <= tol
            && (p[2] as f64 - key[2]).abs() <= tol;
        let v = if on_key != invert { 0u8 } else { 255u8 };
        p[0] = v; p[1] = v; p[2] = v; p[3] = 255;
    }
    crate::hygiene::encode_png_kept(dir, abs, img.w, img.h, &px);
}

// ---- what an op writes, and the stamps that follow -----------------------------

/// what an op rewrites in a layer (`ops.ts`: `What`)
#[derive(Clone, Copy, PartialEq, Eq)]
enum What {
    Pixels,
    Mask,
    Existence,
    Place,
}

/// ops that rewrite a layer whole (`WHOLESALE` in ops.ts)
const WHOLESALE: &[&str] = &[
    "removeLayer", "replaceImage", "importImage", "setStrokes", "setLayerAnimation",
    "warp", "contentAwareScale", "contentAwareMove", "frequencySeparate", "cleanMatte", "softenBoundary", "applyLensProfile",
    "setMask", "clearMask", "setMaskSource", "pathToMask", "applyImage", "calculations", "refineMask",
];

/// the ops that write a layer's own raster (`PIXEL_OPS` in ops.ts)
const PIXEL_OPS: &[&str] = &[
    "setStrokes", "addStrokes", "heal", "paintGradient", "paintBucket", "lassoFill", "paintPowerStroke",
    "convStrokes", "softenBoundary", "paintProcedural", "applyLensProfile", "liquify", "warp",
    "contentAwareScale", "contentAwareMove", "puppetWarp", "frequencySeparate", "cleanMatte", "replaceImage",
    "setLayerAnimation",
];

/// The layers an op rewrites, what it rewrites in them, and whether the op
/// itself is a whole rewrite (`opTargets` in ops.ts). Read before the op runs,
/// off the manifest as it is then.
fn op_targets(op: &serde_json::Value, m: &serde_json::Value) -> Vec<(String, What, bool)> {
    let name = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
    let text = |key: &str| op.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let one = |id: &str, what: What| if id.is_empty() { Vec::new() } else { vec![(id.to_string(), what, false)] };
    let layers = m.get("layers").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let sharing = |rel: String| layers.iter()
        .filter(|l| l.get("imageFile").and_then(|v| v.as_str()) == Some(rel.as_str()))
        .filter_map(|l| l.get("id").and_then(|v| v.as_str()).map(|id| (id.to_string(), What::Pixels, false)))
        .collect::<Vec<_>>();
    match name {
        // a folder goes with everything under it (removal_closure), and so does
        // the guard: a locked layer anywhere inside refuses, and so does the owner's
        "removeLayer" => removal_closure(&layers, &[text("id")]).into_iter().map(|id| (id, What::Existence, false)).collect(),
        "updateLayer" => {
            // properties are free on a locked layer; a patch that swaps the mask
            // is a mask change, one that replaces the stroke records a whole rewrite
            let patch = op.get("patch");
            let has = |k: &str| patch.map(|p| p.get(k).is_some()).unwrap_or(false);
            let mut out = Vec::new();
            let id = text("id");
            if !id.is_empty() {
                if has("mask") || has("maskSourceId") { out.push((id.clone(), What::Mask, false)); }
                if has("strokes") { out.push((id, What::Pixels, true)); }
            }
            out
        }
        "setMask" | "clearMask" | "setMaskSource" | "applyImage" | "calculations" | "refineMask" => one(&text("id"), What::Mask),
        "pathToMask" => one(&text("layerId"), What::Mask),
        "strokePath" => one(&text("id"), if op.get("target").and_then(|v| v.as_str()) == Some("mask") { What::Mask } else { What::Pixels }),
        "faceRender" | "faceDetail" | "faceOutline" | "planStrokes" => one(&text("into"), What::Pixels),
        "replaceImage" => {
            let mut out = one(&text("id"), What::Pixels);
            let own = layers.iter().find(|l| l.get("id").and_then(|v| v.as_str()) == Some(text("id").as_str()))
                .and_then(|l| l.get("imageFile").and_then(|v| v.as_str()).map(String::from));
            if let Some(own) = own { out.extend(sharing(own)); }
            out
        }
        // overwrites images/<as>.png in place: every layer on that file changes
        "importImage" => sharing(format!("images/{}.png", text("as"))),
        "alignLayers" | "distributeLayers" => op.get("ids").and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|id| (id.to_string(), What::Place, false))).collect())
            .unwrap_or_default(),
        "replayRevision" => {
            let tid = op.get("id").and_then(|v| v.as_str()).map(String::from).or_else(|| {
                let rev_id = op.get("revision").and_then(|v| v.as_str()).unwrap_or("");
                m.get("revisions").and_then(|v| v.as_array()).and_then(|rs| {
                    rs.iter().find(|r| r.get("id").and_then(|x| x.as_str()) == Some(rev_id))
                        .and_then(|r| r.get("layer").and_then(|x| x.as_str()).map(String::from))
                })
            });
            let whole = op.get("append").and_then(|v| v.as_bool()) == Some(false);
            match tid {
                Some(id) if !id.is_empty() => vec![(id, What::Pixels, whole)],
                _ => Vec::new(),
            }
        }
        _ if PIXEL_OPS.contains(&name) => one(&text("id"), What::Pixels),
        _ => Vec::new(),
    }
}

const UNATTRIBUTED: &str = "carries no record of who made it";

/// Why the layer is protected, or `None` when it is not (`protectedWhy` in
/// ops.ts): made by the owner, painted on by them, carrying their strokes — or
/// with no record at all (fails closed).
fn protected_why(layer: &serde_json::Value) -> Option<&'static str> {
    if layer.get("madeBy").and_then(|v| v.as_str()) == Some("owner") {
        return Some("is made by the owner");
    }
    if layer.get("touchedBy").and_then(|v| v.as_array())
        .map(|a| a.iter().any(|x| x.as_str() == Some("owner")))
        .unwrap_or(false)
    {
        return Some("was painted on by the owner");
    }
    if layer.get("strokes").and_then(|v| v.as_array())
        .map(|a| a.iter().any(|st| st.get("by").and_then(|x| x.as_str()) == Some("owner")))
        .unwrap_or(false)
    {
        return Some("holds strokes by the owner");
    }
    if layer.get("madeBy").and_then(|v| v.as_str()) == Some("agent") { None } else { Some(UNATTRIBUTED) }
}

/// How a batch gets past an unread correction (`readFirst` in ops.ts).
fn read_first(unread: &[&serde_json::Value]) -> String {
    let n = unread.len();
    let names = unread.iter().map(|r| {
        let name = r.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let id = r.get("id").and_then(|v| v.as_str()).unwrap_or("");
        format!("\"{name}\" ({id})")
    }).collect::<Vec<_>>().join(", ");
    let ids = unread.iter().map(|r| {
        let id = r.get("id").and_then(|v| v.as_str()).unwrap_or("");
        format!("\"{id}\"")
    }).collect::<Vec<_>>().join(", ");
    let s = if n == 1 { "" } else { "s" };
    let verb = if n == 1 { "is" } else { "are" };
    let pron = if n == 1 { "it" } else { "them" };
    format!("{n} correction revision{s} by the owner {verb} unread — {names}. Read {pron} first (compo_revisions returns the overlay of each), then pass read: [{ids}] with the batch; force alone does not carry a rule over the owner's hand")
}

/// Refuses an op that a locked layer, or a layer that is (or may be) the
/// owner's, must refuse (`guard` in `src/ops.ts`, item 3.15). While the owner
/// has an unread correction revision, `force` is suspended for a whole rewrite
/// and for re-attribution.
fn guard(m: &serde_json::Value, op: &serde_json::Value) -> Result<(), String> {
    let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
    let force = op.get("force").and_then(|v| v.as_bool()) == Some(true);
    let unread: Vec<&serde_json::Value> = m.get("revisions").and_then(|v| v.as_array())
        .map(|a| a.iter().filter(|r| r.get("read").map(|x| x.is_null()).unwrap_or(true)).collect())
        .unwrap_or_default();
    if force && unread.is_empty() {
        return Ok(());
    }
    let layers = m.get("layers").and_then(|v| v.as_array());
    let find_layer = |id: &str| layers.and_then(|a| a.iter().find(|l| l.get("id").and_then(|v| v.as_str()) == Some(id)));

    for (id, what, whole) in op_targets(op, m) {
        let Some(layer) = find_layer(&id) else { continue };
        if layer.get("locked").and_then(|v| v.as_bool()).unwrap_or(false) && !force {
            let change = match what {
                What::Existence => "being removed",
                What::Place => "being moved",
                What::Pixels => "changes to its pixels",
                What::Mask => "changes to its mask",
            };
            return Err(format!("{op_name}: layer \"{id}\" is locked and refuses {change}. Unlock it first (updateLayer {{ id: \"{id}\", patch: {{ locked: null }} }}), or pass force: true on the op when the edit is meant"));
        }
        let why = if what == What::Place { None } else { protected_why(layer) };
        if let Some(why) = why {
            if WHOLESALE.contains(&op_name) || whole {
                if !unread.is_empty() {
                    return Err(format!("{op_name}: layer \"{id}\" {why}, and {op_name} would rewrite it whole — {}", read_first(&unread)));
                }
                if force {
                    continue;
                }
                let out = if why == UNATTRIBUTED {
                    format!("Look at it first (compo_render with layers: [\"{id}\"]), then pass force: true on the op when the rewrite is meant — and if the layer is the agent's own, say so once (updateLayer {{ id: \"{id}\", patch: {{ madeBy: \"agent\" }}, force: true }}) and it stops asking")
                } else {
                    "Paint onto it instead, or pass force: true on the op when the rewrite is meant".to_string()
                };
                return Err(format!("{op_name}: layer \"{id}\" {why}, and {op_name} would rewrite it whole. {out}"));
            }
        }
    }
    // the record is what protects a layer, so re-attributing a protected one
    // is a guarded act too — every release from the guard is one `force`
    if op_name == "updateLayer" {
        let patch = op.get("patch").and_then(|v| v.as_object());
        if patch.map(|p| p.contains_key("madeBy") || p.contains_key("touchedBy")).unwrap_or(false) {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(why) = find_layer(id).and_then(protected_why) {
                if !unread.is_empty() {
                    return Err(format!("{op_name}: layer \"{id}\" {why}; changing who it is recorded as waits on the owner's corrections — {}", read_first(&unread)));
                }
                return Err(format!("{op_name}: layer \"{id}\" {why}; changing who it is recorded as needs force: true on the op"));
            }
        }
    }
    Ok(())
}

fn layer_id(l: &serde_json::Value) -> String {
    l.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// What a raster transform read — its layer's file, the file's stamp and the
/// layer's placement as they were when the op ran (`rasterInputOf` in ops.ts).
/// The recipe keeps it (`input`, format v26): the ops the Rust apply carries
/// among the six, judged by name as the TS judges them.
fn raster_input_of(op: &serde_json::Value, m: &serde_json::Value, root: &Path) -> Option<serde_json::Value> {
    const OPS: [&str; 6] = ["warp", "contentAwareScale", "contentAwareMove", "puppetWarp", "cleanMatte", "applyLensProfile"];
    if !OPS.contains(&op.get("op").and_then(|v| v.as_str()).unwrap_or("")) {
        return None;
    }
    let id = op.get("id").and_then(|v| v.as_str())?;
    let layer = m.get("layers").and_then(|l| l.as_array())?.iter().find(|l| l.get("id").and_then(|v| v.as_str()) == Some(id))?;
    if layer.get("kind").and_then(|v| v.as_str()) != Some("image") {
        return None;
    }
    let file = layer.get("imageFile").and_then(|v| v.as_str())?;
    let stamp = match fs::metadata(root.join(file)) {
        Ok(meta) => crate::hygiene::stamp_of(meta.len(), crate::hygiene::mtime_ms(&meta)),
        Err(_) => "missing".to_string(),
    };
    let mut o = serde_json::Map::new();
    o.insert("file".into(), serde_json::json!(file));
    o.insert("stamp".into(), serde_json::json!(stamp));
    if let Some(t) = layer.get("transform").filter(|t| !t.is_null()) {
        o.insert("transform".into(), t.clone());
    }
    Some(serde_json::Value::Object(o))
}

/// The TS engine's stamps after an op (the end of `applyOne` in ops.ts): every
/// layer the op made is the agent's; every layer it wrote is touched by the
/// agent (a move is not a write); and a layer whose pixels an op makes from
/// its parameters alone carries the recipe — the op and its parameters,
/// detached — so it can be made again.
fn stamp_after_op(m: &mut serde_json::Value, op: &serde_json::Value, known: &[String], targets: &[(String, What, bool)], read: Option<&serde_json::Value>) {
    let name = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
    let layers = layers_mut(m);
    for l in layers.iter_mut() {
        if !known.contains(&layer_id(l)) {
            let o = l.as_object_mut().unwrap();
            if !o.contains_key("madeBy") {
                o.insert("madeBy".into(), serde_json::json!("agent"));
            }
        }
    }
    for (id, what, _) in targets {
        // the maker writing to their own layer is no news
        if *what == What::Place || !known.contains(id) {
            continue;
        }
        let Some(l) = layers.iter_mut().find(|l| layer_id(l) == *id) else { continue };
        let o = l.as_object_mut().unwrap();
        if o.get("madeBy").and_then(|v| v.as_str()) == Some("agent") {
            continue;
        }
        let touched = o.get("touchedBy").and_then(|v| v.as_array()).map(|a| a.iter().any(|x| x.as_str() == Some("agent"))).unwrap_or(false);
        if !touched {
            let mut list = o.get("touchedBy").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            list.push(serde_json::json!("agent"));
            o.insert("touchedBy".into(), serde_json::Value::Array(list));
        }
    }
    if !crate::hygiene::BAKING_OPS.contains(&name) {
        return;
    }
    let mut params = op.as_object().cloned().unwrap_or_default();
    params.shift_remove("op");
    params.shift_remove("force");
    let made: Vec<String> = layers.iter().filter(|l| !known.contains(&layer_id(l))).map(layer_id).collect();
    let mut ids: Vec<String> = targets.iter().filter(|(_, what, _)| *what != What::Place).map(|(id, _, _)| id.clone()).collect();
    ids.dedup();
    for id in &made {
        if !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    let at = now_ms();
    for id in ids {
        let Some(l) = layers.iter_mut().find(|l| layer_id(l) == *id) else { continue };
        let mut recipe = serde_json::Map::new();
        recipe.insert("op".into(), serde_json::json!(name));
        recipe.insert("by".into(), serde_json::json!("agent"));
        recipe.insert("at".into(), serde_json::json!(at));
        recipe.insert("params".into(), serde_json::Value::Object(params.clone()));
        if made.len() > 1 && made.contains(&id) {
            recipe.insert("part".into(), serde_json::json!(id));
        }
        if let Some(input) = read {
            recipe.insert("input".into(), input.clone());
        }
        l.as_object_mut().unwrap().insert("recipe".into(), serde_json::Value::Object(recipe));
    }
    // recipe.input is the v26 addition
    if read.is_some() && m.get("version").and_then(|v| v.as_u64()).unwrap_or(0) < 26 {
        m.as_object_mut().unwrap().insert("version".into(), serde_json::json!(26));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_clipping_stack_settles_and_is_adopted_like_the_ts_rule() {
        // a stack bottom first: each layer's id, and what it is clipped to
        let stack = |ids: &[(&str, Option<&str>)]| ids.iter().map(|(id, to)| {
            let mut l = json!({ "id": id, "kind": "image" });
            if let Some(to) = to { l["clipTo"] = json!(to); }
            l
        }).collect::<Vec<_>>();
        let clips = |layers: &[serde_json::Value]| layers.iter().map(|l| {
            (l["id"].as_str().unwrap().to_string(), l.get("clipTo").and_then(|v| v.as_str()).map(str::to_string))
        }).collect::<Vec<_>>();

        // what holds: c1, c2 and the chain member x of one stack — a base and an unclipped
        // layer hold no clip of their own
        let l = stack(&[("base", None), ("c1", Some("base")), ("c2", Some("base")), ("x", Some("c1")), ("plain", None)]);
        assert_eq!(held_clips(&l).len(), 3, "c1, c2 and x");
        let was = held_clips(&l);
        assert!(settle_clipping(&mut l.clone(), &was).is_empty(), "a stack that holds is left alone");

        // the base removed: everything clipped to it is released
        let mut l = stack(&[("base", None), ("c1", Some("base")), ("c2", Some("base")), ("plain", None)]);
        let was = held_clips(&l);
        l.remove(0);
        assert_eq!(settle_clipping(&mut l, &was), vec!["c1".to_string(), "c2".to_string()]);
        let expect: Vec<(String, Option<String>)> = vec![("c1".into(), None), ("c2".into(), None), ("plain".into(), None)];
        assert_eq!(clips(&l), expect);

        // a clip the change cut off from its base is released: an unclipped layer moved
        // between, the base moved below it, or a group between
        let mut l = stack(&[("base", None), ("c1", Some("base")), ("plain", None)]);
        let was = held_clips(&l);
        let plain = l.remove(2);
        l.insert(1, plain);
        assert_eq!(settle_clipping(&mut l, &was), vec!["c1".to_string()]);
        let mut l = stack(&[("base", None), ("c1", Some("base")), ("plain", None)]);
        let was = held_clips(&l);
        let base = l.remove(0);
        l.push(base);
        assert_eq!(settle_clipping(&mut l, &was), vec!["c1".to_string()]);
        let mut l = stack(&[("base", None), ("c1", Some("base"))]);
        let was = held_clips(&l);
        l.insert(1, json!({ "id": "g", "isGroup": true }));
        assert_eq!(settle_clipping(&mut l, &was), vec!["c1".to_string()], "a group between cuts the clip");

        // a clip already off its base before the change is left as written
        let mut l = stack(&[("base", None), ("plain", None), ("c1", Some("base")), ("x", None)]);
        let was = held_clips(&l);
        assert!(was.is_empty(), "c1 sits across plain and holds nothing to start with");
        let x = l.remove(3);
        l.insert(0, x);
        assert!(settle_clipping(&mut l, &was).is_empty(), "a change elsewhere leaves it as written");
        assert_eq!(l[3]["clipTo"], "base");

        // a clip to a layer under another parent holds nothing; once its base is gone it is released whatever held before
        let mut l = vec![json!({ "id": "base" }), json!({ "id": "g", "isGroup": true }), json!({ "id": "inner", "parentId": "g", "clipTo": "base" })];
        let was = held_clips(&l);
        assert!(was.is_empty());
        l.remove(0);
        assert_eq!(settle_clipping(&mut l, &was), vec!["inner".to_string()]);

        // a layer dropped inside a stack joins it, wherever it was clipped before
        let mut l = stack(&[("base", None), ("plain", Some("elsewhere")), ("c1", Some("base"))]);
        assert!(adopt_clipping(&mut l, "plain"));
        assert_eq!(l[1]["clipTo"], "base");
        let mut l = stack(&[("base", None), ("c1", Some("base")), ("plain", None), ("c2", Some("base"))]);
        assert!(adopt_clipping(&mut l, "plain"), "between two layers of one stack");
        assert_eq!(l[2]["clipTo"], "base");
        // above the stack's top it does not, nor with an unclipped layer below it; a group never joins
        let mut l = stack(&[("base", None), ("c1", Some("base")), ("plain", None)]);
        assert!(!adopt_clipping(&mut l, "plain"));
        assert!(l[2].get("clipTo").is_none());
        let mut l = stack(&[("base", None), ("c1", Some("base")), ("other", None), ("plain", None), ("c2", Some("base"))]);
        assert!(!adopt_clipping(&mut l, "plain"), "below it lies a layer of no stack");
        let mut l = vec![json!({ "id": "base" }), json!({ "id": "g", "isGroup": true }), json!({ "id": "c1", "clipTo": "base" })];
        assert!(!adopt_clipping(&mut l, "g"));
    }

    #[test]
    fn guard_enforces_locks_provenance_reattribution_and_unread_revisions() {
        let m = json!({
            "format": "compo-project", "version": 28, "canvas": { "width": 32, "height": 32 },
            "layers": [
                { "id": "locked", "kind": "image", "imageFile": "images/a.png", "madeBy": "agent", "locked": true },
                { "id": "mine", "kind": "image", "imageFile": "images/b.png", "madeBy": "owner" },
                { "id": "shared", "kind": "image", "imageFile": "images/c.png", "madeBy": "agent", "touchedBy": ["owner"] },
                { "id": "strokes", "kind": "image", "imageFile": "images/d.png", "madeBy": "agent", "strokes": [{ "by": "owner" }] },
                { "id": "old", "kind": "image", "imageFile": "images/e.png" },
                { "id": "agent", "kind": "image", "imageFile": "images/f.png", "madeBy": "agent" }
            ]
        });
        // locked layer refuses pixel/mask/remove/place, allows property update and force: true
        assert!(guard(&m, &json!({ "op": "removeLayer", "id": "locked" })).unwrap_err().contains("refuses being removed"));
        assert!(guard(&m, &json!({ "op": "paintGradient", "id": "locked" })).unwrap_err().contains("changes to its pixels"));
        assert!(guard(&m, &json!({ "op": "setMask", "id": "locked" })).unwrap_err().contains("changes to its mask"));
        assert!(guard(&m, &json!({ "op": "alignLayers", "ids": ["locked"] })).unwrap_err().contains("being moved"));
        assert!(guard(&m, &json!({ "op": "updateLayer", "id": "locked", "patch": { "opacity": 0.5 } })).is_ok());
        assert!(guard(&m, &json!({ "op": "removeLayer", "id": "locked", "force": true })).is_ok());

        // owner / shared / owner-strokes / unattributed refuse wholesale rewrites, allow painting
        for (id, why) in [
            ("mine", "is made by the owner"),
            ("shared", "was painted on by the owner"),
            ("strokes", "holds strokes by the owner"),
            ("old", "carries no record of who made it"),
        ] {
            let err = guard(&m, &json!({ "op": "setStrokes", "id": id, "strokes": [] })).unwrap_err();
            assert!(err.contains(why) && err.contains("would rewrite it whole"), "{id}: {err}");
            assert!(guard(&m, &json!({ "op": "paintGradient", "id": id })).is_ok(), "{id} allows painting");
            let re = guard(&m, &json!({ "op": "updateLayer", "id": id, "patch": { "madeBy": "agent" } })).unwrap_err();
            assert!(re.contains("changing who it is recorded as"), "{id}: {re}");
            assert!(guard(&m, &json!({ "op": "updateLayer", "id": id, "patch": { "madeBy": "agent" }, "force": true })).is_ok());
        }
        // agent layer allows wholesale without force
        assert!(guard(&m, &json!({ "op": "removeLayer", "id": "agent" })).is_ok());

        // unread correction suspends force for wholesale rewrites and re-attribution
        let mut with_unread = m.clone();
        with_unread["revisions"] = json!([{ "id": "r-1", "name": "fix", "layer": "mine", "by": "owner", "at": 1, "overlay": "images/ov.png", "strokes": [], "marks": [] }]);
        let u = guard(&with_unread, &json!({ "op": "removeLayer", "id": "mine", "force": true })).unwrap_err();
        assert!(u.contains("1 correction revision by the owner is unread") && u.contains("read: [\"r-1\"]"), "{u}");
        let ur = guard(&with_unread, &json!({ "op": "updateLayer", "id": "mine", "patch": { "madeBy": "agent" }, "force": true })).unwrap_err();
        assert!(ur.contains("waits on the owner's corrections"), "{ur}");
        // once read, force carries it
        with_unread["revisions"][0]["read"] = json!({ "by": "agent", "at": 2 });
        assert!(guard(&with_unread, &json!({ "op": "removeLayer", "id": "mine", "force": true })).is_ok());
    }

    #[test]
    fn a_folder_is_removed_with_what_is_under_it_and_the_guard_reads_them_all() {
        let folder = json!({
            "format": "compo-project", "version": 28, "canvas": { "width": 32, "height": 32 },
            "layers": [
                { "id": "base", "kind": "image", "imageFile": "images/a.png", "madeBy": "agent" },
                { "id": "g", "kind": "image", "isGroup": true, "madeBy": "agent" },
                { "id": "fc", "kind": "image", "imageFile": "images/b.png", "madeBy": "agent", "parentId": "g" },
                { "id": "g2", "kind": "image", "isGroup": true, "madeBy": "agent", "parentId": "g" },
                { "id": "deep", "kind": "image", "imageFile": "images/c.png", "madeBy": "agent", "parentId": "g2" },
                { "id": "plain", "kind": "image", "imageFile": "images/d.png", "madeBy": "agent" }
            ]
        });
        let ids = |layers: &[serde_json::Value]| layers.iter().map(layer_id).collect::<Vec<_>>();
        let of = |m: &serde_json::Value| removal_closure(m["layers"].as_array().unwrap(), &["g".to_string()]);
        // the folder, then what is under it in stack order — an inner folder with its own
        assert_eq!(of(&folder), vec!["g", "fc", "g2", "deep"]);
        assert_eq!(removal_closure(folder["layers"].as_array().unwrap(), &["deep".to_string()]), vec!["deep"]);
        // a ring follows once; a layer that is its own parent is left by another's removal
        let ring = vec![json!({ "id": "a", "parentId": "b" }), json!({ "id": "b", "parentId": "a" }), json!({ "id": "s", "parentId": "s" })];
        assert_eq!(removal_closure(&ring, &["a".to_string()]), vec!["a", "b"]);
        assert_eq!(removal_closure(&ring, &["s".to_string()]), vec!["s"]);

        // the op: four go, the two outside stay
        let mut m = folder.clone();
        apply_one(&mut m, Path::new("."), &json!({ "op": "removeLayer", "id": "g" }));
        assert_eq!(ids(m["layers"].as_array().unwrap()), vec!["base", "plain"]);

        // the guard reads every layer inside: one locked, or the owner's, refuses the folder; force takes all
        let mut locked = folder.clone();
        locked["layers"][4]["locked"] = json!(true);
        let err = guard(&locked, &json!({ "op": "removeLayer", "id": "g" })).unwrap_err();
        assert!(err.starts_with("removeLayer: layer \"deep\" is locked and refuses being removed"), "{err}");
        let mut owner = folder.clone();
        owner["layers"][2]["madeBy"] = json!("owner");
        let err = guard(&owner, &json!({ "op": "removeLayer", "id": "g" })).unwrap_err();
        assert!(err.starts_with("removeLayer: layer \"fc\" is made by the owner, and removeLayer would rewrite it whole"), "{err}");
        assert!(guard(&owner, &json!({ "op": "removeLayer", "id": "g", "force": true })).is_ok());
        // (an id that names no layer is not tried here: `fail` exits the process —
        // the ops parity gate runs that case on both binaries)
    }
}
