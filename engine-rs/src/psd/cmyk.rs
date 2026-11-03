//! psd/cmyk.rs — the CMYK document path: RSWOP profile discovery (the Node
//! side of src/cmyk-node.ts), the ink→sRGB proof conversion (src/cmyk.ts
//! inksToRgb through the profile's A2B pipeline), and the channel-native
//! bake kernels the oracle applies to CMYK adjustments (psd-oracle.ts
//! nativeKinds — Photoshop evaluates those on the document's own channels).

use super::icc::{icc_apply, parse_icc, IccProfile, IccTransform};
use super::model::{MixrChannel, Psd, PsdLayer, PsColor};
use super::reader::Pixels;
use std::sync::OnceLock;

static PROFILE: OnceLock<Option<IccProfile>> = OnceLock::new();

/// The machine's SWOP profile (RSWOP.icm in System32/spool/drivers/color),
/// parsed once. None → the naive ag-psd formula stays (the TS oracle's
/// loadCmykProfile('RSWOP') fallback).
pub fn profile() -> Option<&'static IccProfile> {
    PROFILE
        .get_or_init(|| {
            let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
            let dir = std::path::Path::new(&root).join("System32").join("spool").join("drivers").join("color");
            let entries = std::fs::read_dir(&dir).ok()?;
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                let stem = name.rsplit_once('.').map(|(s, _)| s.to_ascii_lowercase()).unwrap_or_else(|| name.to_ascii_lowercase());
                if stem != "rswop" {
                    continue;
                }
                let Ok(bytes) = std::fs::read(e.path()) else { continue };
                let Ok(p) = parse_icc(&bytes) else { continue };
                if p.color_space != "CMYK" {
                    continue;
                }
                return Some(p);
            }
            None
        })
        .as_ref()
}

/* ---- Lab(D50) ↔ XYZ(D50), Lab units — src/cmyk.ts's constants ---- */

fn lab_to_xyz_d50(l: f64, a: f64, b: f64) -> (f64, f64, f64) {
    let fy = (l + 16.0) / 116.0;
    let fx = fy + a / 500.0;
    let fz = fy - b / 200.0;
    let finv = |t: f64| if t * t * t > 0.008856 { t * t * t } else { (t - 16.0 / 116.0) / 7.787 };
    (finv(fx) * 0.9642, finv(fy), finv(fz) * 0.8251)
}

fn xyz_to_lab_d50(x: f64, y: f64, z: f64) -> (f64, f64, f64) {
    let f = |t: f64| if t > 0.008856 { t.cbrt() } else { 7.787 * t + 16.0 / 116.0 };
    let (fx, fy, fz) = (f(x / 0.9642), f(y), f(z / 0.8251));
    (116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz))
}

/// The profile's paper white as a PCS-white-relative scale (D50 PCS white →
/// media white), for relative colorimetric in/out.
fn media_scale(profile: &IccProfile) -> [f64; 3] {
    let Some(w) = profile.white else { return [1.0, 1.0, 1.0] };
    // wtpt is stored D50-adapted; clamp tiny/negative values away
    let safe = |v: f64| if v > 0.01 { v } else { 1.0 };
    [safe(w[0]) / 0.9642, safe(w[1]) / 1.0, safe(w[2]) / 0.8251]
}

/// ICC v2 slot 1 is media-relative colorimetric — what Photoshop converts
/// by default; fall back to perceptual (0) when the profile has only that.
fn intent_slot<'a>(map: &'a [(u32, IccTransform)]) -> Option<&'a IccTransform> {
    map.iter().find(|(s, _)| *s == 1).or_else(|| map.iter().find(|(s, _)| *s == 0)).or_else(|| map.first()).map(|(_, t)| t)
}

/// cmyk.ts inksToRgb — ink percentages 0..100 → the press's color back in
/// sRGB 0..255 (the A2B output rescaled paper-white → PCS white, so paper
/// shows as screen white).
pub fn inks_to_rgb(profile: &IccProfile, c: f64, m: f64, y: f64, k: f64) -> (f64, f64, f64) {
    let Some(a2b) = intent_slot(&profile.a2b) else { return (c, m, y) };
    let lab = icc_apply(a2b, &[c / 100.0, m / 100.0, y / 100.0, k / 100.0]);
    let l = super::icc::lut16_to_lab(lab[0], lab[1], lab[2]);
    let (x, y2, z) = lab_to_xyz_d50(l[0], l[1], l[2]);
    let s = media_scale(profile);
    let (l2, a2, b2) = xyz_to_lab_d50(x / s[0], y2 / s[1], z / s[2]);
    let (r, g, b) = super::convert::lab_d50_to_srgb(l2, a2, b2);
    (r * 255.0, g * 255.0, b * 255.0)
}

