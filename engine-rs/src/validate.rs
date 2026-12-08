//! validate — the loader's full project validation, ported from
//! src/loader.ts validateProject (the issue list is the contract: it names
//! every problem at once so agents can fix them in one round trip).

use crate::fail;
use serde_json::Value;
use std::path::Path;

pub const CANVAS_SIDE: f64 = 30000.0;
/// The newest format this validator knows — the TS validator's ceiling
/// (`FORMAT_VERSION` in src/types.ts): a bump is one edit there and one here.
const FORMAT_VERSION: u64 = 30;
const MAX_LAYERS: usize = 10_000;
const MAX_CURVE_POINTS: usize = 32;
const ANIM_MAX_FRAMES: usize = 1024;
const ANIM_DELAY_MIN: f64 = 20.0;
const ANIM_DELAY_MAX: f64 = 655_350.0;
const MAX_CONV_RECORDS: usize = 2000;
const MAX_CONV_POINTS: usize = 2000;
const MAX_FACE_PARSE_RLE: usize = 200_000;
const IMAGE_EXTS: [&str; 8] = [".png", ".jpg", ".jpeg", ".webp", ".svg", ".exr", ".hdr", ".dpx"];
pub const BLEND_MODES: [&str; 28] = [
    "normal", "multiply", "screen", "overlay", "darken", "lighten", "darker-color", "lighter-color",
    "color-dodge", "color-burn", "linear-dodge", "linear-burn", "soft-light", "hard-light",
    "vivid-light", "linear-light", "pin-light", "hard-mix", "difference", "exclusion", "subtract",
    "divide", "hue", "saturation", "color", "luminosity", "dissolve", "pass through",
];

fn finite(v: &Value) -> bool {
    v.as_f64().map(|f| f.is_finite()).unwrap_or(false)
}

fn num_in(v: Option<&Value>, lo: f64, hi: f64) -> bool {
    v.and_then(|x| x.as_f64()).is_some_and(|f| f.is_finite() && (lo..=hi).contains(&f))
}

fn int_in(v: Option<&Value>, lo: f64, hi: f64) -> bool {
    v.and_then(|x| x.as_f64())
        .is_some_and(|f| f.is_finite() && f.fract() == 0.0 && (lo..=hi).contains(&f))
}

fn rgb_ok(v: Option<&Value>) -> bool {
    v.and_then(|x| x.as_array())
        .is_some_and(|a| a.len() == 3 && a.iter().all(|c| num_in(Some(c), 0.0, 255.0)))
}

fn check_safe_file(root: &Path, rel: &Value, label: &str, issues: &mut Vec<String>) -> bool {
    let Some(rel) = rel.as_str() else {
        issues.push(format!("{label}: must be a non-empty relative path string"));
        return false;
    };
    if rel.is_empty() {
        issues.push(format!("{label}: must be a non-empty relative path string"));
        return false;
    }
    if rel.starts_with('/') || rel.contains(':') || Path::new(rel).is_absolute() {
        issues.push(format!("{label}: absolute paths are not allowed ({rel})"));
        return false;
    }
    if rel.split(['/', '\\']).any(|seg| seg == "..") {
        issues.push(format!("{label}: path must stay inside the project ({rel})"));
        return false;
    }
    if !root.join(rel).is_file() {
        issues.push(format!("{label}: file not found ({rel})"));
        return false;
    }
    true
}

pub fn validate_project(root: &Path, m: &Value) {
    let mut issues: Vec<String> = Vec::new();
    validate_into(root, m, &mut issues);
    if !issues.is_empty() {
        fail(&format!(
            "compo validate — {} issue{}:\n  - {}",
            issues.len(),
            if issues.len() == 1 { "" } else { "s" },
            issues.join("\n  - "),
        ));
    }
}

