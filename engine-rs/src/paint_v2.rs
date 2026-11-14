//! strokePath v2 op glue (T10): the `brush`-spec stroke path through the
//! `paint/` engine — points carry stylus channels, the seed protocol
//! (`seed` param or hash of the points), the coverage-with-cap ink model.
//!
//! D1/D2 (docs/dev-plan-2026-11-14.md §6): this is the ONE new-engine op
//! path; the legacy `tool: "brush"` density semantics never change. The
//! TS engine refuses `brush`-spec ops loudly (frozen reference).

use serde_json::json;

use crate::paint::surface::{GraySelection, Surface};
use crate::paint::{BrushSettings, StrokePoint, StrokeRenderer};
use crate::paint::rng;

/// Parse the op's `points` into StrokePoint (stylus channels optional;
/// bare `{x, y}` = pressure 1, no tilt). Returns Err(message) on bad input.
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
        let (x, y) = (num("x").ok_or_else(|| format!("strokePath v2: points[{i}].x required"))?, num("y").ok_or_else(|| format!("strokePath v2: points[{i}].y required"))?);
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
/// the same protocol the spec documents (commands without an explicit seed
/// derive it from the stroke), so a journaled op replays bit-identically.
pub fn resolve_seed(op: &serde_json::Value, points: &[StrokePoint]) -> u64 {
    op.get("seed")
        .and_then(|v| v.as_u64())
        .unwrap_or_else(|| rng::seed_from_bytes(format!("{points:?}").as_bytes()))
}

