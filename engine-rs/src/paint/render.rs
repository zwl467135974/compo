//! Dab rasterisation and the sparse stroke buffer (T5 — coverage side; the
//! `StrokeRenderer::composite` half of this module, which needs the compo
//! surface/format abstraction, is T6).
//!
//! A stroke paints into a sparse, tiled *stroke buffer* (coverage plus, with
//! Color Dynamics, a premultiplied colour), exactly like a private stroke
//! layer: dabs build up with flow up to their opacity ceiling, stroke-level
//! masks (Dual Brush, Texture) apply when the buffer is composited, and the
//! whole buffer composites onto the pre-stroke pixels at the stroke opacity.
//! Because the buffer is sparse and compositing always starts from the
//! pre-stroke pixels, strokes can be fed in chunks and re-composited
//! incrementally for interactive painting.
//!
//! Ported from the executable spec (docs/photocraft-paint-study.md §3;
//! photocraft `crates/paint/src/render.rs`, MIT/Apache-2.0 — see NOTICE.md).
//! Deviations, all behavior-neutral:
//! - **serial-only for now**: the spec's rayon paths (rows of a dab, tiles
//!   of a stroke) are replaced by their serial loops; the spec's own tests
//!   pin serial == parallel bit-identity, so this changes scheduling only.
//!   Rayon lands with the perf ticket (T19) if profiling asks for it.
//! - tip mips come from `mip_cache::tip_mips` (the bounded LRU, T19: the
//!   stale "no caches yet" note was wrong — the wiring landed with the caches).
//!   procedural pattern bakes per call — the T8 LRUs are pure reuse, their
//!   spec test pins cached == uncached bit-identity.
//! - **std HashMap** instead of FxHashMap: every consumer of the tile map
//!   sorts, drains or aggregates, so iteration order is never observable.
//! - `grid_center`/`grid_square` live in dynamics.rs (placement note there).
//! - Per-dab colour takes a channel count (`Option<usize>`, RGB = 3) until
//!   T6 introduces the compo surface/format abstraction.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use wide::f32x4;

use super::blend32;
use super::brush::{BrushSettings, MaskMode, Pattern, TipShape};
use super::dynamics::{DabGenerator, grid_center};
use super::rng::hash2;
use super::surface::{GraySelection, Surface};
use super::tile::{Mips, PatternImage};
use super::{Dab, Point, Rect, StrokePoint};
use crate::blend::Mode;
use std::collections::HashSet as StdHashSet;

// ---------------------------------------------------------------------------
// The measured round-tip profile (slice 1 — kept from the first T5 commit)
// ---------------------------------------------------------------------------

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

