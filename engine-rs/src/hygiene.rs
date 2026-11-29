//! Project hygiene, the history snapshots' copy-on-write and the recipes
//! (the iteration list's 3.10) — the Rust mirror of `src/hygiene.ts`,
//! `hygiene-node.ts` and `recipe.ts`: the same decisions and the same
//! answers, for the Rust CLI (`prune`, `recipe`, `snapshots`) and for what
//! `compo-rs apply` writes: every project file an op replaces is kept for
//! the snapshots first, exactly as the TS op channel keeps it.

use serde_json::{json, Map, Value};
use std::fs;
use std::path::Path;

pub const SNAPSHOT_DIR: &str = "snapshots";
const MISSING: &str = "missing";

// ---- which files a manifest names ---------------------------------------------

/// Every project file a manifest names, whoever reads it: layer pixels,
/// masks, pattern tiles, smart-object originals, animation frames, spot
/// channels, the revisions' overlays, and the file a raster transform's
/// recipe says it read (`recipe.input`). First-seen order, as the TS keeps it.
pub fn referenced_files(m: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |v: Option<&Value>| {
        if let Some(s) = v.and_then(|x| x.as_str()) {
            if !s.is_empty() {
                let rel = s.replace('\\', "/");
                if !out.contains(&rel) {
                    out.push(rel);
                }
            }
        }
    };
    if let Some(layers) = m.get("layers").and_then(|v| v.as_array()) {
        for l in layers {
            add(l.get("imageFile"));
            add(l.pointer("/mask/file"));
            add(l.pointer("/effects/patternOverlay/patternFile"));
            add(l.get("smartSource"));
            if let Some(frames) = l.pointer("/animation/frames").and_then(|v| v.as_array()) {
                for f in frames {
                    add(f.get("file"));
                }
            }
            add(l.pointer("/recipe/input/file"));
        }
    }
    if let Some(channels) = m.get("spotChannels").and_then(|v| v.as_array()) {
        for c in channels {
            add(c.get("file"));
        }
    }
    if let Some(revisions) = m.get("revisions").and_then(|v| v.as_array()) {
        for r in revisions {
            add(r.get("overlay"));
        }
    }
    out
}

#[derive(Clone, Debug)]
pub struct Unreferenced {
    /// project-relative, forward slashes
    pub rel: String,
    pub size: u64,
    pub mtime_ms: f64,
}

/// As Node computes `stat.mtimeMs` — seconds times a thousand plus the
/// nanoseconds over a million — so the two CLIs print the same number.
pub(crate) fn mtime_ms(meta: &fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as f64 * 1e3 + f64::from(d.subsec_nanos()) / 1e6)
        .unwrap_or(0.0)
}

/// Every file under images/, in the order the directory gives them
fn list_image_files(root: &Path) -> Vec<(String, u64, f64)> {
    let mut out = Vec::new();
    walk(root, "images", &mut out);
    out
}

fn walk(root: &Path, rel: &str, out: &mut Vec<(String, u64, f64)>) {
    let Ok(entries) = fs::read_dir(root.join(rel)) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let child = format!("{rel}/{name}");
        match e.file_type() {
            Ok(t) if t.is_dir() => walk(root, &child, out),
            Ok(t) if t.is_file() => {
                if let Ok(md) = e.metadata() {
                    out.push((child, md.len(), mtime_ms(&md)));
                }
            }
            _ => {}
        }
    }
}

/// The image files under a project its manifest does not name, largest
/// first (ties by path: plain byte order where the TS uses the locale's).
pub fn unreferenced_files(root: &Path, m: &Value) -> Vec<Unreferenced> {
    let named: Vec<String> = referenced_files(m).iter().map(|r| r.replace('\\', "/")).collect();
    let mut out: Vec<Unreferenced> = list_image_files(root)
        .into_iter()
        .filter(|(rel, _, _)| !named.contains(rel))
        .map(|(rel, size, mtime_ms)| Unreferenced { rel, size, mtime_ms })
        .collect();
    out.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.rel.cmp(&b.rel)));
    out
}