/// planesToCanvas's CMYK arms: stored-value ink planes (1 = paper) → RGBA8.
/// ICC when the profile loaded, the ag-psd raw-byte formula otherwise (the
/// TS oracle's cmykProfile==null branch, planes passed as stored).
pub fn planes_to_rgba8(planes: &[Vec<f32>], w: usize, h: usize, alpha: Option<&[f32]>) -> Vec<u8> {
    let prof = profile();
    let mut out = vec![0u8; w * h * 4];
    for i in 0..w * h {
        let (r, g, b) = match prof {
            Some(p) => {
                let (r, g, b) = inks_to_rgb(
                    p,
                    (1.0 - f64::from(planes[0][i])) * 100.0,
                    (1.0 - f64::from(planes[1][i])) * 100.0,
                    (1.0 - f64::from(planes[2][i])) * 100.0,
                    (1.0 - f64::from(planes[3][i])) * 100.0,
                );
                (r.round() as u8, g.round() as u8, b.round() as u8)
            }
            None => {
                let (c, m, y, k) = (f64::from(planes[0][i]), f64::from(planes[1][i]), f64::from(planes[2][i]), f64::from(planes[3][i]));
                (
                    (c * k * 255.0).min(255.0) as u8,
                    (m * k * 255.0).min(255.0) as u8,
                    (y * k * 255.0).min(255.0) as u8,
                )
            }
        };
        out[i * 4] = r;
        out[i * 4 + 1] = g;
        out[i * 4 + 2] = b;
        out[i * 4 + 3] = alpha.map_or(255, |a| (f64::from(a[i]) * 255.0).round() as u8);
    }
    out
}

const NATIVE_KINDS: [&str; 11] = [
    "invert", "threshold", "posterize", "gradient map", "hue/saturation",
    "color balance", "levels", "curves", "brightness/contrast",
    "selective color", "channel mixer",
];

