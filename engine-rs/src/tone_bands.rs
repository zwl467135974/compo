//! Tone bands (the iteration list's 3.8) — Rust mirror of
//! `src/paint/tone-bands.ts` and the `toneBands` op in `src/ops.ts`.
//!
//! Pure RGBA8 in, numbers and planes out, matching the TS kernel's exact
//! f64/f32 arithmetic so both engines produce byte-identical masks, curves,
//! and solid layers.

use crate::{fail, hygiene, resample_high, safe_join, sk_p, sk_u, tree, Layer, Manifest, Rgba};
use serde_json::{json, Map, Value};
use std::path::Path;

const MIN_GAP: f64 = 6.0;
const MIN_VOTES: f64 = 40.0;

#[derive(Clone, Debug)]
pub struct ToneStop {
    pub level: f64,
    pub color: [f64; 3],
    pub votes: f64,
}

#[inline]
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Rec. 709 luma of a straight-alpha pixel, 0..255.
#[inline]
fn luma(d: &[u8], i: usize) -> f64 {
    0.2126 * d[i] as f64 + 0.7152 * d[i + 1] as f64 + 0.0722 * d[i + 2] as f64
}

/// The luma field of a picture: each pixel's luma times its alpha, with three
/// separable box-blur passes of radius `round(blur)` when > 0.
pub fn luma_field(d: &[u8], w: usize, h: usize, blur: f64) -> Vec<f32> {
    let n = w * h;
    let mut f = vec![0f32; n];
    for p in 0..n {
        f[p] = ((luma(d, p * 4) * d[p * 4 + 3] as f64) / 255.0) as f32;
    }
    let r = js_round(blur).max(0.0) as isize;
    if r > 0 && w > 0 && h > 0 {
        let div = (2 * r + 1) as f64;
        let wi = w as isize;
        let hi = h as isize;
        for _pass in 0..3 {
            let mut tmp = vec![0f32; n];
            for y in 0..h {
                let row = y * w;
                let mut sum = 0.0f64;
                for x in -r..=r {
                    let cx = x.clamp(0, wi - 1) as usize;
                    sum += f[row + cx] as f64;
                }
                for x in 0..w {
                    tmp[row + x] = (sum / div) as f32;
                    let add_x = (x as isize + r + 1).clamp(0, wi - 1) as usize;
                    let sub_x = (x as isize - r).clamp(0, wi - 1) as usize;
                    sum += f[row + add_x] as f64 - f[row + sub_x] as f64;
                }
            }
            let mut out = vec![0f32; n];
            for x in 0..w {
                let mut sum = 0.0f64;
                for y in -r..=r {
                    let cy = y.clamp(0, hi - 1) as usize;
                    sum += tmp[cy * w + x] as f64;
                }
                for y in 0..h {
                    out[y * w + x] = (sum / div) as f32;
                    let add_y = (y as isize + r + 1).clamp(0, hi - 1) as usize;
                    let sub_y = (y as isize - r).clamp(0, hi - 1) as usize;
                    sum += tmp[add_y * w + x] as f64 - tmp[sub_y * w + x] as f64;
                }
            }
            f = out;
        }
    }
    f
}