pub fn validate_into(root: &Path, m: &Value, issues: &mut Vec<String>) {
    if m.get("format").and_then(|v| v.as_str()) != Some("compo-project") {
        issues.push("format must be \"compo-project\"".into());
    }
    // as the TS reads it: an integer in 1..=FORMAT_VERSION (`13.0` is 13), and
    // named in the message the way `String(doc.version)` prints it
    let version_of = |v: &Value| v.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9.0e15);
    match m.get("version").and_then(|v| version_of(v).filter(|f| (1.0..=FORMAT_VERSION as f64).contains(f))) {
        Some(_) => {}
        None => {
            let found = match m.get("version").and_then(|v| version_of(v)) {
                Some(f) => format!("{}", f as i64),
                None => match m.get("version") {
                    None => "undefined".to_string(),
                    Some(Value::Number(n)) => n.to_string(),
                    Some(v) => v.to_string(),
                },
            };
            issues.push(format!("version must be 1..{FORMAT_VERSION} (found {found})"));
        }
    }
    let doc_version = m.get("version").and_then(|v| version_of(v)).map(|f| f as i64).unwrap_or(0);
    // spot channels (additive): names + jailed gray-asset files
    if let Some(sc_val) = m.get("spotChannels") {
        match sc_val.as_array() {
            None => issues.push("spotChannels must be an array of { name, file }".into()),
            Some(arr) => {
                for (i, sc) in arr.iter().enumerate() {
                    let sl = format!("spotChannels[{i}]");
                    let o = sc.as_object();
                    let name_ok = o.and_then(|m| m.get("name")).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
                    if !name_ok {
                        issues.push(format!("{sl}: name must be a non-empty string"));
                    }
                    let file_val = o.and_then(|m| m.get("file"));
                    let file_ok = file_val
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| s.starts_with("images/") && !s.contains(".."));
                    if !file_ok {
                        let shown = file_val.and_then(|v| v.as_str()).map(|s| s.to_string()).unwrap_or_else(|| {
                            file_val.map(|v| v.to_string()).unwrap_or_else(|| "undefined".into())
                        });
                        issues.push(format!("{sl}: file must be a project-relative images/ path ({shown})"));
                    }
                    if let Some(c) = o.and_then(|m| m.get("color")) {
                        if !rgb_ok(Some(c)) {
                            issues.push(format!("{sl}: color must be [r,g,b] in 0..255"));
                        }
                    }
                }
            }
        }
    }
    validate_review(root, m, doc_version, issues);
    let canvas = m.get("canvas");
    let (cw, ch) = match canvas {
        Some(c) => (
            c.get("width").and_then(|v| v.as_i64()),
            c.get("height").and_then(|v| v.as_i64()),
        ),
        None => (None, None),
    };
    let mut ok_canvas = true;
    match (cw, ch) {
        (Some(w), Some(h)) if (1..=CANVAS_SIDE as i64).contains(&w) && (1..=CANVAS_SIDE as i64).contains(&h) => {}
        _ => {
            issues.push(format!("canvas.width/height must be integers in [1, {}]", CANVAS_SIDE as i64));
            ok_canvas = false;
        }
    }
    if let Some(c) = canvas {
        if c.get("linear").map(|v| !v.is_boolean()).unwrap_or(false) {
            issues.push("canvas.linear must be boolean when present".into());
        }
        if c.get("gray").map(|v| !v.is_boolean()).unwrap_or(false) {
            issues.push("canvas.gray must be boolean when present".into());
        }
    }
    let _ = ok_canvas; // the RAM-budget check stays node-side (totalmem)

    let Some(layers) = m.get("layers").and_then(|v| v.as_array()) else {
        issues.push("layers must be an array (bottom-to-top order)".into());
        return;
    };
    if layers.len() > MAX_LAYERS {
        issues.push(format!("too many layers (max {MAX_LAYERS})"));
    }
    let mut seen: Vec<&str> = vec![];
    let seen_groups: Vec<&str> = layers.iter()
        .filter(|l| l.get("isGroup").and_then(|v| v.as_bool()) == Some(true))
        .filter_map(|l| l.get("id").and_then(|v| v.as_str()))
        .collect();
    let version = m.get("version").and_then(|v| v.as_f64()).filter(|f| f.fract() == 0.0 && *f >= 0.0).map(|f| f as u64).unwrap_or(0);
    // v12: the document timeline (Genesis 时间维)
    if let Some(tl) = m.get("timeline") {
        if version < 12 {
            issues.push("doc.timeline requires version 12".into());
        }
        match tl.get("fps").and_then(|v| v.as_i64()) {
            Some(n @ 1..=120) => {
                let _ = n;
            }
            _ => issues.push("timeline.fps must be an integer in [1, 120]".into()),
        }
        match tl.get("frameCount").and_then(|v| v.as_i64()) {
            Some(n @ 1..=1024) => {
                let _ = n;
            }
            _ => issues.push(format!("timeline.frameCount must be an integer in [1, {ANIM_MAX_FRAMES}]")),
        }
        match tl.get("loopCount").and_then(|v| v.as_i64()) {
            Some(n @ 0..=65535) => {
                let _ = n;
            }
            _ => issues.push("timeline.loopCount must be an integer in [0, 65535]".into()),
        }
    }
    // v12: named palettes (Genesis 色板)
    if let Some(sw) = m.get("swatches") {
        if version < 12 {
            issues.push("doc.swatches require version 12".into());
        }
        match sw.as_array() {
            Some(arr) if !arr.is_empty() && arr.len() <= 256 => {
                let mut seen = std::collections::HashSet::new();
                for (i, s) in arr.iter().enumerate() {
                    match s.get("name").and_then(|v| v.as_str()) {
                        Some(name) if !name.is_empty() && name.chars().count() <= 80 => {
                            if !seen.insert(name.to_string()) {
                                issues.push(format!("swatches[{i}].name \"{name}\" is duplicated"));
                            }
                        }
                        _ => issues.push(format!("swatches[{i}].name must be 1..80 chars")),
                    }
                    match s.get("colors").and_then(|v| v.as_array()) {
                        Some(colors) if !colors.is_empty() && colors.len() <= 64 => {
                            for (ci, c) in colors.iter().enumerate() {
                                let hex = c.as_str().unwrap_or("");
                                let h = hex.trim_start_matches('#');
                                if !hex.starts_with('#') || !(h.len() == 3 || h.len() == 6) || !h.chars().all(|ch| ch.is_ascii_hexdigit()) {
                                    issues.push(format!("swatches[{i}].colors[{ci}] must be #rgb or #rrggbb"));
                                }
                            }
                        }
                        _ => issues.push(format!("swatches[{i}].colors must hold 1..64 entries")),
                    }
                }
            }
            _ => issues.push("swatches must be an array of 1..256 entries".into()),
        }
    }
    for (i, layer) in layers.iter().enumerate() {
        let label = format!("layers[{i}]");
        let Some(id) = layer.get("id").and_then(|v| v.as_str()) else {
            issues.push(format!("{label}: id must be a non-empty string"));
            continue;
        };
        if id.is_empty() {
            issues.push(format!("{label}: id must be a non-empty string"));
            continue;
        }
        if seen.contains(&id) {
            issues.push(format!("{label}: duplicate id \"{id}\""));
        }
        seen.push(id);
        if let Some(rc) = layer.get("recipe") {
            let rco = rc.as_object();
            let op_ok = rco.and_then(|o| o.get("op")).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
            let params_ok = rco.and_then(|o| o.get("params")).is_some_and(|v| v.is_object());
            if !op_ok || !params_ok {
                issues.push(format!("{label}: recipe must be {{ op, params }} — what made the layer"));
            }
            if let Some(seed) = rco.and_then(|o| o.get("seed")) {
                if !finite(seed) {
                    issues.push(format!("{label}: recipe.seed must be a number"));
                }
            }
            if let Some(inp) = rco.and_then(|o| o.get("input")) {
                let io = inp.as_object();
                let f_ok = io.and_then(|o| o.get("file")).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
                let s_ok = io.and_then(|o| o.get("stamp")).and_then(|v| v.as_str()).is_some();
                if !f_ok || !s_ok {
                    issues.push(format!("{label}: recipe.input must be {{ file, stamp }} — what the op read"));
                }
            }
        }
        let kind = layer.get("kind").and_then(|v| v.as_str());
        match kind {
            Some("adjustment") => {
                if layer.get("imageFile").is_some() {
                    issues.push(format!("{label}: adjustment layers must not carry imageFile"));
                }
                validate_adjustment(layer.get("adjustment"), &format!("{label} ({id})"), issues);
            }
            // v25: a flat colour with no image file — a number, not a full-size raster
            Some("solid") => {
                if layer.get("imageFile").is_some() {
                    issues.push(format!("{label}: solid layers must not carry imageFile ({id})"));
                }
                if version < 25 {
                    issues.push(format!("{label}: solid layers require version 25 ({id})"));
                }
                if layer.get("adjustment").is_some() {
                    issues.push(format!("{label}: solid layers must not carry adjustment ({id})"));
                }
                let colour = layer.pointer("/solid/color").and_then(|v| v.as_array());
                let good = colour.as_ref().is_some_and(|c| c.len() == 3 && c.iter().all(|v| v.as_f64().is_some_and(|f| f.is_finite() && (0.0..=255.0).contains(&f))));
                if !good {
                    issues.push(format!("{label}: solid.color must be [r,g,b] in 0..255"));
                }
                if let Some(t) = layer.get("transform") {
                    let side = |k: &str| t.get(k).and_then(|v| v.as_f64()).is_some_and(|v| v.is_finite() && v > 0.0);
                    if !side("width") || !side("height") {
                        issues.push(format!("{label}: a solid layer's transform needs width and height above 0"));
                    }
                }
            }
            Some("image") if layer.get("isGroup").and_then(|v| v.as_bool()) == Some(true) => {
                if layer.get("imageFile").is_some() {
                    issues.push(format!("{label}: group layers must not carry imageFile ({id})"));
                }
            }
            Some("image") => {
                let f = layer.get("imageFile").cloned().unwrap_or(Value::Null);
                if check_safe_file(root, &f, &format!("{label} ({id}) imageFile"), issues) {
                    let file = f.as_str().unwrap().to_lowercase();
                    let ext = file.rsplit('.').next().map(|e| format!(".{e}")).unwrap_or_default();
                    if ext == ".exr" || ext == ".hdr" || ext == ".dpx" {
                        if version < 5 {
                            issues.push(format!("{label}: EXR/HDR layer images require version 5 ({file})"));
                        }
                    } else if !IMAGE_EXTS.contains(&ext.as_str()) {
                        issues.push(format!("{label}: imageFile must be .png/.jpg/.jpeg/.webp/.svg/.exr/.hdr/.dpx ({file})"));
                    } else if let Some(ss) = layer.get("smartSource") {
                        let ok_ss = ss.as_str().is_some_and(|s| s.starts_with("images/") && !s.contains(".."));
                        if !ok_ss {
                            let shown = ss.as_str().map(|s| s.to_string()).unwrap_or_else(|| ss.to_string());
                            issues.push(format!("{label}: smartSource must be a project-relative images/ path ({shown})"));
                        }
                    } else if ext == ".png" && version < 5 {
                        // 16-bit PNG = deep layer — a v4 reader would drop it
                        if let Ok(mut head) = std::fs::File::open(root.join(&file)) {
                            use std::io::Read;
                            let mut buf = [0u8; 26];
                            if head.read_exact(&mut buf).is_ok() && buf[24] == 16 {
                                issues.push(format!("{label}: 16-bit PNG layer images require version 5 ({file})"));
                            }
                        }
                    }
                }
                if let Some(pf) = layer.pointer("/effects/patternOverlay/patternFile") {
                    check_safe_file(root, pf, &format!("{label} ({id}) effects.patternOverlay.patternFile"), issues);
                }
                if let Some(anim) = layer.get("animation") {
                    if version < 7 {
                        issues.push(format!("{label} ({id}): layer.animation requires version 7"));
                    }
                    match anim.get("frames").and_then(|v| v.as_array()) {
                        Some(frames) if !frames.is_empty() && frames.len() <= ANIM_MAX_FRAMES => {
                            for (fi, fr) in frames.iter().enumerate() {
                                let file = fr.get("file").cloned().unwrap_or(Value::Null);
                                if check_safe_file(root, &file, &format!("{label} ({id}) animation.frames[{fi}].file"), issues) {
                                    if !file.as_str().unwrap().to_lowercase().ends_with(".png") {
                                        issues.push(format!("{label} ({id}): animation frames must be .png ({})", file));
                                    }
                                }
                                match fr.get("delayMs").and_then(|v| v.as_f64()) {
                                    Some(d) if d.fract() == 0.0 && (ANIM_DELAY_MIN..=ANIM_DELAY_MAX).contains(&d) => {}
                                    _ => issues.push(format!("{label} ({id}): animation.frames[{fi}].delayMs must be an integer in [{ANIM_DELAY_MIN}, {ANIM_DELAY_MAX}]")),
                                }
                            }
                            if let (Some(img), Some(f0)) = (layer.get("imageFile"), frames[0].get("file")) {
                                if img != f0 {
                                    issues.push(format!("{label} ({id}): imageFile must equal animation.frames[0].file"));
                                }
                            }
                        }
                        _ => issues.push(format!("{label} ({id}): animation.frames must hold 1..{ANIM_MAX_FRAMES} entries")),
                    }
                    match anim.get("loopCount").and_then(|v| v.as_i64()) {
                        Some(n @ 0..=65535) => {
                            let _ = n;
                        }
                        _ => issues.push(format!("{label} ({id}): animation.loopCount must be an integer in [0, 65535]")),
                    }
                }

                // v12 keyframe poses (Genesis 时间维) — doc.timeline required
                if let Some(kfs) = layer.get("keyframes") {
                    if version < 12 {
                        issues.push(format!("{label} ({id}): layer.keyframes require version 12"));
                    }
                    if layer.get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) {
                        issues.push(format!("{label} ({id}): keyframes belong on plain image layers"));
                    }
                    if m.get("timeline").is_none() {
                        issues.push(format!("{label} ({id}): layer.keyframes require doc.timeline"));
                    }
                    match kfs.as_array() {
                        Some(arr) if !arr.is_empty() && arr.len() <= ANIM_MAX_FRAMES => {
                            let mut prev_t = -1.0f64;
                            for (ki, k) in arr.iter().enumerate() {
                                match k.get("t").and_then(|v| v.as_f64()) {
                                    Some(t) if (0.0..=1.0).contains(&t) => {
                                        if ki > 0 && t <= prev_t {
                                            issues.push(format!("{label} ({id}): keyframes[{ki}].t must be strictly ascending"));
                                        }
                                        prev_t = t;
                                    }
                                    _ => issues.push(format!("{label} ({id}): keyframes[{ki}].t must be 0..1")),
                                }
                                for key in ["x", "y", "width", "height", "rotation"] {
                                    if let Some(v) = k.get(key) {
                                        if !finite(v) {
                                            issues.push(format!("{label} ({id}): keyframes[{ki}].{key} must be a finite number"));
                                        }
                                    }
                                }
                                if let (Some(w), true) = (k.get("width").and_then(|v| v.as_f64()), k.get("width").is_some()) {
                                    if w < 1.0 {
                                        issues.push(format!("{label} ({id}): keyframes[{ki}].width must be ≥ 1"));
                                    }
                                }
                                if let (Some(h), true) = (k.get("height").and_then(|v| v.as_f64()), k.get("height").is_some()) {
                                    if h < 1.0 {
                                        issues.push(format!("{label} ({id}): keyframes[{ki}].height must be ≥ 1"));
                                    }
                                }
                                if let Some(o) = k.get("opacity").and_then(|v| v.as_f64()) {
                                    if !(0.0..=1.0).contains(&o) {
                                        issues.push(format!("{label} ({id}): keyframes[{ki}].opacity must be 0..1"));
                                    }
                                }
                                if let Some(e) = k.get("easing").and_then(|v| v.as_str()) {
                                    if !crate::timeline::EASING_NAMES.contains(&e) {
                                        issues.push(format!("{label} ({id}): keyframes[{ki}].easing must be linear|hold|easeIn|easeOut|easeInOut"));
                                    }
                                }
                                if let Some(along) = k.get("along").and_then(|v| v.as_str()) {
                                    let exists = m.get("paths").and_then(|v| v.as_array()).map(|ps| ps.iter().any(|p| p.get("id").and_then(|v| v.as_str()) == Some(along))).unwrap_or(false);
                                    if !exists {
                                        issues.push(format!("{label} ({id}): keyframes[{ki}].along must reference a saved doc path"));
                                    }
                                }
                            }
                            let alongs: std::collections::HashSet<&str> = arr.iter()
                                .filter_map(|k| k.get("along").and_then(|v| v.as_str())).collect();
                            if alongs.len() > 1 {
                                issues.push(format!("{label} ({id}): every along must name the same doc path"));
                            }
                        }
                        _ => issues.push(format!("{label} ({id}): keyframes must hold 1..{ANIM_MAX_FRAMES} entries")),
                    }
                }
            }
            _ => issues.push(format!("{label}: kind must be \"image\", \"adjustment\" or \"solid\"")),
        }
        if layer.get("visible").map(|v| !v.is_boolean()).unwrap_or(false) {
            issues.push(format!("{label}: visible must be boolean"));
        }
        if layer.get("locked").map(|v| !v.is_boolean()).unwrap_or(false) {
            issues.push(format!("{label}: locked must be boolean"));
        }
        if let Some(mb) = layer.get("madeBy") {
            if !matches!(mb.as_str(), Some("owner") | Some("agent")) {
                issues.push(format!("{label}: madeBy must be \"owner\" or \"agent\""));
            }
        }
        if let Some(tb) = layer.get("touchedBy") {
            let ok = tb
                .as_array()
                .is_some_and(|a| a.iter().all(|w| matches!(w.as_str(), Some("owner") | Some("agent"))));
            if !ok {
                issues.push(format!("{label}: touchedBy is an array of \"owner\" / \"agent\""));
            }
        }
        if let Some(ff) = layer.get("faceFit") {
            if version < 14 {
                issues.push(format!("{label}: faceFit requires version 14"));
            } else {
                let ffo = ff.as_object();
                if !ffo.and_then(|o| o.get("rows")).is_some_and(|v| v.is_object()) {
                    issues.push(format!("{label}.faceFit: rows required"));
                }
                if !ffo.and_then(|o| o.get("mult")).and_then(|v| v.as_array()).is_some_and(|a| !a.is_empty()) {
                    issues.push(format!("{label}.faceFit: mult grid required"));
                }
                if !ffo.and_then(|o| o.get("frgb")).is_some_and(|v| v.is_array())
                    || !ffo.and_then(|o| o.get("fcov")).is_some_and(|v| v.is_array())
                {
                    issues.push(format!("{label}.faceFit: field required"));
                }
                for tbl in [
                    "outline", "outlineL", "outlineR", "curtainInnerL", "curtainInnerR",
                    "hairHalf", "hairHalfL", "hairHalfR",
                ] {
                    if let Some(a) = ffo.and_then(|o| o.get(tbl)) {
                        let ok = a.as_array().is_some_and(|arr| {
                            (6..=40).contains(&arr.len())
                                && arr.iter().all(|p| {
                                    p.as_array().is_some_and(|pair| {
                                        pair.len() == 2 && pair[0].is_number() && pair[1].is_number()
                                    })
                                })
                        });
                        if !ok {
                            issues.push(format!("{label}.faceFit.{tbl}: must be 6..40 [t, half] pairs"));
                        }
                    }
                }
                if let Some(hl) = ffo.and_then(|o| o.get("hairlineCols")) {
                    let ok = hl.as_array().is_some_and(|arr| {
                        (8..=400).contains(&arr.len()) && arr.iter().all(|v| num_in(Some(v), -0.3, 1.3))
                    });
                    if !ok {
                        issues.push(format!("{label}.faceFit.hairlineCols: must be 8..400 faceH ratios in -0.3..1.3"));
                    }
                }
                if let Some(eb) = ffo.and_then(|o| o.get("earBand")).filter(|v| !v.is_null()) {
                    let ok = eb.as_object().is_some_and(|o| {
                        o.get("top").is_some_and(|v| v.is_number()) && o.get("bot").is_some_and(|v| v.is_number())
                    });
                    if !ok {
                        issues.push(format!("{label}.faceFit.earBand: must be {{ top, bot }} or null"));
                    }
                }
                if let Some(ebs) = ffo.and_then(|o| o.get("earBands")).filter(|v| !v.is_null()) {
                    match ebs.as_object() {
                        Some(o) if o.contains_key("left") && o.contains_key("right") => {
                            for k in ["left", "right"] {
                                let Some(b) = o.get(k).filter(|v| !v.is_null()) else { continue };
                                let ok = b.as_object().is_some_and(|bb| {
                                    bb.get("top").is_some_and(|v| v.is_number())
                                        && bb.get("bot").is_some_and(|v| v.is_number())
                                        && bb.get("earring").map(|v| v.is_boolean()).unwrap_or(true)
                                        && bb.get("poke").map(|v| v.is_number()).unwrap_or(true)
                                        && bb.get("contour").map(|c| {
                                            c.as_array().is_some_and(|arr| {
                                                (4..=120).contains(&arr.len())
                                                    && arr.iter().all(|p| {
                                                        p.as_array().is_some_and(|tri| {
                                                            tri.len() == 3
                                                                && tri.iter().all(finite)
                                                                && num_in(Some(&tri[0]), 0.0, 1.0)
                                                        })
                                                    })
                                            })
                                        }).unwrap_or(true)
                                });
                                if !ok {
                                    issues.push(format!("{label}.faceFit.earBands.{k}: must be {{ top, bot, earring?, poke?, contour? }} or null"));
                                }
                            }
                        }
                        _ => issues.push(format!("{label}.faceFit.earBands: must be {{ left, right }} (each a band or null)")),
                    }
                }
            }
        }
        if let Some(fp) = layer.get("faceParse") {
            if version < 20 {
                issues.push(format!("{label}: faceParse requires version 20"));
            } else {
                let fpo = fp.as_object();
                let w_val = fpo.and_then(|o| o.get("W")).and_then(|v| v.as_f64()).filter(|x| x.is_finite() && x.fract() == 0.0 && *x >= 1.0);
                let h_val = fpo.and_then(|o| o.get("H")).and_then(|v| v.as_f64()).filter(|x| x.is_finite() && x.fract() == 0.0 && *x >= 1.0);
                match (w_val, h_val) {
                    (Some(fw), Some(fh)) => {
                        let rle = fpo.and_then(|o| o.get("rle")).and_then(|v| v.as_array());
                        let rle_ok = rle.is_some_and(|arr| {
                            !arr.is_empty()
                                && arr.len() % 2 == 0
                                && arr.len() <= MAX_FACE_PARSE_RLE
                                && arr.iter().all(|v| v.as_f64().is_some_and(|x| x.is_finite() && x.fract() == 0.0 && x >= 0.0))
                        });
                        if !rle_ok {
                            issues.push(format!("{label}: faceParse.rle must be 1..{MAX_FACE_PARSE_RLE} [count, class] pairs"));
                        } else {
                            let arr = rle.unwrap();
                            let mut total: u64 = 0;
                            let mut bad_class = false;
                            for pair in arr.chunks_exact(2) {
                                total += pair[0].as_f64().unwrap() as u64;
                                if pair[1].as_f64().unwrap() > 18.0 {
                                    bad_class = true;
                                }
                            }
                            let expected = (fw as u64).saturating_mul(fh as u64);
                            if total != expected {
                                issues.push(format!("{label}: faceParse.rle counts must sum to W*H ({total} ≠ {expected})"));
                            }
                            if bad_class {
                                issues.push(format!("{label}: faceParse class labels must be 0..18"));
                            }
                        }
                    }
                    _ => issues.push(format!("{label}: faceParse.W/H must be positive integers")),
                }
            }
        }
        if let Some(conv) = layer.get("conv") {
            if version < 16 {
                issues.push(format!("{label}: conv records require version 16"));
            } else if let Some(arr) = conv.as_array() {
                if arr.len() > MAX_CONV_RECORDS {
                    issues.push(format!("{label}: conv exceeds {MAX_CONV_RECORDS} records"));
                }
                for (ci, cr) in arr.iter().enumerate() {
                    let cl = format!("{label}.conv[{ci}]");
                    let Some(co) = cr.as_object() else {
                        issues.push(format!("{cl}: must be an object"));
                        continue;
                    };
                    if !co.get("tool").and_then(|v| v.as_str()).is_some_and(|t| CONV_TOOLS.contains(&t)) {
                        issues.push(format!("{cl}.tool: must be one of blur|smudge|warp|dodge|burn|sponge"));
                    }
                    match co.get("points").and_then(|v| v.as_array()) {
                        Some(pts) if !pts.is_empty() && pts.len() <= MAX_CONV_POINTS => {
                            for pt in pts {
                                let po = pt.as_object();
                                if !po.and_then(|o| o.get("x")).is_some_and(finite)
                                    || !po.and_then(|o| o.get("y")).is_some_and(finite)
                                {
                                    issues.push(format!("{cl}.points: every point needs finite x/y"));
                                    break;
                                }
                                if let Some(p) = po.and_then(|o| o.get("pressure")) {
                                    if !num_in(Some(p), 0.0, 1.0) {
                                        issues.push(format!("{cl}.points: pressure must be 0..1"));
                                        break;
                                    }
                                }
                            }
                        }
                        _ => issues.push(format!("{cl}.points: must be 1..{MAX_CONV_POINTS} points")),
                    }
                    if !num_in(co.get("size"), 1.0, 1000.0) {
                        issues.push(format!("{cl}.size: must be 1..1000 px"));
                    }
                    if !num_in(co.get("strength"), 0.0, 1.0) {
                        issues.push(format!("{cl}.strength: must be 0..1"));
                    }
                }
            } else {
                issues.push(format!("{label}: conv must be an array of records"));
            }
        }
        if let Some(strokes) = layer.get("strokes") {
            if version < 13 {
                issues.push(format!("{label}: strokes require version 13"));
            }
            let Some(arr) = strokes.as_array() else {
                issues.push(format!("{label}: strokes must be an array of {{ brush, points, seed }}"));
                continue;
            };
            for (si, st) in arr.iter().enumerate() {
                let sl = format!("{label}.strokes[{si}]");
                let Some(so) = st.as_object() else {
                    issues.push(format!("{sl}: must be an object"));
                    continue;
                };
                // the lock written only as true, the selection a plane this build reads, and a mask record needs v28 (as the TS loader checks them)
                issues.extend(crate::paint::stroke_context::context_problems(st, &sl));
                if st.get("selection").map(crate::paint::stroke_context::selection_is_zlib).unwrap_or(false)
                    && version < crate::paint::stroke_context::ZLIB_VERSION
                {
                    issues.push(format!("{sl}: a zlib selection on a stroke record needs version 29 (a reader before it would not know how to decode the selection)"));
                }
                if crate::paint::stroke_context::carries_context(st) && version < crate::paint::stroke_context::CONTEXT_VERSION {
                    issues.push(format!("{sl}: lockAlpha and selection on a stroke record need version 27 (a reader before it would replay the stroke unclipped)"));
                }
                if crate::paint::stroke_context::is_mask_record(st) && version < crate::paint::stroke_context::MASK_VERSION {
                    issues.push(format!("{sl}: a mask stroke's record (target \"mask\") needs version 28 (a reader before it would paint the stroke onto the layer's pixels)"));
                }
                if crate::paint::stroke_context::carries_grain(st) && version < crate::paint::stroke_context::GRAIN_VERSION {
                    issues.push(format!("{sl}: grain on a stroke record needs version 30 (a reader before it would replay the stroke untextured)"));
                }
                match so.get("brush") {
                    Some(b) => {
                        if let Err(e) = serde_json::from_value::<crate::paint::BrushSettings>(b.clone()) {
                            issues.push(format!("{sl}.brush: {e}"));
                        }
                    }
                    None => issues.push(format!("{sl}: brush required")),
                }
                match so.get("points").and_then(|v| v.as_array()) {
                    Some(pts) => {
                        if pts.is_empty() {
                            issues.push(format!("{sl}.points must not be empty"));
                        }
                        for (pi, pt) in pts.iter().enumerate() {
                            let pl = format!("{sl}.points[{pi}]");
                            let num = |k: &str| pt.get(k).and_then(|v| v.as_f64());
                            if num("x").is_none() || num("y").is_none() {
                                issues.push(format!("{pl}: x and y are numbers"));
                                continue;
                            }
                            let check = |k: &str, lo: f64, hi: f64| {
                                num(k).map(|v| (lo..=hi).contains(&v)).unwrap_or(true)
                            };
                            if !check("pressure", 0.0, 1.0) {
                                issues.push(format!("{pl}.pressure must be 0..1"));
                            }
                            if !check("tiltX", -90.0, 90.0) || !check("tiltY", -90.0, 90.0) {
                                issues.push(format!("{pl}.tiltX/tiltY must be -90..90"));
                            }
                            if !check("wheel", 0.0, 1.0) {
                                issues.push(format!("{pl}.wheel must be 0..1"));
                            }
                            if let Some(rot) = num("rotation") {
                                if !(0.0..360.0).contains(&rot) {
                                    issues.push(format!("{pl}.rotation must be 0..360"));
                                }
                            }
                        }
                    }
                    None => issues.push(format!("{sl}: points required")),
                }
                if let Some(seed) = so.get("seed") {
                    if seed.as_u64().is_none() {
                        issues.push(format!("{sl}.seed must be u64"));
                    }
                }
            }
        }
        if let Some(op) = layer.get("opacity") {
            if !finite(op) || op.as_f64().unwrap() < 0.0 || op.as_f64().unwrap() > 1.0 {
                issues.push(format!("{label}: opacity must be in [0, 1]"));
            }
        }
        if let Some(op) = layer.get("fillOpacity") {
            if !finite(op) || op.as_f64().unwrap() < 0.0 || op.as_f64().unwrap() > 1.0 {
                issues.push(format!("{label}: fillOpacity must be in [0, 1]"));
            }
        }
        if let Some(bm) = layer.get("blendMode").and_then(|v| v.as_str()) {
            if !BLEND_MODES.contains(&bm) {
                issues.push(format!("{label}: blendMode must be one of {} (found {bm})", BLEND_MODES.join(", ")));
            }
        }
        if let Some(t) = layer.get("transform") {
            for k in ["x", "y", "width", "height"] {
                if let Some(v) = t.get(k) {
                    if v.is_null() {
                        continue; // omitted → render defaults
                    }
                    if !finite(v) {
                        issues.push(format!("{label}: transform.{k} must be a finite number"));
                    }
                }
            }
            if let Some(w) = t.get("width").and_then(|v| v.as_f64()) {
                if w <= 0.0 {
                    issues.push(format!("{label}: transform.width must be > 0"));
                }
            }
            if let Some(h) = t.get("height").and_then(|v| v.as_f64()) {
                if h <= 0.0 {
                    issues.push(format!("{label}: transform.height must be > 0"));
                }
            }
            if let Some(r) = t.get("rotation") {
                if !r.is_null() && !finite(r) {
                    issues.push(format!("{label}: transform.rotation must be a finite number (degrees)"));
                }
            }
        }
        if let Some(mask) = layer.get("mask") {
            check_safe_file(root, &mask.get("file").cloned().unwrap_or(Value::Null), &format!("{label} ({id}) mask.file"), issues);
            if !mask.get("enabled").map(|v| v.is_boolean()).unwrap_or(false) {
                issues.push(format!("{label}: mask.enabled must be boolean"));
            }
            if let Some(ml) = mask.get("maskLinked") {
                if !ml.is_boolean() {
                    issues.push(format!("{label}: mask.maskLinked must be boolean"));
                } else if ml.as_bool() == Some(false) {
                    let pl = mask.get("maskPlacement");
                    let ok = pl.and_then(|p| p.as_object()).map(|p| {
                        ["x", "y", "width", "height"].iter().all(|k| p.get(*k).map(finite).unwrap_or(false))
                            && p.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0) > 0.0
                            && p.get("height").and_then(|v| v.as_f64()).unwrap_or(0.0) > 0.0
                    }).unwrap_or(false);
                    if !ok {
                        issues.push(format!("{label}: an unlinked mask needs maskPlacement {{x, y, width, height > 0}}"));
                    }
                }
            }
            if mask.get("maskPlacement").is_some() && mask.get("maskLinked").and_then(|v| v.as_bool()) != Some(false) {
                issues.push(format!("{label}: maskPlacement requires maskLinked: false"));
            }
        }
        let has_v2 = layer.get("isGroup").is_some() || layer.get("parentId").is_some()
            || layer.get("clipTo").is_some() || layer.get("effects").is_some();
        if version < 2 && has_v2 {
            issues.push(format!("{label}: v1 documents cannot contain groups, clipping or effects ({id})"));
        }
        if layer.get("isGroup").map(|v| !v.is_boolean()).unwrap_or(false) {
            issues.push(format!("{label}: isGroup must be boolean"));
        }
        if layer.get("isGroup").and_then(|v| v.as_bool()) == Some(true) {
            if layer.get("imageFile").is_some() {
                issues.push(format!("{label}: group layers must not carry imageFile ({id})"));
            }
            if layer.get("adjustment").is_some() {
                issues.push(format!("{label}: group layers must not carry adjustment ({id})"));
            }
            if layer.get("mask").is_some() && version < 3 {
                issues.push(format!("{label}: group masks require version 3 ({id})"));
            }
        }
        if let Some(pid) = layer.get("parentId") {
            match pid.as_str() {
                Some(p) if !p.is_empty() => {
                    if !seen_groups.contains(&p) {
                        issues.push(format!("{label}: parentId references unknown or non-group layer \"{p}\""));
                    }
                }
                _ => issues.push(format!("{label}: parentId must be a non-empty string")),
            }
        }
        if let Some(clip) = layer.get("clipTo") {
            match clip.as_str() {
                Some(c) if !c.is_empty() => {
                    if c == id {
                        issues.push(format!("{label}: clipTo must not reference the layer itself ({id})"));
                    } else if !seen_groups.is_empty() && !layers.iter().any(|l| {
                        l.get("id").and_then(|v| v.as_str()) == Some(c)
                            && l.get("isGroup").and_then(|v| v.as_bool()) != Some(true)
                    }) {
                        issues.push(format!("{label}: clipTo references unknown layer \"{c}\""));
                    }
                }
                _ => issues.push(format!("{label}: clipTo must be a non-empty string")),
            }
        }
        if let Some(text) = layer.get("text") {
            let ok = text.as_object().map(|t| {
                t.get("content").and_then(|v| v.as_str()).map(|c| !c.is_empty()).unwrap_or(false)
                    && t.get("font").and_then(|v| v.as_str()).is_some()
                    && t.get("size").map(finite).unwrap_or(false)
            }).unwrap_or(false);
            if !ok {
                issues.push(format!("{label}: text layers need {{content, font, size}}"));
            }
        }
        if let Some(shape) = layer.get("shape") {
            let ok = shape.as_object().map(|sh| {
                matches!(sh.get("kind").and_then(|v| v.as_str()), Some("rect" | "ellipse"))
                    && ["x0", "y0", "x1", "y1"].iter().all(|k| sh.get(*k).map(finite).unwrap_or(false))
            }).unwrap_or(false);
            if !ok {
                issues.push(format!("{label}: shape layers need {{kind: rect|ellipse, x0, y0, x1, y1}}"));
            }
        }
    }
}

