//! Painted-portrait ops in the Rust mirror (`faceParse`, `portraitTone`,
//! `portraitGlaze`, `portraitDetail`) — mirrors `src/ops.ts` (`faceParse`,
//! `portraitDetail`) and `src/ops-portrait.ts` + `src/paint/portrait-plan.ts`.

pub mod eye;
pub mod eye_detail;
pub mod fields;
pub mod glaze;
pub mod regions;
pub mod tone;

use crate::{fail, hygiene, safe_join, sk_u, tone_bands, tree, Layer, Manifest};
use eye::{measure_portrait_eye, EyeBox, PortraitEyeMeasure};
use eye_detail::{
    design_portrait_eye, BandParams, CornerParams, CreaseParams, IrisParams, LashesParams,
    LinerParams, LowerParams, PortraitEyeDetailParams, ScleraParams, EYE_DETAIL_DEFAULTS,
};
use fields::{components, dilate, gauss_blur, js_round};
use glaze::{plan_portrait_glaze, PortraitGlazeParams};
use regions::{
    plan_portrait_regions, PortraitRegionParams, PortraitRegions, PARSE_BROW_A, PARSE_BROW_B,
    PARSE_EYE_A, PARSE_EYE_B, PARSE_LIP_LOWER, PARSE_LIP_UPPER,
};
use serde_json::{json, Map, Value};
use std::path::Path;
use tone::{
    measure_portrait_tone, BlushParams, ClothToneParams, FaceWeightParams, HairToneParams,
    PortraitToneParams, SkinDabsParams,
};

const REGIONS: [&str; 3] = ["cloth", "hair", "skin"];

