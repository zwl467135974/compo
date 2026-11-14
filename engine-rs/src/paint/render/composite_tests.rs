//! The composite acceptance rows (the spec's lib.rs tests, RGBA8 slice;
//! multi-depth variants wait for a compo multi-depth paint target).
//! MIT/Apache-2.0 spec rows — see NOTICE.md.

use super::*;

fn stroke(points: &[(f64, f64)], size: f32) -> super::super::Stroke {
    super::super::Stroke {
        brush: BrushSettings { size, pressure_size: false, ..Default::default() },
        points: points.iter().map(|&(x, y)| StrokePoint::new(x, y, 1.0)).collect(),
    }
}

#[test]
fn hard_brush_paints_solid_line() {
    let mut s = Surface::new(100, 100);
    let dmg = apply_stroke(&mut s, &stroke(&[(10.0, 10.0), (90.0, 10.0)], 8.0), None, false);
    assert!(dmg.contains(50, 10));
    assert_eq!(s.pixel(50, 10), [0.0, 0.0, 0.0, 1.0]);
    assert_eq!(s.pixel(50, 30)[3], 0.0);
}

#[test]
fn opacity_caps_overlap() {
    let mut s = Surface::new(100, 100);
    let mut st = stroke(&[(10.0, 10.0), (60.0, 10.0), (10.0, 10.0)], 10.0);
    st.brush.opacity = 0.5;
    apply_stroke(&mut s, &st, None, false);
    let a = s.pixel(30, 10)[3];
    assert!((a - 0.5).abs() < 0.02, "{a}");
}

#[test]
fn selection_limits_paint() {
    let mut s = Surface::new(100, 100);
    let mut sel = GraySelection::new(100, 100);
    sel.fill_rect(Rect::new(0, 0, 50, 100), &[1.0]);
    apply_stroke(&mut s, &stroke(&[(10.0, 10.0), (90.0, 10.0)], 8.0), Some(&sel), false);
    assert_eq!(s.pixel(20, 10)[3], 1.0);
    assert_eq!(s.pixel(70, 10)[3], 0.0);
}

#[test]
fn eraser_removes_alpha() {
    let mut s = Surface::new(100, 100);
    s.fill_rect(Rect::new(0, 0, 100, 20), &[1.0, 0.0, 0.0, 1.0]);
    let mut st = stroke(&[(10.0, 10.0), (90.0, 10.0)], 8.0);
    st.brush.erase = true;
    apply_stroke(&mut s, &st, None, false);
    assert_eq!(s.pixel(50, 10)[3], 0.0);
    assert_eq!(s.pixel(50, 1)[3], 1.0);
}

#[test]
fn lock_transparency_preserves_alpha() {
    let mut s = Surface::new(100, 100);
    s.fill_rect(Rect::new(0, 0, 50, 20), &[1.0, 1.0, 1.0, 1.0]);
    apply_stroke(&mut s, &stroke(&[(10.0, 10.0), (90.0, 10.0)], 8.0), None, true);
    assert_eq!(s.pixel(20, 10), [0.0, 0.0, 0.0, 1.0]);
    assert_eq!(s.pixel(70, 10)[3], 0.0);
}

#[test]
fn lock_transparency_blends_source_atop_on_semi_transparent_pixels() {
    // Half-transparent white under a black stroke at 50%: the colour moves
    // halfway (Photoshop's source-atop), not by the source-over weight
    // 0.5 / 0.75 (#5783).
    for mode in [Mode::Normal, Mode::Multiply] {
        let mut s = Surface::new(100, 100);
        s.fill_rect(Rect::new(0, 0, 100, 20), &[1.0, 1.0, 1.0, 0.5]);
        let mut st = stroke(&[(10.0, 10.0), (90.0, 10.0)], 8.0);
        st.brush.opacity = 0.5;
        st.brush.mode = BlendMode(mode);
        apply_stroke(&mut s, &st, None, true);
        let p = s.rgba(50, 10);
        assert!((p[0] - 0.5).abs() < 0.01 && (p[3] - 0.5).abs() < 0.01, "{mode:?} {p:?}");
    }
}

#[test]
fn non_normal_modes_blend_over_an_opaque_backdrop() {
    // Black backdrop, a half-opacity white Multiply stroke: multiply keeps
    // black black (B(0, 1) = 0); the Screen of white over black is white.
    let mut s = Surface::new(60, 60);
    s.fill_rect(Rect::new(0, 0, 60, 60), &[0.0, 0.0, 0.0, 1.0]);
    let mut st = stroke(&[(10.0, 30.0), (50.0, 30.0)], 12.0);
    st.brush.color = [1.0, 1.0, 1.0, 1.0];
    st.brush.opacity = 0.5;
    st.brush.mode = BlendMode(Mode::Multiply);
    apply_stroke(&mut s, &st, None, false);
    let p = s.pixel(30, 30);
    assert!(p[0] < 0.02 && p[3] > 0.45, "multiply of black keeps black: {p:?}");
    let mut s2 = Surface::new(60, 60);
    s2.fill_rect(Rect::new(0, 0, 60, 60), &[0.0, 0.0, 0.0, 1.0]);
    st.brush.mode = BlendMode(Mode::Screen);
    apply_stroke(&mut s2, &st, None, false);
    let p2 = s2.pixel(30, 30);
    assert!(p2[0] > 0.45 && p2[3] > 0.45, "screen of white over black lifts: {p2:?}");
}

