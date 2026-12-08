// The canvas blend kernels (R4.1) — every blendMode the manifest allows,
// three families with different precision models:
//
//   LOWP integer  — multiply, screen, overlay, darken, lighten, difference,
//                   exclusion, hard-light. Skia runs these in its 16-bit
//                   integer raster pipeline (src/opts/SkRasterPipeline_opts.h
//                   at chrome/m128, the structure napi's Skia build uses):
//                   products in exact u32, div255(x) = (x+255)>>8 except
//                   where the kernel spells the accurate (x+128+((x+128)>>8))
//                   >>8 (the src-over / screen cross terms = the measured
//                   sk_d table). Source enters through the M tables (paint
//                   alpha is a byte on this path); each mode's family fixes
//                   how its own alpha combines.
//
//   HIGHP float   — color-dodge, color-burn, soft-light + the four
//                   non-separables. These modes have no lowp stage, so the
//                   whole draw runs the float pipeline: bytes ×(1/255.f) at
//                   load, paint alpha multiplies in f32 (no byte step),
//                   kernels with FMA (mul_add = correctly rounded, identical
//                   to the hardware instruction), rcp_fast = the RAW rcp
//                   instruction (dispatch mirrors SkOpts: full avx512 →
//                   rcp14, else sse rcp; same silicon on both engines ⇒
//                   same bits), IEEE sqrt, cvtps ties-to-even store of v·255.
//
//   CUSTOM f64    — the eight modes Canvas2D has no operator for
//                   (linear-burn … divide). compose.ts computes them in JS
//                   f64 on STRAIGHT getImageData values and puts the result
//                   back — ported verbatim: boundaries through the measured
//                   P/U tables, stores ties-to-even (Uint8ClampedArray).
//
// Gate: .probe/blend-cmp.cjs — exhaustive 256×256 kernel tables at full
// alpha plus randomized (src, dst, paint-alpha) records for every mode,
// measured off the real canvas and compared against `compo-rs __blend`.

/// All 24 manifest blend modes (types.ts BLEND_MODES) — Normal included so
/// the compositor dispatch never special-cases.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    Difference,
    Exclusion,
    HardLight,
    ColorDodge,
    ColorBurn,
    SoftLight,
    Hue,
    Saturation,
    ColorMode,
    Luminosity,
    LinearBurn,
    LinearDodge,
    VividLight,
    LinearLight,
    PinLight,
    HardMix,
    Subtract,
    Divide,
    Dissolve,
    DarkerColor,
    LighterColor,
}

pub fn parse(s: &str) -> Option<Mode> {
    Some(match s {
        "normal" | "source-over" => Mode::Normal,
        "multiply" => Mode::Multiply,
        "screen" => Mode::Screen,
        "overlay" => Mode::Overlay,
        "darken" => Mode::Darken,
        "lighten" => Mode::Lighten,
        "difference" => Mode::Difference,
        "exclusion" => Mode::Exclusion,
        "hard-light" => Mode::HardLight,
        "color-dodge" => Mode::ColorDodge,
        "color-burn" => Mode::ColorBurn,
        "soft-light" => Mode::SoftLight,
        "hue" => Mode::Hue,
        "saturation" => Mode::Saturation,
        "color" => Mode::ColorMode,
        "luminosity" => Mode::Luminosity,
        "linear-burn" => Mode::LinearBurn,
        "linear-dodge" => Mode::LinearDodge,
        "vivid-light" => Mode::VividLight,
        "linear-light" => Mode::LinearLight,
        "pin-light" => Mode::PinLight,
        "hard-mix" => Mode::HardMix,
        "subtract" => Mode::Subtract,
        "divide" => Mode::Divide,
        "dissolve" => Mode::Dissolve,
        "darker-color" => Mode::DarkerColor,
        "lighter-color" => Mode::LighterColor,
        _ => return None,
    })
}