/// [`soft_exp`] four lanes at once. Every operation is the same IEEE
/// operation as the scalar path, so the bytes stay identical.
#[inline(always)]
fn soft_exp4(u: f32x4) -> f32x4 {
    let zero = f32x4::splat(0.0);
    let one = f32x4::splat(1.0);
    let mut g = (one - u * f32x4::splat(1.0 / 64.0)).max(zero).min(one);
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
pub fn dabs(stroke: &super::Stroke) -> Vec<Dab> {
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

/// Salt of the 8-bit dither's per-pixel noise.
const DITHER_SALT: u64 = 0x0000_6469_7468_6572;

/// Before a stroke's result is quantised to 8 bits, offset every channel of
/// the pixel by the same deterministic noise of under half a level, so
/// fractional values round up or down in proportion (a soft, low-flow
/// stroke's fine gradient survives as grain instead of bands). A value
/// already on an 8-bit level still rounds back to itself, and because the
/// noise depends only on the pixel's position, the live preview, the commit
/// and a replay all agree.
#[inline]
pub(crate) fn dither8(px: &mut [f32], x: i32, y: i32) {
    let d = (hash2(x, y, DITHER_SALT) - 0.5) / 255.0;
    for v in px.iter_mut() {
        *v += d;
    }
}

/// Edge of a stroke-buffer tile.
pub const COV_TILE: i32 = 64;

/// Computed tips with a smaller radius (in pixels) are rasterised by area,
/// not at pixel centres.
const SMALL_TIP_RADIUS: f32 = 3.0;
/// Sub-pixel sample offsets (a 4×4 grid) for the area coverage of small
/// tips.
const SUBPIXEL: [f32; 4] = [-0.375, -0.125, 0.125, 0.375];
const NOISE_SALT: u64 = 0x006E_6F69_7365;

/// Tests: scan every pixel of a sampled dab's square on this thread, as
/// before rows were cut to the tip's run (`GeneralTip::sampled_run`).
#[cfg(test)]
thread_local! {
    pub(crate) static FULL_SCAN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
fn full_scan() -> bool {
    FULL_SCAN.with(std::cell::Cell::get)
}
#[cfg(not(test))]
fn full_scan() -> bool {
    false
}

fn smoothstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Wet Edges: how much paint stays at a pixel whose nearest dab reaches it
/// at `rn` (0 at a dab's centre, 1 at its rim). The interior keeps half the
/// paint, the rim all of it.
#[inline]
fn wet_factor(rn: f32) -> f32 {
    0.5 + 0.5 * smoothstep(0.5, 1.0, rn)
}

/// Combine brush coverage `v` with a mask value `t` (texture/dual tip) at
/// `depth`. Every mode maps `v = 0` to 0 (a mask never adds paint where the
/// brush has none).
pub fn mask_combine(mode: MaskMode, v: f32, t: f32, d: f32) -> f32 {
    if v <= 0.0 {
        return 0.0;
    }
    let lerp = |a: f32, b: f32| a + (b - a) * d;
    let r = match mode {
        MaskMode::Multiply => v * (1.0 - d + d * t),
        MaskMode::Subtract => (v - d * (1.0 - t)).max(0.0),
        MaskMode::Darken => v.min(1.0 - d + d * t),
        MaskMode::Overlay => {
            let o = if v < 0.5 { 2.0 * v * t } else { 1.0 - 2.0 * (1.0 - v) * (1.0 - t) };
            lerp(v, o)
        }
        MaskMode::ColorDodge => lerp(v, (v / (1.0 - t).max(1e-3)).min(1.0)),
        MaskMode::ColorBurn => lerp(v, 1.0 - ((1.0 - v) / t.max(1e-3)).min(1.0)),
        MaskMode::LinearBurn => lerp(v, (v + t - 1.0).max(0.0)),
        MaskMode::HardMix => lerp(v, if v + t > 1.0 { 1.0 } else { 0.0 }),
        MaskMode::LinearHeight => v * ((t - (1.0 - d * v)) * 4.0 + 0.5).clamp(0.0, 1.0),
        MaskMode::Height => {
            if t >= 1.0 - d * v {
                v
            } else {
                0.0
            }
        }
    };
    r.clamp(0.0, 1.0)
}

/// How far a Height-mode dab at full depth and coverage reaches into the
/// pattern, in pattern ranges (measured against Photoshop, #3340).
const HEIGHT_REACH: f32 = 12.0;

/// Combine brush coverage `v` with a Texture pattern value `t` at `depth`
/// (Brush Settings › Texture). Where it differs from [`mask_combine`] (still
/// used for the Dual Brush) it follows Photoshop as measured with single
/// dabs over a grey ramp (#3340):
/// - Subtract takes `depth × t` away, so a white pattern removes the most
///   paint.
/// - Color Dodge and Color Burn move the pattern toward their neutral colour
///   as depth falls.
/// - Height treats the pattern as a height field the brush presses into: the
///   paint reaches `12 × depth × v` and fills whatever lies below that, so a
///   low depth paints only the dark valleys, from about 17 % the whole
///   pattern is under the paint, and a brighter pattern takes paint away.
/// - Linear Height is Height, but where the reach stays below the top of the
///   pattern the paint fades with the pattern instead of being cut off.
pub fn texture_combine(mode: MaskMode, v: f32, t: f32, d: f32) -> f32 {
    if v <= 0.0 {
        return 0.0;
    }
    let r = match mode {
        MaskMode::Subtract => v - d * t,
        MaskMode::ColorDodge => v / (1.0 - d * t).max(1e-3),
        MaskMode::ColorBurn => 1.0 - (1.0 - v) / (1.0 - d + d * t).max(1e-3),
        // Photoshop steps the depth in 1/255ths here, which shows at the
        // lowest depths.
        MaskMode::Height => HEIGHT_REACH * (d * 255.0).round() / 255.0 * v - t,
        MaskMode::LinearHeight => {
            let reach = HEIGHT_REACH * (d * 255.0).round() / 255.0 * v;
            if reach < 1.0 { reach * (1.0 - t) } else { reach - t }
        }
        _ => mask_combine(mode, v, t, d),
    };
    if r.is_finite() { r.clamp(0.0, 1.0) } else { 0.0 }
}

fn prepare_pattern(b: &BrushSettings) -> Option<Arc<PatternImage>> {
    let t = &b.texture;
    if !t.enabled {
        return None;
    }
    if let Pattern::Procedural { style, size, seed } = &t.pattern {
        return Some(super::pattern_cache::procedural_pattern(*style, *size, *seed, t));
    }
    let mut img = match t.pattern.bitmap() {
        Some(g) if g.is_valid() => PatternImage { width: g.width as usize, height: g.height as usize, data: g.to_f32() },
        _ => return None,
    };
    for v in &mut img.data {
        *v = t.level(*v);
    }
    Some(Arc::new(img))
}

/// The pixel rectangle `reach` (plus 1 px of anti-aliasing slack) around a
/// dab's centre. The casts saturate and the arithmetic saturates, so a far
/// or non-finite centre or reach from a direct caller gives a (possibly
/// empty) rectangle instead of an `i32` overflow (#977).
pub(crate) fn rect_around(d: &Dab, reach: f32) -> Rect {
    let rr = (reach.ceil() as i32).saturating_add(1);
    let (cx, cy) = (d.center.x.floor() as i32, d.center.y.floor() as i32);
    Rect::new(cx.saturating_sub(rr), cy.saturating_sub(rr), cx.saturating_add(rr).saturating_add(1), cy.saturating_add(rr).saturating_add(1))
}

/// A stroke-ready brush: the settings plus prepared tip mips and texture.
#[derive(Clone, Debug)]
pub struct BrushContext {
    pub brush: BrushSettings,
    tip: Option<Arc<Mips>>,
    dual_tip: Option<Arc<Mips>>,
    texture: Option<Arc<PatternImage>>,
}

impl BrushContext {
    pub fn new(brush: &BrushSettings) -> Self {
        let brush = brush.bounded_for_render();
        let mips = |t: &TipShape| match t.bitmap() {
            Some(g) if g.is_valid() => Some(super::mip_cache::tip_mips(g)),
            _ => None,
        };
        Self {
            tip: mips(&brush.tip),
            dual_tip: if brush.dual_brush.enabled { mips(&brush.dual_brush.tip) } else { None },
            texture: prepare_pattern(&brush),
            brush,
        }
    }

    /// Texture value at a document pixel (bilinear, tiled).
    #[inline]
    pub fn texture_at(&self, x: i32, y: i32) -> f32 {
        let Some(p) = &self.texture else { return 1.0 };
        let s = self.brush.texture.scale.max(0.01);
        if s == 1.0 {
            // Pixel centres land exactly on texels at 100 %.
            return p.data[y.rem_euclid(p.height as i32) as usize * p.width + x.rem_euclid(p.width as i32) as usize];
        }
        let (fx, fy) = ((x as f32 + 0.5) / s - 0.5, (y as f32 + 0.5) / s - 0.5);
        let (x0, y0) = (super::tile::fast_floor(fx), super::tile::fast_floor(fy));
        let (tx, ty) = (fx - x0, fy - y0);
        p.sample_bilinear_wrap(x0, y0, tx, ty)
    }

    /// Bounding rectangle of a dab (rotated sampled tips need the corner
    /// reach).
    pub fn dab_rect(&self, d: &Dab, dual: bool) -> Rect {
        let sampled = if dual { self.dual_tip.is_some() } else { self.tip.is_some() };
        let hardness = if dual { self.brush.dual_brush.hardness } else { self.brush.hardness };
        // A computed soft tip paints past its nominal radius (see
        // `tip_shape`).
        let aliased = self.brush.aliased && !dual;
        let reach = if sampled {
            d.radius * std::f32::consts::SQRT_2
        } else if aliased {
            d.radius
        } else {
            tip_reach(d.radius, hardness).max(d.radius)
        };
        let square = rect_around(d, reach);
        let mips = if dual { self.dual_tip.as_deref() } else { self.tip.as_deref() };
        match mips.and_then(|m| self.sampled_extent(m, d, dual)) {
            // The square fits the tip at any angle; the rotated tip's own box
            // is often far smaller (a long or squashed tip, an angle near a
            // right angle). Every pixel outside it rasterises to 0, so it
            // only trims the empty part of the square.
            Some((rx, ry)) => {
                let (rx, ry) = ((rx.ceil() as i32).saturating_add(2), (ry.ceil() as i32).saturating_add(2));
                let (cx, cy) = (d.center.x.floor() as i32, d.center.y.floor() as i32);
                Rect::new(cx.saturating_sub(rx), cy.saturating_sub(ry), cx.saturating_add(rx).saturating_add(1), cy.saturating_add(ry).saturating_add(1))
                    .intersect(&square)
            }
            None => square,
        }
    }

    /// Half the width and height of the pixels a sampled dab can paint: the
    /// tip's sampled area (its texels and one more each side, see
    /// `rasterize_into`) rotated and flipped as the dab is. `None` with Brush
    /// Projection or values that aren't finite (the dab keeps its square).
    fn sampled_extent(&self, m: &Mips, d: &Dab, dual: bool) -> Option<(f32, f32)> {
        if !dual && d.proj_scale < 0.999 {
            return None;
        }
        let (w0, h0, _) = &m.levels[0];
        let (tw, th) = (*w0 as f32, *h0 as f32);
        let r = d.radius;
        let ro = d.roundness.max(0.5 / r).min(1.0);
        let inv_scale = tw.max(th) / (2.0 * r);
        // |u| and |v| in the dab's pixels (`px`, `py` of `rasterize_into`
        // within [-1, size + 1]).
        let (u, v) = ((tw / 2.0 + 1.0) / inv_scale, (th / 2.0 + 1.0) * ro / inv_scale);
        let (sn, cs) = d.angle.sin_cos();
        let (rx, ry) = (u * cs.abs() + v * sn.abs(), u * sn.abs() + v * cs.abs());
        (rx.is_finite() && ry.is_finite()).then_some((rx, ry))
    }

    /// Rasterise a dab over `rect` into `out` (tip shape × noise × per-tip
    /// texture × wet edges × flow). Wet Edges shapes this one dab; a stroke
    /// applies it to its accumulated coverage instead.
    pub fn rasterize(&self, d: &Dab, dual: bool, rect: Rect, out: &mut Vec<f32>) {
        self.rasterize_into(d, dual, rect, out, None);
    }

    /// [`rasterize`](Self::rasterize); with `depth`, Wet Edges is left out of
    /// `out` and each painted pixel's depth inside the dab (`1 − rn`) goes to
    /// `depth`, for the stroke to apply it.
    pub fn rasterize_into(&self, d: &Dab, dual: bool, rect: Rect, out: &mut Vec<f32>, mut depth: Option<&mut Vec<f32>>) {
        let (w, h) = (rect.width() as usize, rect.height() as usize);
        out.clear();
        out.resize(w * h, 0.0);
        if let Some(dp) = depth.as_deref_mut() {
            dp.clear();
            dp.resize(w * h, 0.0);
        }
        let b = &self.brush;
        let (hardness, mips) = if dual { (b.dual_brush.hardness, self.dual_tip.as_deref()) } else { (b.hardness, self.tip.as_deref()) };
        let aliased = b.aliased && !dual;
        let wet = b.wet_edges && !dual && depth.is_none();
        let noise = b.noise && !dual;
        let tex_tip = !dual && b.texture.enabled && b.texture.each_tip && self.texture.is_some();
        let (cx, cy) = if aliased { grid_center(d.center.x, d.center.y, 2.0 * d.radius) } else { (d.center.x as f32, d.center.y as f32) };
        let (sn, cs) = d.angle.sin_cos();
        let (fx, fy) = (if d.flip_x { -1.0 } else { 1.0 }, if d.flip_y { -1.0 } else { 1.0 });
        // Brush Projection: stretch the sampling coordinates along the tilt
        // direction, which foreshortens the tip there by `proj_scale`.
        let proj = (!dual && d.proj_scale < 0.999).then(|| {
            let (ps, pc) = d.proj_angle.sin_cos();
            (pc, ps, 1.0 / d.proj_scale.max(0.05) - 1.0)
        });
        let r = d.radius;
        let ro = d.roundness.max(0.5 / r).min(1.0);
        let rm = (r * ro).max(0.5);
        let profile = TipProfile::new(rm, hardness);
        let reach = if aliased || mips.is_some() { rm } else { profile.reach().max(rm) };
        let reach2 = (reach + 0.5) * (reach + 0.5);
        // Sampled-tip mapping.
        let (level, inv_scale, tw, th) = match mips {
            Some(m) => {
                let (w0, h0, _) = &m.levels[0];
                let big = *w0.max(h0) as f32;
                (m.level_for(2.0 * r * ro.max(0.25)), big / (2.0 * r), *w0 as f32, *h0 as f32)
            }
            None => (0, 1.0, 1.0, 1.0),
        };
        // A tip a few pixels across takes each pixel's covered area (a 4×4
        // grid inside it): sampling only the pixel centre made a tiny dab's
        // total coverage swing with its sub-pixel position, and thin lines
        // beaded.
        let small = mips.is_none() && !aliased && rm < SMALL_TIP_RADIUS;
        let small_reach2 = (reach + 0.75) * (reach + 0.75);
        // Keep ordinary computed tips separate from the feature loop, so
        // their dense rows can be vectorised without the per-pixel
        // sampled-mask and stroke-depth branches.
        if !(mips.is_some() || small || (aliased && b.square) || noise || tex_tip || wet)
            && depth.is_none()
            && proj.is_none()
            // Rotation preserves a circle's distance; ellipses still need the
            // transform.
            && (d.angle == 0.0 || ro == 1.0)
            && d.angle.is_finite()
            && d.radius.is_finite()
            && d.roundness.is_finite()
            && rm.is_finite()
            && cx.is_finite()
            && cy.is_finite()
            && hardness.is_finite()
            && d.alpha.is_finite()
            && w > 0
        {
            rasterize_round(d, rect, out, profile, aliased);
            return;
        }
        if w == 0 {
            return;
        }
        let tip = GeneralTip {
            ctx: self,
            d,
            mips,
            x0: rect.x0,
            y0: rect.y0,
            aliased,
            small,
            noise,
            tex_tip,
            wet,
            cx,
            cy,
            sn,
            cs,
            fx,
            fy,
            proj,
            r,
            ro,
            rm,
            profile,
            reach2,
            small_reach2,
            level,
            inv_scale,
            tw,
            th,
            full_scan: full_scan(),
        };
        // Rows are independent (noise is a pure hash of position, everything
        // else is read-only); the serial loop is the spec's serial path, and
        // its own tests pin serial == parallel bit-identity.
        if let Some(dp) = depth {
            for (yy, (row, drow)) in out.chunks_exact_mut(w).zip(dp.chunks_exact_mut(w)).enumerate() {
                tip.row(yy, row, Some(drow));
            }
        } else {
            for (yy, row) in out.chunks_exact_mut(w).enumerate() {
                tip.row(yy, row, None);
            }
        }
    }

    /// One dab's dense footprint (for the sequential retouch tools).
    pub fn footprint(&self, d: &Dab, index: usize) -> super::retouch::Footprint {
        let rect = self.dab_rect(d, false);
        let mut cov = Vec::new();
        self.rasterize(d, false, rect, &mut cov);
        super::retouch::Footprint { dab: *d, index, rect, cov }
    }

    /// Stroke-level masks applied to accumulated coverage `c` at a pixel.
    #[inline]
    pub fn stroke_mask(&self, c: f32, dual: Option<f32>, x: i32, y: i32) -> f32 {
        self.stroke_mask_wet(c, None, dual, x, y)
    }

    /// [`stroke_mask`](Self::stroke_mask) with Wet Edges from the stroke's
    /// depth at the pixel (the deepest any dab reaches it, see
    /// [`CoverageMap::depth`]).
    #[inline]
    pub fn stroke_mask_wet(&self, c: f32, depth: Option<f32>, dual: Option<f32>, x: i32, y: i32) -> f32 {
        let b = &self.brush;
        let mut m = match depth {
            Some(dp) => c * wet_factor(1.0 - dp),
            None => c,
        };
        if let Some(dv) = dual {
            m = mask_combine(b.dual_brush.mode, m, dv, 1.0);
        }
        if self.texture.is_some() && !b.texture.each_tip {
            m = texture_combine(b.texture.mode, m, self.texture_at(x, y), b.texture.depth.clamp(0.0, 1.0));
        }
        m
    }
}

// ---------------------------------------------------------------------------
// Sparse stroke buffer
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct CovTile {
    cov: Vec<f32>,
    /// Wet Edges: the deepest any dab reaches each pixel (`1 − rn` of the
    /// nearest dab), empty without Wet Edges. The stroke's interior is deep,
    /// its rim shallow, whatever the dabs' overlap.
    depth: Vec<f32>,
    /// Premultiplied native colour channels (`nc` per pixel), empty without
    /// per-dab colour.
    col: Vec<f32>,
}

impl CovTile {
    fn new() -> Self {
        Self { cov: vec![0.0; (COV_TILE * COV_TILE) as usize], depth: Vec::new(), col: Vec::new() }
    }
}

/// Preserve both signed coordinates without collisions.
#[inline]
fn tile_key((tx, ty): (i32, i32)) -> u64 {
    (u64::from(tx as u32) << 32) | u64::from(ty as u32)
}

#[inline]
fn tile_coords(key: u64) -> (i32, i32) {
    ((key >> 32) as i32, key as i32)
}

/// A sparse tiled coverage (+ optional colour) buffer.
#[derive(Clone, Debug, Default)]
pub struct CoverageMap {
    tiles: HashMap<u64, CovTile>,
    nc: usize,
    bounds: Rect,
    dirty: HashSet<(i32, i32)>,
}

impl CoverageMap {
    pub fn new(color_channels: usize) -> Self {
        Self { nc: color_channels, ..Default::default() }
    }
    pub fn bounds(&self) -> Rect {
        self.bounds
    }
    #[inline]
    pub fn get(&self, x: i32, y: i32) -> f32 {
        let (tx, ty) = (x.div_euclid(COV_TILE), y.div_euclid(COV_TILE));
        self.tiles.get(&tile_key((tx, ty))).map_or(0.0, |t| t.cov[((y - ty * COV_TILE) * COV_TILE + (x - tx * COV_TILE)) as usize])
    }

    /// Wet Edges depth at a pixel (see [`CovTile::depth`]); `None` when the
    /// stroke has none.
    #[inline]
    pub fn depth(&self, x: i32, y: i32) -> Option<f32> {
        let (tx, ty) = (x.div_euclid(COV_TILE), y.div_euclid(COV_TILE));
        self.tiles.get(&tile_key((tx, ty))).and_then(|t| t.depth.get(((y - ty * COV_TILE) * COV_TILE + (x - tx * COV_TILE)) as usize).copied())
    }

    /// Accumulate dab values over `rect`: flow builds up towards the dab's
    /// opacity ceiling (`c ← c + v·(ceil − c)`). `color` = native colour for
    /// per-dab colour. `depth` (Wet Edges, one value per pixel of `rect`)
    /// keeps the deepest any dab reaches each pixel.
    pub fn accumulate(&mut self, rect: Rect, vals: &[f32], ceil: f32, color: Option<&[f32]>, depth: Option<&[f32]>) {
        if rect.is_empty() {
            return;
        }
        self.bounds = self.bounds.union(&rect);
        let w = rect.width() as usize;
        let nc = self.nc;
        let (t0x, t0y) = (rect.x0.div_euclid(COV_TILE), rect.y0.div_euclid(COV_TILE));
        let (t1x, t1y) = ((rect.x1 - 1).div_euclid(COV_TILE), (rect.y1 - 1).div_euclid(COV_TILE));
        let want_col = color.is_some() && nc > 0;
        let dab = DabValues { vals, rect, w, ceil, color: if want_col { color } else { None }, depth, nc };
        // Serial path (deviation note at the module head): the spec's
        // parallel branch takes ownership of tiles onto workers; its own
        // tests pin identical pixels either way.
        let keys = (t0y..=t1y).flat_map(|ty| {
            (t0x..=t1x).map(move |tx| {
                let tr = Rect::new(tx * COV_TILE, ty * COV_TILE, (tx + 1) * COV_TILE, (ty + 1) * COV_TILE).intersect(&rect);
                ((tx, ty), tr)
            })
        });
        self.accumulate_serial(keys.filter(|(_, tr)| dab.touches(*tr)), dab);
    }

    fn accumulate_serial(&mut self, keys: impl Iterator<Item = ((i32, i32), Rect)>, dab: DabValues<'_>) {
        for (key, tr) in keys {
            let tile = self.tiles.entry(tile_key(key)).or_insert_with(CovTile::new);
            dab.prepare(tile);
            dab.tile(tr, key, tile);
            self.dirty.insert(key);
        }
    }

    fn take_dirty(&mut self) -> Vec<(i32, i32)> {
        let mut v: Vec<_> = self.dirty.drain().collect();
        v.sort_unstable();
        v
    }

    /// The finished coverage over the tiles `keys`: `tail`'s copy of a tile
    /// where finishing the stroke changes it (see
    /// [`StrokeRenderer::tail_preview`]), else this map's own.
    fn finished_subset(&self, tail: Option<&Self>, keys: &HashSet<(i32, i32)>) -> Self {
        let tile = |k: &(i32, i32)| tail.and_then(|t| t.tiles.get(&tile_key(*k))).or_else(|| self.tiles.get(&tile_key(*k))).map(|t| (tile_key(*k), t.clone()));
        Self { tiles: keys.iter().filter_map(tile).collect(), nc: self.nc, bounds: tail.map_or(self.bounds, |t| t.bounds), dirty: HashSet::new() }
    }

    /// Union two passes of the same brush stroke without applying opacity
    /// twice where they overlap. The stronger coverage wins, including its
    /// per-dab colour when present.
    fn union_max(&mut self, other: &Self) {
        self.bounds = self.bounds.union(&other.bounds);
        for (&key, source) in &other.tiles {
            let Some(target) = self.tiles.get_mut(&key) else {
                self.tiles.insert(key, source.clone());
                self.dirty.insert(tile_coords(key));
                continue;
            };
            if target.depth.is_empty() {
                target.depth.clone_from(&source.depth);
            } else {
                for (dst, src) in target.depth.iter_mut().zip(&source.depth) {
                    *dst = dst.max(*src);
                }
            }
            for (index, (dst, src)) in target.cov.iter_mut().zip(&source.cov).enumerate() {
                if *src > *dst {
                    *dst = *src;
                    let start = index.saturating_mul(self.nc);
                    let end = start.saturating_add(self.nc);
                    if let (Some(dst_color), Some(src_color)) = (target.col.get_mut(start..end), source.col.get(start..end)) {
                        dst_color.copy_from_slice(src_color);
                    }
                }
            }
            self.dirty.insert(tile_coords(key));
        }
    }
}

// ---------------------------------------------------------------------------
// Stroke renderer
// ---------------------------------------------------------------------------

/// One dab's coverage (`vals` over `rect`, `w` wide) as
/// [`CoverageMap::accumulate`] adds it to a tile: the dab's opacity ceiling,
/// its colour when the stroke has per-dab colour (`nc` channels), its Wet
/// Edges depth.
#[derive(Clone, Copy)]
struct DabValues<'a> {
    vals: &'a [f32],
    rect: Rect,
    w: usize,
    ceil: f32,
    color: Option<&'a [f32]>,
    depth: Option<&'a [f32]>,
    nc: usize,
}

impl DabValues<'_> {
    fn touches(self, tr: Rect) -> bool {
        (tr.y0..tr.y1).any(|y| {
            let row = (y - self.rect.y0) as usize * self.w;
            self.vals[row + (tr.x0 - self.rect.x0) as usize..row + (tr.x1 - self.rect.x0) as usize].iter().any(|&v| v > 0.0)
        })
    }

    fn prepare(self, tile: &mut CovTile) {
        let n = (COV_TILE * COV_TILE) as usize;
        if self.color.is_some() && tile.col.is_empty() {
            tile.col = vec![0.0; n * self.nc];
        }
        if self.depth.is_some() && tile.depth.is_empty() {
            tile.depth = vec![0.0; n];
        }
    }

    /// Adds the dab over `tr` (within tile `(tx, ty)`) to `tile`.
    #[inline(always)]
    fn tile(self, tr: Rect, (tx, ty): (i32, i32), tile: &mut CovTile) {
        let DabValues { vals, rect, w, ceil, color, depth, nc } = self;
        for y in tr.y0..tr.y1 {
            let row = (y - rect.y0) as usize * w;
            let trow = ((y - ty * COV_TILE) * COV_TILE) as usize;
            for x in tr.x0..tr.x1 {
                let v = vals[row + (x - rect.x0) as usize];
                if v <= 0.0 {
                    continue;
                }
                let ti = trow + (x - tx * COV_TILE) as usize;
                if let (Some(dv), Some(slot)) = (depth.and_then(|dp| dp.get(row + (x - rect.x0) as usize)), tile.depth.get_mut(ti)) {
                    *slot = slot.max(*dv);
                }
                let c = tile.cov[ti];
                let nv = if ceil > c { c + v * (ceil - c) } else { c };
                if nv <= c {
                    continue;
                }
                if let Some(col) = color {
                    let k = if c < 1.0 { (nv - c) / (1.0 - c) } else { 0.0 };
                    let p = &mut tile.col[ti * nc..(ti + 1) * nc];
                    for i in 0..nc {
                        p[i] = col[i] * k + p[i] * (1.0 - k);
                    }
                }
                tile.cov[ti] = nv;
            }
        }
    }
}

/// Incremental stroke rendering: feed points, query the accumulated
/// coverage (the composite onto pixels lands with T6's surface/format
/// abstraction).
/// Where a composite reads a tile's pre-stroke pixels from: a surface kept
/// for the purpose (the interactive paths, whose target has moved on since
/// the stroke began), or the target itself, tile by tile before that tile is
/// written — the same pixels, without a copy, when nothing else has touched it.
enum Pre<'a> {
    Surf(&'a Surface),
    Target,
}

#[derive(Clone, Debug)]
pub struct StrokeRenderer {
    pub ctx: BrushContext,
    generator: DabGenerator,
    cov: CoverageMap,
    dual: Option<CoverageMap>,
    /// Per-dab colour channels (T6 wires the real target format; None = no
    /// per-dab colour).
    nc: usize,
    per_dab_color: bool,
    dabs_done: usize,
    scratch: Vec<f32>,
    /// Wet Edges depth of the dab being accumulated (see [`CovTile::depth`]).
    depth_scratch: Vec<f32>,
    dab_buf: Vec<Dab>,
    dual_buf: Vec<Dab>,
    all_dabs: Option<Vec<Dab>>,
    /// Dabs whose rectangle misses this one are not rasterized (see
    /// [`with_clip`](Self::with_clip)).
    clip: Option<Rect>,
    /// Dab-rectangle pixels the stroke may still rasterize (see
    /// [`MAX_STROKE_DAB_AREA`]).
    area_left: u64,
    /// The same budget for the Dual Brush's dabs, so primary and dual dabs
    /// are charged apart and the result does not depend on how the input was
    /// chunked.
    dual_area_left: u64,
    /// A dab was left out for want of budget.
    refused: bool,
    /// The session's pre-stroke snapshot (the wasm live path adopts it once;
    /// see `adopt_pre`).
    pre: Option<Surface>,
    /// The tile buffers [`StrokeRenderer::composite`] works in, kept from one
    /// composite to the next: a small stroke's few tiles reuse theirs instead
    /// of growing and trimming the heap every frame. A clone starts with
    /// none.
    regions: RegionPool,
}

/// The tile buffers of [`StrokeRenderer::composite`], pooled across calls
/// (see the `regions` field).
#[derive(Debug, Default)]
struct RegionPool(Vec<Vec<f32>>);

impl Clone for RegionPool {
    fn clone(&self) -> Self {
        Self::default()
    }
}

/// Most dab-rectangle pixels one stroke rasterizes: past it the stroke stops
/// painting, so a very large brush at the finest spacing over a very long
/// path costs bounded time and memory instead of growing with path length
/// times brush area. A soft round dab costs about 1.2 ns per pixel on an
/// idle four-thread machine, so the limit is a few seconds of work. 2^31
/// pixels is, for example, 8 000 dabs of a 500 px brush (about a 40 000 px
/// path at 1 % spacing) or 50 000 dabs of a 200 px brush; a 20 000 px
/// scribble with a 500 px brush at 5 % spacing uses a fifth of it.
pub const MAX_STROKE_DAB_AREA: u64 = 1 << 31;

/// Whether a dab with rectangle `rect` is painted: it reaches `clip` and
/// fits `area_left`, which it is charged against.
fn admit(clip: Option<Rect>, area_left: &mut u64, refused: &mut bool, rect: Rect) -> bool {
    if rect.is_empty() || clip.is_some_and(|c| c.intersect(&rect).is_empty()) {
        return false;
    }
    let area = u64::from(rect.width()) * u64::from(rect.height());
    // A dab that does not fit is skipped; a smaller later one (pressure) may
    // still fit.
    if area > *area_left {
        *refused = true;
        return false;
    }
    *area_left -= area;
    true
}

impl StrokeRenderer {
    /// `color_channels` = `Some(n)` for per-dab colour on an n-channel
    /// native target (RGB = 3), `None` for none; `zoom` for smoothing.
    pub fn new(brush: &BrushSettings, color_channels: Option<usize>, zoom: f32) -> Self {
        let nc = color_channels.unwrap_or(0);
        let per_dab_color = brush.color_dynamics.enabled && !brush.erase && nc > 0;
        Self {
            ctx: BrushContext::new(brush),
            generator: DabGenerator::new(brush, zoom),
            cov: CoverageMap::new(if per_dab_color { nc } else { 0 }),
            dual: brush.dual_brush.enabled.then(|| CoverageMap::new(0)),
            nc,
            per_dab_color,
            dabs_done: 0,
            scratch: Vec::new(),
            depth_scratch: Vec::new(),
            dab_buf: Vec::new(),
            dual_buf: Vec::new(),
            all_dabs: None,
            clip: None,
            area_left: MAX_STROKE_DAB_AREA,
            dual_area_left: MAX_STROKE_DAB_AREA,
            refused: false,
            regions: RegionPool::default(),
            pre: None,
        }
    }

    /// Only paint where a dab can reach inside `clip` (the target's paintable
    /// area): a dab whose rectangle misses it is counted but not rasterized,
    /// and allocates no coverage tiles. Pixels inside `clip` come out exactly
    /// as without it.
    pub fn with_clip(mut self, clip: Rect) -> Self {
        self.clip = Some(clip);
        self
    }

    /// Override the dab-area budget ([`MAX_STROKE_DAB_AREA`]) for this
    /// stroke. Set it before the first dab: it replaces what is left, so
    /// pixels already charged are not carried over.
    pub fn with_dab_area_budget(mut self, pixels: u64) -> Self {
        self.area_left = pixels;
        self.dual_area_left = pixels;
        self
    }

    /// Whether a dab was left out because the stroke used up its dab-area
    /// budget.
    pub fn budget_exhausted(&self) -> bool {
        self.refused
    }

    /// Keep a copy of every primary dab (for tests and sequential tools).
    pub fn record_dabs(mut self) -> Self {
        self.all_dabs = Some(Vec::new());
        self
    }
    pub fn dabs(&self) -> &[Dab] {
        self.all_dabs.as_deref().unwrap_or(&[])
    }
    pub fn dab_count(&self) -> usize {
        self.dabs_done
    }
    /// Union of the dab rectangles so far.
    pub fn bounds(&self) -> Rect {
        self.cov.bounds
    }

    fn raster_pending(&mut self) {
        let mut dabs = std::mem::take(&mut self.dab_buf);
        let mut duals = std::mem::take(&mut self.dual_buf);
        let wet = self.ctx.brush.wet_edges;
        let mut native = [0.0f32; 8];
        for d in &dabs {
            let rect = self.ctx.dab_rect(d, false);
            if !admit(self.clip, &mut self.area_left, &mut self.refused, rect) {
                continue;
            }
            // Wet Edges acts on the whole stroke (#2088): the dab records how
            // deep it reaches each pixel and the stroke darkens its own rim
            // when composited, not every dab's.
            self.ctx.rasterize_into(d, false, rect, &mut self.scratch, wet.then_some(&mut self.depth_scratch));
            let col = match self.per_dab_color {
                true => {
                    native[..3].copy_from_slice(&d.color[..3]);
                    Some(&native[..3])
                }
                false => None,
            };
            self.cov.accumulate(rect, &self.scratch, d.opacity, col, wet.then_some(&self.depth_scratch[..]));
            // Bounds track the full dab rectangle (even fully transparent
            // parts), like the damage.
            self.cov.bounds = self.cov.bounds.union(&rect);
        }
        if let Some(dm) = self.dual.as_mut() {
            for d in &duals {
                let rect = self.ctx.dab_rect(d, true);
                if !admit(self.clip, &mut self.dual_area_left, &mut self.refused, rect) {
                    continue;
                }
                self.ctx.rasterize(d, true, rect, &mut self.scratch);
                dm.accumulate(rect, &self.scratch, 1.0, None, None);
            }
        }
        self.dabs_done += dabs.len();
        if let Some(all) = self.all_dabs.as_mut() {
            all.extend_from_slice(&dabs);
        }
        dabs.clear();
        duals.clear();
        self.dab_buf = dabs;
        self.dual_buf = duals;
    }

    /// See [`DabGenerator::wants_time`].
    pub fn wants_time(&self) -> bool {
        self.generator.wants_time()
    }

    /// The string between the brush and the pointer while smoothing lags (see
    /// [`super::dynamics::Smoother::string`]).
    pub fn smoothing_string(&self) -> Option<([f64; 2], [f64; 2])> {
        self.generator.smoothing_string()
    }

    /// Feed input points (any chunking gives the same result).
    pub fn push(&mut self, pts: &[StrokePoint]) {
        self.generator.push(pts, &mut self.dab_buf, &mut self.dual_buf);
        self.raster_pending();
    }

    /// End of stroke (smoothing catch-up, a lone first point).
    pub fn finish(&mut self) {
        self.generator.finish(&mut self.dab_buf, &mut self.dual_buf);
        self.raster_pending();
    }

    /// The primary dabs finishing the stroke now would add, without finishing
    /// it: for live previews of sequential-dab tools.
    pub fn tail_dabs(&self) -> Vec<Dab> {
        let mut generator = self.generator.clone();
        let (mut dabs, mut duals) = (Vec::new(), Vec::new());
        generator.finish(&mut dabs, &mut duals);
        dabs
    }

    /// What finishing the stroke now would add (the smoothing catch-up tail
    /// to the last point, or a lone first dab), for live previews: a renderer
    /// holding copies of the coverage tiles the tail touches with the tail
    /// rendered in, so its composite draws exactly those tiles as
    /// [`finish`](Self::finish) would leave them. `None` when finishing adds
    /// nothing.
    pub fn tail_preview(&self) -> Option<StrokeRenderer> {
        let mut generator = self.generator.clone();
        let (mut dabs, mut duals) = (Vec::new(), Vec::new());
        generator.finish(&mut dabs, &mut duals);
        if dabs.is_empty() && duals.is_empty() {
            return None;
        }
        let mut keys = HashSet::new();
        for r in dabs.iter().map(|d| self.ctx.dab_rect(d, false)).chain(duals.iter().map(|d| self.ctx.dab_rect(d, true))) {
            if r.is_empty() {
                continue;
            }
            for ty in r.y0.div_euclid(COV_TILE)..=(r.y1 - 1).div_euclid(COV_TILE) {
                for tx in r.x0.div_euclid(COV_TILE)..=(r.x1 - 1).div_euclid(COV_TILE) {
                    keys.insert((tx, ty));
                }
            }
        }
        let subset = |m: &CoverageMap| CoverageMap {
            tiles: keys.iter().filter_map(|k| m.tiles.get(&tile_key(*k)).map(|t| (tile_key(*k), t.clone()))).collect(),
            nc: m.nc,
            bounds: m.bounds,
            dirty: HashSet::new(),
        };
        let mut t = StrokeRenderer {
            ctx: self.ctx.clone(),
            generator,
            cov: subset(&self.cov),
            dual: self.dual.as_ref().map(subset),
            nc: self.nc,
            per_dab_color: self.per_dab_color,
            dabs_done: self.dabs_done,
            scratch: Vec::new(),
            depth_scratch: Vec::new(),
            dab_buf: dabs,
            dual_buf: duals,
            all_dabs: None,
            clip: self.clip,
            pre: self.pre.clone(),
            area_left: self.area_left,
            dual_area_left: self.dual_area_left,
            refused: self.refused,
            regions: RegionPool::default(),
        };
        t.raster_pending();
        // Tiles whose coverage the tail doesn't change still composite the
        // same: redraw them all.
        t.cov.dirty.extend(t.cov.tiles.keys().copied().map(tile_coords));
        Some(t)
    }

    /// Mark the coverage tiles over `r` for the next composite (e.g. to
    /// redraw over a preview).
    pub fn mark_dirty(&mut self, r: Rect) {
        if r.is_empty() {
            return;
        }
        for ty in r.y0.div_euclid(COV_TILE)..=(r.y1 - 1).div_euclid(COV_TILE) {
            for tx in r.x0.div_euclid(COV_TILE)..=(r.x1 - 1).div_euclid(COV_TILE) {
                if self.cov.tiles.contains_key(&tile_key((tx, ty))) {
                    self.cov.dirty.insert((tx, ty));
                }
            }
        }
    }

    /// The coverage tiles touched since the last call (or composite), as one
    /// rectangle clipped to the stroke bounds, and forget them: what a live
    /// preview that composites its own paint has to redraw.
    pub fn take_dirty_rect(&mut self) -> Rect {
        let r = self
            .cov
            .take_dirty()
            .into_iter()
            .fold(Rect::EMPTY, |acc, (tx, ty)| acc.union(&Rect::new(tx * COV_TILE, ty * COV_TILE, (tx + 1) * COV_TILE, (ty + 1) * COV_TILE)));
        if let Some(d) = self.dual.as_mut() {
            d.dirty.clear();
        }
        r.intersect(&self.bounds())
    }

    /// Final coverage over `r`, one value per pixel in rows (as
    /// [`dense_coverage`](Self::dense_coverage) over its bounds).
    pub fn coverage_in(&self, r: Rect) -> Vec<f32> {
        (r.y0..r.y1).flat_map(|y| (r.x0..r.x1).map(move |x| (x, y))).map(|(x, y)| self.coverage_at(x, y)).collect()
    }

    /// Final stroke coverage at a pixel (stroke-level masks applied, before
    /// opacity/selection).
    pub fn coverage_at(&self, x: i32, y: i32) -> f32 {
        let c = self.cov.get(x, y);
        if c <= 0.0 {
            return 0.0;
        }
        self.ctx.stroke_mask_wet(c, self.cov.depth(x, y), self.dual.as_ref().map(|d| d.get(x, y)), x, y)
    }

    /// Whether any coverage tile overlaps `r`: outside them
    /// [`coverage_at`](Self::coverage_at) is 0, so a caller scanning a big
    /// area can skip it.
    pub fn touches(&self, r: Rect) -> bool {
        if r.is_empty() {
            return false;
        }
        let (t0x, t0y) = (r.x0.div_euclid(COV_TILE), r.y0.div_euclid(COV_TILE));
        let (t1x, t1y) = ((r.x1 - 1).div_euclid(COV_TILE), (r.y1 - 1).div_euclid(COV_TILE));
        let span = (i64::from(t1x) - i64::from(t0x) + 1).saturating_mul(i64::from(t1y) - i64::from(t0y) + 1);
        if span > self.cov.tiles.len() as i64 {
            return self.cov.tiles.keys().copied().map(tile_coords).any(|(tx, ty)| (t0x..=t1x).contains(&tx) && (t0y..=t1y).contains(&ty));
        }
        (t0y..=t1y).any(|ty| (t0x..=t1x).any(|tx| self.cov.tiles.contains_key(&tile_key((tx, ty)))))
    }

    /// Dense final coverage over the stroke bounds.
    pub fn dense_coverage(&self) -> (Rect, Vec<f32>) {
        let b = self.bounds();
        let w = b.width() as usize;
        let mut out = vec![0.0f32; w * b.height() as usize];
        for (&key, t) in &self.cov.tiles {
            let (tx, ty) = tile_coords(key);
            let tr = Rect::new(tx * COV_TILE, ty * COV_TILE, (tx + 1) * COV_TILE, (ty + 1) * COV_TILE).intersect(&b);
            for y in tr.y0..tr.y1 {
                for x in tr.x0..tr.x1 {
                    let ti = ((y - ty * COV_TILE) * COV_TILE + (x - tx * COV_TILE)) as usize;
                    let c = t.cov[ti];
                    if c > 0.0 {
                        out[(y - b.y0) as usize * w + (x - b.x0) as usize] =
                            self.ctx.stroke_mask_wet(c, t.depth.get(ti).copied(), self.dual.as_ref().map(|d| d.get(x, y)), x, y);
                    }
                }
            }
        }
        (b, out)
    }
}

// With zero angle, the transform only changes signs. For circles, any
// rotation preserves radial distance. Both cases can omit the transform
// (projection is excluded by the caller).
#[inline(never)]
fn rasterize_round(d: &Dab, rect: Rect, out: &mut [f32], profile: TipProfile, aliased: bool) {
    let (cx, cy) = if aliased { grid_center(d.center.x, d.center.y, 2.0 * d.radius) } else { (d.center.x as f32, d.center.y as f32) };
    let ro = d.roundness.max(0.5 / d.radius).min(1.0);
    let rm = (d.radius * ro).max(0.5);
    let w = rect.width() as usize;
    if w == 0 {
        return;
    }
    let reach = if aliased { rm } else { profile.reach().max(rm) };
    let tip = RoundTip { cx, cy, ro, rm, reach2: (reach + 0.5) * (reach + 0.5), profile, alpha: d.alpha, aliased, x0: rect.x0, y0: rect.y0 };
    for (yy, row) in out.chunks_exact_mut(w).enumerate() {
        tip.row(yy, row);
    }
}

/// A round tip's coverage, computed row by row (see [`rasterize_round`]).
#[derive(Clone, Copy)]
struct RoundTip {
    cx: f32,
    cy: f32,
    ro: f32,
    rm: f32,
    reach2: f32,
    profile: TipProfile,
    alpha: f32,
    aliased: bool,
    x0: i32,
    y0: i32,
}

impl RoundTip {
    /// Row `yy` of the tip's rectangle into `row`.
    #[inline(always)]
    fn row(self, yy: usize, row: &mut [f32]) {
        let dy = (self.y0 + yy as i32) as f32 + 0.5 - self.cy;
        // Only the columns the circle can reach; the rest stay 0 (the
        // rasterizer clears its output). The one-pixel margin keeps the
        // span conservative at the edges.
        let half = (self.reach2 - dy * dy).max(0.0).sqrt() / self.ro;
        let first = ((self.cx - half - 0.5 - self.x0 as f32).floor() as i32 - 1).max(0) as usize;
        let end = ((self.cx + half - 0.5 - self.x0 as f32).ceil() as i32 + 2)
            .max(0)
            .min(row.len() as i32) as usize;
        if first >= end {
            return;
        }
        if self.aliased {
            for xx in first..end {
                let dx = (self.x0 + xx as i32) as f32 + 0.5 - self.cx;
                let d2 = (dx * self.ro).powi(2) + dy * dy;
                row[xx] = if d2 < self.reach2 && d2.sqrt() <= self.rm { self.alpha } else { 0.0 };
            }
        } else if self.rm >= 300.0
            && self.profile.shoulder > 4.0
            && self.cx.abs() < 1_000_000.0
            && self.cy.abs() < 1_000_000.0
        {
            let zero = f32x4::splat(0.0);
            let one = f32x4::splat(1.0);
            let reach2 = f32x4::splat(self.reach2);
            let core = f32x4::splat(self.profile.core);
            let shoulder = f32x4::splat(self.profile.shoulder);
            let alpha = f32x4::splat(self.alpha);
            let mut xx = first;
            while xx + 4 <= end {
                // d² and √d stay scalar: SIMD sqrt rounds the same in exact
                // arithmetic but not on every host's edge values; the
                // polynomial is where the time is, and it is bit-exact.
                let at = |k: usize| (self.x0 + (xx + k) as i32) as f32 + 0.5 - self.cx;
                let d2 = [
                    (at(0) * self.ro).powi(2) + dy * dy,
                    (at(1) * self.ro).powi(2) + dy * dy,
                    (at(2) * self.ro).powi(2) + dy * dy,
                    (at(3) * self.ro).powi(2) + dy * dy,
                ];
                let d = f32x4::new([d2[0].sqrt(), d2[1].sqrt(), d2[2].sqrt(), d2[3].sqrt()]);
                let x = (d - core) / shoulder;
                let falloff = soft_exp4(x * x);
                let val = d.simd_le(core).select(one, falloff);
                let out = f32x4::new(d2).simd_ge(reach2).select(zero, val * alpha);
                row[xx..xx + 4].copy_from_slice(&out.to_array());
                xx += 4;
            }
            for xx in xx..end {
                let dx = (self.x0 + xx as i32) as f32 + 0.5 - self.cx;
                let d2 = (dx * self.ro).powi(2) + dy * dy;
                let val = if d2 >= self.reach2 { 0.0 } else { self.profile.falloff(d2.sqrt()) };
                row[xx] = if val <= 0.0 { 0.0 } else { val * self.alpha };
            }
        } else {
            for xx in first..end {
                let dx = (self.x0 + xx as i32) as f32 + 0.5 - self.cx;
                let d2 = (dx * self.ro).powi(2) + dy * dy;
                let val = if d2 >= self.reach2 { 0.0 } else { self.profile.falloff(d2.sqrt()) };
                row[xx] = if val <= 0.0 { 0.0 } else { val * self.alpha };
            }
        }
    }
}

/// The general rasterizer's per-dab state, one row at a time (see
/// [`BrushContext::rasterize_into`]).
#[derive(Clone, Copy)]
struct GeneralTip<'a> {
    ctx: &'a BrushContext,
    d: &'a Dab,
    mips: Option<&'a Mips>,
    x0: i32,
    y0: i32,
    aliased: bool,
    small: bool,
    noise: bool,
    tex_tip: bool,
    wet: bool,
    cx: f32,
    cy: f32,
    sn: f32,
    cs: f32,
    fx: f32,
    fy: f32,
    proj: Option<(f32, f32, f32)>,
    r: f32,
    ro: f32,
    rm: f32,
    profile: TipProfile,
    reach2: f32,
    small_reach2: f32,
    level: usize,
    inv_scale: f32,
    tw: f32,
    th: f32,
    /// Tests: scan every pixel of the row (read on the calling thread, see
    /// [`FULL_SCAN`]).
    full_scan: bool,
}