/// The op core: paint one v2 stroke over `px` (straight RGBA8, w·h·4) in
/// layer-local coordinates. `selection` is the grayscale gate per pixel
/// (the interactive brush's selection rule). Returns the damaged rectangle
/// as (x0, y0, x1, y1). Deterministic: same inputs, same pixels.
pub fn stroke_v2_core(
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

/// Layer-record helper: the stroke record appended under `record: true`
/// (format v13 strokes-as-data — the pixels are the rasterization of the
/// recorded strokes).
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint::Rect;

    /// A straight horizontal stroke at full pressure with pressure→size on:
    /// the ink width at the start (low pressure) is smaller than at the end.
    fn paint_line(pressure_start: f32, pressure_end: f32, pressure_size: bool) -> (i32, i32, i32, i32) {
        let mut px = vec![0u8; 200 * 100 * 4];
        let mut brush = BrushSettings { size: 30.0, hardness: 1.0, spacing: 0.02, ..Default::default() };
        brush.pressure_size = pressure_size;
        brush.pressure_opacity = false;
        brush.shape_dynamics.enabled = false;
        let points = vec![
            StrokePoint::new(20.0, 50.0, pressure_start),
            StrokePoint::new(180.0, 50.0, pressure_end),
        ];
        stroke_v2_core(&mut px, 200, 100, &brush, &points, None)
    }

    fn ink_width_at(px: &[u8], x: i32) -> i32 {
        let mut top: Option<i32> = None;
        let mut bottom: Option<i32> = None;
        for y in 0..100i32 {
            let a = px[((y as usize) * 200 + x as usize) * 4 + 3];
            if a > 40 {
                if top.is_none() {
                    top = Some(y);
                }
                bottom = Some(y);
            }
        }
        match (top, bottom) {
            (Some(t), Some(b)) => b - t + 1,
            _ => 0,
        }
    }

    #[test]
    fn pressure_drives_the_ink_width() {
        // Item 1, the probe: the same stroke, pressure 0.2 → 1.0 — the ink
        // width grows along it (the density-era engine could not do this).
        let (x0, _y0, x1, _y1) = paint_line(1.0, 1.0, true);
        assert!(x0 <= 20 && x1 >= 180, "the stroke spans its path");
        let (px_start, px_end) = {
            let mut px = vec![0u8; 200 * 100 * 4];
            let mut brush = BrushSettings { size: 30.0, hardness: 1.0, spacing: 0.02, ..Default::default() };
            brush.pressure_size = true;
            let points = vec![StrokePoint::new(20.0, 50.0, 0.15), StrokePoint::new(180.0, 50.0, 1.0)];
            stroke_v2_core(&mut px, 200, 100, &brush, &points, None);
            (ink_width_at(&px, 30), ink_width_at(&px, 170))
        };
        assert!(px_end > px_start + 4, "pressure widens the ink: start {px_start} end {px_end}");
        let _ = paint_line(0.5, 0.5, true);
    }

    #[test]
    fn flow_builds_up_toward_the_stroke_opacity_and_opacity_caps_it() {
        // Items 10: flow ≠ opacity. Two crossing passes of a 10 % flow
        // airbrush accumulate past any single dab's 10 %; the whole stroke
        // stays capped at opacity 0.35.
        let mut px = vec![0u8; 200 * 100 * 4];
        let mut brush = BrushSettings { size: 60.0, hardness: 0.0, flow: 0.1, spacing: 0.1, opacity: 0.35, ..Default::default() };
        brush.build_up = false;
        let points = vec![
            StrokePoint::new(30.0, 50.0, 1.0),
            StrokePoint::new(170.0, 50.0, 1.0),
            StrokePoint::new(30.0, 50.0, 1.0),
        ];
        stroke_v2_core(&mut px, 200, 100, &brush, &points, None);
        let a = px[((50 * 200 + 100) * 4 + 3) as usize] as f32 / 255.0;
        assert!(a > 0.10, "passes accumulate past one dab's flow: {a}");
        assert!(a <= 0.36, "the stroke opacity caps the build-up: {a}");
    }

    #[test]
    fn replay_is_bit_identical_and_chunking_invariant() {
        // Items 36–38's gate: the same stroke record re-paints to the same
        // pixels; feeding the points in any chunking gives the same dabs.
        let paint = |chunk: usize| {
            let mut px = vec![0u8; 200 * 100 * 4];
            let mut brush = BrushSettings { size: 24.0, hardness: 0.5, spacing: 0.1, ..Default::default() };
            brush.scattering.enabled = true;
            brush.scattering.scatter.jitter = 0.5;
            brush.seed = 42;
            let pts: Vec<StrokePoint> = (0..30)
                .map(|i| {
                    let t = f64::from(i);
                    StrokePoint::new(20.0 + t * 5.0, 50.0 + (t * 0.6).sin() * 20.0, 0.4 + 0.6 * ((t * 0.4).sin().abs() as f32))
                })
                .collect();
            let mut r = StrokeRenderer::new(&brush, Some(3), 1.0);
            for c in pts.chunks(chunk) {
                r.push(c);
            }
            r.finish();
            let mut surf = Surface { w: 200, h: 100, buf: px };
            let pre = surf.clone();
            r.composite(&pre, &mut surf, None, false, true);
            surf.buf
        };
        let whole = paint(1000);
        for chunk in [1, 3, 7] {
            assert_eq!(paint(chunk), whole, "chunk {chunk}");
        }
    }

    #[test]
    fn seed_changes_the_scatter_and_the_protocol_hashes_points() {
        let paint = |seed: Option<u64>| {
            let mut px = vec![0u8; 200 * 100 * 4];
            let mut brush = BrushSettings { size: 20.0, hardness: 1.0, spacing: 0.5, ..Default::default() };
            brush.scattering.enabled = true;
            brush.scattering.scatter.jitter = 1.0;
            if let Some(s) = seed {
                brush.seed = s;
            }
            let points = vec![StrokePoint::new(40.0, 50.0, 1.0), StrokePoint::new(160.0, 50.0, 1.0)];
            stroke_v2_core(&mut px, 200, 100, &brush, &points, None);
            px
        };
        let a = paint(Some(1));
        let b = paint(Some(2));
        assert_ne!(a, b, "different seeds scatter differently");
        let c = paint(None);
        let d = paint(None);
        assert_eq!(c, d, "no seed = deterministic (hash of the points)");
        // The protocol: resolve_seed = param, else a stable hash of the points.
        let pts = vec![StrokePoint::new(1.0, 2.0, 1.0)];
        let mut op = serde_json::json!({});
        assert_eq!(resolve_seed(&op, &pts), resolve_seed(&op, &pts));
        op = serde_json::json!({ "seed": 7u64 });
        assert_eq!(resolve_seed(&op, &pts), 7);
    }

    #[test]
    fn selection_gates_the_paint_per_pixel() {
        let mut px = vec![0u8; 100 * 100 * 4];
        let mut sel = GraySelection::new(100, 100);
        sel.fill_rect(Rect::new(0, 0, 50, 100), &[1.0]);
        let brush = BrushSettings { size: 20.0, hardness: 1.0, ..Default::default() };
        let points = vec![StrokePoint::new(10.0, 50.0, 1.0), StrokePoint::new(90.0, 50.0, 1.0)];
        stroke_v2_core(&mut px, 100, 100, &brush, &points, Some(&sel));
        assert!(px[((50 * 100 + 25) * 4 + 3) as usize] > 200, "inside the selection painted");
        assert_eq!(px[((50 * 100 + 75) * 4 + 3) as usize], 0, "outside the selection untouched");
    }

    #[test]
    fn parse_points_validates_and_defaults_to_mouse() {
        let ok = parse_points(&serde_json::json!([
            { "x": 1.0, "y": 2.0 },
            { "x": 3.0, "y": 4.0, "pressure": 0.5, "tiltX": 30, "wheel": 0.5, "timeMs": 90 }
        ]))
        .unwrap();
        assert_eq!(ok[0].pressure, 1.0, "bare points default to the mouse");
        assert_eq!((ok[1].pressure, ok[1].tilt_x, ok[1].wheel, ok[1].time), (0.5, 30.0, 0.5, 90.0));
        assert!(parse_points(&serde_json::json!([])).is_err());
        assert!(parse_points(&serde_json::json!([{ "x": 1.0 }])).is_err());
        assert!(parse_points(&serde_json::json!([{ "x": "a", "y": 2.0 }])).is_err());
        assert!(parse_points(&serde_json::json!([{ "x": f64::NAN, "y": 2.0 }])).is_err());
        assert!(parse_points(&serde_json::json!([{ "x": 1.0, "y": 2.0, "pressure": 1.5 }])).is_err());
    }

    #[test]
    fn stroke_record_round_trips_the_brush_and_points() {
        let brush = BrushSettings { size: 44.0, ..Default::default() };
        let pts = vec![StrokePoint::new(3.0, 4.0, 0.75)];
        let rec = stroke_record(&brush, &pts, 99);
        assert_eq!(rec["seed"], 99);
        assert_eq!(rec["points"][0]["pressure"], 0.75);
        assert_eq!(rec["brush"]["size"], 44.0);
        // The record re-deserialises onto the model (replay's input shape).
        let back: BrushSettings = serde_json::from_value(rec["brush"].clone()).unwrap();
        assert_eq!(back.size, 44.0);
        let back_pts: Vec<StrokePoint> = serde_json::from_value(rec["points"].clone()).unwrap();
        assert_eq!(back_pts[0], pts[0]);
    }
}
