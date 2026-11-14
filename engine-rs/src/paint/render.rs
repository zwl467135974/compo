//! Dab rasterization (T5, IN PROGRESS — the tip-geometry slice).
//!
//! Landed in this slice: the measured Photoshop round-tip profile
//! (TIP_SHAPE table + `soft_exp` shoulder + edge guard), the stroke-level
//! entry points `dabs()` and `smooth()`, and the coverage queries. The
//! CoverageMap accumulator, the full `GeneralTip` rasterizer (sampled tips,
//! subpixel, noise, aliased grid) and the `StrokeRenderer` composite land
//! in the following slices of this ticket.
//!
//! Ported from the executable spec (docs/photocraft-paint-study.md §3;
//! photocraft `crates/paint/src/lib.rs`, MIT/Apache-2.0 — see NOTICE.md).
//! `grid_center`/`grid_square` live in dynamics.rs (placement note there).

use super::brush::BrushSettings;
use super::dynamics::DabGenerator;
use super::{Dab, Stroke, StrokePoint};

/// Photoshop's round tip, measured (Photoshop 27.11, single dabs at Spacing
/// 1000 %, hardness 0–100 at 40 px and checked at 100, 9 and 3 px): a solid
/// core of radius `r0 · R`, then a Gaussian shoulder `exp(-((d − r0) / s)²)`
/// of width `s · R`, both by hardness (0, 0.1, … 1). A soft tip reaches well
/// past its nominal radius (hardness 0 is a Gaussian of σ ≈ 0.47 R: 8 % at
/// 1.05 R).
const TIP_SHAPE: [(f32, f32); 11] =
    [(0.00, 0.664), (0.14, 0.58), (0.28, 0.50), (0.40, 0.44), (0.52, 0.36), (0.63, 0.29), (0.70, 0.24), (0.78, 0.19), (0.84, 0.15), (0.89, 0.11), (1.00, 0.0)];

/// Photoshop's anti-aliased edge: the shoulder never narrows below this many
/// pixels, and the core stays this far inside the radius (a hardness-100 tip
/// is a disc with a ~1 px soft edge at any size).
const TIP_EDGE_PX: f32 = 1.2;

/// The core radius and shoulder width (both in pixels) of a round tip of
/// `radius` and `hardness`.
#[inline]
pub fn tip_shape(radius: f32, hardness: f32) -> (f32, f32) {
    let h = if hardness.is_nan() { 0.0 } else { hardness.clamp(0.0, 1.0) } * 10.0;
    let i = (h.floor() as usize).min(9);
    let t = h - i as f32;
    let (a, b) = (TIP_SHAPE[i], TIP_SHAPE[i + 1]);
    let (r0, s) = (a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t);
    let radius = if radius.is_finite() { radius.max(0.0) } else { 0.0 };
    // A tip of a few pixels keeps a narrower edge, so a small hard dab stays
    // solid in the middle. Never sharper than a quarter pixel, the small-tip
    // supersampling step.
    let edge = TIP_EDGE_PX.min(0.3 * radius).max(0.25);
    ((r0 * radius).min(radius - edge).max(0.0), (s * radius).max(edge).max(1e-3))
}

/// Dab-invariant round-tip geometry, shared by all pixels and subpixel
/// samples.
#[derive(Clone, Copy)]
pub(crate) struct TipProfile {
    core: f32,
    shoulder: f32,
    reach: f32,
}

impl TipProfile {
    #[inline]
    pub(crate) fn new(radius: f32, hardness: f32) -> Self {
        let (core, shoulder) = tip_shape(radius, hardness);
        Self { core, shoulder, reach: core + 2.6 * shoulder }
    }

    #[inline]
    pub(crate) fn reach(self) -> f32 {
        self.reach
    }

    #[inline]
    pub(crate) fn falloff(self, d: f32) -> f32 {
        if d <= self.core {
            return 1.0;
        }
        // Keep division: multiplying by a cached reciprocal changes coverage
        // bits.
        let x = (d - self.core) / self.shoulder;
        soft_exp(x * x)
    }