/// The spec's works_at_all_depths row, RGBA8 slice: a white stroke over
/// transparency lands fully opaque white.
#[test]
fn works_at_rgba8() {
    let mut s = Surface::new(60, 20);
    let mut st = stroke(&[(5.0, 5.0), (40.0, 5.0)], 6.0);
    st.brush.color = [1.0, 1.0, 1.0, 1.0];
    apply_stroke(&mut s, &st, None, false);
    let rgba = s.rgba(20, 5);
    assert!(rgba[3] > 0.99 && rgba[0] > 0.98, "{rgba:?}");
}

/// An aliased (Pencil) stroke at partial opacity is one flat colour: the
/// dither is off, so no grain a tolerance-0 Magic Wand would trip on.
#[test]
fn aliased_partial_opacity_is_a_flat_colour() {
    let mut s = Surface::new(60, 40);
    let mut st = stroke(&[(10.0, 20.0), (50.0, 20.0)], 9.0);
    st.brush.aliased = true;
    st.brush.opacity = 0.5;
    st.brush.color = [1.0, 0.0, 0.0, 1.0];
    apply_stroke(&mut s, &st, None, false);
    let p1 = s.pixel(20, 20);
    let p2 = s.pixel(30, 20);
    assert_eq!(p1, p2, "one flat colour along the line");
    assert!((p1[3] - 0.5).abs() < 0.02, "{p1:?}");
}

#[test]
fn per_dab_color_dynamics_paints_per_dab_hues() {
    // Color Dynamics with fg→bg jitter: the stroke's dabs blend their
    // colours; every painted pixel keeps a straight alpha and a mixed colour
    // between the two ends (never a third colour family).
    let mut s = Surface::new(120, 40);
    let mut st = stroke(&[(10.0, 20.0), (110.0, 20.0)], 20.0);
    st.brush.color = [1.0, 0.0, 0.0, 1.0];
    st.brush.background = [0.0, 0.0, 1.0, 1.0];
    st.brush.color_dynamics.enabled = true;
    st.brush.color_dynamics.per_tip = true;
    st.brush.color_dynamics.fg_bg = Dynamic::jitter(1.0);
    apply_stroke(&mut s, &st, None, false);
    let left = s.rgba(12, 20);
    let right = s.rgba(108, 20);
    assert!(left[3] > 0.9 && right[3] > 0.9, "{left:?} {right:?}");
    assert!((left[0] - right[0]).abs() > 0.05, "the two ends carry different red/blue mixes: {left:?} {right:?}");
}

#[test]
fn wet_edges_shape_the_stroke_rim_not_each_dab() {
    // Wet Edges acts on the whole stroke (the depth max of the nearest dab):
    // the interior dims by ~half versus the same stroke without it, while
    // the overlap accumulation still builds well past a single dab's
    // flow share.
    let paint = |wet: bool| {
        let mut s = Surface::new(120, 40);
        let mut st = stroke(&[(20.0, 20.0), (100.0, 20.0)], 30.0);
        st.brush.hardness = 0.4;
        st.brush.wet_edges = wet;
        st.brush.flow = 0.3;
        apply_stroke(&mut s, &st, None, false);
        s.pixel(60, 20)[3]
    };
    let (wet, dry) = (paint(true), paint(false));
    assert!(wet < dry, "wet edges dim the interior: wet {wet} vs dry {dry}");
    assert!(wet > 0.3, "overlaps still build past one dab's share: {wet}");
}

/// apply_stroke is render_stroke with zoom 1 (the one-shot entry).
#[test]
fn apply_stroke_matches_render_stroke() {
    let mut a = Surface::new(60, 20);
    let mut b = Surface::new(60, 20);
    let st = stroke(&[(8.0, 10.0), (52.0, 10.0)], 7.0);
    let d1 = apply_stroke(&mut a, &st, None, false);
    let d2 = render_stroke(&mut b, &st.brush, &st.points, None, false, 1.0);
    assert_eq!(d1, d2);
    for y in 0..20 {
        for x in 0..60 {
            assert_eq!(a.pixel(x, y), b.pixel(x, y), "({x},{y})");
        }
    }
}

use super::super::{apply_stroke, Dynamic, Stroke};
use super::super::BlendMode;
