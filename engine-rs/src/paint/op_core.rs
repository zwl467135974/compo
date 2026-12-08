//! The v2 op core (T10/T11): parse the `points` JSON and paint one stroke
//! over a straight RGBA8 buffer — shared verbatim by the native op glue
//! (`paint_v2.rs`), the wasm shell (`wasm_lib.rs`) and the probe tests, so
//! all three run the same deterministic walk.

use serde_json::json;

use super::surface::{GraySelection, Surface};
use super::mixer::{MixerState, MixerSettings};
use super::brush::PatternStyle;
use super::symmetry::{PresetSymmetry, SymmetryMode};
use super::{BrushSettings, Rect, Stroke, StrokePoint, StrokeRenderer};

/// Parse the op's `points` into StrokePoint (stylus channels optional; bare
/// `{x, y}` = pressure 1, no tilt). Returns Err(message) on bad input.
pub fn parse_points(points: &serde_json::Value) -> Result<Vec<StrokePoint>, String> {
    let arr = points
        .as_array()
        .ok_or_else(|| "strokePath v2: points must be an array of {x, y, ...}".to_string())?;
    if arr.is_empty() {
        return Err("strokePath v2: needs points".to_string());
    }
    let mut out = Vec::with_capacity(arr.len());
    for (i, p) in arr.iter().enumerate() {
        let obj = p.as_object().ok_or_else(|| format!("strokePath v2: points[{i}] must be an object"))?;
        let num = |k: &str| obj.get(k).and_then(|v| v.as_f64());
        let (x, y) = (
            num("x").ok_or_else(|| format!("strokePath v2: points[{i}].x required"))?,
            num("y").ok_or_else(|| format!("strokePath v2: points[{i}].y required"))?,
        );
        if !x.is_finite() || !y.is_finite() {
            return Err(format!("strokePath v2: points[{i}] has a non-finite coordinate"));
        }
        let f32n = |k: &str| num(k).map(|v| v as f32);
        let pressure = f32n("pressure").unwrap_or(1.0);
        if !(0.0..=1.0).contains(&pressure) {
            return Err(format!("strokePath v2: points[{i}].pressure must be 0..1"));
        }
        out.push(StrokePoint {
            x,
            y,
            pressure,
            tilt_x: f32n("tiltX").unwrap_or(0.0).clamp(-90.0, 90.0),
            tilt_y: f32n("tiltY").unwrap_or(0.0).clamp(-90.0, 90.0),
            rotation: f32n("rotation").unwrap_or(0.0).rem_euclid(360.0),
            wheel: f32n("wheel").unwrap_or(1.0).clamp(0.0, 1.0),
            time: num("timeMs").unwrap_or(unstamped_time(i)),
        });
    }
    Ok(out)
}

/// The stroke time of the point at `index` when the input carries none: one
/// smoothing step a point, the first at 0.
pub fn unstamped_time(index: usize) -> f64 {
    index as f64 * super::dynamics::SMOOTHING_STEP_MS
}

/// Give the points of a live entry the times [`parse_points`] reads into the
/// same input: a point at 0 takes the time of its place in the stroke. The
/// live entry reads its points by serde, where a missing time and a `0` are
/// one value; the op entry has the key to go by. `fed` is how many points the
/// stroke had before this batch; the return is the new count. Without this a
/// stroke fed with no timestamps read 0.1 ms a point live (the clamp floor)
/// and 16 ms replayed, and what the time readers do — One-Euro's speed,
/// airbrush build-up, speed spacing — painted live another stroke than its
/// record replayed to.
pub fn stamp_times(pts: &mut [StrokePoint], fed: usize) -> usize {
    for (j, p) in pts.iter_mut().enumerate() {
        if p.time == 0.0 && fed + j > 0 {
            p.time = unstamped_time(fed + j);
        }
    }
    fed + pts.len()
}

/// The stroke's seed: the `seed` param, else a hash of the points bytes —
/// the same protocol the spec documents, so a journaled op replays
/// bit-identically.
pub fn resolve_seed(op: &serde_json::Value, points: &[StrokePoint]) -> u64 {
    op.get("seed")
        .and_then(|v| v.as_u64())
        .unwrap_or_else(|| super::rng::seed_from_bytes(format!("{points:?}").as_bytes()))
}