/// The CUSTOM_BLEND set — computed in straight space (compose.ts
/// blendCustom), so the compositor routes them through [`custom`] instead of
/// the PM pipeline.
pub fn is_custom(m: Mode) -> bool {
    matches!(
        m,
        Mode::LinearBurn
            | Mode::LinearDodge
            | Mode::VividLight
            | Mode::LinearLight
            | Mode::PinLight
            | Mode::HardMix
            | Mode::Subtract
            | Mode::Divide
            | Mode::Dissolve
            | Mode::DarkerColor
            | Mode::LighterColor
    )
    }

/// div255, the x64 fast form — never wrong by more than 1 (NEON computes the
/// accurate form; the measured canvas agrees with this one).
#[inline]
fn div255(v: u32) -> u32 {
    (v + 255) >> 8
}

/// A full avx512 CPU (SkOpts' SKX dispatch needs f+dq+cd+bw+vl) picks the
/// rcp14-based kernels; everything else runs the sse rcp. Cached once.
fn has_avx512() -> bool {
    #[cfg(target_arch = "x86_64")]
    {
        use std::sync::atomic::{AtomicU8, Ordering};
        static CACHE: AtomicU8 = AtomicU8::new(0);
        match CACHE.load(Ordering::Relaxed) {
            1 => false,
            2 => true,
            _ => {
                let yes = std::arch::is_x86_feature_detected!("avx512f")
                    && std::arch::is_x86_feature_detected!("avx512dq")
                    && std::arch::is_x86_feature_detected!("avx512cd")
                    && std::arch::is_x86_feature_detected!("avx512bw")
                    && std::arch::is_x86_feature_detected!("avx512vl");
                CACHE.store(if yes { 2 } else { 1 }, Ordering::Relaxed);
                yes
            }
        }
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        false
    }
}

/// Skia's rcp_fast — the raw reciprocal-approximation instruction, 12-bit
/// class on sse/avx2, 14-bit on avx512. The SAME instruction the canvas ran
/// on this CPU, so the bits match by construction.
#[inline]
fn rcp_fast(v: f32) -> f32 {
    #[cfg(target_arch = "x86_64")]
    unsafe {
        if has_avx512() {
            #[target_feature(enable = "avx512f")]
            #[inline]
            unsafe fn rcp14(v: f32) -> f32 {
                let x = std::arch::x86_64::_mm512_set1_ps(v);
                std::arch::x86_64::_mm512_cvtss_f32(std::arch::x86_64::_mm512_rcp14_ps(x))
            }
            return rcp14(v);
        }
        let x = std::arch::x86_64::_mm_set1_ps(v);
        std::arch::x86_64::_mm_cvtss_f32(std::arch::x86_64::_mm_rcp_ps(x))
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        1.0 / v
    }
}

/// The highp store: v·255 then cvtps_epi32 — nearest, ties to even.
#[inline]
fn store255(v: f32) -> u8 {
    crate::store255_rne(v)
}

// ── the kernels ────────────────────────────────────────────────────────────
//
// PM composite of one pixel: `acc` is the accumulator store (premultiplied
// u8), `s` the layer surface store, `k` the paint-alpha byte (lowp) or the
// f32 paint alpha (highp path takes `alpha_f32` — the two enter differently
// and the probe pins which is which). Normal is the plain srcover the
// compositor always had.