impl GeneralTip<'_> {
    /// The pixels `first..end` of a row `w` wide (at `dy` from the centre)
    /// that a sampled tip can cover. The tip covers only part of its dab's
    /// square (the square fits any rotation), and pixel to tip is affine, so
    /// they are one run, solved from two points of the row. The run is solved
    /// for a tip grown by `SLACK` texels and two more pixels each side
    /// (rounding, at any angle), and every pixel in it still takes the exact
    /// per-pixel test in [`row`](Self::row).
    #[inline(always)]
    fn sampled_run(self, dy: f32, w: usize) -> (usize, usize) {
        const SLACK: f64 = 0.05;
        if self.full_scan || self.mips.is_none() || (self.aliased && self.ctx.brush.square) {
            return (0, w);
        }
        let at = |dx: f32| {
            let (u, v) = self.to_tip(dx, dy);
            (f64::from(u * self.inv_scale + self.tw / 2.0), f64::from(-(v / self.ro) * self.inv_scale + self.th / 2.0))
        };
        let ((p0, q0), (p1, q1)) = (at(0.0), at(1.0));
        let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
        let (min, maxs) = (-1.0 - SLACK, [f64::from(self.tw) + 1.0 + SLACK, f64::from(self.th) + 1.0 + SLACK]);
        for ((a, slope), max) in [(p0, p1 - p0), (q0, q1 - q0)].into_iter().zip(maxs) {
            if !(a.is_finite() && slope.is_finite()) {
                return (0, w);
            }
            if slope == 0.0 {
                if a < min || a > max {
                    return (0, 0);
                }
            } else {
                let (t0, t1) = ((min - a) / slope, (max - a) / slope);
                lo = lo.max(t0.min(t1));
                hi = hi.min(t0.max(t1));
            }
        }
        if lo > hi {
            return (0, 0);
        }
        // dx = x + 0.5 − cx with x = x0 + xx.
        let off = f64::from(self.cx) - 0.5 - f64::from(self.x0);
        let first = (lo + off).floor() - 2.0;
        let end = (hi + off).ceil() + 3.0;
        (first.clamp(0.0, w as f64) as usize, end.clamp(0.0, w as f64) as usize)
    }

    /// A pixel offset from the dab centre in tip space: to y-up, project,
    /// rotate by -angle, flip.
    #[inline(always)]
    fn to_tip(self, dx: f32, dy: f32) -> (f32, f32) {
        let (mut ux, mut uy) = (dx, -dy);
        if let Some((ax, ay, k)) = self.proj {
            let t = (ux * ax + uy * ay) * k;
            ux += t * ax;
            uy += t * ay;
        }
        ((ux * self.cs + uy * self.sn) * self.fx, (-ux * self.sn + uy * self.cs) * self.fy)
    }

    /// Row `yy` of the dab's rectangle into `row` (and its depth into
    /// `depth_row`).
    #[inline(always)]
    fn row(self, yy: usize, row: &mut [f32], mut depth_row: Option<&mut [f32]>) {
        let Self {
            ctx, d, mips, x0, y0, aliased, small, noise, tex_tip, wet, cx, cy, r, ro, rm, profile, reach2, small_reach2, level, inv_scale, tw, th, ..
        } = self;
        let b = &ctx.brush;
        let y = y0 + yy as i32;
        let dy = y as f32 + 0.5 - cy;
        let (first, end) = self.sampled_run(dy, row.len());
        for (xx, dst) in row.iter_mut().enumerate().take(end).skip(first) {
            let x = x0 + xx as i32;
            let dx = x as f32 + 0.5 - cx;
            let (u, v) = self.to_tip(dx, dy);
            let (mut val, rn) = match mips {
                // Block: the whole-pixel square, hard (the Eraser's Block
                // mode).
                _ if aliased && b.square => {
                    if dx.abs() >= r || dy.abs() >= r {
                        continue;
                    }
                    (1.0, 0.0)
                }
                None if small => {
                    let d2 = (u * ro).powi(2) + v * v;
                    if d2 >= small_reach2 {
                        continue;
                    }
                    let mut sum = 0.0;
                    for sy in SUBPIXEL {
                        for sx in SUBPIXEL {
                            let (su, sv) = self.to_tip(dx + sx, dy + sy);
                            let sd = ((su * ro).powi(2) + sv * sv).sqrt();
                            // Each sample takes the tip's own edge, so the
                            // covered area changes smoothly with the dab's
                            // position.
                            sum += profile.falloff(sd);
                        }
                    }
                    (sum / (SUBPIXEL.len() * SUBPIXEL.len()) as f32, d2.sqrt() / rm)
                }
                None => {
                    let d2 = (u * ro).powi(2) + v * v;
                    if d2 >= reach2 {
                        continue;
                    }
                    let dd = d2.sqrt();
                    let val = if aliased { if dd <= rm { 1.0 } else { 0.0 } } else { profile.coverage(dd) };
                    (val, dd / rm)
                }
                Some(m) => {
                    let (px, py) = (u * inv_scale + tw / 2.0, -(v / ro) * inv_scale + th / 2.0);
                    if px < -1.0 || py < -1.0 || px > tw + 1.0 || py > th + 1.0 {
                        continue;
                    }
                    let s = m.sample_clamped(level, px / tw, py / th);
                    let val = if aliased { if s >= 0.5 { 1.0 } else { 0.0 } } else { s };
                    (val, 1.0 - s)
                }
            };
            if val <= 0.0 {
                continue;
            }
            if noise && val < 1.0 {
                let n = hash2(x, y, NOISE_SALT);
                let hard = if n < val { 1.0 } else { 0.0 };
                val += (hard - val) * 0.7;
            }
            if tex_tip {
                val = texture_combine(b.texture.mode, val, ctx.texture_at(x, y), d.depth);
            }
            if wet {
                val *= wet_factor(rn);
            }
            if let Some(slot) = depth_row.as_deref_mut().and_then(|dp| dp.get_mut(xx)) {
                *slot = (1.0 - rn).clamp(0.0, 1.0);
            }
            *dst = val * d.alpha;
        }
    }
}