/// 画布纹理通道 (T17 slice 2, self-built): per-stroke grain — the deposited
/// ink's strength modulates by a seamless procedural pattern, so the stroke
/// picks up canvas tooth (PS's canvas-texture painting, as a stroke channel
/// rather than a brush-tip setting).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GrainSpec {
    pub style: PatternStyle,
    pub size: u32,
    pub seed: u32,
    /// 0..1 — how strongly the grain modulates the deposited alpha.
    pub depth: f32,
}

/// Parse the op's optional `grain`: absent/null → None; else
/// `{ style?, size?, seed?, depth }` with depth required in 0..1.
pub fn parse_grain(v: Option<&serde_json::Value>) -> Result<Option<GrainSpec>, String> {
    let Some(v) = v else { return Ok(None) };
    if v.is_null() {
        return Ok(None);
    }
    let obj = v.as_object().ok_or_else(|| "strokePath v2: grain must be an object".to_string())?;
    let style = match obj.get("style").and_then(|q| q.as_str()) {
        None | Some("noise") => PatternStyle::Noise,
        Some("canvas") => PatternStyle::Canvas,
        Some("paper") => PatternStyle::Paper,
        Some("dots") => PatternStyle::Dots,
        Some(other) => return Err(format!("strokePath v2: grain.style must be noise/canvas/paper/dots, got {other:?}")),
    };
    let size = obj.get("size").and_then(|q| q.as_u64()).unwrap_or(128).clamp(8, 1024) as u32;
    let seed = obj.get("seed").and_then(|q| q.as_u64()).unwrap_or(1) as u32;
    let depth = obj
        .get("depth")
        .and_then(|q| q.as_f64())
        .ok_or_else(|| "strokePath v2: grain.depth (0..1) required when grain is set".to_string())?;
    if !(0.0..=1.0).contains(&depth) || !depth.is_finite() {
        return Err("strokePath v2: grain.depth must be 0..1".to_string());
    }
    Ok(Some(GrainSpec { style, size, seed, depth: depth as f32 }))
}

/// The grain as the engine paints under it: a per-pixel factor on what the
/// stroke deposits — `1 − depth + depth × pattern`, the pattern seamless over
/// the plane — multiplied into the selection's gate, so it reaches only the
/// ink: what the raster already held stays as it was, the eraser erases by
/// it, and on a mask (an opaque gray plane whose luma is read, never its
/// alpha) the texture shows as luma.
fn grain_gate(selection: Option<&GraySelection>, grain: &GrainSpec, w: i32, h: i32) -> GraySelection {
    let img = super::procedural::pattern(grain.style, grain.size, grain.seed);
    let (n, rows) = (img.width.max(1), img.height.max(1));
    let depth = grain.depth.clamp(0.0, 1.0) as f32;
    // one period of the factor; the plane tiles it
    let tile: Vec<f32> = img.data.iter().map(|&v| (1.0 - depth + depth * v).clamp(0.0, 1.0)).collect();
    let (uw, uh) = (w.max(0) as usize, h.max(0) as usize);
    let mut buf = vec![0.0f32; uw * uh];
    for y in 0..uh {
        let row = &mut buf[y * uw..y * uw + uw];
        let from = &tile[(y % rows) * n..(y % rows + 1) * n];
        // one period, then the written part of the row doubles until it is full
        let head = n.min(uw);
        row[..head].copy_from_slice(&from[..head]);
        let mut filled = head;
        while filled < uw {
            let take = filled.min(uw - filled);
            row.copy_within(0..take, filled);
            filled += take;
        }
    }
    let mut gate = GraySelection { w, h, buf };
    if let Some(sel) = selection {
        // the selection as its own readers read it: the plane's own size is one
        // multiply per pixel, another size gates what it covers and is 1 beyond
        if sel.w == w && sel.h == h && sel.buf.len() == gate.buf.len() {
            for (g, s) in gate.buf.iter_mut().zip(sel.buf.iter()) {
                *g *= s;
            }
        } else {
            for y in 0..uh {
                for x in 0..uw {
                    gate.buf[y * uw + x] *= sel.sample(x as i32, y as i32);
                }
            }
        }
    }
    gate
}

/// Paint one v2 stroke over `px` (straight RGBA8, w·h·4) in layer-local
/// coordinates. `selection` is the grayscale gate per pixel. Returns the
/// damaged rect (x0, y0, x1, y1). Deterministic.
pub fn stroke_core(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
) -> (i32, i32, i32, i32) {
    stroke_core_sym(px, w, h, brush, points, selection, None, false, None)
}