pub fn composite(acc: &mut [u8], s: [u8; 4], k: u8, op: f64, mode: Mode) {
    use Mode::*;
    let sa = crate::sk_ma(k, s[3]);
    let sc = [crate::sk_m(k, s[0]), crate::sk_m(k, s[1]), crate::sk_m(k, s[2])];
    let da = acc[3] as u32;
    match mode {
        Normal => {
            let inv = 255 - sa;
            for c in 0..3 {
                acc[c] = sc[c].wrapping_add(crate::sk_d(inv, acc[c]));
            }
            acc[3] = sa.wrapping_add(crate::sk_d(inv, acc[3] as u8)) as u8;
        }
        Screen => {
            // s + d − div255_accurate(s·d) — the measured sk_d table
            for c in 0..3 {
                acc[c] = (sc[c] as u32 + acc[c] as u32 - crate::sk_d(sc[c], acc[c]) as u32) as u8;
            }
            acc[3] = (sa as u32 + da - crate::sk_d(sa, da as u8) as u32) as u8;
        }
        Multiply => {
            // channel(s,d,sa,da) = div255(s·inv(da) + d·inv(sa) + s·d);
            // alpha through the same channel fn
            let ch = |s: u32, d: u32, sa: u32, da: u32| div255(s * (255 - da) + d * (255 - sa) + s * d);
            for c in 0..3 {
                acc[c] = ch(sc[c] as u32, acc[c] as u32, sa as u32, da) as u8;
            }
            acc[3] = ch(sa as u32, da, sa as u32, da) as u8;
        }
        Darken | Lighten | Difference | Exclusion | Overlay | HardLight => {
            // second family: colors through the kernel, alpha = srcover
            // with the fast div255
            let ch = |s: u32, d: u32, sa: u32, da: u32| -> u32 {
                match mode {
                    Darken => s + d - div255((s * da).max(d * sa)),
                    Lighten => s + d - div255((s * da).min(d * sa)),
                    Difference => s + d - 2 * div255((s * da).min(d * sa)),
                    Exclusion => s + d - 2 * div255(s * d),
                    HardLight => {
                        let e = if 2 * s <= sa { 2 * s * d } else { sa * da - 2 * (sa - s) * (da - d) };
                        div255(s * (255 - da) + d * (255 - sa) + e)
                    }
                    Overlay => {
                        let e = if 2 * d <= da { 2 * s * d } else { sa * da - 2 * (sa - s) * (da - d) };
                        div255(s * (255 - da) + d * (255 - sa) + e)
                    }
                    _ => unreachable!(),
                }
            };
            for c in 0..3 {
                acc[c] = ch(sc[c] as u32, acc[c] as u32, sa as u32, da) as u8;
            }
            acc[3] = (sa as u32 + div255(da * (255 - sa as u32))) as u8;
        }
        ColorDodge | ColorBurn | SoftLight => {
            let (sr, sg, sb, sa_f) = highp_src(s, k);
            let dr = acc[0] as f32 * (1.0 / 255.0);
            let dg = acc[1] as f32 * (1.0 / 255.0);
            let db = acc[2] as f32 * (1.0 / 255.0);
            let da_f = acc[3] as f32 * (1.0 / 255.0);
            let f = |s: f32, d: f32, sa: f32, da: f32| -> f32 {
                match mode {
                    ColorDodge => {
                        if d == 0.0 {
                            s * (1.0 - da)
                        } else if s == sa {
                            s + d * (1.0 - sa)
                        } else {
                            sa * da.min(d * sa * rcp_fast(sa - s)) + s * (1.0 - da) + d * (1.0 - sa)
                        }
                    }
                    ColorBurn => {
                        if d == da {
                            d + s * (1.0 - da)
                        } else if s == 0.0 {
                            d * (1.0 - sa)
                        } else {
                            sa * (da - da.min((da - d) * sa * rcp_fast(s)))
                                + s * (1.0 - da)
                                + d * (1.0 - sa)
                        }
                    }
                    SoftLight => {
                        let m = if da > 0.0 { d / da } else { 0.0 };
                        let s2 = s + s;
                        // two(two(x)) associates (x+x)+(x+x) — ×4 exactly; a
                        // left-folded x+x+x+x rounds 3x first and differs in
                        // the last bit
                        let m4 = (m + m) + (m + m);
                        let dark_src = d * (sa + (s2 - sa) * (1.0 - m));
                        let dark_dst = (m4 * m4 + m4) * (m - 1.0) + 7.0 * m;
                        let lite_dst = m.sqrt() - m;
                        let lite_src = d * sa + da * (s2 - sa) * if (d + d) + (d + d) <= da { dark_dst } else { lite_dst };
                        s * (1.0 - da) + d * (1.0 - sa) + if s2 <= sa { dark_src } else { lite_src }
                    }
                    _ => unreachable!(),
                }
            };
            let oa = sa_f + da_f - sa_f * da_f; // a + nmad(a, da, da): fma then add
            acc[0] = store255(f(sr, dr, sa_f, da_f));
            acc[1] = store255(f(sg, dg, sa_f, da_f));
            acc[2] = store255(f(sb, db, sa_f, da_f));
            acc[3] = store255(oa);
        }
        Hue | Saturation | ColorMode | Luminosity => {
            let (sr, sg, sb, sa) = highp_src(s, k);
            let dr = acc[0] as f32 * (1.0 / 255.0);
            let dg = acc[1] as f32 * (1.0 / 255.0);
            let db = acc[2] as f32 * (1.0 / 255.0);
            let da = acc[3] as f32 * (1.0 / 255.0);
            let (r, g, b) = nonseparable(mode, sr, sg, sb, sa, dr, dg, db, da);
            // r = mad(r, inv(da), mad(dr, inv(a), R)) — both fma, inner first
            acc[0] = store255(sr.mul_add(1.0 - da, dr.mul_add(1.0 - sa, r)));
            acc[1] = store255(sg.mul_add(1.0 - da, dg.mul_add(1.0 - sa, g)));
            acc[2] = store255(sb.mul_add(1.0 - da, db.mul_add(1.0 - sa, b)));
            acc[3] = store255(sa + da.mul_add(-sa, da)); // a + nmad(a, da, da)
        }
        _ => unreachable!("custom modes take the straight-space path"),
    }
}