// ---------------------------------------------------------------------------
// Compositing onto pixels (T6): the stroke buffer over straight RGBA8
// ---------------------------------------------------------------------------

/// Normal-mode "source over destination" at coverage `k`, straight RGBA f32
/// (the spec's `over_native` at `a_idx = 3`; the formula works in
/// premultiplied terms, the stored pixels are straight).
#[inline]
pub(crate) fn over_rgba(dst: &mut [f32], src: &[f32], k: f32, lock_transparency: bool) {
    let (da, sa) = (dst[3], src[3] * k);
    // Zero-weight source-over must preserve even the native float channel
    // bits.
    if sa <= 0.0 {
        return;
    }
    if lock_transparency {
        // Alpha kept: source atop, the colour moves by the source alpha alone
        // (#5783).
        for c in 0..3 {
            dst[c] += (src[c] - dst[c]) * sa;
        }
        return;
    }
    let oa = sa + da * (1.0 - sa);
    if oa > 0.0 {
        for c in 0..3 {
            dst[c] = (src[c] * sa + dst[c] * da * (1.0 - sa)) / oa;
        }
    }
    dst[3] = oa;
}

/// What [`StrokeRenderer::composite_union_live`] drew last: the coverage
/// tiles of the passes' smoothing tails (redrawn without them next time) and
/// the merged bounds.
#[derive(Clone, Debug, Default)]
pub struct UnionLive {
    tail_keys: StdHashSet<(i32, i32)>,
    bounds: Rect,
}