fn validate_adjustment(adj: Option<&Value>, label: &str, issues: &mut Vec<String>) {
    let Some(a) = adj else {
        issues.push(format!("{label}: adjustment must be an object"));
        return;
    };
    if !a.is_object() {
        issues.push(format!("{label}: adjustment must be an object"));
        return;
    }
    let ty = a.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match ty {
        "exposure" => {
            match a.get("exposure").and_then(|v| v.as_f64()) {
                Some(e) if e.abs() <= 10.0 => {}
                _ => issues.push(format!("{label}: exposure.exposure must be a finite number in [-10, 10]")),
            }
            if let Some(o) = a.get("offset") {
                if !finite(o) || o.as_f64().unwrap().abs() > 0.5 {
                    issues.push(format!("{label}: exposure.offset must be in [-0.5, 0.5]"));
                }
            }
            if let Some(g) = a.get("gamma") {
                let gv = g.as_f64().unwrap_or(0.0);
                if !(0.1..=9.99).contains(&gv) {
                    issues.push(format!("{label}: exposure.gamma must be in [0.1, 9.99]"));
                }
            }
        }
        "levels" => {
            let g = |k: &str| a.get(k).and_then(|v| v.as_f64());
            match (g("inBlack"), g("inWhite"), g("gamma"), g("outBlack"), g("outWhite")) {
                (Some(ib), Some(iw), Some(ga), Some(ob), Some(ow)) => {
                    if ib < 0.0 || ib > 254.0 || iw < 1.0 || iw > 255.0 || ib >= iw {
                        issues.push(format!("{label}: levels.inBlack (0..254) must be < levels.inWhite (1..255)"));
                    }
                    if !(0.01..=10.0).contains(&ga) {
                        issues.push(format!("{label}: levels.gamma must be in [0.01, 10]"));
                    }
                    if ob < 0.0 || ob > 255.0 || ow < 0.0 || ow > 255.0 || ob > ow {
                        issues.push(format!("{label}: levels.outBlack must be <= levels.outWhite, both in [0, 255]"));
                    }
                }
                _ => issues.push(format!("{label}: levels fields must all be finite numbers")),
            }
        }
        "curves" => {
            match a.get("points").and_then(|v| v.as_array()) {
                Some(pts) if pts.len() >= 2 && pts.len() <= MAX_CURVE_POINTS => {
                    for p in pts {
                        let (x, y) = (p.get("x").and_then(|v| v.as_f64()), p.get("y").and_then(|v| v.as_f64()));
                        match (x, y) {
                            (Some(x), Some(y)) if (0.0..=255.0).contains(&x) && (0.0..=255.0).contains(&y) => {}
                            _ => {
                                issues.push(format!("{label}: curves points must have x/y in [0, 255]"));
                                break;
                            }
                        }
                    }
                }
                _ => issues.push(format!("{label}: curves.points must contain 2..{MAX_CURVE_POINTS} points")),
            }
        }
        "hue-saturation" => {
            let mut band = |k: &str, lim: f64, name: &str| {
                match a.get(k).and_then(|v| v.as_f64()) {
                    Some(v) if v.abs() <= lim => {}
                    _ => issues.push(format!("{label}: hue-saturation.{name} must be in [-{lim}, {lim}]")),
                }
            };
            band("hue", 180.0, "hue");
            band("saturation", 100.0, "saturation");
            band("lightness", 100.0, "lightness");
            if let Some(c) = a.get("colorize") {
                if !c.is_boolean() {
                    issues.push(format!("{label}: hue-saturation.colorize must be boolean"));
                }
            }
        }
        "invert" => {}
        "gradient-map" => {
            match a.get("stops").and_then(|v| v.as_array()) {
                Some(stops) if !stops.is_empty() && stops.len() <= 32 => {
                    let mut prev = -1.0;
                    for st in stops {
                        let pos = st.get("pos").and_then(|v| v.as_f64());
                        match pos {
                            Some(p) if (0.0..=1.0).contains(&p) => {
                                if p < prev {
                                    issues.push(format!("{label}: gradient-map stops must ascend by pos"));
                                    break;
                                }
                                prev = p;
                            }
                            _ => {
                                issues.push(format!("{label}: gradient-map stop pos must be in [0, 1]"));
                                break;
                            }
                        }
                        let ok = st.get("color").and_then(|v| v.as_array()).map(|c| {
                            c.len() == 3 && c.iter().all(|v| finite(v) && (0.0..=255.0).contains(&v.as_f64().unwrap()))
                        }).unwrap_or(false);
                        if !ok {
                            issues.push(format!("{label}: gradient-map stop color must be [r, g, b] in [0, 255]"));
                            break;
                        }
                    }
                }
                _ => issues.push(format!("{label}: gradient-map.stops must contain 1..32 entries")),
            }
        }
        "threshold" => {
            match a.get("level").and_then(|v| v.as_i64()) {
                Some(l @ 1..=255) => {
                    let _ = l;
                }
                _ => issues.push(format!("{label}: threshold.level must be an integer in [1, 255]")),
            }
        }
        "posterize" => {
            match a.get("levels").and_then(|v| v.as_i64()) {
                Some(l @ 2..=255) => {
                    let _ = l;
                }
                _ => issues.push(format!("{label}: posterize.levels must be an integer in [2, 255]")),
            }
        }
        "color-balance" => {
            for band in ["shadow", "mid", "highlight"] {
                match a.get(band).and_then(|v| v.as_array()) {
                    Some(arr) if arr.len() == 3 && arr.iter().all(|v| finite(v) && v.as_f64().unwrap().abs() <= 100.0) => {}
                    _ => issues.push(format!("{label}: color-balance.{band} must be [c, m, y] in [-100, 100]")),
                }
            }
        }
        "black-white" => {
            for k in ["red", "green", "blue"] {
                if let Some(v) = a.get(k) {
                    if !finite(v) || v.as_f64().unwrap() < 0.0 || v.as_f64().unwrap() > 2.0 {
                        issues.push(format!("{label}: black-white.{k} must be in [0, 2]"));
                    }
                }
            }
        }
        "channel-mixer" => {
            let row_ok = |v: &Value| v.as_object().map(|o| {
                ["red", "green", "blue", "const"].iter().all(|k| o.get(*k).map(finite).unwrap_or(false))
            }).unwrap_or(false);
            if let Some(mono) = a.get("monochrome") {
                if !mono.is_boolean() {
                    issues.push(format!("{label}: channel-mixer.monochrome must be boolean"));
                }
                if mono.as_bool() == Some(true) {
                    if a.get("gray").map(row_ok) != Some(true) {
                        issues.push(format!("{label}: channel-mixer.gray row must hold finite numbers"));
                    }
                    return;
                }
            }
            for k in ["red", "green", "blue", "gray"] {
                if let Some(row) = a.get(k) {
                    if !row_ok(row) {
                        issues.push(format!("{label}: channel-mixer.{k} row must hold finite numbers"));
                    }
                }
            }
        }
        "photo-filter" => {
            match a.get("color").and_then(|v| v.as_array()) {
                Some(c) if c.len() == 3 && c.iter().all(|v| finite(v) && (0.0..=255.0).contains(&v.as_f64().unwrap())) => {}
                _ => issues.push(format!("{label}: photo-filter.color must be [r, g, b] in [0, 255]")),
            }
            if let Some(d) = a.get("density") {
                if !finite(d) || d.as_f64().unwrap() < 0.0 || d.as_f64().unwrap() > 100.0 {
                    issues.push(format!("{label}: photo-filter.density must be in [0, 100]"));
                }
            }
        }
        "vibrance" => {
            for (k, lim) in [("vibrance", 100.0), ("saturation", 100.0)] {
                if let Some(v) = a.get(k) {
                    if !finite(v) || v.as_f64().unwrap().abs() > lim {
                        issues.push(format!("{label}: vibrance.{k} must be in [-{lim}, {lim}]"));
                    }
                }
            }
        }
        "brightness-contrast" => {
            if let Some(b) = a.get("brightness") {
                if !finite(b) || b.as_f64().unwrap() < -255.0 || b.as_f64().unwrap() > 255.0 {
                    issues.push(format!("{label}: brightness-contrast.brightness must be in [-255, 255]"));
                }
            }
            if let Some(c) = a.get("contrast") {
                if !finite(c) || c.as_f64().unwrap() < -100.0 || c.as_f64().unwrap() > 100.0 {
                    issues.push(format!("{label}: brightness-contrast.contrast must be in [-100, 100]"));
                }
            }
        }
        "selective-color" => {
            if let Some(rel) = a.get("relative") {
                if !rel.is_boolean() {
                    issues.push(format!("{label}: selective-color.relative must be boolean"));
                }
            }
            if let Some(ranges) = a.get("ranges").and_then(|v| v.as_object()) {
                for (k, v) in ranges {
                    let ok = v.as_array().map(|c| c.len() == 4 && c.iter().all(|x| finite(x) && x.as_f64().unwrap().abs() <= 100.0)).unwrap_or(false);
                    if !ok {
                        issues.push(format!("{label}: selective-color ranges.{k} must be [c, m, y, k] in [-100, 100]"));
                    }
                }
            } else {
                issues.push(format!("{label}: selective-color needs ranges"));
            }
        }
        "gaussian-blur" => {
            if !num_in(a.get("radius"), 0.1, 250.0) {
                issues.push(format!("{label}: gaussian-blur.radius must be in [0.1, 250]"));
            }
        }
        "progressive-blur" => {
            for k in ["from", "to"] {
                if !num_in(a.get(k), 0.0, 250.0) {
                    issues.push(format!("{label}: progressive-blur.{k} must be in [0, 250]"));
                }
            }
            for k in ["startX", "startY", "endX", "endY"] {
                if let Some(v) = a.get(k) {
                    if !finite(v) {
                        issues.push(format!("{label}: progressive-blur.{k} must be a finite number (document px)"));
                    }
                }
            }
            for k in ["radial", "inverted"] {
                if let Some(v) = a.get(k) {
                    if !v.is_boolean() {
                        issues.push(format!("{label}: progressive-blur.{k} must be boolean"));
                    }
                }
            }
        }
        "camera-raw" => {
            let pct = |issues: &mut Vec<String>, v: Option<&Value>, what: &str| {
                if let Some(val) = v {
                    if !num_in(Some(val), -100.0, 100.0) {
                        issues.push(format!("{label}: camera-raw.{what} must be in [-100, 100]"));
                    }
                }
            };
            if let Some(e) = a.get("exposure") {
                if !num_in(Some(e), -5.0, 5.0) {
                    issues.push(format!("{label}: camera-raw.exposure must be in [-5, 5]"));
                }
            }
            for k in ["contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "saturation", "vibrance"] {
                pct(issues, a.get(k), k);
            }
            if let Some(cal) = a.get("calibration").and_then(|v| v.as_object()) {
                for k in ["redHue", "redSaturation", "greenHue", "greenSaturation", "blueHue", "blueSaturation"] {
                    pct(issues, cal.get(k), &format!("calibration.{k}"));
                }
            }
            if let Some(mixer) = a.get("mixer").and_then(|v| v.as_object()) {
                for k in ["hue", "saturation", "luminance"] {
                    if let Some(list) = mixer.get(k) {
                        let ok = list.as_array().is_some_and(|arr| {
                            arr.len() == 8 && arr.iter().all(|v| num_in(Some(v), -100.0, 100.0))
                        });
                        if !ok {
                            issues.push(format!("{label}: camera-raw.mixer.{k} must be 8 numbers in [-100, 100]"));
                        }
                    }
                }
            }
            if let Some(param) = a.get("parametric").and_then(|v| v.as_object()) {
                for k in ["shadows", "darks", "lights", "highlights"] {
                    pct(issues, param.get(k), &format!("parametric.{k}"));
                }
            }
            if let Some(grading) = a.get("grading").and_then(|v| v.as_object()) {
                for k in ["shadows", "midtones", "highlights", "global"] {
                    if let Some(wheel) = grading.get(k).and_then(|v| v.as_object()) {
                        if let Some(h) = wheel.get("hue") {
                            if !num_in(Some(h), 0.0, 360.0) {
                                issues.push(format!("{label}: camera-raw.grading.{k}.hue must be in [0, 360]"));
                            }
                        }
                        if let Some(s) = wheel.get("saturation") {
                            if !num_in(Some(s), 0.0, 100.0) {
                                issues.push(format!("{label}: camera-raw.grading.{k}.saturation must be in [0, 100]"));
                            }
                        }
                        pct(issues, wheel.get("luminance"), &format!("grading.{k}.luminance"));
                    }
                }
                if let Some(bl) = grading.get("blending") {
                    if !num_in(Some(bl), 0.0, 100.0) {
                        issues.push(format!("{label}: camera-raw.grading.blending must be in [0, 100]"));
                    }
                }
                pct(issues, grading.get("balance"), "grading.balance");
            }
        }
        "motion-blur" => {
            if !num_in(a.get("angle"), -90.0, 90.0) {
                issues.push(format!("{label}: motion-blur.angle must be in [-90, 90]"));
            }
            if !num_in(a.get("distance"), 1.0, 2000.0) {
                issues.push(format!("{label}: motion-blur.distance must be in [1, 2000]"));
            }
        }
        "vignette" => {
            for k in ["amount", "feather"] {
                if !num_in(a.get(k), 0.0, 1.0) {
                    issues.push(format!("{label}: vignette.{k} must be in [0, 1]"));
                }
            }
        }
        "bloom" => {
            if !num_in(a.get("size"), 1.0, 100.0) {
                issues.push(format!("{label}: bloom.size must be in [1, 100]"));
            }
            if !num_in(a.get("threshold"), 0.0, 255.0) {
                issues.push(format!("{label}: bloom.threshold must be in [0, 255]"));
            }
            if !num_in(a.get("intensity"), 0.0, 1.0) {
                issues.push(format!("{label}: bloom.intensity must be in [0, 1]"));
            }
        }
        "dither" => {
            if !matches!(a.get("matrix").and_then(|v| v.as_str()), Some("bayer2" | "bayer4" | "bayer8")) {
                issues.push(format!("{label}: dither.matrix must be bayer2|bayer4|bayer8"));
            }
            if !num_in(a.get("strength"), 0.0, 1.0) {
                issues.push(format!("{label}: dither.strength must be in [0, 1]"));
            }
        }
        "scanlines" => {
            if !int_in(a.get("spacing"), 1.0, 16.0) {
                issues.push(format!("{label}: scanlines.spacing must be an integer in [1, 16]"));
            }
            if !int_in(a.get("thickness"), 1.0, 16.0) {
                issues.push(format!("{label}: scanlines.thickness must be an integer in [1, 16]"));
            }
            if !num_in(a.get("opacity"), 0.0, 1.0) {
                issues.push(format!("{label}: scanlines.opacity must be in [0, 1]"));
            }
        }
        "tonal-contrast" => {
            for k in ["highlight", "mid", "shadow"] {
                if !num_in(a.get(k), -100.0, 100.0) {
                    issues.push(format!("{label}: tonal-contrast.{k} must be in [-100, 100]"));
                }
            }
        }
        "rgb-split" => {
            if !num_in(a.get("amount"), 0.0, 200.0) {
                issues.push(format!("{label}: rgb-split.amount must be in [0, 200]"));
            }
            if let Some(r) = a.get("radial") {
                if !r.is_boolean() {
                    issues.push(format!("{label}: rgb-split.radial must be a boolean"));
                }
            }
            if !num_in(a.get("blur"), 0.0, 100.0) {
                issues.push(format!("{label}: rgb-split.blur must be in [0, 100]"));
            }
        }
        "lens-effects" => {
            const EFFECTS: [&str; 6] = ["anamorphic", "starburst", "mist", "prism", "bokeh", "volumetric"];
            const SHAPES: [&str; 4] = ["round", "hexagon", "oval", "cats-eye"];
            if !a.get("effect").and_then(|v| v.as_str()).is_some_and(|e| EFFECTS.contains(&e)) {
                issues.push(format!("{label}: lens-effects.effect must be one of {}", EFFECTS.join("/")));
            }
            let range = |issues: &mut Vec<String>, k: &str, lo: f64, hi: f64| {
                if !num_in(a.get(k), lo, hi) {
                    issues.push(format!("{label}: lens-effects.{k} must be in [{lo}, {hi}]"));
                }
            };
            range(issues, "threshold", 50.0, 100.0);
            range(issues, "flareAmount", 0.0, 100.0);
            range(issues, "flareLength", 1.0, 100.0);
            range(issues, "flareBlue", 0.0, 100.0);
            range(issues, "starAmount", 0.0, 100.0);
            range(issues, "starLength", 2.0, 40.0);
            if !a.get("starPoints").and_then(|v| v.as_f64()).is_some_and(|p| matches!(p as i64, 4 | 6 | 8 | 12 | 14) && p.fract() == 0.0) {
                issues.push(format!("{label}: lens-effects.starPoints must be 4/6/8/12/14"));
            }
            range(issues, "starAngle", -180.0, 180.0);
            range(issues, "mistStrength", 0.0, 100.0);
            range(issues, "mistSize", 0.0, 100.0);
            range(issues, "prismAmount", 0.0, 100.0);
            if !int_in(a.get("prismCopies"), 1.0, 8.0) {
                issues.push(format!("{label}: lens-effects.prismCopies must be an integer in [1, 8]"));
            }
            range(issues, "prismOffset", 0.0, 50.0);
            range(issues, "prismAngle", -180.0, 180.0);
            if let Some(bw) = a.get("prismBothWays") {
                if !bw.is_boolean() {
                    issues.push(format!("{label}: lens-effects.prismBothWays must be a boolean"));
                }
            }
            range(issues, "prismBlur", 0.0, 100.0);
            range(issues, "prismFringe", 0.0, 100.0);
            range(issues, "bokehRadius", 0.5, 6.0);
            range(issues, "bokehBrightness", 0.0, 100.0);
            range(issues, "bokehRing", 0.0, 100.0);
            if !a.get("bokehShape").and_then(|v| v.as_str()).is_some_and(|s| SHAPES.contains(&s)) {
                issues.push(format!("{label}: lens-effects.bokehShape must be one of {}", SHAPES.join("/")));
            }
            if a.get("volumetricAmount").is_some() { range(issues, "volumetricAmount", 0.0, 100.0); }
            if a.get("volumetricDecay").is_some() { range(issues, "volumetricDecay", 0.0, 100.0); }
            if a.get("volumetricLength").is_some() { range(issues, "volumetricLength", 1.0, 100.0); }
            for k in ["volumetricX", "volumetricY"] {
                if let Some(v) = a.get(k) {
                    if !num_in(Some(v), -1.0, 1.0) {
                        issues.push(format!("{label}: lens-effects.{k} must be -1 (auto) or in [0, 1]"));
                    }
                }
            }
        }
        "sharpen" => {
            if !num_in(a.get("amount"), 0.0, 100.0) {
                issues.push(format!("{label}: sharpen.amount must be in [0, 100]"));
            }
            if !num_in(a.get("radius"), 1.0, 10.0) {
                issues.push(format!("{label}: sharpen.radius must be in [1, 10]"));
            }
        }
        "denoise" => {
            if !num_in(a.get("strength"), 0.0, 100.0) {
                issues.push(format!("{label}: denoise.strength must be in [0, 100]"));
            }
        }
        "denoise-nlm" => {
            if !num_in(a.get("strength"), 0.0, 100.0) {
                issues.push(format!("{label}: denoise-nlm.strength must be in [0, 100]"));
            }
            for k in ["preserveDetails", "colorNoise"] {
                if let Some(v) = a.get(k) {
                    if !num_in(Some(v), 0.0, 100.0) {
                        issues.push(format!("{label}: denoise-nlm.{k} must be in [0, 100]"));
                    }
                }
            }
        }
        "wave" => {
            if let Some(g) = a.get("generators") {
                if !int_in(Some(g), 1.0, 64.0) {
                    issues.push(format!("{label}: wave.generators must be an integer in [1, 64]"));
                }
            }
            for (k, lo, hi) in [("wavelength", 1.0, 999.0), ("amplitude", 0.0, 999.0)] {
                let ok = a.get(k).and_then(|v| v.as_array()).is_some_and(|pair| {
                    pair.len() == 2 && pair.iter().all(|v| num_in(Some(v), lo, hi))
                });
                if !ok {
                    issues.push(format!("{label}: wave.{k} must be [min, max] numbers in [{lo}, {hi}] (min <= max not required — max(min−max, 0) clamps the ramp)"));
                }
            }
            if let Some(s) = a.get("shape") {
                if !matches!(s.as_str(), Some("sine" | "triangle" | "square")) {
                    issues.push(format!("{label}: wave.shape must be sine | triangle | square"));
                }
            }
            if let Some(u) = a.get("undefinedAreas") {
                if !matches!(u.as_str(), Some("clamp" | "wrap" | "transparent")) {
                    issues.push(format!("{label}: wave.undefinedAreas must be clamp | wrap | transparent"));
                }
            }
            if let Some(s) = a.get("seed") {
                if !s.as_f64().is_some_and(|x| x.is_finite() && x.fract() == 0.0 && x >= 0.0) {
                    issues.push(format!("{label}: wave.seed must be a non-negative integer"));
                }
            }
        }
        "field-blur" => {
            match a.get("pins").and_then(|v| v.as_array()) {
                Some(pins) if !pins.is_empty() && pins.len() <= 32 => {
                    for (i, pin) in pins.iter().enumerate() {
                        let po = pin.as_object();
                        if !po.and_then(|o| o.get("x")).is_some_and(finite)
                            || !po.and_then(|o| o.get("y")).is_some_and(finite)
                        {
                            issues.push(format!("{label}: field-blur.pins[{i}] needs numeric x/y"));
                        }
                        if !num_in(po.and_then(|o| o.get("blur")), 0.0, 250.0) {
                            issues.push(format!("{label}: field-blur.pins[{i}].blur must be in [0, 250]"));
                        }
                    }
                    check_bokeh(a.get("bokeh"), label, issues);
                }
                _ => issues.push(format!("{label}: field-blur.pins must hold 1..32 pins")),
            }
        }
        "tilt-shift" => {
            if !num_in(a.get("blur"), 0.0, 250.0) {
                issues.push(format!("{label}: tilt-shift.blur must be in [0, 250]"));
            }
            if let Some(ang) = a.get("angle") {
                if !num_in(Some(ang), -180.0, 180.0) {
                    issues.push(format!("{label}: tilt-shift.angle must be in [-180, 180]"));
                }
            }
            for k in ["center", "band", "falloff"] {
                if let Some(v) = a.get(k) {
                    if !num_in(Some(v), 0.0, 1.0) {
                        issues.push(format!("{label}: tilt-shift.{k} must be in [0, 1]"));
                    }
                }
            }
            check_bokeh(a.get("bokeh"), label, issues);
        }
        "iris-blur" => {
            for k in ["cx", "cy", "rx", "ry", "blur"] {
                if !a.get(k).and_then(|v| v.as_f64()).is_some_and(|x| x.is_finite() && x >= 0.0) {
                    issues.push(format!("{label}: iris-blur.{k} must be a number ≥ 0"));
                }
            }
            if let Some(ang) = a.get("angle") {
                if !num_in(Some(ang), -180.0, 180.0) {
                    issues.push(format!("{label}: iris-blur.angle must be in [-180, 180]"));
                }
            }
            if let Some(f) = a.get("feather") {
                if !num_in(Some(f), 0.0, 1.0) {
                    issues.push(format!("{label}: iris-blur.feather must be in [0, 1]"));
                }
            }
            check_bokeh(a.get("bokeh"), label, issues);
        }
        "radial-blur" => {
            let mode = a.get("mode").and_then(|v| v.as_str());
            if !matches!(mode, Some("spin" | "zoom")) {
                issues.push(format!("{label}: radial-blur.mode must be \"spin\" or \"zoom\""));
            }
            let max = if mode == Some("zoom") { 200.0 } else { 360.0 };
            if !num_in(a.get("amount"), 0.0, max) {
                issues.push(format!("{label}: radial-blur.amount must be in [0, {max}]"));
            }
            for k in ["centerX", "centerY"] {
                if let Some(v) = a.get(k) {
                    if !finite(v) {
                        issues.push(format!("{label}: radial-blur.{k} must be a number"));
                    }
                }
            }
        }
        "halftone" => {
            if !int_in(a.get("size"), 1.0, 128.0) {
                issues.push(format!("{label}: halftone.size must be an integer in [1, 128]"));
            }
            if !matches!(a.get("shape").and_then(|v| v.as_str()), Some("circle" | "dot" | "line")) {
                issues.push(format!("{label}: halftone.shape must be circle/dot/line"));
            }
            if let Some(c) = a.get("contrast") {
                if !num_in(Some(c), -100.0, 100.0) {
                    issues.push(format!("{label}: halftone.contrast must be in [-100, 100]"));
                }
            }
            for k in ["color", "background"] {
                if let Some(v) = a.get(k) {
                    if !rgb_ok(Some(v)) {
                        issues.push(format!("{label}: halftone.{k} must be [r,g,b] in [0, 255]"));
                    }
                }
            }
        }
        "lens-correction" => {
            if !num_in(a.get("distortion"), -100.0, 100.0) {
                issues.push(format!("{label}: lens-correction.distortion must be in [-100, 100]"));
            }
        }
        "chromatic-aberration" => {
            if !num_in(a.get("amount"), 0.0, 100.0) {
                issues.push(format!("{label}: chromatic-aberration.amount must be in [0, 100]"));
            }
        }
        "defringe" => {
            for k in ["purpleAmount", "greenAmount"] {
                if !num_in(a.get(k), 0.0, 100.0) {
                    issues.push(format!("{label}: defringe.{k} must be in [0, 100]"));
                }
            }
            for k in ["purpleHueLow", "purpleHueHigh", "greenHueLow", "greenHueHigh"] {
                if !num_in(a.get(k), 0.0, 360.0) {
                    issues.push(format!("{label}: defringe.{k} must be in [0, 360]"));
                }
            }
        }
        "lens-vignette" => {
            if !num_in(a.get("amount"), -100.0, 100.0) {
                issues.push(format!("{label}: lens-vignette.amount must be in [-100, 100]"));
            }
            if !num_in(a.get("midpoint"), 0.0, 100.0) {
                issues.push(format!("{label}: lens-vignette.midpoint must be in [0, 100]"));
            }
        }
        "calibration" => {
            for k in ["shadowTint", "redHue", "redSaturation", "greenHue", "greenSaturation", "blueHue", "blueSaturation"] {
                if !num_in(a.get(k), -100.0, 100.0) {
                    issues.push(format!("{label}: calibration.{k} must be in [-100, 100]"));
                }
            }
        }
        "grain" => {
            if !num_in(a.get("amount"), 0.0, 400.0) {
                issues.push(format!("{label}: grain.amount must be in [0, 400]"));
            }
            if !int_in(a.get("size"), 1.0, 10.0) {
                issues.push(format!("{label}: grain.size must be an integer in [1, 10]"));
            }
            if let Some(s) = a.get("seed") {
                if !s.as_f64().is_some_and(|x| x.is_finite() && x.fract() == 0.0) {
                    issues.push(format!("{label}: grain.seed must be an integer"));
                }
            }
        }
        "add-noise" => {
            if !num_in(a.get("amount"), 0.1, 400.0) {
                issues.push(format!("{label}: add-noise.amount must be in [0.1, 400]"));
            }
            for k in ["gaussian", "monochromatic"] {
                if let Some(v) = a.get(k) {
                    if !v.is_boolean() {
                        issues.push(format!("{label}: add-noise.{k} must be boolean"));
                    }
                }
            }
            if let Some(s) = a.get("seed") {
                if !s.as_f64().is_some_and(|x| x.is_finite() && x.fract() == 0.0) {
                    issues.push(format!("{label}: add-noise.seed must be an integer"));
                }
            }
        }
        other => issues.push(format!("{label}: unknown adjustment type \"{other}\"")),
    }
}