fn pfail(what: &str, msg: &str) -> ! {
    fail(&format!("{what}: {msg}"))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn find_idx(m: &Value, id: &str, what: &str) -> usize {
    m.get("layers")
        .and_then(|v| v.as_array())
        .and_then(|ls| ls.iter().position(|l| l.get("id").and_then(|v| v.as_str()) == Some(id)))
        .unwrap_or_else(|| pfail(what, &format!("layer not found: {id}")))
}

fn check_num(v: Option<&Value>, what: &str, name: &str, lo: f64, hi: f64) -> f64 {
    match v.and_then(|x| x.as_f64()) {
        Some(f) if f.is_finite() && (lo..=hi).contains(&f) => f,
        _ => pfail(what, &format!("{name} must be a number {lo}..{hi} (got {})", v.map(|x| x.to_string()).unwrap_or_else(|| "undefined".into()))),
    }
}

fn check_int(v: Option<&Value>, what: &str, name: &str, lo: i64, hi: i64) -> i64 {
    match v.and_then(|x| x.as_f64()) {
        Some(f) if f.is_finite() && f.fract() == 0.0 && (lo as f64..=hi as f64).contains(&f) => f as i64,
        _ => pfail(what, &format!("{name} must be a whole number {lo}..{hi} (got {})", v.map(|x| x.to_string()).unwrap_or_else(|| "undefined".into()))),
    }
}

fn only_keys(obj: &Map<String, Value>, what: &str, name: &str, keys: &[&str]) {
    for k in obj.keys() {
        if !keys.contains(&k.as_str()) {
            pfail(what, &format!("{name} has no \"{k}\" (its keys: {})", keys.join(", ")));
        }
    }
}

fn parse_region_params(v: Option<&Value>, what: &str, w: usize, h: usize) -> PortraitRegionParams {
    let Some(v) = v else { return PortraitRegionParams::default(); };
    let p = v.as_object().unwrap_or_else(|| pfail(what, "regions must be an object"));
    const KEYS: [&str; 10] = [
        "smooth", "snapStep", "snapOut", "darkLuma", "backdropLuma",
        "clothKeep", "notch", "notchFromEars", "frame", "bottomProbe",
    ];
    only_keys(p, what, "regions", &KEYS);
    let mut out = PortraitRegionParams::default();
    if let Some(x) = p.get("smooth") { out.smooth = Some(check_num(Some(x), what, "regions.smooth", 0.0, 4000.0)); }
    if let Some(x) = p.get("snapStep") { out.snap_step = Some(check_num(Some(x), what, "regions.snapStep", 0.0, 4000.0)); }
    if let Some(x) = p.get("snapOut") { out.snap_out = Some(check_num(Some(x), what, "regions.snapOut", 0.0, 4000.0)); }
    if let Some(x) = p.get("darkLuma") { out.dark_luma = Some(check_num(Some(x), what, "regions.darkLuma", 0.0, 4000.0)); }
    if let Some(x) = p.get("backdropLuma") { out.backdrop_luma = Some(check_num(Some(x), what, "regions.backdropLuma", 0.0, 4000.0)); }
    if let Some(ck) = p.get("clothKeep") {
        let a = ck.as_array().unwrap_or_else(|| pfail(what, "regions.clothKeep must be an array"));
        if a.len() != 2 { pfail(what, &format!("regions.clothKeep must have 2 entries (got {})", a.len())); }
        let n = check_int(Some(&a[0]), what, "regions.clothKeep[0]", 1, 50) as usize;
        let m = check_int(Some(&a[1]), what, "regions.clothKeep[1]", 0, 100_000_000) as usize;
        out.cloth_keep = Some((n, m));
    }
    if let Some(nt) = p.get("notch") {
        let a = nt.as_array().unwrap_or_else(|| pfail(what, "regions.notch must be an array"));
        let mut boxes = Vec::with_capacity(a.len());
        for (k, item) in a.iter().enumerate() {
            let b = item.as_array().unwrap_or_else(|| pfail(what, &format!("regions.notch[{k}] must be an array")));
            if b.len() != 4 { pfail(what, &format!("regions.notch[{k}] must have 4 entries (got {})", b.len())); }
            let x0 = check_int(Some(&b[0]), what, &format!("regions.notch[{k}][0]"), -1_000_000, 1_000_000);
            let y0 = check_int(Some(&b[1]), what, &format!("regions.notch[{k}][1]"), -1_000_000, 1_000_000);
            let x1 = check_int(Some(&b[2]), what, &format!("regions.notch[{k}][2]"), -1_000_000, 1_000_000);
            let y1 = check_int(Some(&b[3]), what, &format!("regions.notch[{k}][3]"), -1_000_000, 1_000_000);
            if x1 < x0 || y1 < y0 { pfail(what, &format!("regions.notch[{k}] is empty")); }
            boxes.push([x0, y0, x1, y1]);
        }
        out.notch = Some(boxes);
    }
    if let Some(ne) = p.get("notchFromEars") {
        match ne.as_bool() {
            Some(b) => out.notch_from_ears = Some(b),
            None => pfail(what, "regions.notchFromEars must be true or false"),
        }
    }
    if let Some(fr) = p.get("frame") {
        match fr.as_str() {
            Some("auto") => out.frame_none = false,
            Some("none") => out.frame_none = true,
            _ => pfail(what, "regions.frame must be \"auto\" or \"none\""),
        }
    }
    if let Some(bp) = p.get("bottomProbe") {
        let a = bp.as_array().unwrap_or_else(|| pfail(what, "regions.bottomProbe must be an array"));
        if a.len() != 2 { pfail(what, &format!("regions.bottomProbe must have 2 entries (got {})", a.len())); }
        let x0 = check_int(Some(&a[0]), what, "regions.bottomProbe[0]", 0, w as i64) as usize;
        let x1 = check_int(Some(&a[1]), what, "regions.bottomProbe[1]", 0, w as i64) as usize;
        if x1 <= x0 { pfail(what, "regions.bottomProbe must widen to the right"); }
        out.bottom_probe = Some((x0, x1));
    }
    let _ = h;
    out
}

pub fn rle_decode_face_parse(fp: &Value, what: &str, w: usize, h: usize) -> Vec<u8> {
    let fpo = fp.as_object().unwrap_or_else(|| pfail(what, "source layer has invalid faceParse"));
    let fw = fpo.get("W").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let fh = fpo.get("H").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    if fw != w || fh != h {
        pfail(what, &format!("source layer's faceParse ({fw}×{fh}) does not match the picture ({w}×{h})"));
    }
    let rle = fpo.get("rle").and_then(|v| v.as_array()).unwrap_or_else(|| pfail(what, "faceParse.rle missing"));
    let mut out = vec![0u8; w * h];
    let mut pos = 0usize;
    for pair in rle.chunks_exact(2) {
        let count = pair[0].as_u64().unwrap_or(0) as usize;
        let cls = pair[1].as_u64().unwrap_or(0) as u8;
        let end = (pos + count).min(out.len());
        out[pos..end].fill(cls);
        pos = end;
    }
    out
}

pub fn rle_encode_face_parse(labels: &[u8]) -> Vec<u64> {
    let mut rle = Vec::new();
    if labels.is_empty() {
        return rle;
    }
    let mut cur = labels[0];
    let mut run = 1u64;
    for &v in &labels[1..] {
        if v == cur {
            run += 1;
        } else {
            rle.push(run);
            rle.push(cur as u64);
            cur = v;
            run = 1;
        }
    }
    rle.push(run);
    rle.push(cur as u64);
    rle
}

/// Render a single named image layer alone at document size into straight RGBA8.
fn render_source_rgba(m: &Value, root: &Path, id: &str, what: &str) -> (usize, usize, Vec<u8>) {
    let manifest: Manifest = serde_json::from_value(m.clone())
        .unwrap_or_else(|e| pfail(what, &format!("malformed manifest: {e}")));
    let w = manifest.canvas.width as usize;
    let h = manifest.canvas.height as usize;
    let mut sub_layers: Vec<Layer> = manifest
        .layers
        .into_iter()
        .filter(|l| l.id == id)
        .map(|mut l| {
            if l.visible == Some(false) { l.visible = Some(true); }
            l.parent_id = None;
            l.clip_to = None;
            l.mask_source_id = None;
            l
        })
        .collect();
    if sub_layers.is_empty() {
        pfail(what, &format!("layer not found: {id}"));
    }
    let ctx = tree::TreeCtx {
        layers: &sub_layers,
        dir: root,
        w: w as i64,
        h: h as i64,
        linear: manifest.canvas.linear,
        gray: manifest.canvas.gray,
    };
    let mut acc = vec![0u8; w * h * 4];
    let mut chain = Vec::new();
    tree::render_subtree(&mut acc, &ctx, None, 1.0, 0, &mut chain);
    for p in acc.chunks_exact_mut(4) {
        let a = p[3];
        p[0] = sk_u(a, p[0]);
        p[1] = sk_u(a, p[1]);
        p[2] = sk_u(a, p[2]);
    }
    (w, h, acc)
}

fn claim_id(layers: &[Value], id: &str, what: &str) {
    let prefix = format!("{id}-");
    if let Some(taken) = layers.iter().find(|l| {
        l.get("id")
            .and_then(|v| v.as_str())
            .is_some_and(|lid| lid == id || lid.starts_with(&prefix))
    }) {
        let tid = taken.get("id").and_then(|v| v.as_str()).unwrap_or("");
        pfail(what, &format!("a layer \"{tid}\" already exists — this op makes the layers \"{id}\" and \"{id}-…\", so that id must be free (pass another id)"));
    }
}

fn claim_files(layers: &[Value], root: &Path, files: &[String], what: &str) {
    for f in files {
        let used = layers.iter().any(|l| {
            l.get("imageFile").and_then(|v| v.as_str()) == Some(f.as_str())
                || l.pointer("/mask/file").and_then(|v| v.as_str()) == Some(f.as_str())
        });
        if used {
            pfail(what, &format!("\"{f}\" already belongs to a layer (pass another id)"));
        }
        if safe_join(root, f).exists() {
            pfail(what, &format!("\"{f}\" already exists in the project (pass another id)"));
        }
    }
}

fn recipe_of(op: &Value, extra: Map<String, Value>, part: &str, now: u64) -> Value {
    let mut params = Map::new();
    if let Some(o) = op.as_object() {
        for (k, v) in o {
            if k == "op" || k == "id" || k == "force" {
                continue;
            }
            params.insert(k.clone(), v.clone());
        }
    }
    for (k, v) in extra {
        params.insert(k, v);
    }
    let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
    json!({
        "op": op_name,
        "part": part,
        "by": "agent",
        "at": now,
        "params": Value::Object(params),
    })
}

fn skin_dab_layer(
    regions: &PortraitRegions,
    labels: &[u8],
    w: usize,
    h: usize,
    margin: f64,
    field: &[f32],
    slope: f64,
) -> Vec<u8> {
    let n = w * h;
    let mut feature = vec![0f32; n];
    for i in 0..n {
        if matches!(
            labels[i],
            PARSE_BROW_A | PARSE_BROW_B | PARSE_EYE_A | PARSE_EYE_B | PARSE_LIP_UPPER | PARSE_LIP_LOWER
        ) {
            feature[i] = 1.0;
        }
    }
    let no_dab = dilate(&feature, w, h, margin);
    let calm: Option<Vec<f32>> = if slope > 0.0 {
        let mut g = vec![0f32; n];
        for y in 1..h.saturating_sub(1) {
            for x in 1..w.saturating_sub(1) {
                let i = y * w + x;
                let dx = (field[i + 1] as f64 - field[i - 1] as f64) / 2.0;
                let dy = (field[i + w] as f64 - field[i - w] as f64) / 2.0;
                g[i] = dx.hypot(dy) as f32;
            }
        }
        let gs = gauss_blur(&g, w, h, 4.0);
        Some(
            gs.into_iter()
                .map(|v| ((slope - v as f64) / (slope / 2.0)).clamp(0.0, 1.0) as f32)
                .collect(),
        )
    } else {
        None
    };
    let mut out = vec![0u8; n * 4];
    for i in 0..n {
        let a = if no_dab[i] > 0.5 {
            0
        } else {
            let c = calm.as_ref().map(|v| v[i] as f64).unwrap_or(1.0);
            js_round((regions.skin[i] as f64).clamp(0.0, 1.0) * c * 255.0) as u8
        };
        if a > 0 {
            out[i * 4] = 255;
            out[i * 4 + 1] = 255;
            out[i * 4 + 2] = 255;
            out[i * 4 + 3] = a;
        }
    }
    out
}

fn write_plane(root: &Path, rel: &str, plane: &[f32], w: usize, h: usize) {
    let px = tone_bands::gray_plane(plane);
    let path = safe_join(root, rel);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    hygiene::encode_png_kept(root, &path, w as u32, h as u32, &px);
}

fn write_rgba(root: &Path, rel: &str, rgba: &[u8], w: usize, h: usize) {
    let path = safe_join(root, rel);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    hygiene::encode_png_kept(root, &path, w as u32, h as u32, rgba);
}

/// `faceParse` op — mirrors `src/ops.ts` `case 'faceParse'`.
pub fn op_face_parse(m: &mut Value, root: &Path, op: &Value) {
    let what = "faceParse";
    let id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| pfail(what, "id required"));
    let idx = find_idx(m, id, what);
    let img_rel = {
        let l = &m["layers"][idx];
        let kind = l.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let file = l.get("imageFile").and_then(|v| v.as_str()).unwrap_or("");
        if kind != "image" || file.is_empty() {
            pfail(what, "needs an image layer with pixels");
        }
        file.to_string()
    };
    let mut img = crate::decode_image(&std::fs::read(safe_join(root, &img_rel)).unwrap_or_else(|e| pfail(what, &e.to_string())), &img_rel);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ);
    let (pw, ph) = (img.w as usize, img.h as usize);
    let model_root = op.get("modelRoot").and_then(|v| v.as_str()).map(std::path::PathBuf::from);

    let (x0, y0, cw, ch, crop_px) = if let Some(rv) = op.get("rect") {
        let arr = rv.as_array().unwrap_or_else(|| pfail(what, &format!("rect must be [x0, y0, w, h] whole pixels inside the {pw}×{ph} layer")));
        if arr.len() != 4 {
            pfail(what, &format!("rect must be [x0, y0, w, h] whole pixels inside the {pw}×{ph} layer"));
        }
        let get_i = |k: usize| -> i64 {
            match arr[k].as_f64() {
                Some(f) if f.is_finite() && f.fract() == 0.0 => f as i64,
                _ => pfail(what, &format!("rect must be [x0, y0, w, h] whole pixels inside the {pw}×{ph} layer")),
            }
        };
        let (rx, ry, rw, rh) = (get_i(0), get_i(1), get_i(2), get_i(3));
        if rx < 0 || ry < 0 || rw < 1 || rh < 1 || (rx + rw) as usize > pw || (ry + rh) as usize > ph {
            pfail(what, &format!("rect must be [x0, y0, w, h] whole pixels inside the {pw}×{ph} layer (got {rv})"));
        }
        let (x0, y0, cw, ch) = (rx as usize, ry as usize, rw as usize, rh as usize);
        let mut sub = vec![0u8; cw * ch * 4];
        for y in 0..ch {
            let src_off = ((y0 + y) * pw + x0) * 4;
            let dst_off = y * cw * 4;
            sub[dst_off..dst_off + cw * 4].copy_from_slice(&img.px[src_off..src_off + cw * 4]);
        }
        (x0, y0, cw, ch, sub)
    } else {
        (0, 0, pw, ph, img.px)
    };

    let box_labels = crate::run_face_parse(&crop_px, cw, ch, model_root.as_deref());
    let labels = if op.get("rect").is_some() {
        let mut full = vec![0u8; pw * ph];
        for y in 0..ch {
            let dst = (y0 + y) * pw + x0;
            full[dst..dst + cw].copy_from_slice(&box_labels[y * cw..(y + 1) * cw]);
        }
        full
    } else {
        box_labels
    };

    let rle = rle_encode_face_parse(&labels);
    m["layers"][idx].as_object_mut().unwrap().insert(
        "faceParse".into(),
        json!({ "W": pw, "H": ph, "rle": rle }),
    );
    let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    if ver < 20 {
        m.as_object_mut().unwrap().insert("version".into(), json!(20));
    }
}

