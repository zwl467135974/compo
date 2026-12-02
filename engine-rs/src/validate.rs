//! validate — the loader's full project validation, ported from
//! src/loader.ts validateProject (the issue list is the contract: it names
//! every problem at once so agents can fix them in one round trip).

use crate::fail;
use serde_json::Value;
use std::path::Path;

pub const CANVAS_SIDE: f64 = 30000.0;
/// The newest format this validator knows — the TS validator's ceiling
/// (`FORMAT_VERSION` in src/types.ts): a bump is one edit there and one here.
const FORMAT_VERSION: u64 = 28;
const MAX_LAYERS: usize = 500;
const MAX_CURVE_POINTS: usize = 32;
const ANIM_MAX_FRAMES: usize = 1024;
const ANIM_DELAY_MIN: f64 = 20.0;
const ANIM_DELAY_MAX: f64 = 655_350.0;
const IMAGE_EXTS: [&str; 7] = [".png", ".jpg", ".jpeg", ".webp", ".svg", ".exr", ".hdr"];
pub const BLEND_MODES: [&str; 26] = [
    "normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn",
    "linear-dodge", "linear-burn", "soft-light", "hard-light", "vivid-light", "linear-light",
    "pin-light", "hard-mix", "difference", "exclusion", "subtract", "divide", "hue",
    "saturation", "color", "luminosity", "dissolve", "pass through",
];

fn finite(v: &Value) -> bool {
    v.as_f64().map(|f| f.is_finite()).unwrap_or(false)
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
                    if ext == ".exr" || ext == ".hdr" {
                        if version < 5 {
                            issues.push(format!("{label}: EXR/HDR layer images require version 5 ({file})"));
                        }
                    } else if !IMAGE_EXTS.contains(&ext.as_str()) {
                        issues.push(format!("{label}: imageFile must be .png/.jpg/.jpeg/.webp/.svg/.exr/.hdr ({file})"));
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
                // the lock written only as true, the selection a plane this build reads (as the TS loader checks them)
                issues.extend(crate::paint::stroke_context::context_problems(st, &sl));
                if crate::paint::stroke_context::carries_context(st) && version < crate::paint::stroke_context::CONTEXT_VERSION {
                    issues.push(format!("{sl}: lockAlpha and selection on a stroke record need version 27 (a reader before it would replay the stroke unclipped)"));
                }
                // a mask stroke's record does not rasterize the layer's pixels: it does not belong in this list
                issues.extend(crate::paint::stroke_context::in_stroke_list_problem(st, &sl));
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
        // kinds the TS validator checks field by field; this one takes them by
        // name — a document that carries one is not refused here for carrying it
        "gaussian-blur" | "progressive-blur" | "camera-raw" | "motion-blur" | "vignette" | "bloom" | "dither"
        | "scanlines" | "tonal-contrast" | "rgb-split" | "lens-effects" | "sharpen" | "denoise" | "denoise-nlm"
        | "field-blur" | "tilt-shift" | "iris-blur" | "radial-blur" | "halftone" | "lens-correction"
        | "chromatic-aberration" | "defringe" | "lens-vignette" | "calibration" | "grain" | "add-noise" => {}
        other => issues.push(format!("{label}: unknown adjustment type \"{other}\"")),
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
}