/// CMYK documents: Photoshop evaluates these eleven adjustments natively on
/// the document's own ink channels — bake onto the bottom pixel layer and
/// consume the adjustment (the oracle's single-layer native-baked tree).
/// Kernels verbatim from psd-oracle.ts.
pub fn cmyk_native_bake(psd: &Psd) -> Option<Vec<PsdLayer>> {
    let adj_layer = psd.children.iter().find(|l| {
        l.adjustment.as_ref().is_some_and(|a| NATIVE_KINDS.contains(&a.kind.as_str()))
    })?;
    let adj = adj_layer.adjustment.as_ref().unwrap();
    let bg = psd.children.iter().find(|l| l.canvas.is_some() && l.adjustment.is_none())?;
    let planes = bg.planes.as_ref()?;
    let n = planes[0].len();
    let mut pl: Vec<Vec<f32>> = planes.iter().map(|p| p.to_vec()).collect();
    match adj.kind.as_str() {
        "invert" => {
            for p in pl.iter_mut() {
                for v in p.iter_mut() {
                    *v = 1.0 - *v;
                }
            }
        }
        "posterize" => {
            // Photoshop's band split: ⌊v·levels/256⌋ → band·255/(levels−1)
            let levels = (adj.levels as usize).max(2);
            let band = 255.0 / (levels - 1) as f64;
            for p in pl.iter_mut() {
                for v in p.iter_mut() {
                    let b256 = (f64::from(*v) * 255.0).round() as u32;
                    *v = ((f64::from((b256 * levels as u32) / 256) * band).round() / 255.0) as f32;
                }
            }
        }
        "threshold" => {
            // split on the luminosity of the screen-ish samples: the stored
            // values scaled by paper (1 − K), integer arithmetic exactly as
            // the clean-room spec measured (30R+59G+11B > 100t−50)
            let lvl = f64::from(adj.level);
            for i in 0..n {
                let paper = f64::from(pl[3][i]);
                let rr = (f64::from(pl[0][i]) * paper * 255.0).round();
                let gg = (f64::from(pl[1][i]) * paper * 255.0).round();
                let bb = (f64::from(pl[2][i]) * paper * 255.0).round();
                let white = 30.0 * rr + 59.0 * gg + 11.0 * bb > 100.0 * lvl - 50.0;
                pl[0][i] = 1.0;
                pl[1][i] = 1.0;
                pl[2][i] = 1.0;
                pl[3][i] = if white { 1.0 } else { 0.0 };
            }
        }
        "gradient map" => {
            // the gradient's STOPS ARE INK VALUES (Photoshop converted them at
            // save time — c/m/y/k 0..255 in the same stored-inverted convention
            // as the planes): interpolate the inks directly with the gradient
            // curve, driven by the Rec.601 luma of the multiplicative
            // CMYK→RGB (stored·K) — the document's gray channel
            let ink_of = |c: &Option<PsColor>| -> [f64; 4] { match c {
                Some(PsColor::Cmyk { c, m, y, k }) => [*c, *m, *y, *k],
                _ => [0.0; 4],
            }};
            let mut ink_stops: Vec<(f64, [f64; 4])> = adj.color_stops.iter()
                .map(|s| (s.location.clamp(0.0, 1.0), ink_of(&s.color)))
                .collect();
            ink_stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            let mut mids: Vec<f64> = adj.color_stops.iter().map(|s| s.midpoint).collect();
            mids.pop();
            let levels = if psd.bits_per_channel == 8 { 256usize } else { 4096 };
            let opts = crate::adjustments::GradientOptions {
                midpoints: Some(mids),
                smoothness: Some(adj.smoothness),
                method: Some(adj.method.clone().unwrap_or_else(|| "classic".into())),
            };
            let mut lut = vec![[0.0f64; 4]; levels];
            for (v, e) in lut.iter_mut().enumerate() {
                let t = v as f64 / (levels - 1) as f64;
                for (ch, slot) in e.iter_mut().enumerate() {
                    let stops: Vec<crate::adjustments::Stop> = ink_stops.iter()
                        .map(|(pos, ink)| crate::adjustments::Stop { pos: *pos, color: [ink[ch], ink[ch], ink[ch]] })
                        .collect();
                    *slot = crate::adjustments::sample_gradient(&stops, t, &opts)[0];
                }
            }
            for i in 0..n {
                let (c, m2, y2, k2) = (f64::from(pl[0][i]), f64::from(pl[1][i]), f64::from(pl[2][i]), f64::from(pl[3][i]));
                let gray = 255.0 * (0.299 * c * k2 + 0.587 * m2 * k2 + 0.114 * y2 * k2);
                let v = ((gray / 255.0) * (levels - 1) as f64).round().clamp(0.0, (levels - 1) as f64) as usize;
                let out = lut[v];
                for (ch, slot) in out.iter().enumerate() {
                    pl[ch][i] = (slot / 255.0) as f32;
                }
            }
        }
        "levels" | "curves" | "brightness/contrast" => {
            // run on the STORED channel values (1 − ink) — the same 256-entry
            // tone table the RGB kernel builds, read on the stored byte
            let mut notes = Vec::new();
            let mapped = super::convert::map_adjustment(adj, "native", &mut notes, false);
            let lut = mapped.as_ref().and_then(crate::adjustments::tone_lut);
            if let Some(lut) = lut {
                for p in pl.iter_mut() {
                    for v in p.iter_mut() {
                        *v = (f64::from(lut[(f64::from(*v) * 255.0).round() as usize & 0xff]) / 255.0) as f32;
                    }
                }
            }
        }
        "hue/saturation" | "color balance" | "selective color" => {
            // run on the STORED channel values — paper (stored 255) with
            // Lightness −10 goes to 230, which only the stored-value reading
            // explains (corpus-exact)
            let mut pseudo = vec![0u8; n * 4];
            for i in 0..n {
                pseudo[i * 4] = (f64::from(pl[0][i]) * 255.0) as u8;
                pseudo[i * 4 + 1] = (f64::from(pl[1][i]) * 255.0) as u8;
                pseudo[i * 4 + 2] = (f64::from(pl[2][i]) * 255.0) as u8;
                pseudo[i * 4 + 3] = 255;
            }
            let mut notes = Vec::new();
            let mapped = super::convert::map_adjustment(adj, "native", &mut notes, false);
            if let Some(m) = &mapped {
                crate::adjustments::apply_adjustment(&mut pseudo, m, 1.0, psd.width, psd.height, false, false);
            }
            for i in 0..n {
                for (ch, slot) in pseudo[i * 4..i * 4 + 3].iter().enumerate() {
                    pl[ch][i] = (f64::from(*slot) / 255.0) as f32;
                }
            }
        }
        "channel mixer" => {
            // mixes the INK values (1 − stored): C←the red row, M←green,
            // Y←blue, K←the gray row; coefficients are percent of the ink and
            // the constant is const/100 of the ink range (corpus-exact)
            let row = |c: &Option<MixrChannel>, d: [i16; 4]| -> [f64; 4] { match c {
                Some(m) => [f64::from(m.red), f64::from(m.green), f64::from(m.blue), f64::from(m.constant)],
                None => d.map(f64::from),
            }};
            let rows = [
                row(&adj.mix_red, [100, 0, 0, 0]),
                row(&adj.mix_green, [0, 100, 0, 0]),
                row(&adj.mix_blue, [0, 0, 100, 0]),
                row(&adj.mix_gray, [0, 0, 0, 0]),
            ];
            for i in 0..n {
                let ink = [
                    1.0 - f64::from(pl[0][i]),
                    1.0 - f64::from(pl[1][i]),
                    1.0 - f64::from(pl[2][i]),
                    1.0 - f64::from(pl[3][i]),
                ];
                for (ch, r) in rows.iter().enumerate() {
                    let v = ((ink[0] * r[0] + ink[1] * r[1] + ink[2] * r[2]) * 255.0) / 100.0 + r[3] * 2.55;
                    pl[ch][i] = (1.0 - v.clamp(0.0, 255.0) / 255.0) as f32;
                }
            }
        }
        _ => unreachable!(),
    }
    let w = psd.width;
    let h = psd.height;
    let data = planes_to_rgba8(&pl, w, h, None);
    let mut layer = PsdLayer::default();
    layer.name = format!("native-baked {}", adj.kind);
    layer.blend_mode = "normal".into();
    layer.opacity = 1.0;
    layer.canvas = Some(Pixels::U8 { w, h, data });
    Some(vec![layer])
}

