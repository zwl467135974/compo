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