/// The highp source registers: bytes ×(1/255.f) (from_8888), then the paint
/// alpha multiplies in f32 — drawImage's alpha is quantized to a BYTE first
/// (Blink's image_flags_, canvas_rendering_context_2d_state.cc:334) and
/// re-expressed as the f32 division k/255.0 (napi's image_global_alpha). No
/// u8 quantization of the modulated products on the float pipeline.
#[inline]
fn highp_src(s: [u8; 4], k: u8) -> (f32, f32, f32, f32) {
    let alpha = k as f32 / 255.0;
    (
        s[0] as f32 * (1.0 / 255.0) * alpha,
        s[1] as f32 * (1.0 / 255.0) * alpha,
        s[2] as f32 * (1.0 / 255.0) * alpha,
        s[3] as f32 * (1.0 / 255.0) * alpha,
    )
}

/// The non-separable kernels (W3C, premul-adapted exactly as Skia writes
/// them). Inputs/outputs are premultiplied floats; `a`/`da` the alphas.
fn nonseparable(
    mode: Mode,
    sr: f32,
    sg: f32,
    sb: f32,
    a: f32,
    dr: f32,
    dg: f32,
    db: f32,
    da: f32,
) -> (f32, f32, f32) {
    let sat = |r: f32, g: f32, b: f32| r.max(g.max(b)) - r.min(g.min(b));
    let lum = |r: f32, g: f32, b: f32| r.mul_add(0.30, g.mul_add(0.59, b * 0.11));

    let set_sat = |r: &mut f32, g: &mut f32, b: &mut f32, s: f32| {
        let mn = (*r).min((*g).min(*b));
        let mx = (*r).max((*g).max(*b));
        let sat_v = mx - mn;
        let s = if sat_v == 0.0 { 0.0 } else { s * rcp_fast(sat_v) };
        *r = (*r - mn) * s;
        *g = (*g - mn) * s;
        *b = (*b - mn) * s;
    };
    let set_lum = |r: &mut f32, g: &mut f32, b: &mut f32, l: f32| {
        let diff = l - lum(*r, *g, *b);
        *r += diff;
        *g += diff;
        *b += diff;
    };
    let clip_color = |r: &mut f32, g: &mut f32, b: &mut f32, a: f32| {
        let mn = (*r).min((*g).min(*b));
        let mx = (*r).max((*g).max(*b));
        let l = lum(*r, *g, *b);
        let mn_scale = l * rcp_fast(l - mn);
        let mx_scale = (a - l) * rcp_fast(mx - l);
        let clip_low = mn < 0.0 && l != mn;
        let clip_high = mx > a && l != mx;
        for c in [&mut *r, &mut *g, &mut *b] {
            if clip_low {
                *c = mn_scale.mul_add(*c - l, l);
            }
            if clip_high {
                *c = mx_scale.mul_add(*c - l, l);
            }
            *c = c.max(0.0);
        }
    };

    let mut r = sr * a;
    let mut g = sg * a;
    let mut b = sb * a;
    match mode {
        Mode::Hue => {
            set_sat(&mut r, &mut g, &mut b, sat(dr, dg, db) * a);
            set_lum(&mut r, &mut g, &mut b, lum(dr, dg, db) * a);
        }
        Mode::Saturation => {
            // the stage reads the SOURCE's saturation into the dst colour:
            // R,G,B start as dr*a — note the operands swap vs hue
            r = dr * a;
            g = dg * a;
            b = db * a;
            set_sat(&mut r, &mut g, &mut b, sat(sr, sg, sb) * da);
            set_lum(&mut r, &mut g, &mut b, lum(dr, dg, db) * a);
        }
        Mode::ColorMode => {
            r = sr * da;
            g = sg * da;
            b = sb * da;
            set_lum(&mut r, &mut g, &mut b, lum(dr, dg, db) * a);
        }
        Mode::Luminosity => {
            r = dr * a;
            g = dg * a;
            b = db * a;
            set_lum(&mut r, &mut g, &mut b, lum(sr, sg, sb) * da);
        }
        _ => unreachable!(),
    }
    clip_color(&mut r, &mut g, &mut b, a * da);
    (r, g, b)
}