/* -------------------------------------------------- the B2A direction */

/// sRGB 0..1 → Lab(D50) — cmyk.ts srgbToLabD50 (the published combined
/// matrix; the ICC PCS illuminant).
fn srgb_to_lab_d50(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    const SRGB_D65_TO_D50: [f64; 9] = [
        0.4360747, 0.3850649, 0.1430804,
        0.2225045, 0.7168786, 0.0606169,
        0.0139322, 0.0971045, 0.7141733,
    ];
    let lin = |c: f64| {
        let c = c.clamp(0.0, 1.0);
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    let (r, g, b) = (lin(r), lin(g), lin(b));
    let x = SRGB_D65_TO_D50[0] * r + SRGB_D65_TO_D50[1] * g + SRGB_D65_TO_D50[2] * b;
    let y = SRGB_D65_TO_D50[3] * r + SRGB_D65_TO_D50[4] * g + SRGB_D65_TO_D50[5] * b;
    let z = SRGB_D65_TO_D50[6] * r + SRGB_D65_TO_D50[7] * g + SRGB_D65_TO_D50[8] * b;
    xyz_to_lab_d50(x, y, z)
}

/// cmyk.ts rgbToInks — sRGB 0..255 → ink percentages 0..100 through the
/// profile's B2A pipeline (relative colorimetric; the PCS white scales onto
/// the profile's paper white first).
pub fn rgb_to_inks(profile: &IccProfile, r: f64, g: f64, b: f64) -> (f64, f64, f64, f64) {
    let b2a = intent_slot(&profile.b2a).expect("profile has no B2A pipeline");
    let (l0, a0, b0) = srgb_to_lab_d50(r / 255.0, g / 255.0, b / 255.0);
    let (x, y, z) = lab_to_xyz_d50(l0, a0, b0);
    let s = media_scale(profile);
    let (l, a, bb) = xyz_to_lab_d50(x * s[0], y * s[1], z * s[2]);
    let lut_in = super::icc::lab_to_lut16(l, a, bb);
    let ink = icc_apply(b2a, &[lut_in[0], lut_in[1], lut_in[2]]);
    (ink[0] * 100.0, ink[1] * 100.0, ink[2] * 100.0, ink[3] * 100.0)
}
