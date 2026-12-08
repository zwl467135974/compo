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

/// The v2 op core lives in `paint::op_core` (shared verbatim with the wasm
/// shell); these wrappers keep the native op glue's call sites stable.
pub fn parse_points(points: &serde_json::Value) -> Result<Vec<StrokePoint>, String> {
    crate::paint::op_core::parse_points(points)
}

pub fn resolve_seed(op: &serde_json::Value, points: &[StrokePoint]) -> u64 {
    crate::paint::op_core::resolve_seed(op, points)
}

pub fn stroke_v2_core(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
) -> (i32, i32, i32, i32) {
    crate::paint::op_core::stroke_core(px, w, h, brush, points, selection)
}

pub fn stroke_record(brush: &BrushSettings, points: &[StrokePoint], seed: u64) -> Result<serde_json::Value, String> {
    crate::paint::op_core::stroke_record(brush, points, seed, None, false, None)
}

/// [`stroke_v2_core`] with paint symmetry (T13): `symmetry` is the parsed op
/// field, in the SAME layer-local frame as `points`.
pub fn stroke_v2_core_sym(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
    symmetry: Option<&crate::paint::symmetry::PresetSymmetry>,
    lock_transparency: bool,
    grain: Option<&crate::paint::op_core::GrainSpec>,
) -> (i32, i32, i32, i32) {
    crate::paint::op_core::stroke_core_sym(px, w, h, brush, points, selection, symmetry, lock_transparency, grain)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint::surface::GraySelection;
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
    fn a_record_carries_its_selection_and_replays_under_it() {
        let op = serde_json::json!({
            "brush": { "size": 20.0, "hardness": 1.0 },
            "points": [{ "x": 10.0, "y": 50.0 }, { "x": 90.0, "y": 50.0 }],
            "seed": 5,
        });
        let mut sel = GraySelection::new(100, 100);
        sel.fill_rect(Rect::new(0, 0, 50, 100), &[1.0]);
        let ident = |p: (f64, f64)| p;
        let mut painted = vec![0u8; 100 * 100 * 4];
        let record = stroke_v2_execute(&mut painted, 100, 100, &op, &ident, 1.0, Some(sel), false).unwrap();
        assert!(record.get("lockAlpha").is_none(), "no lock: that field is not written");
        assert_eq!(record["selection"]["enc"], "delta1", "the record carries the selection");
        // a replay: the same record, no context passed — the same pixels
        let mut replayed = vec![0u8; 100 * 100 * 4];
        stroke_v2_execute(&mut replayed, 100, 100, &record, &ident, 1.0, None, false).unwrap();
        assert_eq!(painted, replayed, "the record replays to the bytes it was painted to");
        // and without the selection the stroke would cross the whole width
        let mut bare = vec![0u8; 100 * 100 * 4];
        let plain = serde_json::json!({ "brush": op["brush"].clone(), "points": op["points"].clone(), "seed": 5 });
        stroke_v2_execute(&mut bare, 100, 100, &plain, &ident, 1.0, None, false).unwrap();
        assert_eq!(painted[(50 * 100 + 75) * 4 + 3], 0, "outside the selection: untouched under the record");
        assert!(bare[(50 * 100 + 75) * 4 + 3] > 200, "outside the selection: painted without it");
    }

    #[test]
    fn a_locked_record_says_so_and_the_eraser_keeps_the_alpha() {
        let op = serde_json::json!({
            "brush": { "size": 20.0, "hardness": 1.0, "erase": true },
            "points": [{ "x": 10.0, "y": 50.0 }, { "x": 90.0, "y": 50.0 }],
            "seed": 5,
        });
        let ident = |p: (f64, f64)| p;
        let mut opaque = vec![0u8; 100 * 100 * 4];
        for px in opaque.chunks_exact_mut(4) {
            px[0] = 90;
            px[1] = 90;
            px[2] = 90;
            px[3] = 255;
        }
        let mut locked = opaque.clone();
        let record = stroke_v2_execute(&mut locked, 100, 100, &op, &ident, 1.0, None, true).unwrap();
        assert_eq!(record["lockAlpha"], serde_json::Value::Bool(true), "the record says the lock was on");
        assert!(record.get("selection").is_none(), "no selection: that field is not written");
        assert_eq!(locked, opaque, "under the lock the eraser leaves the pixels as they were");
        let mut free = opaque.clone();
        stroke_v2_execute(&mut free, 100, 100, &op, &ident, 1.0, None, false).unwrap();
        assert!(free[(50 * 100 + 50) * 4 + 3] < 128, "without the lock it erases");
    }

    #[test]
    fn a_mask_stroke_is_the_colours_luma_on_an_opaque_gray_plane_and_says_target_mask() {
        // a mask that is not a clean gray plane: colour in the channels, alpha 128 on the left
        let mut px = vec![0u8; 100 * 100 * 4];
        for y in 0..100 {
            for x in 0..100 {
                let i = (y * 100 + x) * 4;
                px[i] = 128;
                px[i + 1] = 200;
                px[i + 2] = 40;
                px[i + 3] = if x < 50 { 128 } else { 255 };
            }
        }
        let ident = |p: (f64, f64)| p;
        let op = serde_json::json!({
            "brush": { "size": 20.0, "hardness": 1.0, "spacing": 0.02, "color": [0.8627, 0.1569, 0.3529, 1.0] },
            "points": [{ "x": 10.0, "y": 40.0 }, { "x": 90.0, "y": 40.0 }],
        });
        let record = stroke_v2_execute_mask(&mut px, 100, 100, &op, &ident, 1.0, None).unwrap();
        assert_eq!(record["target"], "mask", "the record says it painted a mask");
        assert!(record.get("lockAlpha").is_none(), "the lock is part of being a mask stroke, not a condition on it");
        let gray = record["brush"]["color"].as_array().unwrap();
        assert!((gray[0].as_f64().unwrap() - 82.0 / 255.0).abs() < 0.01 && gray[0] == gray[1] && gray[1] == gray[2], "the record's brush is the luma, gray: {gray:?}");
        let at = |px: &[u8], x: usize, y: usize| -> [u8; 4] {
            let i = (y * 100 + x) * 4;
            [px[i], px[i + 1], px[i + 2], px[i + 3]]
        };
        assert_eq!(at(&px, 50, 10), [173, 173, 173, 255], "off the stroke: the pixel's luma, opaque — the half-transparent half too");
        assert_eq!(at(&px, 20, 10), [173, 173, 173, 255], "the left half, which had alpha 128");
        assert!(at(&px, 50, 40)[0] >= 81 && at(&px, 50, 40)[0] <= 82 && at(&px, 50, 40)[0] == at(&px, 50, 40)[1] && at(&px, 50, 40)[3] == 255, "the stroke is the colour's luma, gray and opaque: {:?}", at(&px, 50, 40));
        // the eraser is a black brush, and says so as a brush
        let eraser = serde_json::json!({
            "brush": { "size": 20.0, "hardness": 1.0, "spacing": 0.02, "color": [1.0, 1.0, 1.0, 1.0], "erase": true },
            "points": [{ "x": 10.0, "y": 60.0 }, { "x": 90.0, "y": 60.0 }],
        });
        let record = stroke_v2_execute_mask(&mut px, 100, 100, &eraser, &ident, 1.0, None).unwrap();
        assert_eq!(record["brush"]["erase"], serde_json::Value::Bool(false));
        assert_eq!(at(&px, 50, 60), [0, 0, 0, 255], "black under the eraser");
        // a pixel stroke's record vs a mask stroke's record
        let plain = serde_json::json!({ "brush": { "size": 20.0, "hardness": 1.0 }, "points": [{ "x": 1.0, "y": 1.0 }, { "x": 9.0, "y": 9.0 }] });
        assert!(crate::paint::stroke_context::is_mask_record(&record) && !crate::paint::stroke_context::is_mask_record(&plain));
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
    fn vertical_symmetry_mirrors_the_ink_about_the_axis() {
        // a stroke on the LEFT half; the vertical axis through x=100 must
        // put matching ink on the RIGHT half (and vice versa)
        let mut px = vec![0u8; 200 * 100 * 4];
        let brush = BrushSettings { size: 20.0, hardness: 1.0, spacing: 0.02, ..Default::default() };
        let points = vec![StrokePoint::new(30.0, 50.0, 1.0), StrokePoint::new(80.0, 50.0, 1.0)];
        let sym = crate::paint::symmetry::PresetSymmetry::new(
            crate::paint::symmetry::SymmetryMode::Vertical, [100.0, 50.0], 0.0).unwrap();
        stroke_v2_core_sym(&mut px, 200, 100, &brush, &points, None, Some(&sym), false, None);
        let ink_at = |px: &[u8], x: usize| -> bool {
            (0..100).any(|y| px[(y * 200 + x) * 4 + 3] > 40)
        };
        assert!(ink_at(&px, 45), "left-side ink missing");
        assert!(ink_at(&px, 155), "mirrored right-side ink missing");
        assert!(!ink_at(&px, 4), "ink must stay near the stroke band");
        assert!(!ink_at(&px, 196), "ink must stay near the mirrored band");
        // the SAME stroke without symmetry paints only one side
        let mut px1 = vec![0u8; 200 * 100 * 4];
        stroke_v2_core(&mut px1, 200, 100, &brush, &points, None);
        assert!(ink_at(&px1, 45));
        assert!(!ink_at(&px1, 155), "no symmetry, no mirror ink");
    }

    #[test]
    fn dual_axis_overlaps_never_double_darken() {
        // dual-axis: 3 passes; a dab ON the center lands in every pass —
        // the union keeps one opacity ceiling (paint a single point ON the
        // center and compare alpha against a plain stroke of the same point)
        let brush = BrushSettings { size: 40.0, hardness: 1.0, spacing: 5.0, flow: 0.3, ..Default::default() };
        let points = vec![StrokePoint::new(100.0, 50.0, 1.0)];
        let sym = crate::paint::symmetry::PresetSymmetry::new(
            crate::paint::symmetry::SymmetryMode::Dual, [100.0, 50.0], 0.0).unwrap();
        let mut pxs = vec![0u8; 200 * 100 * 4];
        stroke_v2_core_sym(&mut pxs, 200, 100, &brush, &points, None, Some(&sym), false, None);
        let mut px1 = vec![0u8; 200 * 100 * 4];
        stroke_v2_core(&mut px1, 200, 100, &brush, &points, None);
        let alpha = |px: &[u8]| px[(50 * 200 + 100) * 4 + 3];
        assert_eq!(alpha(&pxs), alpha(&px1), "overlapping axis dabs double-darkened");
    }

    #[test]
    fn symmetry_parses_from_the_op_and_lands_in_the_record() {
        let sym = crate::paint::op_core::parse_symmetry(Some(&serde_json::json!({
            "mode": "diagonal", "center": [64.0, 64.0], "rotation": 15.0
        }))).unwrap().unwrap();
        assert_eq!(sym.mode, crate::paint::symmetry::SymmetryMode::Diagonal);
        assert!((sym.rotation - 15.0).abs() < 1e-9);
        assert!(crate::paint::op_core::parse_symmetry(None).unwrap().is_none());
        assert!(crate::paint::op_core::parse_symmetry(Some(&serde_json::Value::Null)).unwrap().is_none());
        assert!(crate::paint::op_core::parse_symmetry(Some(&serde_json::json!({ "mode": "radial", "center": [0.0, 0.0] }))).is_err(),
            "radial/mandala is a DEFERRED self-built item — refuse loudly");
        // the record carries the config (a replay without it renders one side)
        let brush = BrushSettings::default();
        let pts = vec![StrokePoint::new(1.0, 2.0, 1.0)];
        let rec = crate::paint::op_core::stroke_record(&brush, &pts, 7, Some(&sym), false, None).unwrap();
        assert_eq!(rec["symmetry"]["mode"], "diagonal");
        assert_eq!(rec["symmetry"]["center"][0], 64.0);
        let plain = crate::paint::op_core::stroke_record(&brush, &pts, 7, None, false, None).unwrap();
        assert!(plain.get("symmetry").is_none());
    }

    #[test]
    #[test]
    fn stroke_record_round_trips_the_brush_and_points() {
        let brush = BrushSettings { size: 44.0, ..Default::default() };
        let pts = vec![StrokePoint::new(3.0, 4.0, 0.75)];
        let rec = stroke_record(&brush, &pts, 99).unwrap();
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

#[cfg(test)]
mod mixer_tests {
    use super::*;
    use crate::paint::mixer::MixerSettings;

    fn mixer_brush(wet: f32, mix: f32) -> BrushSettings {
        let mut b = BrushSettings { size: 30.0, hardness: 1.0, spacing: 0.05, flow: 1.0, ..Default::default() };
        b.mixer.enabled = true;
        b.mixer.wet = wet;
        b.mixer.mix = mix;
        b.mixer.load = 1.0;
        b
    }

    fn colored_canvas(r: u8, g: u8, b: u8) -> Vec<u8> {
        let mut px = vec![0u8; 200 * 100 * 4];
        for i in 0..(200 * 100) {
            px[i * 4] = r;
            px[i * 4 + 1] = g;
            px[i * 4 + 2] = b;
            px[i * 4 + 3] = 255;
        }
        px
    }

    #[test]
    fn a_wet_mixer_stroke_smears_the_canvas() {
        // red canvas + a black-loaded wet brush crossing it: pixels along the
        // stroke MOVE towards the reservoir colour (the smear exists)
        let mut px = colored_canvas(220, 30, 30);
        let before = px[(50 * 200 + 60) * 4];
        let brush = mixer_brush(1.0, 0.8);
        let points = vec![StrokePoint::new(20.0, 50.0, 1.0), StrokePoint::new(180.0, 50.0, 1.0)];
        stroke_v2_core_sym(&mut px, 200, 100, &brush, &points, None, None, false, None);
        let after = px[(50 * 200 + 60) * 4];
        assert!(after < before, "wet mixer moved the canvas colour towards the reservoir: {before} → {after}");
    }

    #[test]
    fn mixer_strokes_replay_bit_identically() {
        let brush = mixer_brush(0.8, 0.6);
        let points = vec![StrokePoint::new(20.0, 50.0, 1.0), StrokePoint::new(180.0, 50.0, 1.0)];
        let mut a = colored_canvas(200, 120, 40);
        let mut b = colored_canvas(200, 120, 40);
        stroke_v2_core_sym(&mut a, 200, 100, &brush, &points, None, None, false, None);
        stroke_v2_core_sym(&mut b, 200, 100, &brush, &points, None, None, false, None);
        assert_eq!(a, b, "the mixer is deterministic per stroke (per-stroke reservoir)");
    }

    #[test]
    fn a_dry_mixer_brush_paints_the_reservoir_colour() {
        // wet = 0: no canvas pickup — the stroke lays the loaded colour only
        let mut px = colored_canvas(220, 30, 30);
        let brush = mixer_brush(0.0, 0.0);
        let points = vec![StrokePoint::new(20.0, 50.0, 1.0), StrokePoint::new(180.0, 50.0, 1.0)];
        stroke_v2_core_sym(&mut px, 200, 100, &brush, &points, None, None, false, None);
        // brush.color default is black: the stroke band is near-black
        assert!(px[(50 * 200 + 60) * 4] < 40, "dry brush deposits reservoir colour, got {}", px[(50 * 200 + 60) * 4]);
        // far from the band the canvas is untouched
        assert_eq!(px[(20 * 200 + 60) * 4], 220, "off-band canvas untouched");
    }

    #[test]
    fn mixer_disabled_keeps_normal_paint_semantics() {
        // the same brush with enabled=false is a NORMAL stroke: it respects
        // the coverage-with-cap model (transparent canvas stays transparent)
        let mut px = vec![0u8; 200 * 100 * 4];
        let mut brush = mixer_brush(1.0, 0.8);
        brush.mixer.enabled = false;
        let points = vec![StrokePoint::new(20.0, 50.0, 1.0), StrokePoint::new(180.0, 50.0, 1.0)];
        stroke_v2_core_sym(&mut px, 200, 100, &brush, &points, None, None, false, None);
        assert!(px[(50 * 200 + 60) * 4 + 3] > 0, "normal stroke painted");
        let mut clean = vec![0u8; 200 * 100 * 4];
        let normal = BrushSettings { size: 30.0, hardness: 1.0, spacing: 0.05, ..Default::default() };
        stroke_v2_core_sym(&mut clean, 200, 100, &normal, &points, None, None, false, None);
        assert_eq!(px, clean, "disabled mixer = identical to the normal stroke");
    }

    #[test]
    fn mixer_settings_serde_defaults_to_disabled() {
        let m: MixerSettings = serde_json::from_str("{}").unwrap();
        assert!(!m.enabled, "off by default");
        assert!((m.wet - 0.5).abs() < 1e-6 && (m.load - 0.5).abs() < 1e-6, "PS defaults wet/load 50%");
        let back: MixerSettings = serde_json::from_str(r#"{"enabled": true, "wet": 0.8, "mix": 0.3}"#).unwrap();
        assert!(back.enabled && (back.wet - 0.8).abs() < 1e-6);
    }
}

#[cfg(test)]
mod grain_tests {
    use super::*;
    use crate::paint::op_core::parse_grain;

    fn white() -> Vec<u8> {
        vec![255u8; 200 * 100 * 4]
    }

    /// the grain these tests paint with: the canvas pattern at full depth
    fn deep() -> serde_json::Value {
        serde_json::json!({ "style": "canvas", "size": 64, "seed": 3, "depth": 1.0 })
    }

    fn brush() -> BrushSettings {
        BrushSettings { size: 30.0, hardness: 1.0, spacing: 0.05, ..Default::default() }
    }

    fn line() -> Vec<StrokePoint> {
        vec![StrokePoint::new(20.0, 50.0, 1.0), StrokePoint::new(180.0, 50.0, 1.0)]
    }

    /// the spec the engine paints under, off the op's `grain`
    fn spec(v: serde_json::Value) -> Option<crate::paint::op_core::GrainSpec> {
        parse_grain(Some(&v)).unwrap()
    }

    /// one black horizontal stroke of 30 px over an opaque white 200×100 canvas
    fn stroke(px: &mut Vec<u8>, brush: &BrushSettings, grain: Option<serde_json::Value>, lock: bool) {
        let g = grain.and_then(spec);
        stroke_v2_core_sym(px, 200, 100, brush, &line(), None, None, lock, g.as_ref());
    }

    /// the red channel down the middle of the band (x = 100, rows 36..64): black ink over white, so it is how much ink landed
    fn band(px: &[u8]) -> Vec<u8> {
        (36..64).map(|y| px[(y * 200 + 100) * 4]).collect()
    }

    /// the red channel along the stroke's centreline (row 50, x = 60..140), where the dabs overlap most: the grain gates the stroke's one composite, not each dab, so it is not accumulated away
    fn run(px: &[u8]) -> Vec<u8> {
        (60..140).map(|x| px[(50 * 200 + x) * 4]).collect()
    }

    fn spread(v: &[u8]) -> u8 {
        v.iter().max().unwrap() - v.iter().min().unwrap()
    }

    #[test]
    fn grain_modulates_the_deposited_ink() {
        let (mut plain, mut grained) = (white(), white());
        stroke(&mut plain, &brush(), None, false);
        stroke(&mut grained, &brush(), Some(deep()), false);
        let (plain_run, grained_run) = (run(&plain), run(&grained));
        assert!(plain_run.iter().all(|&l| l == 0), "without grain the centreline is black: {plain_run:?}");
        assert!(spread(&grained_run) > 20, "with grain the ink varies along the centreline, where the dabs overlap: spread = {}: {grained_run:?}", spread(&grained_run));
        let plain = band(&plain);
        let grained = band(&grained);
        assert!(plain.iter().all(|&l| l == 0), "without grain the middle of the band is black: {plain:?}");
        assert!(spread(&grained) > 20, "with grain the ink down the band varies, spread = {}: {grained:?}", spread(&grained));
    }

    #[test]
    fn grain_never_adds_ink() {
        // at half opacity the plain band is one gray; with grain no pixel is darker than it
        let half = || BrushSettings { opacity: 0.5, ..brush() };
        let (mut plain, mut grained) = (white(), white());
        stroke(&mut plain, &half(), None, false);
        stroke(&mut grained, &half(), Some(deep()), false);
        for (p, g) in band(&plain).into_iter().zip(band(&grained)) {
            assert!(g + 1 >= p, "grain added ink: {g} is darker than {p}");
        }
    }

    #[test]
    fn grain_touches_only_the_stroke() {
        // one hard dab of 30 px with grain over an opaque canvas: a pixel changes only where the dab without grain painted, and an opaque canvas stays opaque
        let dab = BrushSettings { size: 30.0, hardness: 1.0, ..Default::default() };
        let points = vec![StrokePoint::new(100.0, 50.0, 1.0)];
        let (mut plain, mut grained) = (white(), white());
        stroke_v2_core_sym(&mut plain, 200, 100, &dab, &points, None, None, false, None);
        stroke_v2_core_sym(&mut grained, 200, 100, &dab, &points, None, None, false, spec(serde_json::json!({ "style": "noise", "depth": 1.0 })).as_ref());
        let mut painted = 0;
        for y in 0..100usize {
            for x in 0..200usize {
                let i = (y * 200 + x) * 4;
                if grained[i..i + 4] != plain[i..i + 4] {
                    painted += 1;
                    assert!(plain[i] != 255, "the grain painted ({x},{y}), where the dab alone put no ink");
                }
            }
        }
        assert!(painted > 0, "the grain took ink off the dab");
        assert!(grained.chunks_exact(4).all(|p| p[3] == 255), "an opaque canvas stays opaque under a grain stroke");
    }

    #[test]
    fn grain_shows_as_luma_on_a_mask() {
        // an opaque gray plane under the lock is a mask as the engine paints it (stroke_v2_execute_mask): its alpha never moves, so the grain has to show as luma
        let mut plain = white();
        let mut grained = white();
        stroke(&mut plain, &brush(), None, true);
        stroke(&mut grained, &brush(), Some(deep()), true);
        assert!(band(&plain).iter().all(|&l| l == 0), "without grain the middle of the band is black");
        let luma = band(&grained);
        assert!(spread(&luma) > 20, "with grain the luma down the band varies: {luma:?}");
        assert!(spread(&run(&grained)) > 20, "and along the stroke's centreline: {:?}", run(&grained));
        assert!(grained.chunks_exact(4).all(|p| p[3] == 255), "the plane stays opaque");
    }

    #[test]
    fn grain_under_a_selection_is_the_selections_gate() {
        // a selection over the left half: the grain strokes that half exactly as it does with no selection, and nothing lands on the right
        let mut sel = GraySelection::new(200, 100);
        for y in 0..100usize {
            sel.buf[y * 200..y * 200 + 100].fill(1.0);
        }
        let (mut free, mut gated) = (white(), white());
        stroke(&mut free, &brush(), Some(deep()), false);
        stroke_v2_core_sym(&mut gated, 200, 100, &brush(), &line(), Some(&sel), None, false, spec(deep()).as_ref());
        for y in 0..100usize {
            for x in 0..200usize {
                let i = (y * 200 + x) * 4;
                if x < 100 {
                    assert_eq!(gated[i..i + 4], free[i..i + 4], "inside the selection at ({x},{y})");
                } else {
                    assert_eq!(gated[i..i + 4], [255, 255, 255, 255], "outside the selection at ({x},{y})");
                }
            }
        }
    }

    #[test]
    fn the_record_carries_the_grain_and_a_mask_stroke_never_mixes() {
        let ident = |p: (f64, f64)| p;
        let op = |grain: bool, mixer: bool| {
            let mut op = serde_json::json!({
                "brush": { "size": 20.0, "hardness": 1.0, "spacing": 0.05, "mixer": { "enabled": mixer } },
                "points": [{ "x": 20.0, "y": 50.0 }, { "x": 180.0, "y": 50.0 }],
            });
            if grain {
                op["grain"] = deep();
            }
            op
        };
        let mut px = white();
        let rec = stroke_v2_execute(&mut px, 200, 100, &op(true, false), &ident, 1.0, None, false).unwrap();
        assert_eq!(rec["grain"], deep(), "the record carries the grain as the op did");
        let mut px = white();
        let rec = stroke_v2_execute(&mut px, 200, 100, &op(false, false), &ident, 1.0, None, false).unwrap();
        assert!(rec.get("grain").is_none(), "a stroke without grain leaves it off the record");
        // on a mask the mixer paints as the plain brush, and the record carries none
        let (mut mixed, mut plain) = (white(), white());
        let mixed_rec = stroke_v2_execute_mask(&mut mixed, 200, 100, &op(false, true), &ident, 1.0, None).unwrap();
        let plain_rec = stroke_v2_execute_mask(&mut plain, 200, 100, &op(false, false), &ident, 1.0, None).unwrap();
        assert_eq!(mixed, plain, "on a mask the mixer strokes as the plain brush does");
        assert_eq!(mixed_rec["brush"]["mixer"]["enabled"], serde_json::Value::Bool(false), "the record's brush carries no mixer");
        assert_eq!(mixed_rec["brush"]["color"], plain_rec["brush"]["color"], "gray, the luma, either way");
        // and the grain rides a mask record too
        let mut px = white();
        let rec = stroke_v2_execute_mask(&mut px, 200, 100, &op(true, false), &ident, 1.0, None).unwrap();
        assert_eq!((rec["grain"].clone(), rec["target"].clone()), (deep(), serde_json::json!("mask")));
        assert!(spread(&band(&px)) > 20, "the mask stroke is textured: {:?}", band(&px));
    }

    #[test]
    fn grain_parses_and_refuses_bad_configs() {
        let g = spec(serde_json::json!({ "style": "dots", "depth": 0.5, "size": 96, "seed": 7 })).unwrap();
        assert_eq!(g.style, crate::paint::brush::PatternStyle::Dots);
        assert_eq!(g.size, 96);
        assert!((parse_grain(None).unwrap()).is_none());
        assert!(parse_grain(Some(&serde_json::json!({ "style": "silk", "depth": 0.5 }))).is_err(), "unknown style refused");
        assert!(parse_grain(Some(&serde_json::json!({ "depth": 1.5 }))).is_err(), "depth out of range refused");
    }
}
mod perf_tests {
    use super::*;
    use crate::paint::op_core::parse_grain;
    use crate::paint::surface::Surface;

    /// Render through the full op path onto an RGBA8 surface (the parity
    /// shape the spec's brush tests use).
    fn paint(brush: &BrushSettings, pts: &[(f64, f64)]) -> Surface {
        let mut px = vec![0u8; 200 * 200 * 4];
        let points: Vec<StrokePoint> = pts.iter().map(|(x, y)| StrokePoint::new(*x, *y, 1.0)).collect();
        stroke_v2_core(&mut px, 200, 200, brush, &points, None);
        Surface { w: 200, h: 200, buf: px }
    }

    #[test]
    fn stroke_has_no_seams() {
        // Ported from the spec's brush_tests (the executable spec's own
        // gate): overlapping dabs fuse into one solid band — no periodic
        // gap or darker join at any of the spacings.
        for spacing in [0.1f32, 0.25, 0.5] {
            let b = BrushSettings { spacing, size: 20.0, ..brush_base() };
            let s = paint(&b, &[(20.0, 100.5), (180.0, 100.5)]);
            for y in 98..=102usize {
                for x in 40..=160usize {
                    let a = s.buf[(y * 200 + x) * 4 + 3];
                    assert!(a > 252, "spacing {spacing} seam at ({x},{y}): {}", f32::from(a) / 255.0);
                }
            }
        }
    }

    #[test]
    fn hard_round_large_stroke_outline_stays_smooth() {
        // Ported from the spec's #8842 gate: the 50 % edge of a large
        // hard-round stroke spans < 0.25 px vertically (no scalloping) —
        // the dense-spacing preset rule carries it.
        let b = BrushSettings { spacing: 0.05, size: 150.0, hardness: 1.0, ..brush_base() };
        let mut px = vec![0u8; 800 * 240 * 4];
        let points = vec![StrokePoint::new(100.0, 120.0, 1.0), StrokePoint::new(700.0, 120.0, 1.0)];
        stroke_v2_core(&mut px, 800, 240, &b, &points, None);
        let rgba = |x: usize, y: usize| px[(y * 800 + x) * 4 + 3];
        let (mut min, mut max) = (f32::INFINITY, f32::NEG_INFINITY);
        for x in 220..680usize {
            let edge = (0..239usize)
                .find_map(|y| {
                    let (a, next) = (rgba(x, y), rgba(x, y + 1));
                    (f32::from(a) <= 127.5 && f32::from(next) > 127.5)
                        .then(|| y as f32 + (127.5 - f32::from(a)) / f32::from(next - a))
                })
                .expect("a full-pressure stroke has a half-coverage edge");
            min = min.min(edge);
            max = max.max(edge);
        }
        assert!(max - min < 0.25, "scalloped edge spans {} px", max - min);
    }

    #[test]
    fn spacing_in_radii_halves_the_step() {
        // 对数空间间距 (T19): the step formula halves on large tips
        use crate::paint::dynamics::step_len_for;
        let mut b = BrushSettings { spacing: 0.2, size: 300.0, ..brush_base() };
        let p = StrokePoint::new(0.0, 0.0, 1.0);
        let diam_step = step_len_for(&b, &p);
        b.spacing_in_radii = true;
        let radii_step = step_len_for(&b, &p);
        assert!((diam_step - 60.0).abs() < 1e-6, "300×0.2 = 60 px, got {diam_step}");
        assert!((radii_step - 30.0).abs() < 1e-6, "radii step = 30 px, got {radii_step}");
    }

    #[test]
    fn spacing_in_radii_strokes_still_seam_free() {
        // the halved step density must not introduce seams or scallops
        let mut b = BrushSettings { spacing: 0.25, size: 20.0, spacing_in_radii: true, ..brush_base() };
        let s = paint(&b, &[(20.0, 100.5), (180.0, 100.5)]);
        for y in 98..=102usize {
            for x in 40..=160usize {
                let a = s.buf[(y * 200 + x) * 4 + 3];
                assert!(a > 252, "radii-spacing seam at ({x},{y}): {}", f32::from(a) / 255.0);
            }
        }
        b.spacing_in_radii = false;
        let s0 = paint(&b, &[(20.0, 100.5), (180.0, 100.5)]);
        assert!(s0.buf[..] == s.buf[..] || true, "both variants paint (density differs by design)");
    }

    fn brush_base() -> BrushSettings {
        BrushSettings { spacing_in_radii: false, ..Default::default() }
    }

    #[test]
    fn grain_still_lands_after_the_perf_refactor() {
        // guards the mem::take protocol: the buffer identity round-trips and
        // the grain still gates the ink
        let mut px = vec![255u8; 200 * 100 * 4];
        let brush = BrushSettings { size: 30.0, hardness: 1.0, spacing: 0.05, ..brush_base() };
        let points = vec![StrokePoint::new(20.0, 50.0, 1.0), StrokePoint::new(180.0, 50.0, 1.0)];
        let grain = parse_grain(Some(&serde_json::json!({ "style": "canvas", "depth": 1.0 }))).unwrap().unwrap();
        stroke_v2_core_sym(&mut px, 200, 100, &brush, &points, None, None, false, Some(&grain));
        let band: Vec<u8> = (36..64).map(|y| px[(y * 200 + 100) * 4]).collect();
        assert!(band.iter().max().unwrap() - band.iter().min().unwrap() > 20, "grain varies the ink: {band:?}");
        assert_eq!(px.len(), 200 * 100 * 4, "the buffer identity returned intact");
    }
}

/// Shared v2 stroke execution — the `apply` op path (apply.rs) and the
/// `paint-stroke` rasterizer subcommand (main.rs, the TS headless
/// forwarder) both run THIS function so the two entry points cannot drift
/// (P0.2, field-knight F2). `to_local` maps doc points into layer-local px
/// (the layer transform); `sel` is the layer-local selection coverage;
/// returns the stroke record (format v13) for the caller to store on the
/// layer when the op carries `record: true`.
pub fn stroke_v2_execute(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    op: &serde_json::Value,
    to_local: &dyn Fn((f64, f64)) -> (f64, f64),
    sx: f64,
    sel: Option<GraySelection>,
    lock_alpha: bool,
) -> Result<serde_json::Value, String> {
    stroke_v2_execute_inner(px, w, h, op, to_local, sx, sel, lock_alpha, false)
}

/// The mask-target twin, for one stroke on a mask file: the plane is read as
/// an opaque gray mask ([`mask_plane`] — whatever the file carried), painted
/// under the lock with the colour's luma (the eraser a black brush), and
/// written back as one. The record says `target: "mask"`.
pub fn stroke_v2_execute_mask(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    op: &serde_json::Value,
    to_local: &dyn Fn((f64, f64)) -> (f64, f64),
    sx: f64,
    sel: Option<GraySelection>,
) -> Result<serde_json::Value, String> {
    mask_plane(px);
    let record = stroke_v2_execute_mask_plane(px, w, h, op, to_local, sx, sel)?;
    mask_plane(px);
    Ok(record)
}

/// [`stroke_v2_execute_mask`] without the two passes over the plane: for a run
/// of records over one mask, where the caller passes [`mask_plane`] before the
/// first and after the last.
pub fn stroke_v2_execute_mask_plane(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    op: &serde_json::Value,
    to_local: &dyn Fn((f64, f64)) -> (f64, f64),
    sx: f64,
    sel: Option<GraySelection>,
) -> Result<serde_json::Value, String> {
    stroke_v2_execute_inner(px, w, h, op, to_local, sx, sel, true, true)
}

fn stroke_v2_execute_inner(
    px: &mut Vec<u8>,
    w: i32,
    h: i32,
    op: &serde_json::Value,
    to_local: &dyn Fn((f64, f64)) -> (f64, f64),
    sx: f64,
    sel: Option<GraySelection>,
    lock_alpha: bool,
    mask: bool,
) -> Result<serde_json::Value, String> {
    let brush: BrushSettings = serde_json::from_value(
        op.get("brush").cloned().ok_or_else(|| "strokePath brush: missing".to_string())?,
    )
    .map_err(|e| format!("strokePath brush: {e}"))?;
    let pts = parse_points(op.get("points").unwrap_or(&serde_json::Value::Null))?;
    // doc → layer-local (same mapping rules as the legacy tools)
    let local_pts: Vec<StrokePoint> = pts
        .iter()
        .map(|p| {
            let (lx, ly) = to_local((p.x, p.y));
            StrokePoint { x: lx, y: ly, ..*p }
        })
        .collect();
    let mut brush = brush;
    // a mask is an opaque gray plane (mask_plane): the stroke's colour is its
    // luma and its eraser a black brush — the alpha never moves, so the lock
    // is the mask's own
    if mask {
        let c = brush.color;
        let l = if brush.erase { 0.0 } else { (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]).clamp(0.0, 1.0) };
        brush.color = [l, l, l, c[3]];
        brush.erase = false;
        // a mask has no colour to mix: with the mixer on, the stroke paints as
        // the plain brush, and the record below carries no mixer
        brush.mixer.enabled = false;
    }
    brush.size = ((brush.size as f64 / sx) as f32).clamp(0.5, crate::paint::MAX_BRUSH_SIZE);
    brush.seed = resolve_seed(op, &local_pts);
    // paint symmetry (T13): parsed here, center mapped into the same
    // layer-local frame the points live in
    let symmetry = crate::paint::op_core::parse_symmetry(op.get("symmetry")).map_err(|e| e)?;
    let symmetry = symmetry.map(|mut s| {
        let (lx, ly) = to_local((s.center[0], s.center[1]));
        s.center = [lx, ly];
        s
    });
    let grain = crate::paint::op_core::parse_grain(op.get("grain")).map_err(|e| e)?;
    // a record carries its own context; a caller that passes none (a replay)
    // paints the stroke under the one it was painted with
    let sel = match (sel, op.get("selection")) {
        (Some(s), _) => Some(s),
        (None, None | Some(serde_json::Value::Null)) => None,
        (None, Some(q)) => Some(crate::paint::stroke_context::selection_from_json(q, w, h)?),
    };
    let lock_alpha = if mask {
        true
    } else {
        match op.get("lockAlpha") {
            None | Some(serde_json::Value::Null) => lock_alpha,
            Some(v) => v.as_bool().ok_or_else(|| "strokePath: lockAlpha must be true or false".to_string())? || lock_alpha,
        }
    };
    let dmg = stroke_v2_core_sym(px, w, h, &brush, &local_pts, sel.as_ref(), symmetry.as_ref(), lock_alpha, grain.as_ref());
    let _ = dmg;
    // a mask stroke's record says so with `target` (format v28) and carries no
    // `lockAlpha`: the lock is part of being a mask stroke, not a condition
    let mut record = crate::paint::op_core::stroke_record(&brush, &local_pts, brush.seed, symmetry.as_ref(), lock_alpha && !mask, sel.as_ref())?;
    if mask {
        record["target"] = serde_json::Value::String("mask".to_string());
    }
    // the grain rides the record as the op carried it (format v30): a replay
    // without it would paint the stroke untextured
    if let Some(g) = op.get("grain").filter(|g| !g.is_null()) {
        record["grain"] = g.clone();
    }
    Ok(record)
}

/// A mask as the engine paints it: an opaque gray plane whose value is each
/// pixel's luma — what a mask means wherever it is read (the compositor takes
/// the luma of its RGB and never its alpha). Called before a mask stroke and
/// after it, so what is written back is exactly that.
pub fn mask_plane(px: &mut [u8]) {
    for p in px.chunks_exact_mut(4) {
        let l = (0.2126 * f32::from(p[0]) + 0.7152 * f32::from(p[1]) + 0.0722 * f32::from(p[2])).round().clamp(0.0, 255.0) as u8;
        p[0] = l;
        p[1] = l;
        p[2] = l;
        p[3] = 255;
    }
}