// ── the custom modes (compose.ts blendCustom, verbatim f64) ───────────────

/// blend_if_gate — PS Blend If (compose.ts blendIfGate, verbatim): reveals
/// [black, white], feather softens both edges (luma units).
pub fn blend_if_gate(l: f64, spec: Option<&serde_json::Value>) -> f64 {
    let Some(spec) = spec else { return 1.0 };
    let get = |k: &str, d: f64| spec.get(k).and_then(|v| v.as_f64()).unwrap_or(d);
    let black = get("black", 0.0);
    let white = get("white", 255.0);
    let f = get("feather", 0.0).max(0.0);
    let up = |v: f64, a: f64, b: f64| if b <= a { if v >= b { 1.0 } else { 0.0 } } else { ((v - a) / (b - a)).clamp(0.0, 1.0) };
    up(l, black, black + f) * (1.0 - up(l, white - f, white))
}

/// blendChannel — the per-channel math, 0..1 domain, f64.
fn blend_channel(mode: Mode, d: f64, s: f64) -> f64 {
    let color_dodge = |d: f64, s: f64| if s >= 1.0 { 1.0 } else { (d / (1.0 - s)).min(1.0) };
    let color_burn = |d: f64, s: f64| if s <= 0.0 { 0.0 } else { 1.0 - ((1.0 - d) / s).min(1.0) };
    match mode {
        Mode::Normal => s,
        Mode::Multiply => d * s,
        Mode::Screen => d + s - d * s,
        Mode::Darken => d.min(s),
        Mode::Lighten => d.max(s),
        Mode::ColorDodge => if s >= 1.0 { 1.0 } else { (d / (1.0 - s)).min(1.0) },
        Mode::ColorBurn => if s <= 0.0 { 0.0 } else { 1.0 - ((1.0 - d) / s).min(1.0) },
        Mode::Overlay => if d <= 0.5 { 2.0 * d * s } else { 1.0 - 2.0 * (1.0 - d) * (1.0 - s) },
        Mode::SoftLight => if d <= 0.5 {
            d - (1.0 - 2.0 * s) * d * (1.0 - d)
        } else {
            d + (2.0 * s - 1.0) * ((if d <= 0.25 { ((16.0 * d - 12.0) * d + 4.0) * d } else { d.sqrt() }) - d)
        },
        Mode::HardLight => if s <= 0.5 { 2.0 * d * s } else { 1.0 - 2.0 * (1.0 - d) * (1.0 - s) },
        Mode::Difference => (d - s).abs(),
        Mode::Exclusion => d + s - 2.0 * d * s,
        Mode::LinearBurn => (s + d - 1.0).max(0.0),
        Mode::LinearDodge => (s + d).min(1.0),
        Mode::VividLight => {
            if s <= 0.5 {
                color_burn(d, 2.0 * s)
            } else {
                color_dodge(d, 2.0 * s - 1.0)
            }
        }
        Mode::LinearLight => (2.0 * s + d - 1.0).clamp(0.0, 1.0), // PS/W3C: Cb + 2·Cs − 1
        Mode::PinLight => {
            if s <= 0.5 {
                d.min(2.0 * s)
            } else {
                d.max(2.0 * s - 1.0)
            }
        }
        Mode::HardMix => {
            let v = if s <= 0.5 {
                color_burn(d, 2.0 * s)
            } else {
                color_dodge(d, 2.0 * s - 1.0)
            };
            if v >= 0.5 {
                1.0
            } else {
                0.0
            }
        }
        Mode::Subtract => (d - s).max(0.0),
        Mode::Divide => {
            if s >= 1.0 {
                if d > 0.0 {
                    1.0
                } else {
                    0.0
                }
            } else {
                (d / (1.0 - s)).min(1.0)
            }
        }
        _ => d,
    }
}

