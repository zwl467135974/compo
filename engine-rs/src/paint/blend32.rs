//! The paint engine's per-pixel f32 brush blending over straight RGBA
//! (Photoshop's brush blend, distinct from the layer compositor's u8 paths
//! in `crate::blend` — the layer file is parity-gated and untouched; the
//! brush blend is its own f32 family).
//!
//! Ported from the executable spec (docs/photocraft-paint-study.md §3;
//! photocraft `crates/color/src/blend.rs`, MIT/Apache-2.0 — see NOTICE.md),
//! restricted to compo's 27-mode set: the Paint.NET extras (Reflect, Glow,
//! Negation, Xor, the PaintNet burn/dodge) do not exist in compo's
//! vocabulary, and the HDR (above-1) wide paths are unnecessary for the
//! RGBA8 brush target.

use crate::blend::Mode;

/// `B(cb, cs)` for one channel, clipped at 1 (Linear Dodge and Divide).
#[inline]
fn channel(mode: Mode, cb: f32, cs: f32) -> f32 {
    match mode {
        Mode::Normal | Mode::Dissolve => cs,
        Mode::Darken => cb.min(cs),
        Mode::Multiply => cb * cs,
        Mode::ColorBurn => color_burn(cb, cs),
        Mode::LinearBurn => (cb + cs - 1.0).max(0.0),
        Mode::Lighten => cb.max(cs),
        Mode::Screen => cb + cs - cb * cs,
        Mode::ColorDodge => color_dodge(cb, cs),
        Mode::LinearDodge => (cb + cs).min(1.0),
        Mode::Overlay => hard_light(cs, cb),
        Mode::SoftLight => soft_light_ps(cb, cs),
        Mode::HardLight => hard_light(cb, cs),
        Mode::VividLight if cs <= 0.0 => 0.0,
        Mode::VividLight if cs >= 1.0 => 1.0,
        Mode::VividLight => {
            if cs <= 0.5 {
                color_burn(cb, 2.0 * cs)
            } else {
                color_dodge(cb, 2.0 * (cs - 0.5))
            }
        }
        Mode::LinearLight => (cb + 2.0 * cs - 1.0).clamp(0.0, 1.0),
        Mode::PinLight => {
            if cs <= 0.5 {
                cb.min(2.0 * cs)
            } else {
                cb.max(2.0 * cs - 1.0)
            }
        }
        Mode::HardMix => {
            if vivid_light_hard_mix(cb, cs) >= 0.5 - 1e-6 {
                1.0
            } else {
                0.0
            }
        }
        Mode::Difference => (cb - cs).abs(),
        Mode::Exclusion => cb + cs - 2.0 * cb * cs,
        Mode::Subtract => (cb - cs).max(0.0),
        Mode::Divide => {
            if cs <= 0.0 {
                if cb <= 0.0 { 0.0 } else { 1.0 }
            } else {
                (cb / cs).min(1.0)
            }
        }
        // Non-separable modes are handled by `blend_rgb`; unreachable here.
        _ => cs,
    }
}

fn reflect(cb: f32, cs: f32) -> f32 {
    if cs >= 1.0 { 1.0 } else { (cb * cb / (1.0 - cs)).min(1.0) }
}

#[inline]
fn vivid_light_hard_mix(cb: f32, cs: f32) -> f32 {
    const EDGE: f32 = 1e-4;
    if cs <= 0.5 {
        if cb >= 1.0 - EDGE {
            1.0
        } else if cs <= 0.0 {
            0.0
        } else {
            1.0 - ((1.0 - cb) / (2.0 * cs)).min(1.0)
        }
    } else if cb <= EDGE {
        0.0
    } else if cs >= 1.0 {
        1.0
    } else {
        (cb / (2.0 * (1.0 - cs))).min(1.0)
    }
}

#[inline]
fn color_burn(cb: f32, cs: f32) -> f32 {
    if cb >= 1.0 {
        1.0
    } else if cs <= 0.0 {
        0.0
    } else {
        1.0 - ((1.0 - cb) / cs).min(1.0)
    }
}

#[inline]
fn color_dodge(cb: f32, cs: f32) -> f32 {
    if cb <= 0.0 {
        0.0
    } else if cs >= 1.0 {
        1.0
    } else {
        (cb / (1.0 - cs)).min(1.0)
    }
}

#[inline]
fn hard_light(cb: f32, cs: f32) -> f32 {
    if cs <= 0.5 {
        cb * 2.0 * cs
    } else {
        let s = 2.0 * cs - 1.0;
        cb + s - cb * s
    }
}

/// Photoshop's Soft Light: the W3C/PDF curve. In the upper half (`cs > 0.5`)
/// the backdrop moves towards `D(cb)`, which is `sqrt(cb)` above a quarter
/// and the cubic `((16·cb − 12)·cb + 4)·cb` below it; with `sqrt` throughout,
/// dark backdrops came out up to 20 levels too light (#8804, measured on
/// psd-tools `blend-modes/rgb-blend-modes.psd`).
#[inline]
fn soft_light_ps(cb: f32, cs: f32) -> f32 {
    if cs <= 0.5 {
        2.0 * cb * cs + cb * cb * (1.0 - 2.0 * cs)
    } else {
        let b = cb.max(0.0);
        let d = if b <= 0.25 { ((16.0 * b - 12.0) * b + 4.0) * b } else { b.sqrt() };
        2.0 * cb * (1.0 - cs) + d * (2.0 * cs - 1.0)
    }
}