/// Deletes them — only inside images/, and only what was listed. A path
/// that would climb out is refused by name before anything is removed. A
/// history snapshot's manifest may still name a file the project's no
/// longer does: each one is kept for the snapshots before it goes.
pub fn delete_unreferenced(root: &Path, files: &[Unreferenced]) -> Result<(), String> {
    let base = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    for f in files {
        let climbs = !f.rel.starts_with("images/") || f.rel.split(['\\', '/']).any(|p| p == "..");
        let inside = root.join(&f.rel).canonicalize().map(|p| p.starts_with(&base)).unwrap_or(false);
        if climbs || !inside {
            return Err(format!("prune: \"{}\" is not a file inside images/ — nothing was deleted", f.rel));
        }
    }
    for f in files {
        keep_for_snapshots(root, &f.rel);
        let _ = fs::remove_file(root.join(&f.rel));
    }
    Ok(())
}

// ---- the history snapshots -----------------------------------------------------

#[derive(Clone, Debug)]
pub struct SnapshotMeta {
    pub id: String,
    pub name: String,
    /// epoch ms
    pub at: f64,
    /// the history label the editor showed when it was taken
    pub label: Option<String>,
}

/// The history snapshots a project holds, newest first — read-only for the
/// agent: the editor restores them.
pub fn list_snapshots(root: &Path) -> Vec<SnapshotMeta> {
    let mut out: Vec<SnapshotMeta> = Vec::new();
    let Ok(ids) = fs::read_dir(root.join(SNAPSHOT_DIR)) else { return out };
    for e in ids.flatten() {
        let record = e.path().join("snapshot.json");
        let Ok(text) = fs::read_to_string(&record) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        match (v.get("id").and_then(|x| x.as_str()), v.get("name").and_then(|x| x.as_str())) {
            (Some(id), Some(name)) => out.push(SnapshotMeta {
                id: id.to_string(),
                name: name.to_string(),
                at: v.get("at").and_then(|x| x.as_f64()).unwrap_or(0.0),
                label: v.get("label").and_then(|x| x.as_str()).map(String::from),
            }),
            _ => {}
        }
    }
    out.sort_by(|a, b| b.at.partial_cmp(&a.at).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// Whether two stamps describe the same file state: the shell reports a
/// file's time in whole milliseconds — truncated — and Node in fractional
/// ones, so one moment reads "…:1234" from one hand and "…:1234.6001"
/// from the other. The shell's whole millisecond covers [t, t + 1), and a
/// reading inside it is the same state; Node's number carries the double's
/// last bit as well, so a time in the last tenth of a millisecond reads as
/// the next whole one, and that is taken for the same state too (`sameStamp`
/// in hygiene.ts).
pub fn same_stamp(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    if a == MISSING || b == MISSING {
        return false;
    }
    fn parse(s: &str) -> Option<(&str, f64)> {
        let (size, t) = s.split_once(':')?;
        Some((size, t.parse::<f64>().ok()?))
    }
    match (parse(a), parse(b)) {
        (Some((sa, ta)), Some((sb, tb))) => {
            if sa != sb {
                return false;
            }
            let (lo, hi) = if ta <= tb { (ta, tb) } else { (tb, ta) };
            hi - lo < 0.0015 || (lo.fract() == 0.0 && hi <= lo + 1.0002)
        }
        _ => false,
    }
}

pub(crate) fn stamp_of(size: u64, mtime: f64) -> String {
    format!("{size}:{}", if mtime.fract() == 0.0 { format!("{}", mtime as i64) } else { format!("{mtime}") })
}

fn parse_snapshot_record(text: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(text).ok()?;
    let ok = v.get("id").map(|x| x.is_string()) == Some(true)
        && v.get("name").map(|x| x.is_string()) == Some(true)
        && v.get("files").map(|x| x.is_object()) == Some(true)
        && v.get("kept").map(|x| x.is_array()) == Some(true);
    if !ok {
        return None;
    }
    Some(v)
}

fn rel_under_root(root: &Path, abs: &Path) -> Option<String> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let abs = abs.canonicalize().unwrap_or_else(|_| abs.to_path_buf());
    let rel = abs.strip_prefix(&root).ok()?.to_string_lossy().replace('\\', "/");
    (!rel.is_empty() && !rel.starts_with("../")).then_some(rel)
}

/// Copy-on-write for a hand that writes straight to disk: before a batch
/// replaces `rel`, every snapshot that names it and holds no copy of it yet
/// keeps the bytes on disk now — but only if those are still the bytes it
/// saw. The three steps are the TS's (`planKeep`, `judgeKeep`, `markKept`
/// in hygiene.ts); the records are read again here, so neither hand
/// overwrites what the other kept.
pub fn keep_for_snapshots(root: &Path, rel: &str) {
    let dir = root.join(SNAPSHOT_DIR);
    let Ok(ids) = fs::read_dir(&dir) else { return };
    let mut on_disk: Option<Option<String>> = None;
    for e in ids.flatten() {
        let text = match fs::read_to_string(e.path().join("snapshot.json")) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let Some(mut s) = parse_snapshot_record(&text) else { continue };
        let stamp = s.get("files").and_then(|f| f.get(rel)).and_then(|v| v.as_str()).map(String::from);
        let Some(stamp) = stamp else { continue };
        let in_list = |key: &str| s.get(key).and_then(|v| v.as_array()).map(|a| a.iter().any(|x| x.as_str() == Some(rel))).unwrap_or(false);
        if in_list("kept") || in_list("lost") {
            continue;
        }
        let changed = if stamp == MISSING {
            s.get_mut("kept").and_then(|v| v.as_array_mut()).map(|a| a.push(json!(rel))).is_some()
        } else {
            let now = on_disk.get_or_insert_with(|| fs::metadata(root.join(rel)).map(|md| stamp_of(md.len(), mtime_ms(&md))).ok());
            if !same_stamp(now.as_deref().unwrap_or(""), &stamp) {
                s.get_mut("lost").and_then(|v| v.as_array_mut()).map(|a| a.push(json!(rel))).is_some()
            } else {
                let to = dir.join(e.file_name()).join("files").join(rel);
                let copied = fs::create_dir_all(to.parent().unwrap_or(&dir)).and_then(|_| fs::copy(root.join(rel), &to)).is_ok();
                if copied {
                    s.get_mut("kept").and_then(|v| v.as_array_mut()).map(|a| a.push(json!(rel))).is_some()
                } else {
                    false // nothing on disk to keep: the stamp will say so at a restore
                }
            }
        };
        if changed {
            let _ = fs::write(e.path().join("snapshot.json"), serde_json::to_string(&s).unwrap_or_default());
        }
    }
}

// ---- stroke records ----------------------------------------------------------

/// Copies of stroke records, each stamped with who added it (ops.ts:
/// `stampRecords`): a record with no `by` is the agent's.
pub fn stamp_records(records: &mut [Value]) {
    for r in records.iter_mut() {
        if let Some(o) = r.as_object_mut() {
            o.entry("by").or_insert(json!("agent"));
        }
    }
}

// ---- what an op wrote ---------------------------------------------------------

thread_local! {
    /// the project files the op being applied has replaced so far — what
    /// the recipe of a baking op is stamped on
    static WRITTEN: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Called before each op of a batch: the list of files it replaces starts empty. */
pub fn begin_op() {
    WRITTEN.with(|w| w.borrow_mut().clear());
}

/// The project files the last op replaced, in order, each named once. */
pub fn take_written() -> Vec<String> {
    let mut all = WRITTEN.with(|w| w.borrow_mut().drain(..).collect::<Vec<String>>());
    all.dedup();
    all
}

fn note_write(root: &Path, abs: &Path) {
    if let Some(rel) = rel_under_root(root, abs) {
        keep_for_snapshots(root, &rel);
        WRITTEN.with(|w| {
            let mut w = w.borrow_mut();
            if !w.contains(&rel) {
                w.push(rel);
            }
        });
    }
}

/// `crate::encode_png` over a project file: kept for the snapshots first, and
/// remembered as written by the op. A path outside the project is simply
/// written. */
pub fn encode_png_kept(root: &Path, abs: &Path, w: u32, h: u32, px: &[u8]) {
    note_write(root, abs);
    crate::encode_png(abs, w, h, px);
}

/// The same for raw bytes.
pub fn write_kept(root: &Path, abs: &Path, bytes: &[u8]) {
    note_write(root, abs);
    fs::write(abs, bytes).unwrap_or_else(|e| crate::fail(&format!("{}: {e}", abs.display())));
}

// ---- recipes ------------------------------------------------------------------

/// The ops that make a layer's pixels from their parameters alone: the whole
/// raster is their output, so the layer carries their recipe (`BAKING_OPS`
/// in ops.ts — the TS list; the Rust apply implements most of it).
pub const BAKING_OPS: &[&str] = &[
    "replaceImage", "importImage", "setStrokes", "setLayerAnimation",
    "warp", "contentAwareScale", "contentAwareMove", "puppetWarp",
    "frequencySeparate", "cleanMatte", "softenBoundary", "applyLensProfile",
    "applyImage", "calculations", "faceRender", "faceOutline",
];

/// What made a layer, as `compo recipe` answers: the record, the batch that
/// makes the layer again, and what a re-run of it means for this op.
pub fn recipe_of(layer: &Value) -> Option<Value> {
    let recipe = layer.get("recipe")?;
    let id = layer.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let op = recipe.get("op").and_then(|v| v.as_str()).unwrap_or("");
    let exact = rerun_is_exact(op);
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    if let Some(name) = layer.get("name") {
        out.insert("name".into(), name.clone());
    }
    out.insert("recipe".into(), recipe.clone());
    out.insert("rerun".into(), json!([rerun_batch(recipe, id)]));
    out.insert("rerunIsExact".into(), json!(exact));
    out.insert("note".into(), json!(if exact {
        "rerun reads what it needs from the project as it is: apply it as given (under the new id)"
    } else {
        "rerun transforms the layer's own pixels with the recorded parameters: its input is the project's earlier state. Apply it to a copy of the layer as it was then, or take the parameters to a new source"
    }));
    Some(Value::Object(out))
}

/// The batch that makes a layer again from its recipe: the op with its
/// recorded parameters under a fresh id. What the recipe kept only as a
/// record of what it measured is not an input and is left out.
pub fn rerun_batch(recipe: &Value, layer_id: &str) -> Value {
    let op = recipe.get("op").cloned().unwrap_or(Value::Null);
    let mut params = recipe.get("params").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    if op == "toneBands" || op == "portraitTone" {
        params.shift_remove("curve");
    }
    if op == "portraitGlaze" {
        params.shift_remove("ratios");
    }
    if op == "portraitDetail" {
        params.shift_remove("measured");
    }
    if op == "fieldStrokes" {
        if let Some(palette) = params.get_mut("palette").and_then(|p| p.as_object_mut()) {
            palette.shift_remove("stops");
        }
    }
    params.shift_remove("force");
    // the seed sits on the recipe, not in its parameters: without it here the
    // op would run again with its default, and plan something else
    if let Some(seed) = recipe.get("seed") {
        params.insert("seed".into(), seed.clone());
    }
    let mut out = Map::new();
    out.insert("op".into(), op);
    out.extend(params);
    out.insert("id".into(), json!(format!("{layer_id}-again")));
    Value::Object(out)
}

/// True when re-running the recipe needs nothing but the project as it is.
pub fn rerun_is_exact(op: &str) -> bool {
    ["toneBands", "fieldStrokes", "portraitTone", "portraitGlaze", "portraitFeatures", "portraitInk", "portraitDetail",
        "replaceImage", "applyImage", "calculations", "faceRender", "faceOutline"].contains(&op)
}

/// A JSON value with its integer-valued floats as integers, the way JS
/// prints a number: `2`, never `2.0`.
pub fn js_numbers(v: Value) -> Value {
    match v {
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9.007_199_254_740_992e15 => Value::from(f as i64),
            _ => Value::Number(n),
        },
        Value::Array(a) => Value::Array(a.into_iter().map(js_numbers).collect()),
        Value::Object(o) => Value::Object(o.into_iter().map(|(k, v)| (k, js_numbers(v))).collect()),
        other => other,
    }
}

/// `JSON.stringify(x, null, 2)` as the TS CLI prints an answer.
pub fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(&js_numbers(v.clone())).unwrap_or_default()
}