/// Parse the op's optional `symmetry` (paint symmetry — T13): absent/null →
/// None; `{ mode: "vertical"|"horizontal"|"dual"|"diagonal", center: [x, y],
/// rotation?: degrees }` → the geometry. `center` lives in the same frame as
/// `points` (layer-local; the caller maps it like the points).
pub fn parse_symmetry(v: Option<&serde_json::Value>) -> Result<Option<PresetSymmetry>, String> {
    let Some(v) = v else { return Ok(None) };
    if v.is_null() {
        return Ok(None);
    }
    let obj = v.as_object().ok_or_else(|| "strokePath v2: symmetry must be an object".to_string())?;
    let mode = obj
        .get("mode")
        .and_then(|m| m.as_str())
        .ok_or_else(|| "strokePath v2: symmetry.mode must be a string".to_string())?;
    let mode = SymmetryMode::from_id(mode).ok_or_else(|| {
        format!("strokePath v2: symmetry.mode must be one of vertical/horizontal/dual/diagonal, got {mode:?}")
    })?;
    let c = obj
        .get("center")
        .and_then(|c| c.as_array())
        .ok_or_else(|| "strokePath v2: symmetry.center must be [x, y]".to_string())?;
    let cx = c.get(0).and_then(|v| v.as_f64()).ok_or_else(|| "strokePath v2: symmetry.center[0] required".to_string())?;
    let cy = c.get(1).and_then(|v| v.as_f64()).ok_or_else(|| "strokePath v2: symmetry.center[1] required".to_string())?;
    let rotation = obj.get("rotation").and_then(|r| r.as_f64()).unwrap_or(0.0);
    PresetSymmetry::new(mode, [cx, cy], rotation)
        .ok_or_else(|| "strokePath v2: symmetry center/rotation must be finite (|center| ≤ 1e6)".to_string())
        .map(Some)
}

/// [`stroke_core`] with paint symmetry (T13): the stroke plus its mirror
/// passes composite as ONE opacity ceiling (`composite_union_many`), so
/// overlapping dabs on the axis never double-darken — the spec's symmetry
/// rule. All passes share the brush (and its seed), each pass renders the
/// same deterministic walk over its reflected points.
pub fn stroke_core_sym(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
    symmetry: Option<&PresetSymmetry>,
    lock_transparency: bool,
    grain: Option<&GrainSpec>,
) -> (i32, i32, i32, i32) {
    // the grain is a second gate: every composite below reads it as it reads
    // the selection, so each pipeline (the plain stroke, the symmetry union,
    // the mixer) takes it without a path of its own
    let gate = grain.map(|g| grain_gate(selection, g, w, h));
    let selection = gate.as_ref().or(selection);
    let Some(sym) = symmetry else {
        // No buffer copy for the stroke (T19 perf, then the clone went too):
        // px's heap moves into `surf` (mem::take) and the result moves back
        // into px at the end — the caller's Vec identity returns — and the
        // composite reads each tile's pre-stroke pixels off `surf` itself,
        // before it writes that tile. A clone of the whole surface per stroke
        // was most of a replay's time at a picture's size.
        let mut surf = Surface { w, h, buf: std::mem::take(px) };
        // 混色笔 (T17): the mixer brush takes the reservoir path instead of
        // the coverage composite. Per-stroke determinism: the reservoir
        // STARTS loaded with the stroke colour (自动载入 semantics) — the
        // cross-stroke reservoir carry is session tool state and cannot
        // replay, so it is not modelled here (documented deviation).
        if brush.mixer.enabled {
            let mut state = MixerState::default();
            state.load(brush.color);
            let mut mixer = MixerSettings::clone(&brush.mixer);
            mixer.enabled = true;
            mixer.load_after_stroke = true;
            let stroke = Stroke { brush: brush.clone(), points: points.to_vec() };
            let pre = surf.clone();
            let dmg = match super::mixer::apply_mixer_stroke(&mut surf, None, &stroke, &mixer, &mut state, selection, lock_transparency) {
                Ok(r) => r,
                // over the stroke budget: the full canvas is the honest
                // conservative damage (the mixer's own budget guard fired)
                Err(_) => Rect { x0: 0, y0: 0, x1: w, y1: h },
            };
            *px = std::mem::take(&mut surf.buf);
            return (dmg.x0, dmg.y0, dmg.x1, dmg.y1);
        }
        let mut r = StrokeRenderer::new(brush, Some(3), 1.0);
        r.push(points);
        r.finish();
        let dmg = r.composite_onto_self(&mut surf, selection, lock_transparency);
        *px = std::mem::take(&mut surf.buf);
        return (dmg.x0, dmg.y0, dmg.x1, dmg.y1);
    };
    let mut surf = Surface { w, h, buf: std::mem::take(px) };
    let mut passes: Vec<StrokeRenderer> = Vec::with_capacity(sym.mirror_count() + 1);
    let mut make_pass = |pts: Vec<StrokePoint>| {
        let mut r = StrokeRenderer::new(brush, Some(3), 1.0);
        r.push(&pts);
        r.finish();
        passes.push(r);
    };
    make_pass(points.to_vec());
    for mirror in sym.reflected_passes(points) {
        make_pass(mirror);
    }
    let dmg = passes[0].composite_union_onto_self(passes[1..].iter(), &mut surf, selection, lock_transparency);
    *px = std::mem::take(&mut surf.buf);
    (dmg.x0, dmg.y0, dmg.x1, dmg.y1)
}