// ---- non-separable helpers (W3C Compositing Level 1) ----

#[inline]
pub(crate) fn lum(c: [f32; 3]) -> f32 {
    0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
}

/// ClipColor: moves `c` towards its grey ([`lum`]) until every channel is
/// within 0..=1, keeping the luminosity. Outside the gamut no colour of that
/// luminosity exists: the plain formula turned colours inside out, so such
/// colours become their grey.
fn clip_color(c: [f32; 3]) -> [f32; 3] {
    let l = lum(c);
    let n = c[0].min(c[1]).min(c[2]);
    let x = c[0].max(c[1]).max(c[2]);
    let mut out = c;
    if n < 0.0 {
        let d = l - n;
        for v in &mut out {
            *v = if l > 0.0 && d > 0.0 { l + (*v - l) * l / d } else { l };
        }
    }
    if x > 1.0 {
        let d = x - l;
        for v in &mut out {
            *v = if l < 1.0 && d > 0.0 { l + (*v - l) * (1.0 - l) / d } else { l };
        }
    }
    out
}

/// `c` with its luminosity moved to `l`, clipped back into gamut towards
/// grey.
fn set_lum(c: [f32; 3], l: f32) -> [f32; 3] {
    let d = l - lum(c);
    clip_color([c[0] + d, c[1] + d, c[2] + d])
}

fn sat(c: [f32; 3]) -> f32 {
    c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2])
}

fn set_sat(c: [f32; 3], s: f32) -> [f32; 3] {
    let mut idx = [0usize, 1, 2];
    idx.sort_by(|&a, &b| c[a].partial_cmp(&c[b]).unwrap_or(std::cmp::Ordering::Equal));
    let (imin, imid, imax) = (idx[0], idx[1], idx[2]);
    let mut out = [0.0f32; 3];
    if c[imax] > c[imin] {
        out[imid] = (c[imid] - c[imin]) * s / (c[imax] - c[imin]);
        out[imax] = s;
    }
    out[imin] = 0.0;
    out
}

/// Blend a whole RGB triple: `B(Cb, Cs)` including non-separable modes.
pub fn blend_rgb(mode: Mode, cb: [f32; 3], cs: [f32; 3]) -> [f32; 3] {
    match mode {
        Mode::Hue => set_lum(set_sat(cs, sat(cb)), lum(cb)),
        Mode::Saturation => set_lum(set_sat(cb, sat(cs)), lum(cb)),
        Mode::ColorMode => set_lum(cs, lum(cb)),
        Mode::Luminosity => set_lum(cb, lum(cs)),
        Mode::DarkerColor => {
            if lum(cs) < lum(cb) {
                cs
            } else {
                cb
            }
        }
        Mode::LighterColor => {
            if lum(cs) > lum(cb) {
                cs
            } else {
                cb
            }
        }
        m => [channel(m, cb[0], cs[0]), channel(m, cb[1], cs[1]), channel(m, cb[2], cs[2])],
    }
}

/// Photoshop's blend: `B(Cb, Cs)` composited source-over with the
/// (already opacity-weighted) source alpha — the W3C/Cairo formula, so a
/// semi-transparent source keeps the backdrop showing through.
pub fn composite(mode: Mode, backdrop: [f32; 4], source: [f32; 4], opacity: f32) -> [f32; 4] {
    let ab = backdrop[3];
    let as_ = source[3] * opacity;
    if as_ <= 0.0 {
        return backdrop;
    }
    let cb = [backdrop[0], backdrop[1], backdrop[2]];
    let cs = [source[0], source[1], source[2]];
    let b = blend_rgb(mode, cb, cs);
    let ao = as_ + ab * (1.0 - as_);
    if ao <= 0.0 {
        return [0.0; 4];
    }
    let mut out = [0.0f32; 4];
    for i in 0..3 {
        let premul = (1.0 - as_) * ab * cb[i] + (1.0 - ab) * as_ * cs[i] + as_ * ab * b[i];
        out[i] = premul / ao;
    }
    out[3] = ao;
    out
}

/// [`composite`] with the backdrop's alpha kept (Lock Transparent Pixels):
/// "source atop", `Co = (1−αs)·Cb + αs·B(Cb,Cs)`, `αo = αb`. Unlike
/// source-over followed by restoring the alpha, a half-transparent backdrop
/// takes the new colour by `αs` alone.
pub fn composite_atop(mode: Mode, backdrop: [f32; 4], source: [f32; 4], opacity: f32) -> [f32; 4] {
    let as_ = source[3] * opacity;
    if as_ <= 0.0 {
        return backdrop;
    }
    let b = blend_rgb(mode, [backdrop[0], backdrop[1], backdrop[2]], [source[0], source[1], source[2]]);
    let mut out = backdrop;
    for i in 0..3 {
        out[i] = (1.0 - as_) * backdrop[i] + as_ * b[i];
    }
    out
}