/// compose.ts blendCustom: W3C backdrop blend on STRAIGHT values, f64, with
/// the layer's raw f64 alpha (group opacity included, never quantized).
/// `acc` is the accumulator store; `s` the layer surface store; both cross
/// the canvas boundary exactly as getImageData/putImageData do.
/// Dissolve's dither — a document-coordinate hash (photocraft's
/// dissolve_noise, MIT): stable under tiling, identical in both engines.
pub fn dissolve_noise(x: i64, y: i64) -> f64 {
    let mut h = ((x as u32).wrapping_mul(0x8da6_b343)
        ^ (y as u32).wrapping_mul(0xd816_3841)
        ^ 0x9e37_79b9) as u32;
    h ^= h >> 15;
    h = h.wrapping_mul(0x2c1b_3c6d);
    h ^= h >> 12;
    (h & 0xffff) as f64 / 65536.0
}

pub fn custom(acc: &mut [u8], s: [u8; 4], layer_alpha: f64, mode: Mode, x: i64, y: i64,
              blend_if: Option<&serde_json::Value>) {
    let sa = s[3];
    let ss = [crate::sk_u(sa, s[0]), crate::sk_u(sa, s[1]), crate::sk_u(sa, s[2])];
    let da = acc[3];
    let ds = [crate::sk_u(da, acc[0]), crate::sk_u(da, acc[1]), crate::sk_u(da, acc[2])];
    let a = sa as f64 / 255.0 * layer_alpha;
    let b = da as f64 / 255.0;
    let ao = a + b * (1.0 - a);
    if ao <= 0.0 {
        acc.fill(0);
        return;
    }
    if matches!(mode, Mode::Dissolve | Mode::DarkerColor | Mode::LighterColor) {
        // whole-pixel modes (compose.ts blendCustom): dissolve dithers the
        // effective alpha to 0/1 at the doc-coordinate hash; darker/lighter
        // pick the whole color by the channel-sum comparison (W3C)
        let keep = if mode == Mode::Dissolve {
            dissolve_noise(x, y) < a
        } else {
            let sum_s = ss[0] as f64 + ss[1] as f64 + ss[2] as f64;
            let sum_b = ds[0] as f64 + ds[1] as f64 + ds[2] as f64;
            if mode == Mode::DarkerColor { sum_s < sum_b } else { sum_s > sum_b }
        };
        let (as2, col) = if keep {
            (1.0, [ss[0], ss[1], ss[2]])
        } else {
            (0.0, [ds[0], ds[1], ds[2]])
        };
        let ao2 = as2 + b * (1.0 - as2);
        acc[0] = crate::sk_p(col[0], crate::ties_even_u8_f64(ao2 * 255.0));
        acc[1] = crate::sk_p(col[1], crate::ties_even_u8_f64(ao2 * 255.0));
        acc[2] = crate::sk_p(col[2], crate::ties_even_u8_f64(ao2 * 255.0));
        acc[3] = crate::ties_even_u8_f64(ao2 * 255.0);
        return;
    }
    // the blend-if gates multiply into the effective source alpha
    let mut a = a;
    if let Some(bi) = blend_if {
        let channel = bi.get("channel").and_then(|v| v.as_str()).unwrap_or("gray").to_string();
        let gate_for = |which: &str, px: &[u8; 3]| -> f64 {
            let v = match channel.as_str() {
                "red" => px[0] as f64,
                "green" => px[1] as f64,
                "blue" => px[2] as f64,
                _ => 0.2126 * px[0] as f64 + 0.7152 * px[1] as f64 + 0.0722 * px[2] as f64,
            };
            blend_if_gate(v, bi.get(which))
        };
        if bi.get("this").is_some() { a *= gate_for("this", &ss); }
        if bi.get("under").is_some() { a *= gate_for("under", &ds); }
    }
    let mut out = [0u8; 3];
    for ch in 0..3 {
        let cs = ss[ch] as f64 / 255.0;
        let cb = ds[ch] as f64 / 255.0;
        let mixed = ((1.0 - b) * a * cs + (1.0 - a) * b * cb + a * b * blend_channel(mode, cb, cs)) / ao;
        out[ch] = crate::ties_even_u8_f64(mixed * 255.0);
    }
    let ao8 = crate::ties_even_u8_f64(ao * 255.0);
    acc[0] = crate::sk_p(out[0], ao8);
    acc[1] = crate::sk_p(out[1], ao8);
    acc[2] = crate::sk_p(out[2], ao8);
    acc[3] = ao8;
}