/// `count` ascending luma stops spanning what the region holds, matching
/// `autoLevels` in `src/paint/tone-bands.ts`.
pub fn auto_levels(field: &[f32], weight: Option<&[f32]>, count: usize) -> Vec<f64> {
    let mut hist = [0.0f64; 257];
    let mut total = 0.0f64;
    for (p, &fv) in field.iter().enumerate() {
        let wt = match weight {
            Some(w) => w[p] as f64,
            None => 1.0,
        };
        if wt <= 0.0 {
            continue;
        }
        let v = (fv as f64).clamp(0.0, 256.0);
        let lo = v.floor() as usize;
        let t = v - lo as f64;
        hist[lo] += wt * (1.0 - t);
        hist[(lo + 1).min(256)] += wt * t;
        total += wt;
    }
    if total <= 0.0 {
        let denom = count.saturating_sub(1).max(1) as f64;
        return (0..count).map(|k| (255.0 * k as f64) / denom).collect();
    }
    let at = |q: f64| -> f64 {
        let want = q * total;
        let mut run = 0.0f64;
        for (b, &hb) in hist.iter().enumerate() {
            run += hb;
            if run >= want {
                return b as f64;
            }
        }
        256.0
    };
    let denom = count.saturating_sub(1).max(1) as f64;
    let mut levels: Vec<f64> = (0..count).map(|k| at(0.02 + (0.96 * k as f64) / denom)).collect();
    if levels.len() < 2 {
        return levels;
    }
    let mass_between = |a: f64, b: f64| -> f64 {
        let start = a.floor() as isize + 1;
        let end = b.floor() as isize;
        let mut m = 0.0f64;
        for i in start..=end {
            if i >= 0 && (i as usize) < hist.len() {
                m += hist[i as usize];
            }
        }
        m
    };
    let middle = |a: f64, b: f64| -> f64 {
        let mass = mass_between(a, b);
        if mass <= 0.0 {
            return (a + b) / 2.0;
        }
        let start = a.floor() as isize + 1;
        let end = b.floor() as isize;
        let mut run = 0.0f64;
        for i in start..=end {
            if i >= 0 && (i as usize) < hist.len() {
                run += hist[i as usize];
            }
            if run >= mass / 2.0 {
                return i as f64;
            }
        }
        (a + b) / 2.0
    };
    let gaps = |lv: &[f64]| -> Vec<usize> {
        let mut idx: Vec<usize> = (0..lv.len() - 1).collect();
        idx.sort_by(|&x, &y| {
            let gy = lv[y + 1] - lv[y];
            let gx = lv[x + 1] - lv[x];
            gy.partial_cmp(&gx).unwrap_or(std::cmp::Ordering::Equal)
        });
        idx
    };
    let min_mass = total * 0.01;
    let split = |lv: &[f64], k: usize| -> Option<f64> {
        let a = lv[k];
        let b = lv[k + 1];
        if b - a < 2.0 * MIN_GAP {
            return None;
        }
        let mid = middle(a, b).max(a + MIN_GAP).min(b - MIN_GAP);
        if mass_between(a, mid) >= min_mass && mass_between(mid, b) >= min_mass {
            Some(mid)
        } else {
            None
        }
    };
    for _turn in 0..(4 * count) {
        if levels.len() < 2 {
            break;
        }
        let order = gaps(&levels);
        let tight = *order.last().unwrap();
        if levels[tight + 1] - levels[tight] >= MIN_GAP {
            break;
        }
        levels.remove(tight + 1);
        if levels.len() < 2 {
            break;
        }
        for k in gaps(&levels) {
            if let Some(mid) = split(&levels, k) {
                levels.insert(k + 1, mid);
                break;
            }
        }
    }
    levels
}

/// The luminance→colour curve of a region, matching `toneCurve` in TS.
pub fn tone_curve(d: &[u8], field: &[f32], weight: Option<&[f32]>, levels: &[f64]) -> Vec<ToneStop> {
    let n = levels.len();
    let mut sum = vec![[0.0f64; 3]; n];
    let mut votes = vec![0.0f64; n];
    let reach: Vec<f64> = (0..n)
        .map(|k| {
            let left = if k > 0 { levels[k] - levels[k - 1] } else { 0.0 };
            let right = if k + 1 < n { levels[k + 1] - levels[k] } else { 0.0 };
            left.max(right) / 2.0
        })
        .collect();

    let mut add = |j: usize, v: f64, wt: f64, p: usize, a: f64| {
        let h = reach[j];
        let f = if h > 0.0 { 1.0 - (v - levels[j]).abs() / h } else { 1.0 };
        if f <= 0.0 {
            return;
        }
        let w = wt * f * a;
        sum[j][0] += (d[p * 4] as f64 * w) / a;
        sum[j][1] += (d[p * 4 + 1] as f64 * w) / a;
        sum[j][2] += (d[p * 4 + 2] as f64 * w) / a;
        votes[j] += w;
    };

    for (p, &fv) in field.iter().enumerate() {
        let wt = match weight {
            Some(w) => w[p] as f64,
            None => 1.0,
        };
        if wt <= 0.0 {
            continue;
        }
        let a = d[p * 4 + 3] as f64 / 255.0;
        if a <= 0.0 {
            continue;
        }
        let v = fv as f64;
        let mut lo = 0usize;
        while lo + 2 < n && v > levels[lo + 1] {
            lo += 1;
        }
        add(lo, v, wt, p, a);
        if lo + 1 < n {
            add(lo + 1, v, wt, p, a);
        }
    }

    let mut known: Vec<Option<[f64; 3]>> = (0..n)
        .map(|j| {
            if votes[j] >= MIN_VOTES {
                Some([sum[j][0] / votes[j], sum[j][1] / votes[j], sum[j][2] / votes[j]])
            } else {
                None
            }
        })
        .collect();

    for j in 0..n {
        if known[j].is_some() {
            continue;
        }
        let mut a = j as isize - 1;
        let mut b = j + 1;
        while a >= 0 && known[a as usize].is_none() {
            a -= 1;
        }
        while b < n && known[b].is_none() {
            b += 1;
        }
        known[j] = if a < 0 && b >= n {
            Some([128.0, 128.0, 128.0])
        } else if a < 0 {
            known[b]
        } else if b >= n {
            known[a as usize]
        } else {
            let ka = known[a as usize].unwrap();
            let kb = known[b].unwrap();
            let la = levels[a as usize];
            let lb = levels[b];
            let t = if lb == la { 0.0 } else { (levels[j] - la) / (lb - la) };
            Some([
                ka[0] + (kb[0] - ka[0]) * t,
                ka[1] + (kb[1] - ka[1]) * t,
                ka[2] + (kb[2] - ka[2]) * t,
            ])
        };
    }

    (0..n)
        .map(|j| {
            let c = known[j].unwrap();
            ToneStop {
                level: levels[j],
                color: [c[0].clamp(0.0, 255.0), c[1].clamp(0.0, 255.0), c[2].clamp(0.0, 255.0)],
                votes: votes[j],
            }
        })
        .collect()
}