// ---- the prune listing as text ------------------------------------------------

/// `new Date(ms).toISOString().slice(0, 16).replace('T', ' ')`: UTC, to the minute.
fn utc_stamp(ms: f64) -> String {
    let secs = (ms / 1000.0).floor() as i64;
    let days = secs.div_euclid(86_400);
    let (h, m) = (secs.rem_euclid(86_400) / 3600, secs.rem_euclid(3600) / 60);
    // civil-from-days (Howard Hinnant): days since 1970-01-01 → y-m-d
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    format!("{y:04}-{mo:02}-{d:02} {h:02}:{m:02}")
}

/// The prune listing in the TS CLI's words.
pub fn prune_text(dir: &str, files: &[Unreferenced], delete: bool) -> String {
    let mut out = format!("compo prune {dir}\n");
    if files.is_empty() {
        out.push_str("  every file under images/ is named by the manifest\n");
    }
    for f in files {
        let kb = format!("{:.1}", f.size as f64 / 1024.0);
        out.push_str(&format!("  {:>9} KB  {}  {}\n", kb, utc_stamp(f.mtime_ms), f.rel));
    }
    let mb: f64 = files.iter().map(|f| f.size as f64).sum::<f64>() / 1_048_576.0;
    out.push_str(&format!(
        "  {} file{}, {:.2} MB{}\n",
        files.len(),
        if files.len() == 1 { "" } else { "s" },
        mb,
        if delete { " — deleted" } else { " not named by the manifest (nothing deleted: that is --delete)" }
    ));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_a_manifest_names_is_referenced() {
        let m = json!({ "layers": [
            { "id": "a", "kind": "image", "imageFile": "images/a.png", "mask": { "file": "images/a.mask.png", "enabled": false } },
            { "id": "s", "kind": "solid", "solid": { "color": [1, 2, 3] }, "mask": { "file": "images\\s.mask.png" } },
        ], "spotChannels": [{ "name": "spot", "file": "images/spot.png" }],
           "revisions": [{ "id": "r-1", "overlay": "images/revisions/r-1.png" }] });
        let refs = referenced_files(&m);
        assert_eq!(refs, ["images/a.png", "images/a.mask.png", "images/s.mask.png", "images/spot.png", "images/revisions/r-1.png"]);
    }

    #[test]
    fn stamps_of_the_two_hands_read_the_same_state_as_the_same() {
        assert!(same_stamp("120:1700000000123", "120:1700000000123.4001"));
        // the shell truncates: its "…123" and Node's "…123.9" are one state all through the millisecond —
        // and so is Node's "…124" when the double rounded .9999 up to it; past that is another state
        assert!(same_stamp("120:1700000000123", "120:1700000000123.9") && same_stamp("120:1700000000123.9", "120:1700000000123"));
        assert!(same_stamp("120:1700000000123", "120:1700000000124") && same_stamp("120:1700000000123", "120:1700000000124.0002"));
        assert!(!same_stamp("120:1700000000123", "120:1700000000124.0005") && !same_stamp("120:1700000000123.4", "120:1700000000124.4"));
        assert!(same_stamp("120:1700000000123", "120:1700000000123"));
        assert!(!same_stamp("120:1700000000123", "121:1700000000123.4001"));
        assert!(!same_stamp("120:1700000000123", "120:1700000000124.6"));
        assert!(!same_stamp("missing", "120:1700000000123") && same_stamp("missing", "missing"));
    }

    #[test]
    fn a_rerun_is_the_op_with_its_parameters_under_a_new_id() {
        let recipe = json!({ "op": "fieldStrokes", "by": "owner", "at": 7, "seed": 11, "params": { "source": "photo", "bake": true, "force": true, "palette": { "bands": 5, "stops": [1] } } });
        let batch = rerun_batch(&recipe, "strands");
        assert_eq!(batch, json!({ "op": "fieldStrokes", "source": "photo", "bake": true, "palette": { "bands": 5 }, "seed": 11, "id": "strands-again" }));
        assert!(rerun_is_exact("toneBands") && !rerun_is_exact("warp"));
    }

    #[test]
    fn an_integer_valued_float_prints_as_an_integer() {
        assert_eq!(serde_json::to_string(&js_numbers(json!({ "t": 1700000000123.0, "h": 0.5, "a": [1.0, 2.25] }))).unwrap(), r#"{"t":1700000000123,"h":0.5,"a":[1,2.25]}"#);
    }

    #[test]
    fn the_utc_stamp_is_the_minute_in_utc() {
        assert_eq!(utc_stamp(0.0), "1970-01-01 00:00");
        assert_eq!(utc_stamp(1_795_847_024_167.0), "2026-11-28 06:23");
        assert_eq!(utc_stamp(951_827_696_000.0), "2000-02-29 12:34");
    }
}