/// Photoshop's "Blend Text Colors Using Gamma" (1.45): separable blend modes
/// for unstyled text layers at non-normal blend or partial opacity (mirrors
/// compose.ts `blendTextGamma`).
pub fn is_text_gamma_mode(mode: Mode) -> bool {
    !matches!(
        mode,
        Mode::Dissolve
            | Mode::DarkerColor
            | Mode::LighterColor
            | Mode::Hue
            | Mode::Saturation
            | Mode::ColorMode
            | Mode::Luminosity
    )
}

#[inline]
fn text_encode(v: f64) -> f64 {
    let c = v.clamp(0.0, 1.0);
    let lin = if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) };
    lin.powf(1.0 / 1.45)
}

#[inline]
fn text_decode(v: f64) -> f64 {
    let lin = v.max(0.0).powf(1.45);
    if lin <= 0.0031308 { lin * 12.92 } else { 1.055 * lin.powf(1.0 / 2.4) - 0.055 }
}

pub fn composite_text_gamma(acc: &mut [u8], s: [u8; 4], layer_alpha: f64, mode: Mode) {
    let sa = s[3];
    let a = sa as f64 / 255.0 * layer_alpha;
    if a <= 0.0 {
        return;
    }
    let ss = [crate::sk_u(sa, s[0]), crate::sk_u(sa, s[1]), crate::sk_u(sa, s[2])];
    let da = acc[3];
    let ds = [crate::sk_u(da, acc[0]), crate::sk_u(da, acc[1]), crate::sk_u(da, acc[2])];
    let b = da as f64 / 255.0;
    let ao = a + b * (1.0 - a);
    if ao <= 0.0 {
        acc.fill(0);
        return;
    }
    let wb = (1.0 - a) * b / ao;
    let ws = (1.0 - b) * a / ao;
    let wbs = a * b / ao;
    let mut out = [0u8; 3];
    for ch in 0..3 {
        let cs = ss[ch] as f64 / 255.0;
        let cb = ds[ch] as f64 / 255.0;
        let gb = text_encode(cb);
        let gs = text_encode(cs);
        let gbl = if mode == Mode::Normal { gs } else { text_encode(blend_channel(mode, cb, cs)) };
        out[ch] = crate::ties_even_u8_f64(text_decode(wb * gb + ws * gs + wbs * gbl) * 255.0);
    }
    let ao8 = crate::ties_even_u8_f64(ao * 255.0);
    acc[0] = crate::sk_p(out[0], ao8);
    acc[1] = crate::sk_p(out[1], ao8);
    acc[2] = crate::sk_p(out[2], ao8);
    acc[3] = ao8;
}
