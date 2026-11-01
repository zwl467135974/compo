// apply — the op surface (R2). The manifest mutates as a JSON Value with
// insertion-order preservation, mirroring TS's structuredClone +
// Object.assign semantics; unknown fields pass through untouched.
use crate::fail;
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

/// Stage an external image into the project (R2 scope: .png verbatim —
/// decoded re-encodes for jpg/webp land with the colour-management
/// characterization; deep/GIF formats refuse loudly).
fn stage_external(root: &Path, name: &str, source: &str) -> String {
    let ext = source.rsplit('.').next().unwrap_or("").to_lowercase();
    if ext != "png" {
        fail(&format!("imageSource .{ext} — R2 stages .png verbatim; decoded formats land with the resample/CM increment"));
    }
    let bytes = fs::read(source).unwrap_or_else(|e| fail(&format!("{source}: {e}")));
    let rel = format!("images/{name}.png");
    let abs = root.join(&rel);
    fs::create_dir_all(abs.parent().unwrap()).unwrap_or_else(|e| fail(&format!("images/: {e}")));
    fs::write(&abs, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", abs.display())));
    rel
}

pub fn apply_command(dir: &Path, ops_path: &Path) {
    let raw = fs::read(dir.join("manifest.json")).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let mut m: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest parse: {e}")));
    let ops_raw = fs::read(ops_path).unwrap_or_else(|e| fail(&format!("{}: {e}", ops_path.display())));
    let ops: Vec<serde_json::Value> = serde_json::from_slice(&ops_raw).unwrap_or_else(|e| fail(&format!("ops parse: {e}")));

    for op in &ops {
        apply_one(&mut m, dir, op);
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
            if l.get("kind").and_then(|v| v.as_str()) == Some("image") && l.get("imageFile").is_none() {
                fail(&format!("layer {id}: image layers need imageFile"));
            }
        }
    }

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

fn apply_one(m: &mut serde_json::Value, root: &Path, op: &serde_json::Value) {
    let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or_else(|| fail("op without kind"));
    match kind {
        "addLayer" => {
            let mut layer = op.get("layer").cloned().unwrap_or_else(|| fail("addLayer without layer"));
            let id = layer.get("id").and_then(|v| v.as_str())
                .unwrap_or_else(|| fail("addLayer: layer.id is required in the Rust engine (TS autogenerates a UUID)")).to_string();
            let lkind = layer.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            if lkind != "image" && lkind != "adjustment" {
                fail("addLayer: layer.kind must be \"image\" or \"adjustment\"");
            }
            if layers_mut(m).iter().any(|l| l.get("id").and_then(|v| v.as_str()) == Some(&id)) {
                fail(&format!("addLayer: duplicate id \"{id}\""));
            }
            if lkind == "image" {
                if let Some(src) = op.get("imageSource").and_then(|v| v.as_str()) {
                    let rel = stage_external(root, &id, src);
                    layer.as_object_mut().unwrap().insert("imageFile".into(), serde_json::Value::String(rel));
                }
                if layer.get("imageFile").is_none() {
                    if layer.get("text").is_some() {
                        fail("addLayer: text rasterization lands in R4");
                    }
                    fail("addLayer: image layers need imageFile or imageSource");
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
                obj.insert(k.clone(), v.clone());
            }
        }
        "removeLayer" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("removeLayer without id"));
            let layers = layers_mut(m);
            let i = find_idx(layers, id);
            layers.remove(i);
        }
        "reorderLayer" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("reorderLayer without id"));
            let layers = layers_mut(m);
            let i = find_idx(layers, id);
            let layer = layers.remove(i);
            let at = match op.get("above").and_then(|v| v.as_str()) {
                Some(above) => find_idx(layers, above) + 1,
                None => 0,
            };
            layers.insert(at, layer);
        }
        "setMask" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("setMask without id")).to_string();
            let given = ["file", "source", "fill", "region", "keyColor"].iter()
                .filter(|k| op.get(**k).map(|v| !v.is_null()).unwrap_or(false)).count();
            if given != 1 { fail("setMask: needs exactly one of file / source / fill / region / keyColor"); }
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
                fs::write(&abs, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", abs.display())));
                file = Some(rel.clone());
            }
            if op.get("file").and_then(|v| v.as_str()).is_some() {
                file = Some(op.get("file").and_then(|v| v.as_str()).unwrap().to_string());
            }
            if let Some(fill) = op.get("fill").and_then(|v| v.as_array()) {
                // fill shapes validate minimally here; the deep validator lands later
                let (cw, ch) = (m.get("canvas").and_then(|c| c.get("width")).and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                                m.get("canvas").and_then(|c| c.get("height")).and_then(|v| v.as_u64()).unwrap_or(0) as u32);
                synthesize_mask(&abs, cw, ch, "#000000", fill);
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
        "importImage" => {
            let as_name = op.get("as").and_then(|v| v.as_str()).unwrap_or_else(|| fail("importImage without as"));
            if op.get("fill").is_some() {
                fail("importImage fill synthesis lands with the paint increment");
            }
            let src = op.get("source").and_then(|v| v.as_str()).unwrap_or_else(|| fail("importImage needs exactly one of source / fill"));
            stage_external(root, as_name, src);
        }
        "replaceImage" => {
            let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("replaceImage without id"));
            if op.get("fill").is_some() {
                fail("replaceImage fill synthesis lands with the paint increment");
            }
            let src = op.get("source").and_then(|v| v.as_str()).unwrap_or_else(|| fail("replaceImage needs exactly one of source / fill"));
            let layers = layers_mut(m);
            let i = find_idx(layers, id);
            let file = layers[i].get("imageFile").and_then(|v| v.as_str())
                .unwrap_or_else(|| fail(&format!("replaceImage: \"{id}\" is not an image layer carrying pixels"))).to_string();
            let ext = src.rsplit('.').next().unwrap_or("").to_lowercase();
            if ext != "png" {
                fail(&format!("replaceImage .{ext} — R2 stages .png verbatim"));
            }
            let bytes = fs::read(src).unwrap_or_else(|e| fail(&format!("{src}: {e}")));
            fs::write(root.join(&file), &bytes).unwrap_or_else(|e| fail(&format!("{file}: {e}")));
        }
        other => fail(&format!("unknown op: {other:?} — the op surface ports increment by increment (R2)")),
    }
}

