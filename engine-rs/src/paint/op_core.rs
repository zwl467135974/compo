//! The v2 op core (T10/T11): parse the `points` JSON and paint one stroke
//! over a straight RGBA8 buffer — shared verbatim by the native op glue
//! (`paint_v2.rs`), the wasm shell (`wasm_lib.rs`) and the probe tests, so
//! all three run the same deterministic walk.

use serde_json::json;

use super::surface::{GraySelection, Surface};
use super::{BrushSettings, StrokePoint, StrokeRenderer};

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
    let mut surf = Surface { w, h, buf: px.to_vec() };
    let mut r = StrokeRenderer::new(brush, Some(3), 1.0);
    r.push(points);
    r.finish();
    let pre = surf.clone();
    let dmg = r.composite(&pre, &mut surf, selection, false, true);
    px.copy_from_slice(&surf.buf);
    (dmg.x0, dmg.y0, dmg.x1, dmg.y1)
}

/// The stroke record appended under `record: true` (format v13).
pub fn stroke_record(brush: &BrushSettings, points: &[StrokePoint], seed: u64) -> serde_json::Value {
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
    json!({ "brush": brush, "points": points, "seed": seed })
}
