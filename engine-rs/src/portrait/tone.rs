//! Portrait tone — Rust mirror of `src/paint/portrait-tone.ts`.

use super::fields::{clamp, erode, gauss_blur, js_round, luma_plane, normalized_blur};
use super::regions::{
    PortraitRegions, PARSE_BROW_A, PARSE_BROW_B, PARSE_EAR_A, PARSE_EAR_B, PARSE_EYE_A,
    PARSE_EYE_B, PARSE_HAIR, PARSE_LIP_LOWER, PARSE_LIP_UPPER, PARSE_SKIN,
};

pub const DEFAULT_CLOTH_LEVELS: &[f64] = &[22.0, 32.0, 55.0];
pub const DEFAULT_HAIR_LEVELS: &[f64] = &[16.0, 28.0, 42.0, 60.0, 85.0, 125.0];
pub const DEFAULT_SKIN_LEVELS: &[f64] = &[128.0, 152.0, 174.0, 192.0, 205.0, 216.0];

#[derive(Clone, Debug, Default)]
pub struct HairToneParams {
    pub rim_sigma: Option<f64>,
    pub rim_erode: Option<f64>,
    pub core_erode: Option<f64>,
    pub blur: Option<f64>,
}

#[derive(Clone, Debug, Default)]
pub struct ClothToneParams {
    pub erode: Option<f64>,
    pub sigma: Option<f64>,
    pub blur: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct FaceWeightParams {
    pub below: f64,
    pub low: f64,
    pub high: f64,
}

impl Default for FaceWeightParams {
    fn default() -> Self {
        Self { below: 180.0, low: 0.6, high: 0.3 }
    }
}

#[derive(Clone, Debug)]
pub struct BlushParams {
    pub low: f64,
    pub span: f64,
    pub sigma: f64,
    pub color: [f64; 3],
    pub opacity: f64,
}

impl Default for BlushParams {
    fn default() -> Self {
        Self { low: 4.0, span: 12.0, sigma: 4.0, color: [238.0, 142.0, 138.0], opacity: 0.5 }
    }
}

#[derive(Clone, Debug)]
pub struct SkinDabsParams {
    pub margin: f64,
    pub slope: f64,
}

#[derive(Clone, Debug, Default)]
pub struct PortraitToneParams {
    pub cloth_levels: Option<Vec<f64>>,
    pub hair_levels: Option<Vec<f64>>,
    pub skin_levels: Option<Vec<f64>>,
    pub skin_sigma: Option<f64>,
    pub hair: HairToneParams,
    pub cloth: ClothToneParams,
    pub face_weight: Option<FaceWeightParams>,
    pub skin_dabs: Option<Option<SkinDabsParams>>, // None => default(7,0); Some(None) => false
    pub blush: Option<Option<BlushParams>>,        // None => default; Some(None) => false
}

pub struct RegionTone {
    pub levels: Vec<f64>,
    pub colors: Vec<[f64; 3]>,
    pub field: Vec<f32>,
    pub ramps: Vec<Vec<f32>>,
}

pub struct BlushOut {
    pub mask: Vec<f32>,
    pub color: [f64; 3],
    pub opacity: f64,
}

pub struct PortraitTone {
    pub cloth: RegionTone,
    pub hair: RegionTone,
    pub skin: RegionTone,
    pub blush: Option<BlushOut>,
    pub notes: Vec<String>,
}

pub fn portrait_tone_curve(
    name: &str,
    d: &[u8],
    l: &[f32],
    levels: &[f64],
    inside: &[u8],
) -> Vec<[f64; 3]> {
    let n = levels.len();
    let mut sum = vec![[0.0f64; 3]; n];
    let mut votes = vec![0.0f64; n];
    for i in 0..l.len() {
        if inside[i] == 0 {
            continue;
        }
        let lv = l[i] as f64;
        let mut k = 0usize;
        while k + 2 < n && lv > levels[k + 1] {
            k += 1;
        }
        let t = clamp((lv - levels[k]) / (levels[k + 1] - levels[k]), 0.0, 1.0);
        for (j, wt) in [(k, 1.0 - t), (k + 1, t)] {
            if wt <= 0.0 {
                continue;
            }
            sum[j][0] += d[i * 4] as f64 * wt;
            sum[j][1] += d[i * 4 + 1] as f64 * wt;
            sum[j][2] += d[i * 4 + 2] as f64 * wt;
            votes[j] += wt;
        }
    }
    let mut out: Vec<Option<[f64; 3]>> = (0..n)
        .map(|j| {
            if votes[j] >= 40.0 {
                Some([sum[j][0] / votes[j], sum[j][1] / votes[j], sum[j][2] / votes[j]])
            } else {
                None
            }
        })
        .collect();
    let voted: f64 = votes.iter().sum();
    if voted < 40.0 {
        crate::fail(&format!("{name}: no pixels inside the region to measure a tone curve"));
    }
    for j in 0..n {
        if out[j].is_some() {
            continue;
        }
        let mut a = j as isize - 1;
        let mut b = j + 1;
        while a >= 0 && out[a as usize].is_none() {
            a -= 1;
        }
        while b < n && out[b].is_none() {
            b += 1;
        }
        out[j] = if a < 0 {
            out[b]
        } else if b >= n {
            out[a as usize]
        } else {
            let oa = out[a as usize].unwrap();
            let ob = out[b].unwrap();
            let t = (levels[j] - levels[a as usize]) / (levels[b] - levels[a as usize]);
            Some([
                oa[0] + (ob[0] - oa[0]) * t,
                oa[1] + (ob[1] - oa[1]) * t,
                oa[2] + (ob[2] - oa[2]) * t,
            ])
        };
    }
    out.into_iter()
        .map(|c| {
            let c = c.unwrap();
            [clamp(c[0], 0.0, 255.0), clamp(c[1], 0.0, 255.0), clamp(c[2], 0.0, 255.0)]
        })
        .collect()
}

pub fn measure_portrait_tone(
    d: &[u8],
    labels: &[u8],
    w: usize,
    h: usize,
    regions: &PortraitRegions,
    params: &PortraitToneParams,
) -> PortraitTone {
    let n = w * h;
    let mut notes: Vec<String> = Vec::new();
    let l = luma_plane(d, n);
    let class_mask = |classes: &[u8]| -> Vec<f32> {
        let mut m = vec![0f32; n];
        for i in 0..n {
            if classes.contains(&labels[i]) {
                m[i] = 1.0;
            }
        }
        m
    };
    let binary = |m: &[f32]| -> Vec<f32> { m.iter().map(|&v| if v >= 0.5 { 1.0 } else { 0.0 }).collect() };
    let inside_of = |bin: &[f32], r: f64| -> Vec<u8> {
        erode(bin, w, h, r).into_iter().map(|v| if v > 0.5 { 1 } else { 0 }).collect()
    };

    // skin field
    let feat = class_mask(&[PARSE_BROW_A, PARSE_BROW_B, PARSE_EYE_A, PARSE_EYE_B, PARSE_LIP_UPPER, PARSE_LIP_LOWER]);
    let skin_weight: Vec<f32> = feat.iter().map(|&v| 1.0 - v).collect();
    let skin_field = normalized_blur(&l, &skin_weight, w, h, params.skin_sigma.unwrap_or(4.5));

    // hair field
    let mut hair_field = {
        let mut in_hair = vec![0f32; n];
        for i in 0..n {
            if labels[i] == PARSE_HAIR && regions.hair[i] >= 0.5 {
                in_hair[i] = 1.0;
            }
        }
        let ext = normalized_blur(
            &l,
            &binary(&erode(&in_hair, w, h, params.hair.rim_erode.unwrap_or(2.0))),
            w,
            h,
            params.hair.rim_sigma.unwrap_or(9.0),
        );
        let core = erode(&in_hair, w, h, params.hair.core_erode.unwrap_or(6.0));
        let mut mixed = vec![0f32; n];
        for i in 0..n {
            mixed[i] = if core[i] > 0.5 { l[i] } else { ext[i] };
        }
        gauss_blur(&mixed, w, h, params.hair.blur.unwrap_or(1.8))
    };
    if let Some(f) = regions.frame {
        if f.keep > 0 {
            for y in f.keep..h {
                for x in 0..w {
                    hair_field[y * w + x] = hair_field[(f.keep - 1) * w + x];
                }
            }
        }
    }

    // cloth field
    let cloth_field = gauss_blur(
        &normalized_blur(
            &l,
            &binary(&erode(&binary(&regions.cloth), w, h, params.cloth.erode.unwrap_or(3.0))),
            w,
            h,
            params.cloth.sigma.unwrap_or(6.0),
        ),
        w,
        h,
        params.cloth.blur.unwrap_or(2.0),
    );

    let check_levels = |key: &str, given: Option<&Vec<f64>>, def: &[f64]| -> Vec<f64> {
        let lv = given.cloned().unwrap_or_else(|| def.to_vec());
        if lv.len() < 2
            || lv.iter().any(|&v| !v.is_finite() || !(0.0..=255.0).contains(&v))
            || lv.windows(2).any(|w2| w2[1] <= w2[0])
        {
            crate::fail(&format!("portraitTone: {key} levels must be 2.. ascending luma stops in 0..255"));
        }
        lv
    };
    let cloth_lv = check_levels("cloth", params.cloth_levels.as_ref(), DEFAULT_CLOTH_LEVELS);
    let hair_lv = check_levels("hair", params.hair_levels.as_ref(), DEFAULT_HAIR_LEVELS);
    let skin_lv = check_levels("skin", params.skin_levels.as_ref(), DEFAULT_SKIN_LEVELS);

    let cloth_colors = portrait_tone_curve("cloth", d, &l, &cloth_lv, &inside_of(&binary(&regions.cloth), 4.0));
    let hair_colors = portrait_tone_curve("hair", d, &l, &hair_lv, &inside_of(&class_mask(&[PARSE_HAIR]), 4.0));
    let mut skin_colors = portrait_tone_curve("skin", d, &l, &skin_lv, &inside_of(&binary(&regions.skin), 3.0));

    let fw = params.face_weight.clone().unwrap_or_default();
    {
        let face_only = portrait_tone_curve(
            "skin (face only)",
            d,
            &l,
            &skin_lv,
            &inside_of(&class_mask(&[PARSE_SKIN, PARSE_EAR_A, PARSE_EAR_B]), 3.0),
        );
        for k in 0..skin_lv.len() {
            let mix = if skin_lv[k] <= fw.below { fw.low } else { fw.high };
            for c in 0..3 {
                skin_colors[k][c] = skin_colors[k][c] * (1.0 - mix) + face_only[k][c] * mix;
            }
        }
    }

    for (key, lv, col) in [("cloth", &cloth_lv, &cloth_colors), ("hair", &hair_lv, &hair_colors), ("skin", &skin_lv, &skin_colors)] {
        let items: Vec<String> = lv
            .iter()
            .zip(col.iter())
            .map(|(v, c)| format!("{v}→({},{},{})", js_round(c[0]) as i64, js_round(c[1]) as i64, js_round(c[2]) as i64))
            .collect();
        notes.push(format!("{key} tone curve (luma → rgb): {}", items.join("  ")));
    }

    let blush = match &params.blush {
        Some(None) => None,
        other => {
            let bp = other.as_ref().and_then(|o| o.as_ref()).cloned().unwrap_or_default();
            let inside = inside_of(&binary(&regions.skin), 3.0);
            let mut bin_sum = [0.0f64; 24];
            let mut bin_cnt = [0usize; 24];
            for i in 0..n {
                if inside[i] == 0 {
                    continue;
                }
                let b = ((l[i] as f64 / 12.0).floor() as usize).min(23);
                bin_sum[b] += d[i * 4] as f64 - d[i * 4 + 1] as f64;
                bin_cnt[b] += 1;
            }
            let mut expected = [f64::NAN; 24];
            for k in 0..24 {
                if bin_cnt[k] > 0 {
                    expected[k] = bin_sum[k] / bin_cnt[k] as f64;
                }
            }
            for k in 0..24 {
                if expected[k].is_nan() {
                    expected[k] = expected[k.saturating_sub(1)];
                }
            }
            let mut anom = vec![0f32; n];
            let mut wt = vec![0f32; n];
            for i in 0..n {
                if inside[i] == 0 {
                    continue;
                }
                let b = ((l[i] as f64 / 12.0).floor() as usize).min(23);
                anom[i] = (d[i * 4] as f64 - d[i * 4 + 1] as f64 - expected[b]) as f32;
                wt[i] = 1.0;
            }
            let blurred = normalized_blur(&anom, &wt, w, h, 9.0);
            let mut mask = vec![0f32; n];
            for i in 0..n {
                mask[i] = (clamp((blurred[i] as f64 - bp.low) / bp.span, 0.0, 1.0) * regions.skin[i] as f64) as f32;
            }
            Some(BlushOut {
                mask: gauss_blur(&mask, w, h, bp.sigma),
                color: bp.color,
                opacity: bp.opacity,
            })
        }
    };

    let make_region_tone = |levels: Vec<f64>, colors: Vec<[f64; 3]>, field: Vec<f32>| -> RegionTone {
        let mut ramps = Vec::with_capacity(levels.len().saturating_sub(1));
        for k in 0..(levels.len().saturating_sub(1)) {
            let lo = levels[k];
            let hi = levels[k + 1];
            let mut m = vec![0f32; n];
            for i in 0..n {
                m[i] = clamp((field[i] as f64 - lo) / (hi - lo), 0.0, 1.0) as f32;
            }
            ramps.push(m);
        }
        RegionTone { levels, colors, field, ramps }
    };

    PortraitTone {
        cloth: make_region_tone(cloth_lv, cloth_colors, cloth_field),
        hair: make_region_tone(hair_lv, hair_colors, hair_field),
        skin: make_region_tone(skin_lv, skin_colors, skin_field),
        blush,
        notes,
    }
}