fn check_bokeh(bokeh: Option<&Value>, label: &str, issues: &mut Vec<String>) {
    let Some(v) = bokeh else { return };
    if v.is_null() {
        return;
    }
    let Some(b) = v.as_object() else {
        issues.push(format!("{label}: bokeh must be an object"));
        return;
    };
    for k in ["brightness", "saturation", "threshold"] {
        if let Some(val) = b.get(k) {
            if !num_in(Some(val), 0.0, 1.0) {
                issues.push(format!("{label}: bokeh.{k} must be in [0, 1]"));
            }
        }
    }
}

const CONV_TOOLS: [&str; 6] = ["blur", "smudge", "warp", "dodge", "burn", "sponge"];

fn points_problem(pts: Option<&Value>, what: &str) -> Option<String> {
    let Some(arr) = pts.and_then(|v| v.as_array()) else {
        return Some(format!("{what} must be a non-empty array of points"));
    };
    if arr.is_empty() {
        return Some(format!("{what} must be a non-empty array of points"));
    }
    for (i, p) in arr.iter().enumerate() {
        let Some(po) = p.as_object() else {
            return Some(format!("{what}[{i}] must be {{ x, y, pressure? }} of finite numbers"));
        };
        let ok_x = po.get("x").map(finite).unwrap_or(false);
        let ok_y = po.get("y").map(finite).unwrap_or(false);
        let ok_p = po.get("pressure").map(finite).unwrap_or(true);
        if !ok_x || !ok_y || !ok_p {
            return Some(format!("{what}[{i}] must be {{ x, y, pressure? }} of finite numbers"));
        }
    }
    None
}