    #[inline]
    pub(crate) fn coverage(self, d: f32) -> f32 {
        if d.is_nan() || d >= self.reach + 0.5 {
            return 0.0;
        }
        self.falloff(d)
    }
}

/// `exp(-u)` as `(1 − u/64)⁶⁴` by six squarings: within 1/255 of `exp` where
/// it matters, exact arithmetic (the same on every platform) and exactly 0
/// from `u = 64`.
#[inline]
fn soft_exp(u: f32) -> f32 {
    let mut g = (1.0 - u / 64.0).clamp(0.0, 1.0);
    for _ in 0..6 {
        g *= g;
    }
    g
}

/// Opacity of a round tip at distance `d` from its centre, edge included
/// (see [`tip_shape`]).
#[inline]
pub fn tip_falloff(d: f32, radius: f32, hardness: f32) -> f32 {
    TipProfile::new(radius, hardness).falloff(d)
}

/// How far from its centre a round tip still paints (where [`tip_falloff`]
/// drops below ~0.1 %).
#[inline]
pub fn tip_reach(radius: f32, hardness: f32) -> f32 {
    let (r0, s) = tip_shape(radius, hardness);
    r0 + 2.6 * s
}

/// Distance from the centre where [`tip_falloff`] drops to 50 %: the contour
/// Preferences › Cursors › Normal Brush Tip outlines. `(1 − u/64)⁶⁴ = ½` at
/// `u = 64 (1 − ½^(1/64))`.
#[inline]
pub fn half_coverage_radius(radius: f32, hardness: f32) -> f32 {
    let (r0, s) = tip_shape(radius, hardness);
    let u = 64.0 * (1.0 - 0.5f32.powf(1.0 / 64.0));
    r0 + s * u.sqrt()
}

/// Coverage of a round dab at distance `d` from its centre.
#[inline]
pub fn dab_coverage(d: f32, radius: f32, hardness: f32) -> f32 {
    TipProfile::new(radius, hardness).coverage(d)
}

/// All primary dabs of a stroke (smoothing, pose, spacing, build-up and
/// dynamics applied).
pub fn dabs(stroke: &Stroke) -> Vec<Dab> {
    let mut g = DabGenerator::new(&stroke.brush, 1.0);
    let (mut out, mut dual) = (Vec::new(), Vec::new());
    g.push(&stroke.points, &mut out, &mut dual);
    g.finish(&mut out, &mut dual);
    out
}