impl UnionLive {
    /// The merged bounds of the finished passes, as last drawn.
    pub fn bounds(&self) -> Rect {
        self.bounds
    }
}

impl StrokeRenderer {
    /// Coverage tiles (stroke and Dual Brush) changed since the last call or
    /// composite, into `keys`; forgets them.
    fn drain_dirty_into(&mut self, keys: &mut HashSet<(i32, i32)>) {
        keys.extend(self.cov.dirty.drain());
        if let Some(d) = self.dual.as_mut() {
            keys.extend(d.dirty.drain());
        }
    }

    /// Every coverage tile (stroke and Dual Brush), into `keys`.
    fn keys_into(&self, keys: &mut HashSet<(i32, i32)>) {
        keys.extend(self.cov.tiles.keys().copied().map(tile_coords));
        if let Some(d) = &self.dual {
            keys.extend(d.tiles.keys().copied().map(tile_coords));
        }
    }

    /// Composite the union of this stroke and a mirrored pass as one stroke.
    /// This keeps overlapping dabs on a symmetry axis under one opacity
    /// ceiling at every bit depth.
    pub fn composite_union(&self, other: &Self, pre: &Surface, target: &mut Surface, selection: Option<&GraySelection>, lock_transparency: bool) -> Rect {
        self.composite_union_many(std::iter::once(other), pre, target, selection, lock_transparency)
    }