/// `portraitTone` op — mirrors `planPortraitTone` + `applyPortraitTone`.
pub fn op_portrait_tone(m: &mut Value, root: &Path, op: &Value) {
    let what = "portraitTone";
    let op_obj = op.as_object().unwrap_or_else(|| pfail(what, "the tone parameters must be an object"));
    const ALLOWED: [&str; 15] = [
        "levels", "skinSigma", "hair", "cloth", "faceWeight", "blush",
        "op", "force", "source", "id", "names", "above", "regions", "skinDabs", "part",
    ];
    only_keys(op_obj, what, "the tone parameters", &ALLOWED[..14]);
    let source = op_obj.get("source").and_then(|v| v.as_str()).unwrap_or_else(|| pfail(what, "source required"));
    let op_id = op_obj.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| pfail(what, "id required"));
    let src_idx = find_idx(m, source, what);
    let src_layer = &m["layers"][src_idx];
    if src_layer.get("kind").and_then(|v| v.as_str()) != Some("image") || src_layer.get("imageFile").and_then(|v| v.as_str()).is_none() {
        pfail(what, &format!("source \"{source}\" must be an image layer"));
    }
    let fp = src_layer.get("faceParse").cloned().unwrap_or_else(|| {
        pfail(what, &format!("source \"{source}\" has no faceParse — run faceParse on it first"))
    });
    let cw = m.pointer("/canvas/width").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let ch = m.pointer("/canvas/height").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let reg_params = parse_region_params(op_obj.get("regions"), what, cw, ch);

    let mut tone_p = PortraitToneParams::default();
    if let Some(sd) = op_obj.get("skinDabs") {
        if sd.as_bool() == Some(false) {
            tone_p.skin_dabs = Some(None);
        } else {
            let sdo = sd.as_object().unwrap_or_else(|| pfail(what, "skinDabs must be an object"));
            only_keys(sdo, what, "skinDabs", &["margin", "slope"]);
            let margin = sdo.get("margin").map(|v| check_num(Some(v), what, "skinDabs.margin", 0.0, 200.0)).unwrap_or(7.0);
            let slope = sdo.get("slope").map(|v| check_num(Some(v), what, "skinDabs.slope", 0.0, 255.0)).unwrap_or(0.0);
            tone_p.skin_dabs = Some(Some(SkinDabsParams { margin, slope }));
        }
    }
    if let Some(lv_obj) = op_obj.get("levels") {
        let lo = lv_obj.as_object().unwrap_or_else(|| pfail(what, "levels must be an object"));
        for key in REGIONS {
            let Some(gv) = lo.get(key) else { continue };
            let arr = gv.as_array().unwrap_or_else(|| pfail(what, &format!("levels.{key} must be an array")));
            if arr.len() < 2 || arr.len() > 12 {
                pfail(what, &format!("levels.{key} must be 2..12 ascending luma stops (got {})", arr.len()));
            }
            let stops: Vec<f64> = arr.iter().enumerate().map(|(k, v)| check_num(Some(v), what, &format!("levels.{key}[{k}]"), 0.0, 255.0)).collect();
            if stops.windows(2).any(|w2| w2[1] <= w2[0]) {
                pfail(what, &format!("levels.{key} must ascend"));
            }
            match key {
                "cloth" => tone_p.cloth_levels = Some(stops),
                "hair" => tone_p.hair_levels = Some(stops),
                _ => tone_p.skin_levels = Some(stops),
            }
        }
    }
    if let Some(ss) = op_obj.get("skinSigma") {
        tone_p.skin_sigma = Some(check_num(Some(ss), what, "skinSigma", 0.0, 400.0));
    }
    if let Some(hp) = op_obj.get("hair") {
        let hpo = hp.as_object().unwrap_or_else(|| pfail(what, "hair must be an object"));
        only_keys(hpo, what, "hair", &["rimSigma", "rimErode", "coreErode", "blur"]);
        tone_p.hair = HairToneParams {
            rim_sigma: hpo.get("rimSigma").map(|v| check_num(Some(v), what, "hair.rimSigma", 0.0, 400.0)),
            rim_erode: hpo.get("rimErode").map(|v| check_num(Some(v), what, "hair.rimErode", 0.0, 400.0)),
            core_erode: hpo.get("coreErode").map(|v| check_num(Some(v), what, "hair.coreErode", 0.0, 400.0)),
            blur: hpo.get("blur").map(|v| check_num(Some(v), what, "hair.blur", 0.0, 400.0)),
        };
    }
    if let Some(cp) = op_obj.get("cloth") {
        let cpo = cp.as_object().unwrap_or_else(|| pfail(what, "cloth must be an object"));
        only_keys(cpo, what, "cloth", &["erode", "sigma", "blur"]);
        tone_p.cloth = ClothToneParams {
            erode: cpo.get("erode").map(|v| check_num(Some(v), what, "cloth.erode", 0.0, 400.0)),
            sigma: cpo.get("sigma").map(|v| check_num(Some(v), what, "cloth.sigma", 0.0, 400.0)),
            blur: cpo.get("blur").map(|v| check_num(Some(v), what, "cloth.blur", 0.0, 400.0)),
        };
    }
    if let Some(fw) = op_obj.get("faceWeight") {
        let fwo = fw.as_object().unwrap_or_else(|| pfail(what, "faceWeight must be an object"));
        only_keys(fwo, what, "faceWeight", &["below", "low", "high"]);
        tone_p.face_weight = Some(FaceWeightParams {
            below: fwo.get("below").map(|v| check_num(Some(v), what, "faceWeight.below", 0.0, 255.0)).unwrap_or(180.0),
            low: fwo.get("low").map(|v| check_num(Some(v), what, "faceWeight.low", 0.0, 1.0)).unwrap_or(0.6),
            high: fwo.get("high").map(|v| check_num(Some(v), what, "faceWeight.high", 0.0, 1.0)).unwrap_or(0.3),
        });
    }
    if let Some(bl) = op_obj.get("blush") {
        if bl.as_bool() == Some(false) {
            tone_p.blush = Some(None);
        } else {
            let blo = bl.as_object().unwrap_or_else(|| pfail(what, "blush must be an object"));
            only_keys(blo, what, "blush", &["low", "span", "sigma", "color", "opacity"]);
            let def = BlushParams::default();
            let low = blo.get("low").map(|v| check_num(Some(v), what, "blush.low", 0.0, 400.0)).unwrap_or(def.low);
            let span = blo.get("span").map(|v| check_num(Some(v), what, "blush.span", 0.0, 400.0)).unwrap_or(def.span).max(0.01);
            let sigma = blo.get("sigma").map(|v| check_num(Some(v), what, "blush.sigma", 0.0, 400.0)).unwrap_or(def.sigma);
            let color = if let Some(cv) = blo.get("color") {
                let a = cv.as_array().unwrap_or_else(|| pfail(what, "blush.color must be an array"));
                if a.len() != 3 { pfail(what, "blush.color must have 3 entries"); }
                [
                    check_num(Some(&a[0]), what, "blush.color[0]", 0.0, 255.0),
                    check_num(Some(&a[1]), what, "blush.color[1]", 0.0, 255.0),
                    check_num(Some(&a[2]), what, "blush.color[2]", 0.0, 255.0),
                ]
            } else {
                def.color
            };
            let opacity = blo.get("opacity").map(|v| check_num(Some(v), what, "blush.opacity", 0.0, 1.0)).unwrap_or(def.opacity);
            tone_p.blush = Some(Some(BlushParams { low, span, sigma, color, opacity }));
        }
    }

    let names_obj = op_obj.get("names").and_then(|v| v.as_object());
    let title_cloth = names_obj.and_then(|o| o.get("cloth")).and_then(|v| v.as_str()).unwrap_or("上衣").to_string();
    let title_hair = names_obj.and_then(|o| o.get("hair")).and_then(|v| v.as_str()).unwrap_or("头发").to_string();
    let title_skin = names_obj.and_then(|o| o.get("skin")).and_then(|v| v.as_str()).unwrap_or("肤色").to_string();
    let above_str = op_obj.get("above").and_then(|v| v.as_str()).map(|s| s.to_string());
    if let Some(a) = &above_str {
        find_idx(m, a, what);
    }
    let dabs = match &tone_p.skin_dabs {
        Some(None) => None,
        Some(Some(d)) => Some(d.clone()),
        None => Some(SkinDabsParams { margin: 7.0, slope: 0.0 }),
    };

    claim_id(m["layers"].as_array().unwrap(), op_id, what);
    let (w, h, rgba) = render_source_rgba(m, root, source, what);
    let labels = rle_decode_face_parse(&fp, what, w, h);
    let planned = plan_portrait_regions(&rgba, &labels, w, h, &reg_params);
    let measured = measure_portrait_tone(&rgba, &labels, w, h, &planned, &tone_p);

    let mut files: Vec<String> = Vec::new();
    for (key, rt) in [("cloth", &measured.cloth), ("hair", &measured.hair), ("skin", &measured.skin)] {
        files.push(format!("images/{op_id}-{key}.region.png"));
        files.push(format!("images/{op_id}-{key}-field.png"));
        for k in 1..rt.levels.len() {
            files.push(format!("images/{op_id}-{key}-t{k}.mask.png"));
        }
    }
    if measured.blush.is_some() {
        files.push(format!("images/{op_id}-skin.blush.png"));
    }
    if dabs.is_some() {
        files.push(format!("images/{op_id}-skin-dabs.png"));
    }
    claim_files(m["layers"].as_array().unwrap(), root, &files, what);

    let curve_entry = |rt: &tone::RegionTone| -> Value {
        Value::Array(
            rt.levels
                .iter()
                .zip(rt.colors.iter())
                .map(|(&level, c)| {
                    json!({
                        "level": level,
                        "color": [js_round(c[0]) as u8, js_round(c[1]) as u8, js_round(c[2]) as u8],
                    })
                })
                .collect(),
        )
    };
    let mut extra = Map::new();
    extra.insert("names".into(), json!({ "cloth": title_cloth, "hair": title_hair, "skin": title_skin }));
    extra.insert(
        "curve".into(),
        json!({
            "cloth": curve_entry(&measured.cloth),
            "hair": curve_entry(&measured.hair),
            "skin": curve_entry(&measured.skin),
        }),
    );
    let now = now_ms();

    let mut made: Vec<Value> = Vec::new();
    let make_solid = |id: String, name: String, color: [f64; 3], mask_file: String, part: &str, clip_to: Option<String>, opacity: Option<f64>| -> Value {
        let mut obj = Map::new();
        obj.insert("id".into(), json!(id));
        obj.insert("name".into(), json!(name));
        obj.insert("kind".into(), json!("solid"));
        obj.insert("solid".into(), json!({ "color": [color[0], color[1], color[2]] }));
        if let Some(op_v) = opacity {
            obj.insert("opacity".into(), json!(op_v));
        }
        obj.insert("mask".into(), json!({ "file": mask_file, "enabled": true, "linked": true }));
        if let Some(ct) = clip_to {
            obj.insert("clipTo".into(), json!(ct));
        }
        obj.insert("recipe".into(), recipe_of(op, extra.clone(), part, now));
        Value::Object(obj)
    };

    for (key, title, rt, reg_mask) in [
        ("cloth", &title_cloth, &measured.cloth, &planned.cloth),
        ("hair", &title_hair, &measured.hair, &planned.hair),
        ("skin", &title_skin, &measured.skin, &planned.skin),
    ] {
        let base = format!("{op_id}-{key}");
        let base_file = format!("images/{base}.region.png");
        write_plane(root, &base_file, reg_mask, w, h);
        made.push(make_solid(base.clone(), format!("{title}·底色"), rt.colors[0], base_file, &format!("{key} base"), None, None));
        for k in 1..rt.levels.len() {
            let mf = format!("images/{base}-t{k}.mask.png");
            write_plane(root, &mf, &rt.ramps[k - 1], w, h);
            made.push(make_solid(
                format!("{base}-t{k}"),
                format!("{title}·色阶{}", js_round(rt.levels[k]) as i64),
                rt.colors[k],
                mf,
                &format!("{key} tone {k}"),
                Some(base.clone()),
                None,
            ));
        }
        let field_file = format!("images/{base}-field.png");
        let norm_field: Vec<f32> = rt.field.iter().map(|&v| v / 255.0).collect();
        write_plane(root, &field_file, &norm_field, w, h);
        made.push(json!({
            "id": format!("{base}-field"),
            "name": format!("{title}·色调场"),
            "kind": "image",
            "imageFile": field_file,
            "visible": false,
            "recipe": recipe_of(op, extra.clone(), &format!("{key} field"), now),
        }));
    }

    if let Some(bl) = &measured.blush {
        let bf = format!("images/{op_id}-skin.blush.png");
        write_plane(root, &bf, &bl.mask, w, h);
        made.push(make_solid(
            format!("{op_id}-skin-blush"),
            format!("{title_skin}·红晕"),
            bl.color,
            bf,
            "blush",
            Some(format!("{op_id}-skin")),
            Some(bl.opacity),
        ));
    }
    if let Some(db) = &dabs {
        let df = format!("images/{op_id}-skin-dabs.png");
        let rgba_dabs = skin_dab_layer(&planned, &labels, w, h, db.margin, &measured.skin.field, db.slope);
        write_rgba(root, &df, &rgba_dabs, w, h);
        made.push(json!({
            "id": format!("{op_id}-skin-dabs"),
            "name": format!("{title_skin}·可落笔区"),
            "kind": "image",
            "imageFile": df,
            "visible": false,
            "recipe": recipe_of(op, Map::new(), "skin dabs", now),
        }));
    }

    let is_hidden = |l: &Value| {
        let lid = l.get("id").and_then(|v| v.as_str()).unwrap_or("");
        lid.ends_with("-field") || lid.ends_with("-dabs")
    };
    let mut ordered: Vec<Value> = made.iter().filter(|l| is_hidden(l)).cloned().collect();
    ordered.extend(made.into_iter().filter(|l| !is_hidden(l)));

    let insert_at = match &above_str {
        Some(a) => find_idx(m, a, what) + 1,
        None => find_idx(m, source, what) + 1,
    };
    let layers = m.get_mut("layers").and_then(|v| v.as_array_mut()).unwrap();
    for (off, l) in ordered.into_iter().enumerate() {
        layers.insert(insert_at + off, l);
    }
    let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    if ver < 25 {
        m.as_object_mut().unwrap().insert("version".into(), json!(25));
    }
}