/// Mirror of `handStrokeProblem` (`src/paint/hand-strokes.ts`): checks every
/// stroke record a revision carries by its `kind` (absent = paint engine).
fn hand_stroke_problem(v: &Value, what: &str) -> Option<String> {
    let Some(s) = v.as_object() else {
        return Some(format!("{what} must be an object"));
    };
    let one_of = |key: &str, words: &[&str]| -> bool {
        s.get(key).and_then(|x| x.as_str()).map(|x| words.contains(&x)).unwrap_or(false)
    };
    match s.get("kind") {
        None => {
            if !s.get("brush").map(|b| b.is_object()).unwrap_or(false) {
                return Some(format!("{what}: an engine record needs brush (the brush spec it ran)"));
            }
            if let Some(p) = points_problem(s.get("points"), &format!("{what}.points")) {
                return Some(p);
            }
            if !s.get("seed").map(finite).unwrap_or(false) {
                return Some(format!("{what}.seed must be a finite number"));
            }
            if let Some(t) = s.get("target") {
                if t.as_str() != Some("mask") {
                    return Some(format!("{what}.target must be \"mask\" (an engine record's target is written only for a mask stroke)"));
                }
            }
            if let Some(la) = s.get("lockAlpha") {
                if la != &Value::Bool(true) {
                    return Some(format!("{what}.lockAlpha must be true (written only when the stroke was painted under the lock)"));
                }
            }
            if let Some(sel) = s.get("selection").filter(|q| !q.is_null()) {
                return crate::paint::stroke_context::selection_shape_problem(sel, &format!("{what}.selection"));
            }
            if let Some(g) = s.get("grain").filter(|q| !q.is_null()) {
                return crate::paint::stroke_context::grain_shape_problem(g, &format!("{what}.grain"));
            }
            None
        }
        Some(Value::String(k)) if k == "density" => {
            if !one_of("tool", &["brush", "eraser"]) {
                return Some(format!("{what}.tool must be \"brush\" or \"eraser\" (a density stroke)"));
            }
            if let Some(p) = points_problem(s.get("points"), &format!("{what}.points")) {
                return Some(p);
            }
            for key in ["size", "hardness", "opacity"] {
                if !s.get(key).map(finite).unwrap_or(false) {
                    return Some(format!("{what}.{key} must be a finite number"));
                }
            }
            let ok_color = s.get("color").and_then(|c| c.as_array()).map(|a| a.len() == 3 && a.iter().all(finite)).unwrap_or(false);
            if !ok_color {
                return Some(format!("{what}.color must be [r, g, b]"));
            }
            if !one_of("target", &["pixels", "mask"]) {
                return Some(format!("{what}.target must be \"pixels\" or \"mask\""));
            }
            if !one_of("space", &["layer", "doc"]) {
                return Some(format!("{what}.space must be \"layer\" or \"doc\""));
            }
            if !s.get("selection").map(|x| x.is_boolean()).unwrap_or(false)
                || !s.get("lockAlpha").map(|x| x.is_boolean()).unwrap_or(false)
            {
                return Some(format!("{what}.selection and .lockAlpha must be true or false"));
            }
            if !one_of("rendered", &["cpu", "gpu"]) {
                return Some(format!("{what}.rendered must be \"cpu\" or \"gpu\""));
            }
            if !one_of("replay", &["exact", "approx"]) {
                return Some(format!("{what}.replay must be \"exact\" or \"approx\""));
            }
            None
        }
        Some(Value::String(k)) if k == "conv" => {
            if !one_of("tool", &CONV_TOOLS) {
                return Some(format!("{what}.tool must be one of {} (a conv stroke)", CONV_TOOLS.join(", ")));
            }
            if let Some(p) = points_problem(s.get("points"), &format!("{what}.points")) {
                return Some(p);
            }
            if !s.get("size").map(finite).unwrap_or(false) || !s.get("strength").map(finite).unwrap_or(false) {
                return Some(format!("{what}.size and .strength must be finite numbers"));
            }
            if s.get("replay").and_then(|x| x.as_str()) != Some("exact") {
                return Some(format!("{what}.replay must be \"exact\" (a conv stroke replays through convStrokes)"));
            }
            None
        }
        Some(Value::String(k)) if k == "stamp" => {
            if !s.get("tool").and_then(|x| x.as_str()).map(|x| !x.is_empty()).unwrap_or(false) {
                return Some(format!("{what}.tool must name the tool"));
            }
            if let Some(pts) = s.get("points") {
                if !pts.is_array() || points_problem(Some(pts), &format!("{what}.points")).is_some() {
                    return Some(format!("{what}.points must be an array of {{ x, y, pressure? }}"));
                }
            }
            if let Some(sz) = s.get("size") {
                if !finite(sz) {
                    return Some(format!("{what}.size must be a finite number"));
                }
            }
            if let Some(op) = s.get("opacity") {
                if !finite(op) {
                    return Some(format!("{what}.opacity must be a finite number"));
                }
            }
            if s.get("replay").and_then(|x| x.as_str()) != Some("none") {
                return Some(format!("{what}.replay must be \"none\" (a stamp reads a source the record does not carry)"));
            }
            if !s.get("why").and_then(|x| x.as_str()).map(|x| !x.trim().is_empty()).unwrap_or(false) {
                return Some(format!("{what}.why must say why it cannot be replayed"));
            }
            None
        }
        Some(other) => {
            let shown = match other {
                Value::String(st) => st.clone(),
                _ => other.to_string(),
            };
            Some(format!("{what}.kind \"{shown}\" is not one of density, conv, stamp (absent: the paint engine's record)"))
        }
    }
}