/// The stroke record appended under `record: true` (format v13). The
/// symmetry config rides along when the stroke was painted with it — a
/// replay without it would render only one side — and so does the context
/// (format v27): a record that carries the lock or the selection is replayed
/// under them by a reader that passes none of its own.
pub fn stroke_record(
    brush: &BrushSettings,
    points: &[StrokePoint],
    seed: u64,
    symmetry: Option<&PresetSymmetry>,
    lock_alpha: bool,
    selection: Option<&GraySelection>,
) -> Result<serde_json::Value, String> {
    let points: Vec<serde_json::Value> = points
        .iter()
        .map(|p| {
            json!({
                "x": p.x, "y": p.y, "pressure": p.pressure,
                "tiltX": p.tilt_x, "tiltY": p.tilt_y,
                "rotation": p.rotation, "wheel": p.wheel, "timeMs": p.time,
            })
        })
        .collect();
    let brush = serde_json::to_value(brush).unwrap_or_else(|_| json!({}));
    let mut rec = json!({ "brush": brush, "points": points, "seed": seed });
    if let Some(sym) = symmetry {
        rec["symmetry"] = json!({
            "mode": sym.mode.id(),
            "center": [sym.center[0], sym.center[1]],
            "rotation": sym.rotation,
        });
    }
    // the two fields are written only when they applied: a record without a
    // context stays the bytes it always was
    if lock_alpha {
        rec["lockAlpha"] = serde_json::Value::Bool(true);
    }
    if let Some(sel) = selection {
        let plane = crate::paint::stroke_context::to_plane(sel);
        rec["selection"] = crate::paint::stroke_context::selection_json(&plane, sel.w, sel.h)
            .ok_or_else(|| "the selection is too large to record".to_string())?;
    }
    Ok(rec)
}

#[cfg(test)]
mod stamp_tests {
    use super::*;

    #[test]
    fn a_live_entry_stamps_what_the_op_entry_reads() {
        // the op entry: no `timeMs` key, one smoothing step a point
        let op = parse_points(&json!([{ "x": 0.0, "y": 0.0 }, { "x": 10.0, "y": 0.0 }, { "x": 20.0, "y": 0.0 }, { "x": 30.0, "y": 0.0 }])).unwrap();
        let expected: Vec<f64> = op.iter().map(|p| p.time).collect();
        assert_eq!(expected, vec![0.0, 16.0, 32.0, 48.0]);
        // the live entry: the same points as serde reads them (time 0), in batches
        let mut live: Vec<StrokePoint> = [0.0, 10.0, 20.0, 30.0].iter().map(|x| StrokePoint { x: *x, y: 0.0, ..StrokePoint::default() }).collect();
        let mut fed = 0;
        // in batches of two, one and one
        fed = stamp_times(&mut live[0..2], fed);
        fed = stamp_times(&mut live[2..3], fed);
        fed = stamp_times(&mut live[3..], fed);
        assert_eq!(fed, 4, "the count of points fed");
        let got: Vec<f64> = live.iter().map(|p| p.time).collect();
        assert_eq!(got, vec![0.0, 16.0, 32.0, 48.0], "a point per batch boundary keeps its place in the stroke");
    }

    #[test]
    fn a_time_that_is_there_stays() {
        let mut pts = [0.0, 7.5, 15.0].map(|time| StrokePoint { time, ..StrokePoint::default() });
        assert_eq!(stamp_times(&mut pts, 0), 3);
        let got: Vec<f64> = pts.iter().map(|p| p.time).collect();
        assert_eq!(got, vec![0.0, 7.5, 15.0]);
    }
}