/// `portraitGlaze` op — mirrors `planPortraitGlaze` + `applyPortraitGlaze`.
pub fn op_portrait_glaze(m: &mut Value, root: &Path, op: &Value) {
    let what = "portraitGlaze";
    let op_obj = op.as_object().unwrap_or_else(|| pfail(what, "the glaze parameters must be an object"));
    const ALLOWED: [&str; 16] = [
        "levels", "step", "sigma", "range", "glazes", "edge",
        "op", "force", "source", "id", "name", "region", "above", "below", "clipTo", "regions",
    ];
    only_keys(op_obj, what, "the glaze parameters", &ALLOWED);

    let source = op_obj.get("source").and_then(|v| v.as_str()).unwrap_or_else(|| pfail(what, "source required"));
    let op_id = op_obj.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| pfail(what, "id required"));
    let src_idx = find_idx(m, source, what);
    let src_layer = &m["layers"][src_idx];
    if src_layer.get("kind").and_then(|v| v.as_str()) != Some("image") || src_layer.get("imageFile").and_then(|v| v.as_str()).is_none() {
        pfail(what, &format!("source \"{source}\" must be an image layer"));
    }
    let fp = src_layer.get("faceParse").cloned().unwrap_or_else(|| {
        pfail(what, &format!("source \"{source}\" has no faceParse — run faceParse on it first"))
    });

    let above_str = op_obj.get("above").and_then(|v| v.as_str()).map(|s| s.to_string());
    let below_str = op_obj.get("below").and_then(|v| v.as_str()).map(|s| s.to_string());
    if above_str.is_some() && below_str.is_some() {
        pfail(what, "give above or below, not both");
    }
    if let Some(a) = &above_str { find_idx(m, a, what); }
    if let Some(b) = &below_str { find_idx(m, b, what); }
    let clip_to = op_obj.get("clipTo").and_then(|v| v.as_str()).map(|s| s.to_string());
    if let Some(ct) = &clip_to {
        let ci = find_idx(m, ct, what);
        if m["layers"][ci].get("isGroup").and_then(|v| v.as_bool()) == Some(true) {
            pfail(what, &format!("clipTo \"{ct}\" is a group — name the region's base layer"));
        }
    }

    let key = op_obj.get("region").and_then(|v| v.as_str()).unwrap_or("skin");
    if !REGIONS.contains(&key) {
        pfail(what, &format!("region must be one of cloth, hair, skin (got {key:?})"));
    }
    let cw = m.pointer("/canvas/width").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let ch = m.pointer("/canvas/height").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let reg_params = parse_region_params(op_obj.get("regions"), what, cw, ch);

    let mut gp = PortraitGlazeParams::default();
    if let Some(lv) = op_obj.get("levels") {
        let arr = lv.as_array().unwrap_or_else(|| pfail(what, "levels must be an array"));
        if arr.len() < 2 || arr.len() > 40 {
            pfail(what, &format!("levels must be 2..40 ascending luma stops (got {})", arr.len()));
        }
        let stops: Vec<f64> = arr.iter().enumerate().map(|(k, v)| check_num(Some(v), what, &format!("levels[{k}]"), 0.0, 255.0)).collect();
        if stops.windows(2).any(|w2| w2[1] <= w2[0]) {
            pfail(what, "levels must ascend");
        }
        gp.levels = Some(stops);
    }
    if let Some(x) = op_obj.get("step") { gp.step = Some(check_num(Some(x), what, "step", 2.0, 128.0)); }
    if let Some(x) = op_obj.get("sigma") { gp.sigma = Some(check_num(Some(x), what, "sigma", 0.3, 40.0)); }
    if let Some(x) = op_obj.get("range") { gp.range = Some(check_num(Some(x), what, "range", 0.0, 255.0)); }
    if let Some(x) = op_obj.get("glazes") {
        if x.as_bool() != Some(false) {
            pfail(what, "glazes must be false (the values alone)");
        }
        gp.glazes_off = true;
    }
    if let Some(x) = op_obj.get("edge") { gp.edge = Some(check_num(Some(x), what, "edge", 0.0, 20.0)); }

    let title = op_obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| match key {
            "skin" => "肤色".into(),
            "hair" => "头发".into(),
            _ => "上衣".into(),
        });

    claim_id(m["layers"].as_array().unwrap(), op_id, what);
    let (w, h, rgba) = render_source_rgba(m, root, source, what);
    let labels = rle_decode_face_parse(&fp, what, w, h);
    let planned = plan_portrait_regions(&rgba, &labels, w, h, &reg_params);

    let n = w * h;
    let mut subject = vec![0f32; n];
    for i in 0..n {
        if planned.skin[i] >= 0.5 || planned.hair[i] >= 0.5 || planned.cloth[i] >= 0.5 {
            subject[i] = 1.0;
        }
    }
    let reg_idx = REGIONS.iter().position(|&r| r == key).unwrap();
    let over = &REGIONS[reg_idx + 1..];
    let under: Option<Vec<f32>> = if !over.is_empty() {
        let mut u = vec![0f32; n];
        for i in 0..n {
            let hit = over.iter().any(|&r| match r {
                "hair" => planned.hair[i] >= 0.5,
                "skin" => planned.skin[i] >= 0.5,
                _ => planned.cloth[i] >= 0.5,
            });
            if hit { u[i] = 1.0; }
        }
        Some(u)
    } else {
        None
    };

    let target_region = match key {
        "skin" => &planned.skin,
        "hair" => &planned.hair,
        _ => &planned.cloth,
    };
    let glaze = plan_portrait_glaze(&rgba, target_region, w, h, &gp, Some(&subject), under.as_deref());

    let file_of = |suffix: &str| -> String {
        if suffix.is_empty() { format!("images/{op_id}.mask.png") } else { format!("images/{op_id}{suffix}.mask.png") }
    };
    let files: Vec<String> = glaze.layers.iter().map(|g| file_of(&g.suffix)).collect();
    claim_files(m["layers"].as_array().unwrap(), root, &files, what);

    let mut extra = Map::new();
    extra.insert("levels".into(), json!(glaze.levels));
    let ratios_json: Vec<Value> = glaze
        .ratios
        .iter()
        .map(|q| json!([js_round(q[0] * 1000.0) / 1000.0, js_round(q[1] * 1000.0) / 1000.0]))
        .collect();
    extra.insert("ratios".into(), Value::Array(ratios_json));
    let now = now_ms();

    let mut made: Vec<Value> = Vec::with_capacity(glaze.layers.len());
    for g in &glaze.layers {
        let mf = file_of(&g.suffix);
        write_plane(root, &mf, &g.mask, w, h);
        let mut obj = Map::new();
        obj.insert("id".into(), json!(format!("{op_id}{}", g.suffix)));
        obj.insert("name".into(), json!(format!("{title}·{}", g.title)));
        obj.insert("kind".into(), json!("solid"));
        obj.insert("solid".into(), json!({ "color": [g.color[0], g.color[1], g.color[2]] }));
        if g.blend != "normal" {
            obj.insert("blendMode".into(), json!(g.blend));
        }
        obj.insert("mask".into(), json!({ "file": mf, "enabled": true, "linked": true }));
        if let Some(ct) = &clip_to {
            obj.insert("clipTo".into(), json!(ct));
        }
        let part = if g.kind == "glaze" { format!("glaze {}", &g.suffix[1..]) } else { g.kind.to_string() };
        obj.insert("recipe".into(), recipe_of(op, extra.clone(), &part, now));
        made.push(Value::Object(obj));
    }

    let insert_at = if let Some(a) = &above_str {
        find_idx(m, a, what) + 1
    } else if let Some(b) = &below_str {
        find_idx(m, b, what)
    } else {
        find_idx(m, source, what) + 1
    };
    let layers = m.get_mut("layers").and_then(|v| v.as_array_mut()).unwrap();
    for (off, l) in made.into_iter().enumerate() {
        layers.insert(insert_at + off, l);
    }
    let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    if ver < 25 {
        m.as_object_mut().unwrap().insert("version".into(), json!(25));
    }
}