    /// Combine all symmetry passes before applying brush opacity and
    /// selection once.
    pub fn composite_union_many<'a>(
        &self,
        others: impl IntoIterator<Item = &'a Self>,
        pre: &Surface,
        target: &mut Surface,
        selection: Option<&GraySelection>,
        lock_transparency: bool,
    ) -> Rect {
        self.composite_union_pre(others, Pre::Surf(pre), target, selection, lock_transparency)
    }

    /// [`composite_union_many`](Self::composite_union_many) onto a target
    /// nothing has touched since the passes began — the same tile-by-tile
    /// reading of the target as [`composite_onto_self`](Self::composite_onto_self),
    /// no clone of the surface.
    pub fn composite_union_onto_self<'a>(
        &self,
        others: impl IntoIterator<Item = &'a Self>,
        target: &mut Surface,
        selection: Option<&GraySelection>,
        lock_transparency: bool,
    ) -> Rect {
        self.composite_union_pre(others, Pre::Target, target, selection, lock_transparency)
    }

    fn composite_union_pre<'a>(
        &self,
        others: impl IntoIterator<Item = &'a Self>,
        pre: Pre<'_>,
        target: &mut Surface,
        selection: Option<&GraySelection>,
        lock_transparency: bool,
    ) -> Rect {
        let mut merged = self.clone();
        for other in others {
            merged.cov.union_max(&other.cov);
            if let (Some(to), Some(from)) = (&mut merged.dual, &other.dual) {
                to.union_max(from);
            }
        }
        merged.composite_pre(pre, target, selection, lock_transparency, true)
    }

    /// Live preview of a stroke painted as several passes (the stroke, then
    /// its symmetry mirrors): leaves `target` as finishing every pass now and
    /// compositing them with
    /// [`composite_union_many`](Self::composite_union_many) over `pre` would,
    /// but redraws only the coverage tiles that changed since the previous
    /// call (new dabs, and the smoothing tail now and before). `full` redraws
    /// every tile: on the first call, or when a pass joins. Returns the
    /// damaged rectangle.
    pub fn composite_union_live(
        passes: &mut [&mut Self],
        live: &mut UnionLive,
        full: bool,
        pre: &Surface,
        target: &mut Surface,
        selection: Option<&GraySelection>,
        lock_transparency: bool,
    ) -> Rect {
        let mut keys = std::mem::take(&mut live.tail_keys);
        for p in passes.iter_mut() {
            p.drain_dirty_into(&mut keys);
            if full {
                p.keys_into(&mut keys);
            }
        }
        let tails: Vec<_> = passes.iter().map(|p| p.tail_preview()).collect();
        let mut tail_keys = HashSet::new();
        for t in tails.iter().flatten() {
            t.keys_into(&mut tail_keys);
        }
        keys.extend(&tail_keys);
        let mut merged: Option<Self> = None;
        for (p, t) in passes.iter().zip(&tails) {
            let cov = p.cov.finished_subset(t.as_ref().map(|t| &t.cov), &keys);
            let dual = p.dual.as_ref().map(|d| d.finished_subset(t.as_ref().and_then(|t| t.dual.as_ref()), &keys));
            match merged.as_mut() {
                None => {
                    merged = Some(Self {
                        ctx: p.ctx.clone(),
                        generator: p.generator.clone(),
                        cov,
                        dual,
                        nc: p.nc,
                        per_dab_color: p.per_dab_color,
                        dabs_done: p.dabs_done,
                        scratch: Vec::new(),
                        depth_scratch: Vec::new(),
                        dab_buf: Vec::new(),
                        dual_buf: Vec::new(),
                        all_dabs: None,
                        clip: p.clip,
                        pre: p.pre.clone(),
                        area_left: p.area_left,
                        dual_area_left: p.dual_area_left,
                        refused: p.refused,
                        regions: RegionPool::default(),
                    })
                }
                Some(m) => {
                    m.cov.union_max(&cov);
                    if let (Some(to), Some(from)) = (&mut m.dual, &dual) {
                        to.union_max(from);
                    }
                }
            }
        }
        let Some(mut merged) = merged else { return Rect::EMPTY };
        let (before, after) = (live.bounds, merged.bounds());
        // Back to the pre-stroke pixels where the previous call drew and
        // nothing covers now.
        let mut keys: Vec<_> = keys.into_iter().collect();
        keys.sort_unstable();
        let mut dmg = Rect::EMPTY;
        let mut region = Vec::new();
        for &(tx, ty) in &keys {
            let tile = Rect::new(tx * COV_TILE, ty * COV_TILE, (tx + 1) * COV_TILE, (ty + 1) * COV_TILE);
            let old = tile.intersect(&before);
            if !old.is_empty() {
                pre.read_region_into(old, &mut region);
                target.write_region(old, &region);
                dmg = dmg.union(&old);
            }
            if merged.cov.tiles.contains_key(&tile_key((tx, ty))) {
                dmg = dmg.union(&tile.intersect(&after));
            }
        }
        merged.composite(pre, target, selection, lock_transparency, true);
        live.tail_keys = tail_keys;
        live.bounds = after;
        dmg
    }

    /// One step of a live preview that shows the stroke as finishing it now
    /// would (see [`tail_preview`](Self::tail_preview)): takes back the
    /// previous step's tail `old`, composites the tiles that changed, then
    /// the new tail. Returns the damage and the new tail's rectangle (the
    /// next step's `old`).
    ///
    /// A tile the tail redraws is composited once, by the tail: it starts
    /// from `pre` and covers at least what the stroke's own composite would
    /// write there. And `old` is copied back from `pre` only where no tile
    /// composite rewrites it anyway. Big brushes' tails span hundreds of
    /// tiles, so doing both twice cost as much as the rest of the frame.
    pub fn composite_live(&mut self, old: Rect, pre: &Surface, target: &mut Surface, selection: Option<&GraySelection>, lock_transparency: bool) -> (Rect, Rect) {
        let mut tail = self.tail_preview();
        let redrawn_by_tail: HashSet<u64> = tail.as_ref().map(|t| t.cov.tiles.keys().copied().collect()).unwrap_or_default();
        if !old.is_empty() {
            self.mark_dirty(old);
            let bounds = self.bounds();
            let tail_bounds = tail.as_ref().map_or(Rect::EMPTY, |t| t.bounds());
            let mut region = Vec::new();
            for ty in old.y0.div_euclid(COV_TILE)..=(old.y1 - 1).div_euclid(COV_TILE) {
                for tx in old.x0.div_euclid(COV_TILE)..=(old.x1 - 1).div_euclid(COV_TILE) {
                    let tile = Rect::new(tx * COV_TILE, ty * COV_TILE, (tx + 1) * COV_TILE, (ty + 1) * COV_TILE);
                    let part = tile.intersect(&old);
                    let written = if redrawn_by_tail.contains(&tile_key((tx, ty))) {
                        tile.intersect(&tail_bounds)
                    } else if self.cov.tiles.contains_key(&tile_key((tx, ty))) {
                        tile.intersect(&bounds)
                    } else {
                        Rect::EMPTY
                    };
                    if part.is_empty() || written.contains_rect(&part) {
                        continue;
                    }
                    pre.read_region_into(part, &mut region);
                    target.write_region(part, &region);
                }
            }
        }
        self.cov.dirty.retain(|k| !redrawn_by_tail.contains(&tile_key(*k)));
        let mut dmg = old.union(&self.composite(pre, target, selection, lock_transparency, false));
        let tail_rect = tail.as_mut().map_or(Rect::EMPTY, |t| t.composite(pre, target, selection, lock_transparency, false));
        dmg = dmg.union(&tail_rect);
        (dmg, tail_rect)
    }

    /// Composite the stroke buffer onto `target`, reading original pixels
    /// from `pre` (the pre-stroke surface; pass a clone of the target taken
    /// before the first `push`). With `all = false` only tiles touched since
    /// the last composite are processed (interactive use). Returns the
    /// damaged rectangle.
    ///
    /// RGBA8 port of the spec's composite: the target's channels are 4 with
    /// alpha at 3, per-dab colour is RGB, the target is 8-bit so changed
    /// pixels dither (unless the stroke is aliased), and the quantisation is
    /// the house `ties_even_u8`.
    pub fn composite(&mut self, pre: &Surface, target: &mut Surface, selection: Option<&GraySelection>, lock_transparency: bool, all: bool) -> Rect {
        self.composite_pre(Pre::Surf(pre), target, selection, lock_transparency, all)
    }

    /// [`composite`](Self::composite) over every tile, onto a target nothing
    /// has touched since the stroke began: the pre-stroke pixels are the
    /// target's own, read tile by tile before that tile is written (a batch
    /// reads all of its tiles before it writes any, and tiles do not
    /// overlap). What a replay needs — a clone of the whole surface per stroke
    /// cost more than the stroke itself at a picture's size. Returns the
    /// damaged rectangle.
    pub fn composite_onto_self(&mut self, target: &mut Surface, selection: Option<&GraySelection>, lock_transparency: bool) -> Rect {
        self.composite_pre(Pre::Target, target, selection, lock_transparency, true)
    }

    fn composite_pre(&mut self, pre: Pre<'_>, target: &mut Surface, selection: Option<&GraySelection>, lock_transparency: bool, all: bool) -> Rect {
        let keys: Vec<(i32, i32)> = if all {
            self.cov.dirty.clear();
            let mut k: Vec<_> = self.cov.tiles.keys().copied().map(tile_coords).collect();
            k.sort_unstable();
            k
        } else {
            self.cov.take_dirty()
        };
        if let Some(d) = self.dual.as_mut() {
            d.dirty.clear();
        }
        let bounds = self.bounds();
        let b = &self.ctx.brush;
        let opacity = b.opacity.clamp(0.0, 1.0);
        let src: [f32; 4] = b.color;
        // 8-bit targets: the pixels the stroke changes are dithered as they
        // are quantised, so soft, low-flow strokes don't band (see
        // `dither8`). Aliased strokes (the Pencil, the Eraser's Pencil and
        // Block modes) paint every pixel by the same amount, so they have no
        // gradient to band and are not dithered: a Pencil line at partial
        // opacity is one flat colour, as in Photoshop, not grain that a
        // tolerance-0 Magic Wand or Paint Bucket trips on.
        let dither = !b.aliased;
        let mut dmg = Rect::EMPTY;
        // Each tile composites into a buffer of its own; the writes to the
        // target go one by one, in order. Batches keep the pending buffers
        // few, and the pool keeps them from one composite to the next.
        const BATCH: usize = 256;
        let mut pool = std::mem::take(&mut self.regions.0);
        for batch in keys.chunks(BATCH) {
            let mut items: Vec<((i32, i32), Rect, Vec<f32>)> =
                batch.iter().map(|&key| (key, Rect::EMPTY, pool.pop().unwrap_or_default())).collect();
            for (key, done, region) in items.iter_mut() {
                let (tx, ty) = *key;
                let Some(tile) = self.cov.tiles.get(&tile_key((tx, ty))) else { continue };
                let tr = Rect::new(tx * COV_TILE, ty * COV_TILE, (tx + 1) * COV_TILE, (ty + 1) * COV_TILE).intersect(&bounds);
                if tr.is_empty() {
                    continue;
                }
                match pre {
                    Pre::Surf(s) => s.read_region_into(tr, region),
                    Pre::Target => target.read_region_into(tr, region),
                }
                let sel = selection.map(|s| s.read_region(tr));
                // The Dual Brush's coverage lies on the same tile grid: one
                // lookup per tile, not one per pixel (`CoverageMap::get`
                // reads 0 where it has no tile).
                let dual = self.dual.as_ref().map(|d| d.tiles.get(&tile_key((tx, ty))));
                // Per-dab colour rewrites the source per pixel, so each tile
                // works on its own copy that starts from the brush colour.
                let mut src = src;
                let w = tr.width() as usize;
                for y in tr.y0..tr.y1 {
                    for x in tr.x0..tr.x1 {
                        let ti = ((y - ty * COV_TILE) * COV_TILE + (x - tx * COV_TILE)) as usize;
                        let c = tile.cov[ti];
                        if c <= 0.0 {
                            continue;
                        }
                        let i = (y - tr.y0) as usize * w + (x - tr.x0) as usize;
                        let m = self.ctx.stroke_mask_wet(c, tile.depth.get(ti).copied(), dual.map(|t| t.map_or(0.0, |t| t.cov[ti])), x, y);
                        let s = sel.as_ref().map_or(1.0, |v| v[i]);
                        let mut k = (m * opacity * s).min(1.0);
                        if k <= 0.0 {
                            continue;
                        }
                        if b.mode.0 == Mode::Dissolve {
                            k = if hash2(x, y, b.seed) < k { 1.0 } else { 0.0 };
                            if k == 0.0 {
                                continue;
                            }
                        }
                        let px = &mut region[i * 4..(i + 1) * 4];
                        if b.erase {
                            if !lock_transparency {
                                px[3] *= 1.0 - k;
                            }
                            if dither {
                                dither8(px, x, y);
                            }
                            continue;
                        }
                        if lock_transparency && px[3] <= 0.0 {
                            continue;
                        }
                        if self.per_dab_color && !tile.col.is_empty() {
                            let p = &tile.col[ti * 3..(ti + 1) * 3];
                            for ch in 0..3 {
                                src[ch] = p[ch] / c;
                            }
                        }
                        if b.behind {
                            let da = px[3];
                            if lock_transparency || da >= 1.0 {
                                continue;
                            }
                            let underneath = src[3] * k * (1.0 - da);
                            let alpha = da + underneath;
                            if alpha > 0.0 {
                                for channel in 0..3 {
                                    px[channel] = (px[channel] * da + src[channel] * underneath) / alpha;
                                }
                                px[3] = alpha;
                            }
                        } else if matches!(b.mode.0, Mode::Normal | Mode::Dissolve) {
                            over_rgba(px, &src, k, lock_transparency);
                        } else {
                            let d = [px[0], px[1], px[2], px[3]];
                            let o = if lock_transparency {
                                blend32::composite_atop(b.mode.0, d, src, k)
                            } else {
                                blend32::composite(b.mode.0, d, src, k)
                            };
                            px.copy_from_slice(&o);
                        }
                        if dither {
                            dither8(px, x, y);
                        }
                    }
                }
                *done = tr;
            }
            for (_, tr, region) in items {
                if !tr.is_empty() {
                    target.write_region(tr, &region);
                    dmg = dmg.union(&tr);
                }
                pool.push(region);
            }
        }
        self.regions.0 = pool;
        if all { bounds } else { dmg }
    }

    /// Adopt the session buffer as this stroke's pre-stroke snapshot (the
    /// wasm live path: the host seeds the buffer with the layer's raster
    /// after creating the renderer; the first incremental composite uses it
    /// as `pre` and every later composite writes over the accumulating
    /// target).
    pub fn adopt_pre(&mut self, pre: &Surface) {
        self.pre = Some(pre.clone());
    }

    /// Incremental composite over the adopted `pre`: only the changed tiles
    /// land; the pre-stroke snapshot stays fixed. Returns the damaged
    /// rectangle (empty when `adopt_pre` hasn't run yet).
    pub fn composite_incremental(&mut self, target: &mut Surface, selection: Option<&GraySelection>, lock_transparency: bool) -> Rect {
        // take & restore `pre` instead of cloning the full-canvas buffer on every move
        let Some(pre) = self.pre.take() else { return Rect::EMPTY };
        let dmg = self.composite(&pre, target, selection, lock_transparency, false);
        self.pre = Some(pre);
        dmg
    }
}