pub fn prune_stops(stops: Vec<ToneStop>, tolerance: f64) -> Vec<ToneStop> {
    let mut kept: Vec<ToneStop> = Vec::with_capacity(stops.len());
    for s in stops {
        if let Some(last) = kept.last() {
            if (0..3).all(|c| (last.color[c] - s.color[c]).abs() <= tolerance) {
                continue;
            }
        }
        kept.push(s);
    }
    kept
}

pub fn ramp_mask(field: &[f32], lo: f64, hi: f64) -> Vec<f32> {
    let span = hi - lo;
    let mut out = vec![0f32; field.len()];
    for (p, &fv) in field.iter().enumerate() {
        if span <= 0.0 {
            out[p] = if (fv as f64) >= hi { 1.0 } else { 0.0 };
        } else {
            out[p] = ((fv as f64 - lo) / span).clamp(0.0, 1.0) as f32;
        }
    }
    out
}

pub fn gray_plane(plane: &[f32]) -> Vec<u8> {
    let mut out = vec![0u8; plane.len() * 4];
    for (p, &v) in plane.iter().enumerate() {
        let g = js_round(255.0 * (v as f64).clamp(0.0, 1.0)) as u8;
        out[p * 4] = g;
        out[p * 4 + 1] = g;
        out[p * 4 + 2] = g;
        out[p * 4 + 3] = 255;
    }
    out
}