fn parse_detail_params(op: &Value, what: &str) -> PortraitEyeDetailParams {
    let d = EYE_DETAIL_DEFAULTS;
    let part = |v: Option<&Value>, name: &str, keys: &[&str]| -> Option<Map<String, Value>> {
        match v {
            None | Some(Value::Bool(true)) => Some(Map::new()),
            Some(Value::Bool(false)) => None,
            Some(Value::Object(obj)) => {
                only_keys(obj, what, name, keys);
                Some(obj.clone())
            }
            _ => pfail(what, &format!("{name} must be an object")),
        }
    };
    let knob = |p: &Map<String, Value>, key: &str, name: &str, lo: f64, hi: f64, def: f64| -> f64 {
        match p.get(key) {
            None => def,
            Some(Value::Bool(false)) => 0.0,
            Some(v) => check_num(Some(v), what, &format!("{name}.{key}"), lo, hi),
        }
    };

    let crease = part(op.get("crease"), "crease", &["opacity"]);
    let band = part(op.get("band"), "band", &["opacity"]);
    let liner = part(op.get("liner"), "liner", &["swell", "wing", "opacity"]);
    let lashes = part(op.get("lashes"), "lashes", &["count", "inner", "outer", "curl", "opacity", "under"]);
    let corner = part(op.get("corner"), "corner", &["shadow", "pink"]);
    let lower = part(op.get("lower"), "lower", &["rim", "shadow", "lashes"]);
    let sclera = part(op.get("sclera"), "sclera", &["shadow"]);
    let iris = part(op.get("iris"), "iris", &["fibres", "ring", "collarette", "pupil", "glints", "bounce"]);

    if let Some(lp) = &lashes {
        if let (Some(outer), Some(inner)) = (
            lp.get("outer").and_then(|v| v.as_f64()),
            lp.get("inner").and_then(|v| v.as_f64()),
        ) {
            if outer < inner {
                pfail(what, "lashes.outer is shorter than lashes.inner — the lashes grow toward the outer corner");
            }
        }
    }

    let strength = match op.get("strength") {
        None => d.strength,
        Some(v) => check_num(Some(v), what, "strength", 0.0, 1.5),
    };
    let pupil_ratio = match op.get("pupil") {
        None => d.pupil_ratio,
        Some(v) => check_num(Some(v), what, "pupil", 0.05, 0.6),
    };

    PortraitEyeDetailParams {
        strength,
        crease: crease.as_ref().map(|p| CreaseParams {
            opacity: knob(p, "opacity", "crease", 0.0, 1.0, d.crease.unwrap().opacity),
        }),
        band: band.as_ref().map(|p| BandParams {
            opacity: knob(p, "opacity", "band", 0.0, 1.0, d.band.unwrap().opacity),
        }),
        liner: liner.as_ref().map(|p| LinerParams {
            swell: knob(p, "swell", "liner", 0.0, 2.0, d.liner.unwrap().swell),
            wing: knob(p, "wing", "liner", 0.0, 3.0, d.liner.unwrap().wing),
            opacity: knob(p, "opacity", "liner", 0.0, 1.0, d.liner.unwrap().opacity),
        }),
        lashes: lashes.as_ref().map(|p| LashesParams {
            count: js_round(knob(p, "count", "lashes", 4.0, 80.0, d.lashes.unwrap().count as f64)) as usize,
            inner: knob(p, "inner", "lashes", 0.05, 1.5, d.lashes.unwrap().inner),
            outer: knob(p, "outer", "lashes", 0.05, 1.5, d.lashes.unwrap().outer),
            curl: knob(p, "curl", "lashes", 0.0, 2.0, d.lashes.unwrap().curl),
            opacity: knob(p, "opacity", "lashes", 0.0, 1.0, d.lashes.unwrap().opacity),
            under: knob(p, "under", "lashes", 0.0, 2.0, d.lashes.unwrap().under),
        }),
        corner: match corner.as_ref() {
            None => CornerParams { shadow: 0.0, pink: 0.0 },
            Some(p) => CornerParams {
                shadow: knob(p, "shadow", "corner", 0.0, 2.0, d.corner.shadow),
                pink: knob(p, "pink", "corner", 0.0, 2.0, d.corner.pink),
            },
        },
        lower: lower.as_ref().map(|p| LowerParams {
            rim: knob(p, "rim", "lower", 0.0, 2.0, d.lower.unwrap().rim),
            shadow: knob(p, "shadow", "lower", 0.0, 2.0, d.lower.unwrap().shadow),
            lashes: knob(p, "lashes", "lower", 0.0, 2.0, d.lower.unwrap().lashes),
        }),
        sclera: sclera.as_ref().map(|p| ScleraParams {
            shadow: knob(p, "shadow", "sclera", 0.0, 2.0, d.sclera.unwrap().shadow),
        }),
        iris: iris.as_ref().map(|p| IrisParams {
            fibres: knob(p, "fibres", "iris", 0.0, 3.0, d.iris.unwrap().fibres),
            ring: knob(p, "ring", "iris", 0.0, 2.0, d.iris.unwrap().ring),
            collarette: knob(p, "collarette", "iris", 0.0, 2.0, d.iris.unwrap().collarette),
            pupil: knob(p, "pupil", "iris", 0.3, 3.0, d.iris.unwrap().pupil),
            glints: knob(p, "glints", "iris", 0.0, 2.0, d.iris.unwrap().glints),
            bounce: knob(p, "bounce", "iris", 0.0, 2.0, d.iris.unwrap().bounce),
        }),
        pupil_ratio,
    }
}

