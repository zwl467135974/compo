//! The v2 op core (T10/T11): parse the `points` JSON and paint one stroke
//! over a straight RGBA8 buffer — shared verbatim by the native op glue
//! (`paint_v2.rs`), the wasm shell (`wasm_lib.rs`) and the probe tests, so
//! all three run the same deterministic walk.

use serde_json::json;

use super::surface::{GraySelection, Surface};
use super::mixer::{MixerState, MixerSettings};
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
            time: num("timeMs").unwrap_or((i as f64) * 16.0),
        });
    }
    Ok(out)
}

/// The stroke's seed: the `seed` param, else a hash of the points bytes —
/// the same protocol the spec documents, so a journaled op replays
/// bit-identically.
pub fn resolve_seed(op: &serde_json::Value, points: &[StrokePoint]) -> u64 {
    op.get("seed")
        .and_then(|v| v.as_u64())
        .unwrap_or_else(|| super::rng::seed_from_bytes(format!("{points:?}").as_bytes()))
}

/// Paint one v2 stroke over `px` (straight RGBA8, w·h·4) in layer-local
/// coordinates. `selection` is the grayscale gate per pixel. Returns the
/// damaged rect (x0, y0, x1, y1). Deterministic.
pub fn stroke_core(
    px: &mut [u8],
    w: i32,
    h: i32,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
) -> (i32, i32, i32, i32) {
    stroke_core_sym(px, w, h, brush, points, selection, None, false)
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
    px: &mut [u8],
    w: i32,
    h: i32,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
    symmetry: Option<&PresetSymmetry>,
    lock_transparency: bool,
) -> (i32, i32, i32, i32) {
    let Some(sym) = symmetry else {
        let mut surf = Surface { w, h, buf: px.to_vec() };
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
            px.copy_from_slice(&surf.buf);
            return (dmg.x0, dmg.y0, dmg.x1, dmg.y1);
        }
        let mut r = StrokeRenderer::new(brush, Some(3), 1.0);
        r.push(points);
        r.finish();
        let pre = surf.clone();
        let dmg = r.composite(&pre, &mut surf, selection, lock_transparency, true);
        px.copy_from_slice(&surf.buf);
        return (dmg.x0, dmg.y0, dmg.x1, dmg.y1);
    };
    let mut surf = Surface { w, h, buf: px.to_vec() };
    let pre = surf.clone();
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
    let dmg = passes[0].composite_union_many(passes[1..].iter(), &pre, &mut surf, selection, lock_transparency);
    px.copy_from_slice(&surf.buf);
    (dmg.x0, dmg.y0, dmg.x1, dmg.y1)
}

/// The stroke record appended under `record: true` (format v13). The
/// symmetry config rides along when the stroke was painted with it — a
/// replay without it would render only one side.
pub fn stroke_record(
    brush: &BrushSettings,
    points: &[StrokePoint],
    seed: u64,
    symmetry: Option<&PresetSymmetry>,
) -> serde_json::Value {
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
    rec
}