/// Mirror of `src/loader.ts` lines 629–693 (item 3.14): validates `marks[]`
/// and `revisions[]` — unique ids across both, jailed overlay files, every
/// revision stroke by kind, and the v27/v28 version rules on engine records.
fn validate_review(root: &Path, m: &Value, doc_version: i64, issues: &mut Vec<String>) {
    let mut review_ids = std::collections::HashSet::<String>::new();
    let who = |v: Option<&Value>| matches!(v.and_then(|x| x.as_str()), Some("owner" | "agent"));

    if let Some(marks_v) = m.get("marks") {
        let Some(marks) = marks_v.as_array() else {
            issues.push("marks must be an array".into());
            // still validate revisions below, as TS loader does
            validate_revisions(root, m, doc_version, &mut review_ids, issues);
            return;
        };
        for (i, mk) in marks.iter().enumerate() {
            let ml = format!("marks[{i}]");
            let k = mk.as_object();
            match k.and_then(|o| o.get("id")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                None => issues.push(format!("{ml}: id must be a non-empty string")),
                Some(id) => {
                    if !review_ids.insert(id.to_string()) {
                        issues.push(format!("{ml}: id \"{id}\" is duplicated"));
                    }
                }
            }
            let ok_rect = k
                .and_then(|o| o.get("rect"))
                .and_then(|v| v.as_array())
                .map(|r| {
                    r.len() == 4
                        && r.iter().all(finite)
                        && r[2].as_f64().unwrap() >= 0.0
                        && r[3].as_f64().unwrap() >= 0.0
                })
                .unwrap_or(false);
            if !ok_rect {
                issues.push(format!("{ml}.rect must be [x, y, w, h] in document px, w and h not below 0"));
            }
            let ok_text = k
                .and_then(|o| o.get("text"))
                .and_then(|v| v.as_str())
                .map(|s| {
                    let len = s.encode_utf16().count();
                    (1..=2000).contains(&len)
                })
                .unwrap_or(false);
            if !ok_text {
                issues.push(format!("{ml}.text must be 1..2000 chars"));
            }
            if !who(k.and_then(|o| o.get("by"))) {
                issues.push(format!("{ml}.by must be \"owner\" or \"agent\""));
            }
            if !k.and_then(|o| o.get("at")).map(finite).unwrap_or(false) {
                issues.push(format!("{ml}.at must be epoch ms"));
            }
            if let Some(lid) = k.and_then(|o| o.get("layerId")) {
                if !lid.is_string() {
                    issues.push(format!("{ml}.layerId must be a layer id"));
                }
            }
            if let Some(res) = k.and_then(|o| o.get("resolved")) {
                let ok_res = res
                    .as_object()
                    .map(|ro| who(ro.get("by")) && ro.get("at").map(finite).unwrap_or(false))
                    .unwrap_or(false);
                if !ok_res {
                    issues.push(format!("{ml}.resolved must be {{ by, at, note? }}"));
                }
            }
        }
    }
    validate_revisions(root, m, doc_version, &mut review_ids, issues);
}