fn eye_boxes(labels: &[u8], w: usize, h: usize) -> Vec<EyeBox> {
    let n = w * h;
    let mut bin = vec![0.0f32; n];
    for i in 0..n {
        if labels[i] == PARSE_EYE_A || labels[i] == PARSE_EYE_B {
            bin[i] = 1.0;
        }
    }
    let (lab, mut comps) = components(&bin, w, h);
    comps.sort_by(|a, b| b.size.cmp(&a.size));
    let mut boxes: Vec<EyeBox> = Vec::new();
    for c in comps.iter().take(2) {
        let mut x0 = w;
        let mut y0 = h;
        let mut x1 = 0usize;
        let mut y1 = 0usize;
        for i in 0..n {
            if lab[i] == c.label {
                let x = i % w;
                let y = i / w;
                if x < x0 { x0 = x; }
                if x > x1 { x1 = x; }
                if y < y0 { y0 = y; }
                if y > y1 { y1 = y; }
            }
        }
        boxes.push([x0, y0, x1, y1]);
    }
    boxes.sort_by_key(|b| b[0]);
    boxes
}

/// `portraitDetail` op: measures each eye on the source layer and designs
/// strokes replayed through the native paint engine (or kept as records).
pub fn op_portrait_detail(m: &mut Value, root: &Path, op: &Value) {
    let what = "portraitDetail";
    let op_id = op.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let source = op.get("source").and_then(|v| v.as_str()).unwrap_or("");
    if op_id.is_empty() {
        pfail(what, "missing id");
    }
    let src_idx = find_idx(m, source, what);
    let src_layer = m["layers"][src_idx].clone();
    if src_layer.get("kind").and_then(|v| v.as_str()) != Some("image")
        || src_layer.get("imageFile").and_then(|v| v.as_str()).unwrap_or("").is_empty()
    {
        pfail(what, &format!("source \"{source}\" must be an image layer"));
    }
    let above_str = match op.get("above") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let s = v.as_str().unwrap_or("");
            find_idx(m, s, what);
            Some(s.to_string())
        }
    };
    let bake_native = match op.get("bake") {
        None => false,
        Some(Value::Bool(true)) => pfail(
            what,
            "bake true / 'ts' rasterizes through the shared TS brush engine, which the Rust engine does not carry — pass bake: 'native' for the records' own pixels, or take this op to the TS CLI (compo apply)",
        ),
        Some(Value::String(s)) if s == "ts" => pfail(
            what,
            "bake true / 'ts' rasterizes through the shared TS brush engine, which the Rust engine does not carry — pass bake: 'native' for the records' own pixels, or take this op to the TS CLI (compo apply)",
        ),
        Some(Value::String(s)) if s == "native" => true,
        _ => pfail(what, "bake must be true, \"ts\" or \"native\""),
    };

    let sides: Vec<&str> = match op.get("eyes") {
        None => vec!["left", "right"],
        Some(Value::String(s)) => vec![s.as_str()],
        Some(Value::Array(arr)) => arr.iter().map(|v| v.as_str().unwrap_or("")).collect(),
        _ => pfail(what, "eyes must be \"left\", \"right\" or both"),
    };
    if sides.is_empty() || sides.iter().any(|&s| s != "left" && s != "right") {
        pfail(what, "eyes must be \"left\", \"right\" or both");
    }
    let mut want: Vec<&str> = Vec::new();
    for s in sides {
        if !want.contains(&s) {
            want.push(s);
        }
    }

    let p = parse_detail_params(op, what);
    let seed = match op.get("seed") {
        None => 7u32,
        Some(v) => check_int(Some(v), what, "seed", 0, 1_000_000_000) as u32,
    };

    let rel = format!("images/{op_id}.png");
    claim_id(m["layers"].as_array().unwrap(), op_id, what);
    claim_files(m["layers"].as_array().unwrap(), root, std::slice::from_ref(&rel), what);

    let fp = src_layer.get("faceParse").cloned().unwrap_or_else(|| {
        pfail(what, &format!("layer \"{source}\" carries no faceParse — run faceParse on it first (a box round the subject parses cleaner: faceParse {{ id, rect }})"))
    });
    let (w, h, rgba) = render_source_rgba(m, root, source, what);
    let labels = rle_decode_face_parse(&fp, what, w, h);

    let boxes = eye_boxes(&labels, w, h);
    if boxes.len() < 2 {
        let sfx = if boxes.len() == 1 { "" } else { "s" };
        pfail(
            what,
            &format!(
                "the parse on \"{source}\" shows {} eye piece{sfx} — the detail is measured on each eye's own piece, and both are needed to tell each eye's inner corner from its outer one (a box round the face parses cleaner: faceParse {{ id, rect }})",
                boxes.len()
            ),
        );
    }

    let mut measured: Vec<PortraitEyeMeasure> = Vec::with_capacity(want.len());
    for &side in &want {
        let bx = boxes[if side == "left" { 0 } else { 1 }];
        match measure_portrait_eye(&rgba, bx, w, h) {
            Ok(q) => measured.push(q),
            Err(e) => pfail(what, &format!("the {side} eye: {e}")),
        }
    }

    let with_pupil: Vec<&PortraitEyeMeasure> = measured.iter().filter(|q| q.pupil.measured).collect();
    let pupil_ratio = if !with_pupil.is_empty() {
        with_pupil.iter().map(|q| q.pupil.r / q.iris.r).sum::<f64>() / with_pupil.len() as f64
    } else {
        p.pupil_ratio
    };

    let mut all_strokes = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    for (k, &side) in want.iter().enumerate() {
        let mut pk = p;
        pk.pupil_ratio = pupil_ratio;
        let inner_left = side != "left";
        let (st, dn) = design_portrait_eye(&measured[k], inner_left, &pk, seed.wrapping_add(k as u32));
        all_strokes.extend(st);
        notes.push(format!("the {side} eye: {}", measured[k].note));
        for n_line in dn {
            notes.push(format!("  {n_line}"));
        }
    }

    let plan = crate::field_strokes::Plan {
        seeds: all_strokes.len(),
        strokes: all_strokes,
        stops: Vec::new(),
    };
    let mut stamped = crate::field_strokes::records(&plan);
    hygiene::stamp_records(&mut stamped);

    // Replay into blank layer PNG using the native paint engine
    let abs = root.join(&rel);
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent).unwrap_or_else(|e| fail(&format!("images/: {e}")));
    }
    let mut px = vec![0u8; w * h * 4];
    let ident = |pt: (f64, f64)| pt;
    for (i, rec) in stamped.iter().enumerate() {
        crate::paint_v2::stroke_v2_execute(&mut px, w as i32, h as i32, rec, &ident, 1.0, None, false)
            .unwrap_or_else(|e| pfail(what, &format!("{op_id}: stroke {i}: {e}")));
    }
    hygiene::encode_png_kept(root, &abs, w as u32, h as u32, &px);

    let mut params_obj = Map::new();
    if let Some(obj) = op.as_object() {
        for (k, v) in obj {
            if !matches!(k.as_str(), "op" | "id" | "force" | "seed" | "bake") {
                params_obj.insert(k.clone(), v.clone());
            }
        }
    }
    if bake_native {
        params_obj.insert("bake".into(), json!("native"));
    }
    let measured_json: Vec<Value> = measured
        .iter()
        .map(|q| {
            json!({
                "iris": { "cx": q.iris.cx, "cy": q.iris.cy, "r": q.iris.r },
                "corners": [
                    { "x": q.corners[0].x, "y": q.corners[0].y },
                    { "x": q.corners[1].x, "y": q.corners[1].y }
                ],
                "pupil": { "cx": q.pupil.cx, "cy": q.pupil.cy, "r": q.pupil.r, "measured": q.pupil.measured },
                "opening": [q.xa, q.xb]
            })
        })
        .collect();
    params_obj.insert("measured".into(), Value::Array(measured_json));

    let name = op
        .get("name")
        .and_then(|v| v.as_str())
        .map(String::from)
        .unwrap_or_else(|| {
            let src_name = src_layer
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(source);
            format!("{src_name}·眼睛细部")
        });

    let mut layer_obj = Map::new();
    layer_obj.insert("id".into(), json!(op_id));
    layer_obj.insert("name".into(), json!(name));
    layer_obj.insert("kind".into(), json!("image"));
    layer_obj.insert("imageFile".into(), json!(rel));
    layer_obj.insert("madeBy".into(), json!("agent"));
    layer_obj.insert(
        "recipe".into(),
        json!({
            "op": "portraitDetail",
            "by": "agent",
            "at": now_ms(),
            "seed": seed,
            "params": Value::Object(params_obj),
        }),
    );
    layer_obj.insert("strokes".into(), Value::Array(stamped));

    let insert_at = match &above_str {
        Some(a) => find_idx(m, a, what) + 1,
        None => m["layers"].as_array().unwrap().len(),
    };
    m.get_mut("layers")
        .and_then(|v| v.as_array_mut())
        .unwrap()
        .insert(insert_at, Value::Object(layer_obj));
    let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    if ver < 13 {
        m.as_object_mut().unwrap().insert("version".into(), json!(13));
    }

    eprintln!(
        "portraitDetail {op_id}: {} strokes {}",
        plan.strokes.len(),
        if bake_native { "baked (native)" } else { "as records" }
    );
    for line in notes {
        eprintln!("portraitDetail   {line}");
    }
}
