//! The v12 document timeline — bit-exact mirror of src/timeline.ts
//! (Genesis gap 2). IEEE f64 arithmetic only; the easing table, the pose
//! evaluation (carry-forward per property, hold jumps at arrival), the
//! arc-length path sampler (ops2's shared flatten + f64 cumulative length +
//! linear scan) and the in-place frame application all port formula-for-
//! formula. The cross-engine gate is scripts/timeline-parity.mjs.

use crate::ops2::{flatten_path_anchors, Pt};
use crate::fail;
use serde_json::Value;

pub const EASING_NAMES: [&str; 5] = ["linear", "hold", "easeIn", "easeOut", "easeInOut"];

fn ease(name: &str, u: f64) -> f64 {
    match name {
        "hold" => 0.0,
        "easeIn" => u * u * u,
        "easeOut" => 1.0 - (1.0 - u) * (1.0 - u) * (1.0 - u),
        "easeInOut" => if u < 0.5 {
            4.0 * u * u * u
        } else {
            1.0 - ((-2.0 * u + 2.0) * (-2.0 * u + 2.0) * (-2.0 * u + 2.0)) / 2.0
        },
        _ => u, // linear
    }
}

#[derive(Default, Clone, Copy)]
pub struct Pose {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub rotation: Option<f64>,
    pub opacity: Option<f64>,
}

fn kf_num(k: &Value, key: &str) -> Option<f64> {
    k.get(key).and_then(|v| v.as_f64())
}

/// The pose of one keyframe list at timeline position t — timeline.ts
/// timelinePose, formula for formula.
pub fn timeline_pose(kfs: &[Value], t: f64, sample_path: Option<&dyn Fn(&str, f64) -> Option<(f64, f64)>>) -> Pose {
    let mut pose = Pose::default();
    if kfs.is_empty() {
        return pose;
    }
    let first_t = kfs[0].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let last_t = kfs[kfs.length_minus_1()].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let along_id = kfs.iter().find(|k| k.get("along").is_some()).and_then(|k| k.get("along")).and_then(|v| v.as_str()).map(|s| s.to_string());
    let seg = |t: f64| -> (usize, f64) {
        if t <= first_t {
            return (usize::MAX, 0.0); // before-first sentinel (TS i = -1)
        }
        if t >= last_t {
            return (kfs.len() - 1, 1.0);
        }
        let mut i = 0;
        for k in 0..kfs.len() - 1 {
            let a = kfs[k].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let b = kfs[k + 1].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if a <= t && t < b {
                i = k;
                break;
            }
        }
        let a = kfs[i].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let b = kfs[i + 1].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let span = b - a;
        let raw = if span > 0.0 { (t - a) / span } else { 0.0 };
        let name = kfs[i + 1].get("easing").and_then(|v| v.as_str()).unwrap_or("linear");
        (i, ease(name, raw))
    };
    let mut path_applied = false;
    if let (Some(along), Some(sampler)) = (&along_id, sample_path) {
        let (i, uu) = seg(t);
        let ai = if i == usize::MAX { 0 } else { i };
        let bi = if i == usize::MAX { 0 } else { (i + 1).min(kfs.len() - 1) };
        let a = kfs[ai].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let b = kfs[bi].get("t").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let u = a + (b - a) * uu;
        if let Some((px, py)) = sampler(along, u) {
            pose.x = Some(px);
            pose.y = Some(py);
            path_applied = true;
        }
    }
    if t <= first_t || t >= last_t {
        let k = if t <= first_t { &kfs[0] } else { &kfs[kfs.len() - 1] };
        for (key, slot) in [
            ("x", &mut pose.x), ("y", &mut pose.y), ("width", &mut pose.width),
            ("height", &mut pose.height), ("rotation", &mut pose.rotation), ("opacity", &mut pose.opacity),
        ] {
            let v = kf_num(k, key);
            if let Some(v) = v {
                *slot = Some(v);
            }
        }
        return pose;
    }
    let (i, uu) = seg(t);
    for (key, slot) in [
        ("x", &mut pose.x), ("y", &mut pose.y), ("width", &mut pose.width),
        ("height", &mut pose.height), ("rotation", &mut pose.rotation), ("opacity", &mut pose.opacity),
    ] {
        if path_applied && (key == "x" || key == "y") {
            continue; // the path owns x/y
        }
        let mut a: Option<f64> = None;
        for j in (0..=i).rev() {
            if let Some(v) = kf_num(&kfs[j], key) {
                a = Some(v);
                break;
            }
        }
        let mut b: Option<f64> = None;
        for j in (i + 1)..kfs.len() {
            if let Some(v) = kf_num(&kfs[j], key) {
                b = Some(v);
                break;
            }
        }
        match (a, b) {
            (None, None) => {}
            (None, Some(v)) => *slot = Some(v),
            (Some(v), None) => *slot = Some(v),
            (Some(a), Some(b)) => *slot = Some(a + (b - a) * uu),
        }
    }
    pose
}

trait LengthMinus1 {
    fn length_minus_1(&self) -> usize;
}
impl LengthMinus1 for [Value] {
    fn length_minus_1(&self) -> usize {
        self.len() - 1
    }
}