fn validate_revisions(
    root: &Path,
    m: &Value,
    doc_version: i64,
    review_ids: &mut std::collections::HashSet<String>,
    issues: &mut Vec<String>,
) {
    let Some(revs_v) = m.get("revisions") else { return };
    let Some(revs) = revs_v.as_array() else {
        issues.push("revisions must be an array".into());
        return;
    };
    for (i, rv) in revs.iter().enumerate() {
        let rl = format!("revisions[{i}]");
        let r = rv.as_object();
        let text = |key: &str| {
            r.and_then(|o| o.get(key))
                .and_then(|v| v.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false)
        };
        if r.is_none()
            || !text("id")
            || !text("name")
            || !text("layer")
            || r.and_then(|o| o.get("by")).and_then(|v| v.as_str()) != Some("owner")
            || !r.and_then(|o| o.get("at")).map(finite).unwrap_or(false)
        {
            issues.push(format!("{rl}: needs id, name, layer, by: \"owner\" and at (epoch ms)"));
        } else if let Some(id) = r.and_then(|o| o.get("id")).and_then(|v| v.as_str()) {
            if !review_ids.insert(id.to_string()) {
                issues.push(format!("{rl}: id \"{id}\" is duplicated"));
            }
        }
        if let Some(ov) = r.and_then(|o| o.get("overlay")).filter(|v| v.is_string()) {
            check_safe_file(root, ov, &format!("{rl}.overlay"), issues);
        } else {
            issues.push(format!("{rl}.overlay: the overlay picture is required"));
        }
        match r.and_then(|o| o.get("strokes")).and_then(|v| v.as_array()) {
            None => issues.push(format!("{rl}.strokes must be an array (empty when the strokes had no data form)")),
            Some(strokes) => {
                for (si, st) in strokes.iter().enumerate() {
                    let sw = format!("{rl}.strokes[{si}]");
                    if let Some(p) = hand_stroke_problem(st, &sw) {
                        issues.push(p);
                    } else if st.get("by").and_then(|v| v.as_str()) != Some("owner") {
                        issues.push(format!("{sw}: needs by: \"owner\" — a revision holds the owner's strokes only"));
                    } else {
                        for p in crate::paint::stroke_context::context_problems(st, &sw) {
                            issues.push(p);
                        }
                        if st.get("selection").map(crate::paint::stroke_context::selection_is_zlib).unwrap_or(false)
                            && doc_version < crate::paint::stroke_context::ZLIB_VERSION as i64
                        {
                            issues.push(format!(
                                "{sw}: a zlib selection on a stroke record needs version 29 (a reader before it would not know how to decode the selection)"
                            ));
                        }
                        if crate::paint::stroke_context::carries_context(st)
                            && doc_version < crate::paint::stroke_context::CONTEXT_VERSION as i64
                        {
                            issues.push(format!(
                                "{sw}: lockAlpha and selection on a stroke record need version {} (a reader before it would replay the stroke unclipped)",
                                crate::paint::stroke_context::CONTEXT_VERSION
                            ));
                        }
                        if crate::paint::stroke_context::is_mask_record(st)
                            && doc_version < crate::paint::stroke_context::MASK_VERSION as i64
                        {
                            issues.push(format!(
                                "{sw}: a mask stroke's record (target \"mask\") needs version {} (a reader before it would paint the stroke onto the layer's pixels)",
                                crate::paint::stroke_context::MASK_VERSION
                            ));
                        }
                        if crate::paint::stroke_context::carries_grain(st)
                            && doc_version < crate::paint::stroke_context::GRAIN_VERSION as i64
                        {
                            issues.push(format!(
                                "{sw}: grain on a stroke record needs version {} (a reader before it would replay the stroke untextured)",
                                crate::paint::stroke_context::GRAIN_VERSION
                            ));
                        }
                    }
                }
            }
        }
        if !r.and_then(|o| o.get("marks")).map(|v| v.is_array()).unwrap_or(false) {
            issues.push(format!("{rl}.marks must be an array of mark ids"));
        }
        if let Some(read) = r.and_then(|o| o.get("read")) {
            let ok_read = read
                .as_object()
                .map(|ro| {
                    ro.get("by").and_then(|v| v.as_str()) == Some("agent")
                        && ro.get("at").map(finite).unwrap_or(false)
                })
                .unwrap_or(false);
            if !ok_read {
                issues.push(format!("{rl}.read must be {{ by: \"agent\", at, note? }}"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn issues_of(version: serde_json::Value, layers: serde_json::Value) -> Vec<String> {
        let dir = std::env::temp_dir().join(format!("compo-validate-test-{}-{}", std::process::id(), line!()));
        let _ = std::fs::create_dir_all(dir.join("images"));
        let _ = std::fs::write(dir.join("images/a.png"), [0u8; 67]);
        let m = serde_json::json!({ "format": "compo-project", "version": version, "canvas": { "width": 16, "height": 16 }, "layers": layers });
        let mut issues = Vec::new();
        validate_into(&dir, &m, &mut issues);
        issues
    }

    fn image() -> serde_json::Value {
        serde_json::json!({ "id": "pic", "kind": "image", "imageFile": "images/a.png" })
    }

    /// the ceiling follows the TS validator, and a document of this version is not refused for its version
    #[test]
    fn the_version_ceiling_is_the_ts_one() {
        assert_eq!(issues_of(serde_json::json!(FORMAT_VERSION), serde_json::json!([image()])), Vec::<String>::new());
        assert_eq!(issues_of(serde_json::json!(13.0), serde_json::json!([image()])), Vec::<String>::new(), "13.0 is 13");
        assert_eq!(issues_of(serde_json::json!(FORMAT_VERSION as u64 + 1), serde_json::json!([image()])), [format!("version must be 1..{FORMAT_VERSION} (found {})", FORMAT_VERSION as u64 + 1)]);
        assert_eq!(issues_of(serde_json::json!(0), serde_json::json!([image()])), [format!("version must be 1..{FORMAT_VERSION} (found 0)")]);
        assert!(issues_of(serde_json::Value::Null, serde_json::json!([image()])).iter().any(|i| i == &format!("version must be 1..{FORMAT_VERSION} (found null)")));
    }

    /// a solid layer by the TS validator's rules (v25), in its words
    #[test]
    fn a_solid_layer_by_the_ts_rules() {
        let solid = |extra: serde_json::Value| {
            let mut v = serde_json::json!({ "id": "flat", "kind": "solid", "solid": { "color": [210, 170, 150] } });
            v.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap_or_default());
            v
        };
        assert_eq!(issues_of(serde_json::json!(26), serde_json::json!([image(), solid(serde_json::json!({}))])), Vec::<String>::new());
        assert_eq!(issues_of(serde_json::json!(26), serde_json::json!([solid(serde_json::json!({ "solid": {} }))])), ["layers[0]: solid.color must be [r,g,b] in 0..255".to_string()]);
        assert!(issues_of(serde_json::json!(26), serde_json::json!([solid(serde_json::json!({ "imageFile": "images/a.png" }))])).iter().any(|i| i == "layers[0]: solid layers must not carry imageFile (flat)"));
        assert!(issues_of(serde_json::json!(24), serde_json::json!([solid(serde_json::json!({}))])).iter().any(|i| i == "layers[0]: solid layers require version 25 (flat)"));
        assert!(issues_of(serde_json::json!(26), serde_json::json!([{ "id": "x", "kind": "hologram" }])).iter().any(|i| i == "layers[0]: kind must be \"image\", \"adjustment\" or \"solid\""));
    }

    /// the adjustment kinds the TS validator knows are not refused as unknown
    #[test]
    fn adjustment_kinds_the_ts_validates_are_known() {
        for ty in ["denoise-nlm", "tilt-shift", "grain", "levels"] {
            let layer = serde_json::json!({ "id": "adj", "kind": "adjustment", "adjustment": { "type": ty } });
            assert!(!issues_of(serde_json::json!(26), serde_json::json!([layer])).iter().any(|i| i.contains("unknown adjustment")), "{ty}");
        }
        let layer = serde_json::json!({ "id": "adj", "kind": "adjustment", "adjustment": { "type": "sparkle" } });
        assert!(issues_of(serde_json::json!(26), serde_json::json!([layer])).iter().any(|i| i == "layers[0] (adj): unknown adjustment type \"sparkle\""));
    }

    /// revisions and marks follow src/loader.ts (item 3.14)
    #[test]
    fn revisions_and_marks_match_ts_loader() {
        let dir = std::env::temp_dir().join(format!("compo-validate-rev-{}", std::process::id()));
        let _ = std::fs::create_dir_all(dir.join("images"));
        let _ = std::fs::write(dir.join("images/a.png"), [0u8; 67]);
        let _ = std::fs::write(dir.join("images/ov.png"), [0u8; 67]);
        let run = |extra: serde_json::Value, version: u64| {
            let mut m = serde_json::json!({ "format": "compo-project", "version": version, "canvas": { "width": 16, "height": 16 }, "layers": [image()] });
            m.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap_or_default());
            let mut issues = Vec::new();
            validate_into(&dir, &m, &mut issues);
            issues
        };
        let good_rev = serde_json::json!({
            "id": "r-1", "name": "fix", "layer": "pic", "by": "owner", "at": 1000,
            "overlay": "images/ov.png", "marks": ["m-1"],
            "strokes": [
                { "brush": { "size": 8 }, "points": [{ "x": 1, "y": 2 }], "seed": 1, "by": "owner" },
                { "kind": "density", "tool": "brush", "points": [{ "x": 1, "y": 2 }], "size": 8, "hardness": 1, "opacity": 1, "color": [0, 0, 0], "target": "pixels", "space": "layer", "selection": false, "lockAlpha": false, "rendered": "cpu", "replay": "exact", "by": "owner" },
                { "kind": "conv", "tool": "blur", "points": [{ "x": 1, "y": 2 }], "size": 8, "strength": 0.5, "replay": "exact", "by": "owner" },
                { "kind": "stamp", "tool": "clone", "replay": "none", "why": "reads its source", "by": "owner" }
            ]
        });
        let good_mark = serde_json::json!({ "id": "m-1", "rect": [0, 0, 10, 10], "text": "check edge", "by": "owner", "at": 1000 });
        assert_eq!(run(serde_json::json!({ "marks": [good_mark], "revisions": [good_rev] }), 26), Vec::<String>::new());

        // carried context in revision at v26 refused; v27 accepted
        let locked_rev = serde_json::json!({
            "id": "r-2", "name": "fix", "layer": "pic", "by": "owner", "at": 1000,
            "overlay": "images/ov.png", "marks": [],
            "strokes": [{ "brush": { "size": 8 }, "points": [{ "x": 1, "y": 2 }], "seed": 1, "lockAlpha": true, "by": "owner" }]
        });
        assert!(run(serde_json::json!({ "revisions": [&locked_rev] }), 26).iter().any(|i| i.contains("need version 27")));
        assert_eq!(run(serde_json::json!({ "revisions": [&locked_rev] }), 27), Vec::<String>::new());

        // mask record in revision at v27 refused; v28 accepted
        let mask_rev = serde_json::json!({
            "id": "r-3", "name": "fix", "layer": "pic", "by": "owner", "at": 1000,
            "overlay": "images/ov.png", "marks": [],
            "strokes": [{ "brush": { "size": 8 }, "points": [{ "x": 1, "y": 2 }], "seed": 1, "target": "mask", "by": "owner" }]
        });
        assert!(run(serde_json::json!({ "revisions": [&mask_rev] }), 27).iter().any(|i| i.contains("needs version 28")));
        assert_eq!(run(serde_json::json!({ "revisions": [&mask_rev] }), 28), Vec::<String>::new());

        // grain on a revision's record at v29 refused; v30 accepted
        let grain_rev = |grain: serde_json::Value| {
            serde_json::json!({
                "id": "r-4", "name": "fix", "layer": "pic", "by": "owner", "at": 1000,
                "overlay": "images/ov.png", "marks": [],
                "strokes": [{ "brush": { "size": 8 }, "points": [{ "x": 1, "y": 2 }], "seed": 1, "grain": grain, "by": "owner" }]
            })
        };
        let needs = |issues: Vec<String>| issues.into_iter().filter(|i| i.contains("grain")).collect::<Vec<_>>();
        let canvas = serde_json::json!({ "style": "canvas", "size": 64, "seed": 3, "depth": 1.0 });
        assert_eq!(needs(run(serde_json::json!({ "revisions": [grain_rev(canvas.clone())] }), 29)), ["revisions[0].strokes[0]: grain on a stroke record needs version 30 (a reader before it would replay the stroke untextured)".to_string()]);
        assert_eq!(run(serde_json::json!({ "revisions": [grain_rev(canvas.clone())] }), 30), Vec::<String>::new());
        assert_eq!(needs(run(serde_json::json!({ "revisions": [grain_rev(serde_json::json!("canvas"))] }), 30)), ["revisions[0].strokes[0].grain must be an object { style?, size?, seed?, depth }".to_string()]);

        // duplicate id across mark & revision
        let dup_mark = serde_json::json!({ "id": "r-1", "rect": [0, 0, 5, 5], "text": "dup", "by": "agent", "at": 1000 });
        assert!(run(serde_json::json!({ "marks": [dup_mark], "revisions": [good_rev] }), 26).iter().any(|i| i.contains("is duplicated")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// a layer's stroke record with grain needs v30 — a reader before it would replay the stroke untextured — and its shape is checked in the TS twin's words
    #[test]
    fn a_layer_stroke_with_grain_needs_v30() {
        let canvas = serde_json::json!({ "style": "canvas", "size": 64, "seed": 3, "depth": 1.0 });
        let strokes = |grain: serde_json::Value| serde_json::json!([{ "brush": { "size": 8 }, "points": [{ "x": 1, "y": 2 }], "seed": 1, "grain": grain }]);
        let layer = |strokes: serde_json::Value| serde_json::json!([{ "id": "pic", "kind": "image", "imageFile": "images/a.png", "strokes": strokes }]);
        let needs = "layers[0].strokes[0]: grain on a stroke record needs version 30 (a reader before it would replay the stroke untextured)";
        assert_eq!(issues_of(serde_json::json!(29), layer(strokes(canvas.clone()))), [needs.to_string()]);
        assert_eq!(issues_of(serde_json::json!(30), layer(strokes(canvas.clone()))), Vec::<String>::new());
        assert_eq!(issues_of(serde_json::json!(FORMAT_VERSION), layer(strokes(canvas))), Vec::<String>::new(), "this build's own version");
        assert_eq!(issues_of(serde_json::json!(29), layer(strokes(serde_json::Value::Null))), Vec::<String>::new(), "a null grain is no grain");
        // the shape, whatever the version
        let problem = |grain: serde_json::Value| issues_of(serde_json::json!(30), layer(strokes(grain))).join(" | ");
        assert_eq!(problem(serde_json::json!({ "style": "silk", "depth": 0.5 })), "layers[0].strokes[0].grain.style must be noise, canvas, paper or dots");
        assert_eq!(problem(serde_json::json!({ "depth": 0.5, "size": -8 })), "layers[0].strokes[0].grain.size must be a non-negative integer");
        assert_eq!(problem(serde_json::json!({ "depth": 2 })), "layers[0].strokes[0].grain.depth must be a number in 0..1");
        assert_eq!(problem(serde_json::json!({ "style": "paper", "depth": 0.25 })), "");
    }

    #[test]
    fn fine_grained_adjustments_and_layer_fields_match_ts_loader() {
        // adjustments: out-of-range fields caught, valid accepted
        let bad_gb = serde_json::json!({ "id": "a", "kind": "adjustment", "adjustment": { "type": "gaussian-blur", "radius": 0.0 } });
        assert!(issues_of(serde_json::json!(26), serde_json::json!([bad_gb])).iter().any(|i| i.contains("gaussian-blur.radius")));
        let ok_gb = serde_json::json!({ "id": "a", "kind": "adjustment", "adjustment": { "type": "gaussian-blur", "radius": 4.5 } });
        assert_eq!(issues_of(serde_json::json!(26), serde_json::json!([ok_gb])), Vec::<String>::new());

        let bad_wave = serde_json::json!({ "id": "a", "kind": "adjustment", "adjustment": { "type": "wave", "wavelength": [0, 10], "amplitude": [1, 5] } });
        assert!(issues_of(serde_json::json!(26), serde_json::json!([bad_wave])).iter().any(|i| i.contains("wave.wavelength")));
        let ok_wave = serde_json::json!({ "id": "a", "kind": "adjustment", "adjustment": { "type": "wave", "wavelength": [10, 20], "amplitude": [2, 8], "shape": "sine" } });
        assert_eq!(issues_of(serde_json::json!(26), serde_json::json!([ok_wave])), Vec::<String>::new());

        // recipe, madeBy, touchedBy, faceParse, conv
        let mut l = image();
        l.as_object_mut().unwrap().insert("recipe".into(), serde_json::json!({ "op": "warp", "params": {}, "input": { "file": 7 } }));
        assert!(issues_of(serde_json::json!(26), serde_json::json!([l])).iter().any(|i| i.contains("recipe.input")));

        let mut l2 = image();
        l2.as_object_mut().unwrap().insert("madeBy".into(), serde_json::json!("alien"));
        l2.as_object_mut().unwrap().insert("touchedBy".into(), serde_json::json!(["owner", "bot"]));
        let iss2 = issues_of(serde_json::json!(26), serde_json::json!([l2]));
        assert!(iss2.iter().any(|i| i.contains("madeBy")));
        assert!(iss2.iter().any(|i| i.contains("touchedBy")));

        let mut l3 = image();
        l3.as_object_mut().unwrap().insert("faceParse".into(), serde_json::json!({ "W": 4, "H": 4, "rle": [10, 1] }));
        assert!(issues_of(serde_json::json!(20), serde_json::json!([l3])).iter().any(|i| i.contains("sum to W*H")));
        let mut l3ok = image();
        l3ok.as_object_mut().unwrap().insert("faceParse".into(), serde_json::json!({ "W": 4, "H": 4, "rle": [16, 1] }));
        assert_eq!(issues_of(serde_json::json!(20), serde_json::json!([l3ok])), Vec::<String>::new());

        let mut l4 = image();
        l4.as_object_mut().unwrap().insert("conv".into(), serde_json::json!([{ "tool": "blur", "points": [{ "x": 1, "y": 1 }], "size": 20, "strength": 0.5 }]));
        assert!(issues_of(serde_json::json!(15), serde_json::json!([l4])).iter().any(|i| i.contains("version 16")));
        assert_eq!(issues_of(serde_json::json!(16), serde_json::json!([l4])), Vec::<String>::new());
    }
}
