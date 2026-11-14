//! Shared pixel-arithmetic helpers + the measured Skia byte tables, used by
//! BOTH crate roots (the native bin `main.rs` and the wasm shell
//! `wasm_lib.rs`) so the paint engine's quantisation and blend tables are
//! byte-identical in every target. Extracted verbatim from main.rs (T11 —
//! the wasm shell needs the same tables the native engine runs).

/// The measured Skia byte tables (include_bytes from ../tables/ — the
/// ported surface's own store/premul/unpremul/mod/div reads).
pub static SKIA_P: &[u8] = include_bytes!("../tables/skia-pdraw.bin");
pub static SKIA_U: &[u8] = include_bytes!("../tables/skia-u.bin");
pub static SKIA_MOD: &[u8] = include_bytes!("../tables/skia-mod.bin");
pub static SKIA_MODA: &[u8] = include_bytes!("../tables/skia-moda.bin");
pub static SKIA_DIV: &[u8] = include_bytes!("../tables/skia-div.bin");

#[inline]
pub fn sk_p(c: u8, a: u8) -> u8 {
    SKIA_P[((a as usize) << 8) | c as usize]
}
#[inline]
pub fn sk_u(a: u8, pm: u8) -> u8 {
    if a == 0 { 0 } else { SKIA_U[((a as usize) << 8) | (pm.min(a)) as usize] }
}
#[inline]
pub fn sk_m(k: u8, pm: u8) -> u8 {
    SKIA_MOD[((k as usize) << 8) | pm as usize]
}
#[inline]
pub fn sk_ma(k: u8, a: u8) -> u8 {
    SKIA_MODA[((k as usize) << 8) | a as usize]
}
#[inline]
pub fn sk_d(x: u8, y: u8) -> u8 {
    SKIA_DIV[((x as usize) << 8) | y as usize]
}

/// nearest integer, ties to even.
#[inline]
pub fn store255_rne(v: f32) -> u8 {
    let x = v * 255.0;
    let fl = x.floor();
    let d = x - fl;
    let r = if d > 0.5 { fl + 1.0 } else if d < 0.5 { fl } else if fl % 2.0 == 0.0 { fl } else { fl + 1.0 };
    r.clamp(0.0, 255.0) as u8
}

#[inline]
pub fn ties_even_u8(v: f32) -> u8 {
    if v <= 0.0 {
        return 0;
    }
    if v >= 255.0 {
        return 255;
    }
    v.round_ties_even() as u8
}

/// JS arithmetic is f64; the strength mix must be too — f32 perturbs exact
/// .5 ties (44-channel class of drift on the vignette).
pub fn ties_even_u8_f64(v: f64) -> u8 {
    if v <= 0.0 {
        return 0;
    }
    if v >= 255.0 {
        return 255;
    }
    v.round_ties_even() as u8
}