// setMask family — masks synthesize from shapes (rect exact, ellipse by
// area coverage), snap against the layer's own alpha, or key a colour out.

use crate::{decode_png, encode_png, muldiv255round, ties_even_u8, Rgba};

fn hex(c: &str) -> [u8; 3] {
    let h = c.trim_start_matches('#');
    if h.len() == 7 {
        (1..h.len()).step_by(2).map(|i| u8::from_str_radix(&h[i..i + 2], 16).unwrap_or(0))
            .collect::<Vec<u8>>().try_into().unwrap_or([255, 255, 255])
    } else { [255, 255, 255] }
}

/// rect: exact fillRect; ellipse: the pixel-square coverage of the ellipse
/// (Skia's analytic AA — measured on the gate).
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
    // over it at the coverage — rect coverage is 1, ellipse is supersampled
    for py in y0..y1 {
        for pxx in x0..x1 {
            let cov = if is_ellipse {
                let (cx, cy) = (x + sw / 2.0, y + shh / 2.0);
                let (rx, ry) = (sw / 2.0, shh / 2.0);
                let mut hits = 0u32;
                for sy in 0..4 {
                    for sx in 0..4 {
                        let dx = (pxx as f64 + (sx as f64 + 0.5) / 4.0 - cx) / rx;
                        let dy = (py as f64 + (sy as f64 + 0.5) / 4.0 - cy) / ry;
                        if dx * dx + dy * dy <= 1.0 { hits += 1; }
                    }
                }
                hits as f32 / 16.0
            } else { 1.0 };
            let i = ((py * w as i64 + pxx) * 4) as usize;
            for c in 0..3 {
                px[i + c] = ties_even_u8(color[c] as f32 * cov + px[i + c] as f32 * (1.0 - cov));
            }
            px[i + 3] = 255;
        }
    }
}

fn synthesize_mask(abs: &std::path::Path, w: u32, h: u32, background: &str, shapes: &[serde_json::Value]) {
    let mut px = vec![0u8; (w * h * 4) as usize];
    let bg = hex(background);
    for p in px.chunks_exact_mut(4) { p[0] = bg[0]; p[1] = bg[1]; p[2] = bg[2]; p[3] = 255; }
    for sh in shapes { draw_shape(&mut px, w, h, sh); }
    encode_png(abs, w, h, &px);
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
    encode_png(abs, cw, ch, &px);
}

fn key_color_mask(abs: &std::path::Path, dir: &Path, layer_file: &str,
                  key: [f64; 3], tol_in: f64, invert: bool) {
    let bytes = fs::read(dir.join(layer_file)).unwrap_or_else(|e| fail(&format!("{layer_file}: {e}")));
    let img = decode_png(&bytes, layer_file);
    let tol = tol_in.clamp(0.0, 255.0);
    let mut px = img.px.clone();
    for p in px.chunks_exact_mut(4) {
        let on_key = (p[0] as f64 - key[0]).abs() <= tol
            && (p[1] as f64 - key[1]).abs() <= tol
            && (p[2] as f64 - key[2]).abs() <= tol;
        let v = if on_key != invert { 0u8 } else { 255u8 };
        p[0] = v; p[1] = v; p[2] = v; p[3] = 255;
    }
    encode_png(abs, img.w, img.h, &px);
}