/// Exponential moving-average smoothing of input points (Photoshop's
/// "Smoothing" %, simplified — the command-level helper; the interactive
/// stroke uses the full [`super::dynamics::Smoother`]).
pub fn smooth(points: &[StrokePoint], amount: f32) -> Vec<StrokePoint> {
    let a = (1.0 - amount.clamp(0.0, 0.95)) as f64;
    let mut out = Vec::with_capacity(points.len());
    let mut cur: Option<StrokePoint> = None;
    for p in points {
        let n = match cur {
            None => *p,
            Some(c) => StrokePoint { x: c.x + (p.x - c.x) * a, y: c.y + (p.y - c.y) * a, ..*p },
        };
        out.push(n);
        cur = Some(n);
    }
    if let (Some(last), Some(end)) = (out.last_mut(), points.last()) {
        *last = *end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke(points: &[(f64, f64)], size: f32) -> Stroke {
        Stroke {
            brush: BrushSettings { size, pressure_size: false, ..Default::default() },
            points: points.iter().map(|&(x, y)| StrokePoint::new(x, y, 1.0)).collect(),
        }
    }

    #[test]
    fn dab_spacing() {
        let s = stroke(&[(0.0, 0.0), (100.0, 0.0)], 10.0);
        let d = dabs(&s);
        // spacing 0.1 * 10px = 1px → ~101 dabs
        assert!((95..=105).contains(&d.len()), "{}", d.len());
        let s = Stroke { brush: BrushSettings { spacing: 1.0, pressure_size: false, size: 10.0, ..Default::default() }, ..s };
        assert_eq!(dabs(&s).len(), 11);
    }

    #[test]
    fn coverage_profile() {
        assert_eq!(dab_coverage(0.0, 10.0, 1.0), 1.0);
        assert_eq!(dab_coverage(20.0, 10.0, 1.0), 0.0);
        let soft_mid = dab_coverage(5.0, 10.0, 0.0);
        assert!(soft_mid > 0.2 && soft_mid < 0.8);
        // A hard tip is opaque to just inside its radius and gone 1 px
        // outside it.
        assert!(dab_coverage(8.5, 10.0, 1.0) > 0.99 && dab_coverage(9.5, 10.0, 1.0) > 0.5);
        assert!(dab_coverage(11.0, 10.0, 1.0) < 0.05);
    }

    #[test]
    fn the_measured_table_maps_hardness_to_core_and_shoulder() {
        // Interpolation walks the measured table: hardness 0 gives the pure
        // Gaussian (core fraction 0, shoulder fraction 0.664 — σ ≈ 0.47 R in
        // the falloff's exp(-(d/s)²) parametrisation), hardness 1 a solid
        // core with the ~1.2 px edge.
        let (r0, s) = tip_shape(40.0, 0.0);
        assert_eq!(r0, 0.0, "hardness 0: no solid core");
        assert!((s - 0.664 * 40.0).abs() < 1e-3);
        let (r1, s1) = tip_shape(40.0, 1.0);
        assert_eq!(r1, 40.0 - TIP_EDGE_PX, "hardness 1: the core stays TIP_EDGE_PX inside the radius");
        assert_eq!(s1, TIP_EDGE_PX);
        // Monotone between knots (hardness 0.05 lerps the first pair).
        let (rm, _) = tip_shape(40.0, 0.05);
        assert!(rm > r0 && rm < tip_shape(40.0, 0.14).0);
        // NaN hardness reads as 0; NaN radius collapses safely.
        assert_eq!(tip_shape(40.0, f32::NAN), tip_shape(40.0, 0.0));
        assert_eq!(tip_shape(f32::NAN, 0.5), (0.0, 0.25));
        // Small tips: the edge narrows to 0.3R (radius 3 → 0.9), floored at
        // a quarter pixel for the truly tiny (0.5R → the 0.25 floor), the
        // small-tip supersampling step.
        let (r3, s3) = tip_shape(3.0, 1.0);
        assert_eq!(r3, 2.1);
        assert!((s3 - 0.9).abs() < 1e-6, "0.3R in f32 is 0.90000004");
        let (rh, sh) = tip_shape(0.5, 1.0);
        assert_eq!((rh, sh), (0.25, 0.25));
        // Reach and the 50 % contour are consistent with the profile.
        let reach = tip_reach(40.0, 0.5);
        assert!(dab_coverage(reach + 0.6, 40.0, 0.5) == 0.0, "coverage cuts at reach + 0.5");
        assert!(dab_coverage(reach - 0.5, 40.0, 0.5) > 0.0005);
        let half = half_coverage_radius(40.0, 0.5);
        let at_half = dab_coverage(half, 40.0, 0.5);
        assert!((at_half - 0.5).abs() < 0.02, "{at_half}");
    }

    #[test]
    fn pressure_changes_size() {
        let mut st = stroke(&[(0.0, 0.0), (100.0, 0.0)], 20.0);
        st.brush.pressure_size = true;
        st.points[0].pressure = 0.1;
        st.points[1].pressure = 1.0;
        let d = dabs(&st);
        assert!(d.first().unwrap().radius < d.last().unwrap().radius);
    }

    #[test]
    fn smoothing_keeps_endpoints() {
        let pts: Vec<StrokePoint> = (0..20).map(|i| StrokePoint::new(i as f64, if i % 2 == 0 { 0.0 } else { 10.0 }, 1.0)).collect();
        let s = smooth(&pts, 0.8);
        assert_eq!(s.first(), pts.first());
        assert_eq!(s.last(), pts.last());
        let jitter: f64 = s[1..19].iter().map(|p| (p.y - 5.0).abs()).sum();
        let orig: f64 = pts[1..19].iter().map(|p| (p.y - 5.0).abs()).sum();
        assert!(jitter < orig);
    }
}