/// Render a single named layer alone (solo, forced visible, detached from any
/// unincluded group) into straight RGBA8 at document size — mirrors
/// `renderSubset(project, [src.id])` in `src/render-view.ts`.
fn render_layer_straight(m: &Value, root: &Path, id: &str) -> (usize, usize, Vec<u8>) {
    let manifest: Manifest = serde_json::from_value(m.clone())
        .unwrap_or_else(|e| fail(&format!("toneBands: malformed manifest: {e}")));
    let w = manifest.canvas.width as usize;
    let h = manifest.canvas.height as usize;
    let mut sub_layers: Vec<Layer> = manifest
        .layers
        .into_iter()
        .filter(|l| l.id == id)
        .map(|mut l| {
            if l.visible == Some(false) {
                l.visible = Some(true);
            }
            l.parent_id = None;
            l
        })
        .collect();
    if sub_layers.is_empty() {
        fail(&format!("render view: no layer with id \"{id}\""));
    }
    // Strip clipTo / maskSourceId if their targets aren't in the subset
    for l in &mut sub_layers {
        l.clip_to = None;
        l.mask_source_id = None;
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

/// Render a document-sized 0..1 weight plane from a layer's mask or alpha
/// channel — mirrors `greyPlane` in `src/render-view.ts`.
fn mask_weight_plane(m: &Value, root: &Path, spec: &Value, cw: usize, ch: usize) -> Vec<f32> {
    let id = spec.get("layer").and_then(|v| v.as_str()).unwrap_or_else(|| fail("toneBands: mask.layer required"));
    let layers = m.get("layers").and_then(|v| v.as_array()).unwrap_or_else(|| fail("manifest without layers"));
    let layer = layers
        .iter()
        .find(|l| l.get("id").and_then(|v| v.as_str()) == Some(id))
        .unwrap_or_else(|| fail(&format!("layer not found: {id}")));
    let channel = spec.get("channel").and_then(|v| v.as_str()).unwrap_or("mask");
    let is_mask = channel == "mask";
    if !is_mask && channel != "alpha" {
        fail(&format!("render view: unknown channel \"{channel}\""));
    }
    if layer.get("transform").and_then(|t| t.get("rotation")).and_then(|v| v.as_f64()).unwrap_or(0.0) != 0.0 {
        fail(&format!("render view: the channel view of \"{id}\" refuses a rotated layer (rotation must be 0)"));
    }
    let mask_obj = layer.get("mask").filter(|v| v.is_object());
    let file = if is_mask {
        mask_obj.and_then(|mk| mk.get("file")).and_then(|v| v.as_str())
    } else {
        layer.get("imageFile").and_then(|v| v.as_str())
    };
    let file = file.unwrap_or_else(|| {
        if is_mask {
            fail(&format!("render view: layer \"{id}\" has no mask"))
        } else {
            fail(&format!("render view: layer \"{id}\" has no pixels — \"alpha\" needs an image layer"))
        }
    });
    let img = crate::decode_image_cached(&safe_join(root, file), file);
    let unlinked = is_mask
        && mask_obj.and_then(|mk| mk.get("maskLinked")).and_then(|v| v.as_bool()) == Some(false)
        && mask_obj.and_then(|mk| mk.get("maskPlacement")).is_some();
    let (rx, ry, rw, rh) = if unlinked {
        let mp = mask_obj.unwrap().get("maskPlacement").unwrap();
        let g = |k: &str| mp.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
        (g("x"), g("y"), g("width"), g("height"))
    } else {
        let t = layer.get("transform");
        (
            t.and_then(|t| t.get("x")).and_then(|v| v.as_f64()).unwrap_or(0.0),
            t.and_then(|t| t.get("y")).and_then(|v| v.as_f64()).unwrap_or(0.0),
            t.and_then(|t| t.get("width")).and_then(|v| v.as_f64()).unwrap_or(img.w as f64),
            t.and_then(|t| t.get("height")).and_then(|v| v.as_f64()).unwrap_or(img.h as f64),
        )
    };
    let dw = js_round(rw).max(1.0) as u32;
    let dh = js_round(rh).max(1.0) as u32;
    let placed: Rgba = if dw != img.w || dh != img.h {
        resample_high(&img, dw, dh)
    } else {
        let mut px = img.px.clone();
        for p in px.chunks_exact_mut(4) {
            let a = p[3];
            p[0] = sk_p(p[0], a);
            p[1] = sk_p(p[1], a);
            p[2] = sk_p(p[2], a);
        }
        Rgba { w: img.w, h: img.h, px }
    };
    let dx = js_round(rx) as i64;
    let dy = js_round(ry) as i64;
    let mut weight = vec![0f32; cw * ch];
    let x0 = dx.max(0);
    let y0 = dy.max(0);
    let x1 = (dx + placed.w as i64).min(cw as i64);
    let y1 = (dy + placed.h as i64).min(ch as i64);
    if x1 > x0 && y1 > y0 {
        for y in y0..y1 {
            let sy = (y - dy) as usize;
            let row_w = y as usize * cw;
            for x in x0..x1 {
                let sx = (x - dx) as usize;
                let si = (sy * placed.w as usize + sx) * 4;
                let a = placed.px[si + 3];
                let byte = if is_mask { sk_u(a, placed.px[si]) } else { a };
                weight[row_w + x as usize] = byte as f32 / 255.0;
            }
        }
    }
    weight
}

fn find_layer_idx(m: &Value, id: &str) -> usize {
    m.get("layers")
        .and_then(|v| v.as_array())
        .and_then(|ls| ls.iter().position(|l| l.get("id").and_then(|v| v.as_str()) == Some(id)))
        .unwrap_or_else(|| fail(&format!("layer not found: {id}")))
}

pub fn op_tone_bands(m: &mut Value, root: &Path, op: &Value) {
    let source = op.get("source").and_then(|v| v.as_str()).unwrap_or_else(|| fail("toneBands: source required"));
    let op_id = op.get("id").and_then(|v| v.as_str()).unwrap_or_else(|| fail("toneBands: id required"));
    let src_idx = find_layer_idx(m, source);
    let (src_id, src_name) = {
        let src = &m["layers"][src_idx];
        let kind = src.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let has_file = src.get("imageFile").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
        if kind != "image" || !has_file {
            fail(&format!("toneBands: source \"{source}\" must be an image layer"));
        }
        (
            src.get("id").and_then(|v| v.as_str()).unwrap().to_string(),
            src.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()),
        )
    };
    if m["layers"].as_array().unwrap().iter().any(|l| l.get("id").and_then(|v| v.as_str()) == Some(op_id)) {
        fail(&format!("toneBands: duplicate id \"{op_id}\""));
    }

    let given_arr = op.get("levels").and_then(|v| v.as_array());
    let count_val = op.get("bands").and_then(|v| v.as_f64());
    let count: usize = match (count_val, given_arr) {
        (Some(b), None) => {
            if !b.is_finite() || b.fract() != 0.0 || b < 2.0 || b > 12.0 {
                fail("toneBands: bands must be an integer 2..12");
            }
            b as usize
        }
        (Some(b), Some(_)) => b as usize,
        (None, Some(g)) => g.len(),
        (None, None) => 5,
    };
    let blur = op.get("blur").and_then(|v| v.as_f64()).unwrap_or(4.0);
    if !blur.is_finite() || blur < 0.0 || blur > 400.0 {
        fail("toneBands: blur must be 0..400 px");
    }

    let (w, h, rgba) = render_layer_straight(m, root, &src_id);
    let weight = op.get("mask").filter(|v| !v.is_null()).map(|spec| mask_weight_plane(m, root, spec, w, h));

    let field = luma_field(&rgba, w, h, blur);
    let levels: Vec<f64> = if let Some(arr) = given_arr {
        let mut lv = Vec::with_capacity(arr.len());
        for v in arr {
            match v.as_f64() {
                Some(x) if x.is_finite() => lv.push(x),
                _ => fail("toneBands: levels must be 1..12 ascending stops in 0..255"),
            }
        }
        lv
    } else {
        auto_levels(&field, weight.as_deref(), count)
    };
    if levels.is_empty()
        || levels.len() > 12
        || !levels.iter().all(|&v| v.is_finite() && (0.0..=255.0).contains(&v))
        || levels.windows(2).any(|w2| w2[1] <= w2[0])
    {
        fail("toneBands: levels must be 1..12 ascending stops in 0..255");
    }

    let stops = prune_stops(tone_curve(&rgba, &field, weight.as_deref(), &levels), 8.0);
    let mut new_ids = vec![op_id.to_string()];
    for k in 1..stops.len() {
        new_ids.push(format!("{op_id}-t{k}"));
    }
    if let Some(taken) = new_ids.iter().find(|cid| {
        let mask_rel = format!("images/{cid}.mask.png");
        m["layers"].as_array().unwrap().iter().any(|l| {
            l.get("id").and_then(|v| v.as_str()) == Some(cid.as_str())
                || l.get("mask").and_then(|mk| mk.get("file")).and_then(|v| v.as_str()) == Some(mask_rel.as_str())
        })
    }) {
        fail(&format!("toneBands: \"{taken}\" (or its mask file) already belongs to a layer"));
    }

    let above_str = op.get("above").and_then(|v| v.as_str()).map(|s| s.to_string());
    let insert_at = match &above_str {
        Some(a) => find_layer_idx(m, a) + 1,
        None => find_layer_idx(m, &src_id) + 1,
    };

    let write_plane = |rel: &str, plane: &[f32]| -> String {
        let px = gray_plane(plane);
        let path = safe_join(root, rel);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        hygiene::encode_png_kept(root, &path, w as u32, h as u32, &px);
        rel.to_string()
    };

    let title = op
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or(src_name)
        .unwrap_or_else(|| src_id.clone());

    let curve_json: Vec<Value> = stops
        .iter()
        .map(|s| {
            json!({
                "level": s.level,
                "color": [js_round(s.color[0]) as u8, js_round(s.color[1]) as u8, js_round(s.color[2]) as u8],
            })
        })
        .collect();
    let levels_json: Vec<Value> = stops.iter().map(|s| json!(s.level)).collect();
    let clip_flag = op.get("clip").and_then(|v| v.as_bool()).unwrap_or(true);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let make_recipe = |part: &str| -> Value {
        let mut params = Map::new();
        params.insert("source".into(), json!(src_id));
        params.insert("levels".into(), Value::Array(levels_json.clone()));
        params.insert("blur".into(), json!(blur));
        if given_arr.is_none() {
            params.insert("bands".into(), json!(count));
        }
        params.insert("clip".into(), json!(clip_flag));
        if let Some(nm) = op.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            params.insert("name".into(), json!(nm));
        }
        if let Some(ab) = &above_str {
            params.insert("above".into(), json!(ab));
        }
        if let Some(mk) = op.get("mask").filter(|v| !v.is_null()) {
            params.insert("mask".into(), mk.clone());
        }
        params.insert("curve".into(), Value::Array(curve_json.clone()));
        json!({
            "op": "toneBands",
            "part": part,
            "by": "agent",
            "at": now,
            "params": Value::Object(params),
        })
    };

    let make_solid = |id: String, name: String, color: [u8; 3], mask_file: String, clip_to: Option<&str>, part: &str| -> Value {
        let mut obj = Map::new();
        obj.insert("id".into(), json!(id));
        obj.insert("name".into(), json!(name));
        obj.insert("kind".into(), json!("solid"));
        obj.insert("solid".into(), json!({ "color": [color[0], color[1], color[2]] }));
        obj.insert("mask".into(), json!({ "file": mask_file, "enabled": true, "linked": true }));
        if let Some(ct) = clip_to {
            obj.insert("clipTo".into(), json!(ct));
        }
        obj.insert("recipe".into(), make_recipe(part));
        Value::Object(obj)
    };

    let mut made: Vec<Value> = Vec::with_capacity(stops.len());
    let region: Vec<f32> = match &weight {
        Some(wt) => wt.clone(),
        None => vec![1.0f32; w * h],
    };
    let c0 = [
        js_round(stops[0].color[0]) as u8,
        js_round(stops[0].color[1]) as u8,
        js_round(stops[0].color[2]) as u8,
    ];
    let base_mask = write_plane(&format!("images/{op_id}.mask.png"), &region);
    made.push(make_solid(op_id.to_string(), format!("{title}·底色"), c0, base_mask, None, "base"));

    for k in 1..stops.len() {
        let rel = format!("images/{op_id}-t{k}.mask.png");
        let ramp = ramp_mask(&field, stops[k - 1].level, stops[k].level);
        let mask_file = write_plane(&rel, &ramp);
        let ck = [
            js_round(stops[k].color[0]) as u8,
            js_round(stops[k].color[1]) as u8,
            js_round(stops[k].color[2]) as u8,
        ];
        let clip_to = if clip_flag { Some(op_id) } else { None };
        made.push(make_solid(
            format!("{op_id}-t{k}"),
            format!("{title}·色阶{}", js_round(stops[k].level) as i64),
            ck,
            mask_file,
            clip_to,
            &format!("tone {k}"),
        ));
    }

    let layers = m.get_mut("layers").and_then(|v| v.as_array_mut()).unwrap();
    for (offset, l) in made.into_iter().enumerate() {
        layers.insert(insert_at + offset, l);
    }
    let ver = m.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    if ver < 25 {
        m.as_object_mut().unwrap().insert("version".into(), json!(25));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gray_ramp_measures_exact_stops() {
        let (w, h) = (256usize, 4usize);
        let mut rgba = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let p = (y * w + x) * 4;
                rgba[p] = x as u8;
                rgba[p + 1] = x as u8;
                rgba[p + 2] = x as u8;
                rgba[p + 3] = 255;
            }
        }
        let field = luma_field(&rgba, w, h, 0.0);
        let stops = tone_curve(&rgba, &field, None, &[64.0, 128.0, 192.0]);
        assert_eq!(stops.len(), 3);
        for (s, want) in stops.iter().zip([64.0, 128.0, 192.0]) {
            assert!((s.color[0] - want).abs() < 0.6, "stop {want}: got {}", s.color[0]);
        }
    }

    #[test]
    fn auto_levels_drops_flat_duplicates_and_prune_stops_collapses_same_color() {
        let field = vec![85.0f32; 400];
        let lv = auto_levels(&field, None, 5);
        assert_eq!(lv.len(), 1);
        let pruned = prune_stops(
            vec![
                ToneStop { level: 50.0, color: [100.0, 100.0, 100.0], votes: 100.0 },
                ToneStop { level: 80.0, color: [105.0, 102.0, 99.0], votes: 100.0 },
                ToneStop { level: 160.0, color: [180.0, 170.0, 160.0], votes: 100.0 },
            ],
            8.0,
        );
        assert_eq!(pruned.len(), 2);
        assert_eq!(pruned[0].level, 50.0);
        assert_eq!(pruned[1].level, 160.0);
    }
}