/// Arc-length sampler over the doc paths — timeline.ts pathSamplerOf.
/// Captures only owned data (the flattened polylines), so the borrow ends
/// when this returns and the caller can mutate the manifest afterwards.
pub fn path_sampler_of(m: &Value) -> impl Fn(&str, f64) -> Option<(f64, f64)> + 'static {
    let paths: Vec<(String, Vec<Pt>, f64)> = m
        .get("paths")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|p| {
                    let id = p.get("id").and_then(|v| v.as_str())?.to_string();
                    let subs = p.get("subpaths").and_then(|v| v.as_array())?;
                    let mut pts: Vec<Pt> = Vec::new();
                    for sp in subs {
                        let anchors = sp.get("points").and_then(|v| v.as_array())?;
                        for q in flatten_path_anchors(anchors) {
                            pts.push(q);
                        }
                    }
                    let mut total = 0.0f64;
                    for i in 1..pts.len() {
                        let dx = pts[i].0 - pts[i - 1].0;
                        let dy = pts[i].1 - pts[i - 1].1;
                        total += (dx * dx + dy * dy).sqrt();
                    }
                    Some((id, pts, total))
                })
                .collect()
        })
        .unwrap_or_default();
    move |id: &str, u: f64| {
        let (_, pts, total) = paths.iter().find(|(pid, _, _)| pid == id)?;
        if pts.len() < 2 || *total <= 0.0 {
            return None;
        }
        let u = u.clamp(0.0, 1.0);
        let mut s = u * *total;
        let mut acc = 0.0f64;
        for i in 1..pts.len() {
            let dx = pts[i].0 - pts[i - 1].0;
            let dy = pts[i].1 - pts[i - 1].1;
            let seg = (dx * dx + dy * dy).sqrt();
            if acc + seg >= s || i == pts.len() - 1 {
                let f = if seg > 0.0 { (s - acc) / seg } else { 0.0 };
                return Some((pts[i - 1].0 + dx * f, pts[i - 1].1 + dy * f));
            }
            acc += seg;
        }
        None
    }
}

/// t of frame k.
pub fn frame_t(m: &Value, k: usize) -> f64 {
    let n = m.get("timeline").and_then(|t| t.get("frameCount")).and_then(|v| v.as_u64()).unwrap_or(1) as usize;
    if n <= 1 {
        0.0
    } else {
        k as f64 / (n - 1) as f64
    }
}

/// v7 frame-swap layers ride the timeline linearly.
pub fn timeline_frame_pick(layer: &Value, t: f64) -> usize {
    let n = layer
        .get("animation")
        .and_then(|a| a.get("frames"))
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(1);
    ((t * (n as f64 - 1.0)).round() as i64).clamp(0, n as i64 - 1) as usize
}

/// Applies frame k's poses into the manifest IN PLACE (main.rs render owns
/// the mutation) — returns the touched layer ids.
pub fn apply_timeline_frame(m: &mut Value, k: usize) -> Vec<String> {
    if m.get("timeline").is_none() {
        return Vec::new();
    }
    let t = frame_t(m, k);
    let sampler = path_sampler_of(m);
    let mut touched = Vec::new();
    let layers = m.get_mut("layers").and_then(|v| v.as_array_mut()).unwrap_or_else(|| fail("manifest layers"));
    for layer in layers.iter_mut() {
        let has_kf = layer.get("keyframes").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
        if !has_kf {
            continue;
        }
        if layer.get("kind").and_then(|v| v.as_str()) != Some("image")
            || layer.get("isGroup").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        let kfs = layer.get("keyframes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let pose = timeline_pose(&kfs, t, Some(&sampler));
        let id = layer.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let lobj = layer.as_object_mut().unwrap();
        // x/y/width/height land on integer pixels — the native render's
        // integer-offset contract (subpixel placement = the recorded
        // resampling frontier). (v+0.5).floor() ≡ JS Math.round, both sides.
        let px = |v: f64| -> f64 { (v + 0.5).floor() };
        if pose.x.is_some() || pose.y.is_some() || pose.width.is_some() || pose.height.is_some() || pose.rotation.is_some() {
            let tr = lobj.entry("transform").or_insert_with(|| Value::Object(serde_json::Map::new()));
            let tobj = tr.as_object_mut().unwrap();
            if let Some(v) = pose.x {
                tobj.insert("x".into(), Value::Number(serde_json::Number::from_f64(px(v)).unwrap_or_else(|| fail("x"))));
            }
            if let Some(v) = pose.y {
                tobj.insert("y".into(), Value::Number(serde_json::Number::from_f64(px(v)).unwrap_or_else(|| fail("y"))));
            }
            if let Some(v) = pose.width {
                tobj.insert("width".into(), Value::Number(serde_json::Number::from_f64(px(v)).unwrap_or_else(|| fail("w"))));
            }
            if let Some(v) = pose.height {
                tobj.insert("height".into(), Value::Number(serde_json::Number::from_f64(px(v)).unwrap_or_else(|| fail("h"))));
            }
            if let Some(v) = pose.rotation {
                tobj.insert("rotation".into(), Value::Number(serde_json::Number::from_f64(v).unwrap_or_else(|| fail("rot"))));
            }
        }
        if let Some(v) = pose.opacity {
            lobj.insert("opacity".into(), Value::Number(serde_json::Number::from_f64(v).unwrap_or_else(|| fail("op"))));
        }
        touched.push(id);
    }
    touched
}