/// Render a whole stroke onto `target` (one-shot). Returns the damaged
/// rectangle.
pub fn render_stroke(
    target: &mut Surface,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
    lock_transparency: bool,
    zoom: f32,
) -> Rect {
    render_stroke_clipped(target, brush, points, selection, lock_transparency, zoom, None)
}

/// Apply a whole stroke onto `target` (one-shot; the spec's lib-level
/// entry). Returns the damaged rectangle.
pub fn apply_stroke(
    target: &mut Surface,
    stroke: &super::Stroke,
    selection: Option<&GraySelection>,
    lock_transparency: bool,
) -> Rect {
    render_stroke(target, &stroke.brush, &stroke.points, selection, lock_transparency, 1.0)
}

/// [`render_stroke`] that only rasterizes dabs reaching `clip` (see
/// [`StrokeRenderer::with_clip`]).
pub fn render_stroke_clipped(
    target: &mut Surface,
    brush: &BrushSettings,
    points: &[StrokePoint],
    selection: Option<&GraySelection>,
    lock_transparency: bool,
    zoom: f32,
    clip: Option<Rect>,
) -> Rect {
    if points.is_empty() {
        return Rect::EMPTY;
    }
    let pre = target.clone();
    let mut r = StrokeRenderer::new(brush, Some(3), zoom);
    if let Some(c) = clip {
        r = r.with_clip(c);
    }
    r.push(points);
    r.finish();
    r.composite(&pre, target, selection, lock_transparency, true)
}

#[cfg(test)]
mod composite_tests;

#[cfg(test)]
mod coverage_tests;

#[cfg(test)]
mod budget_tests;

#[cfg(test)]
mod reference_tests;

#[cfg(test)]
mod tip_geometry_tests {
    use super::*;

    fn stroke(points: &[(f64, f64)], size: f32) -> super::super::Stroke {
        super::super::Stroke {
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
        let s = super::super::Stroke { brush: BrushSettings { spacing: 1.0, pressure_size: false, size: 10.0, ..Default::default() }, ..s };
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
