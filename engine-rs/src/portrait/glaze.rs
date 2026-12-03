//! Portrait glaze (values + multiply/screen tints) — Rust mirror of
//! `src/paint/portrait-glaze.ts`.

use super::fields::{clamp, dilate, erode, gauss_blur, js_round, normalized_blur};

#[derive(Clone, Debug, Default)]
pub struct PortraitGlazeParams {
    pub levels: Option<Vec<f64>>,
    pub step: Option<f64>,
    pub sigma: Option<f64>,
    pub range: Option<f64>,
    pub glazes_off: bool,
    pub edge: Option<f64>,
}

pub struct PortraitGlazeLayer {
    pub kind: &'static str, // "base" | "value" | "glaze"
    pub suffix: String,
    pub title: String,
    pub color: [u8; 3],
    pub blend: &'static str, // "normal" | "multiply" | "screen"
    pub mask: Vec<f32>,
}

pub struct PortraitGlaze {
    pub layers: Vec<PortraitGlazeLayer>,
    pub levels: Vec<f64>,
    pub ratios: Vec<[f64; 2]>,
    pub notes: Vec<String>,
}

const CHANNELS: [&str; 3] = ["红", "绿", "蓝"];
const CHANNEL_KEYS: [&str; 3] = ["r", "g", "b"];

pub fn plan_portrait_glaze(
    d: &[u8],
    region: &[f32],
    w: usize,
    h: usize,
    params: &PortraitGlazeParams,
    subject: Option<&[f32]>,
    under: Option<&[f32]>,
) -> PortraitGlaze {
    let n = w * h;
    if region.len() != n {
        crate::fail(&format!("portraitGlaze: the region ({} px) does not match the picture ({n} px)", region.len()));
    }
    if let Some(s) = subject {
        if s.len() != n {
            crate::fail(&format!("portraitGlaze: the subject ({} px) does not match the picture ({n} px)", s.len()));
        }
    }
    if let Some(u) = under {
        if u.len() != n {
            crate::fail(&format!("portraitGlaze: the under ({} px) does not match the picture ({n} px)", u.len()));
        }
    }
    let sigma = params.sigma.unwrap_or(2.4);
    if !sigma.is_finite() || !(0.3..=40.0).contains(&sigma) {
        crate::fail("portraitGlaze: sigma must be 0.3..40 px");
    }
    let range = params.range.unwrap_or(16.0);
    if !range.is_finite() || !(0.0..=255.0).contains(&range) {
        crate::fail("portraitGlaze: range must be 0..255");
    }
    let step = params.step.unwrap_or(32.0);
    if !step.is_finite() || !(2.0..=128.0).contains(&step) {
        crate::fail("portraitGlaze: step must be 2..128");
    }
    let edge = params.edge.unwrap_or(1.2);
    if !edge.is_finite() || !(0.0..=20.0).contains(&edge) {
        crate::fail("portraitGlaze: edge must be 0..20 px");
    }

    let binary: Vec<f32> = region.iter().map(|&v| if v >= 0.5 { 1.0 } else { 0.0 }).collect();
    let inside = erode(&binary, w, h, 1.0);
    let inside_count: f64 = inside.iter().map(|&v| v as f64).sum();
    if inside_count < 16.0 {
        crate::fail("portraitGlaze: the region is too small to measure (under 16 px inside)");
    }

    let read: Vec<f32> = match subject {
        Some(s) => s.iter().map(|&v| if v >= 0.5 { 1.0 } else { 0.0 }).collect(),
        None => inside.clone(),
    };

    let mut raw: [Vec<f32>; 3] = [vec![0f32; n], vec![0f32; n], vec![0f32; n]];
    for i in 0..n {
        raw[0][i] = d[i * 4] as f32;
        raw[1][i] = d[i * 4 + 1] as f32;
        raw[2][i] = d[i * 4 + 2] as f32;
    }
    let plain: [Vec<f32>; 3] = [
        normalized_blur(&raw[0], &read, w, h, sigma),
        normalized_blur(&raw[1], &read, w, h, sigma),
        normalized_blur(&raw[2], &read, w, h, sigma),
    ];

    let f: [Vec<f32>; 3] = if range > 0.0 {
        let r_rad = (sigma * 2.5).ceil().max(1.0) as isize;
        let mut zone = dilate(&inside, w, h, r_rad as f64);
        if let Some(u) = under {
            for i in 0..n {
                if u[i] >= 0.5 {
                    zone[i] = 1.0;
                }
            }
        }
        let side = (2 * r_rad + 1) as usize;
        let mut spatial = Vec::with_capacity(side * side);
        let two_s2 = 2.0 * sigma * sigma;
        for dy in -r_rad..=r_rad {
            for dx in -r_rad..=r_rad {
                spatial.push((-((dx * dx + dy * dy) as f64) / two_s2).exp());
            }
        }
        let two_r2 = 2.0 * range * range;
        let mut fb = [plain[0].clone(), plain[1].clone(), plain[2].clone()];
        let wi = w as isize;
        let hi = h as isize;
        for y in 0..h {
            let yi = y as isize;
            for x in 0..w {
                let i = y * w + x;
                if zone[i] == 0.0 {
                    continue;
                }
                let xi = x as isize;
                let (r0, g0, b0) = (raw[0][i] as f64, raw[1][i] as f64, raw[2][i] as f64);
                let (mut sr, mut sg, mut sb, mut sw) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
                for dy in -r_rad..=r_rad {
                    let yy = yi + dy;
                    if yy < 0 || yy >= hi {
                        continue;
                    }
                    let yrow = yy as usize * w;
                    let srow = (dy + r_rad) as usize * side;
                    for dx in -r_rad..=r_rad {
                        let xx = xi + dx;
                        if xx < 0 || xx >= wi {
                            continue;
                        }
                        let j = yrow + xx as usize;
                        if read[j] == 0.0 {
                            continue;
                        }
                        let ws = spatial[srow + (dx + r_rad) as usize];
                        let dr = raw[0][j] as f64 - r0;
                        let dg = raw[1][j] as f64 - g0;
                        let db = raw[2][j] as f64 - b0;
                        let wgt = ws * (-(dr * dr + dg * dg + db * db) / two_r2).exp();
                        sr += wgt * raw[0][j] as f64;
                        sg += wgt * raw[1][j] as f64;
                        sb += wgt * raw[2][j] as f64;
                        sw += wgt;
                    }
                }
                if sw <= 1e-6 {
                    continue;
                }
                let cover = (sw / 6.0).min(1.0);
                fb[0][i] = ((sr / sw) * cover + plain[0][i] as f64 * (1.0 - cover)) as f32;
                fb[1][i] = ((sg / sw) * cover + plain[1][i] as f64 * (1.0 - cover)) as f32;
                fb[2][i] = ((sb / sw) * cover + plain[2][i] as f64 * (1.0 - cover)) as f32;
            }
        }
        fb
    } else {
        plain
    };

    let mut l = vec![0f32; n];
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for i in 0..n {
        l[i] = (0.299 * f[0][i] as f64 + 0.587 * f[1][i] as f64 + 0.114 * f[2][i] as f64) as f32;
        if inside[i] != 0.0 {
            let lv = l[i] as f64;
            if lv < lo { lo = lv; }
            if lv > hi { hi = lv; }
        }
    }

    let levels: Vec<f64> = if let Some(lv) = &params.levels {
        if lv.len() < 2
            || lv.len() > 40
            || lv.iter().any(|&v| !v.is_finite() || !(0.0..=255.0).contains(&v))
            || lv.windows(2).any(|w2| w2[1] <= w2[0])
        {
            crate::fail("portraitGlaze: levels must be 2..40 ascending luma stops in 0..255");
        }
        lv.clone()
    } else {
        let mut lv = Vec::new();
        let mut v = (lo / step).floor() * step;
        while v < hi - 1e-6 {
            lv.push(v);
            v += step;
        }
        lv.push(js_round(hi * 100.0) / 100.0);
        lv
    };
    if *levels.last().unwrap() - levels[0] < 1.0 {
        crate::fail("portraitGlaze: the region is one flat tone (its luminance range is under 1) — give levels that span a range");
    }

    let mut cover: Vec<f32> = if edge > 0.0 {
        let soft = gauss_blur(region, w, h, edge);
        region.iter().zip(soft.iter()).map(|(&a, &b)| a.max(b)).collect()
    } else {
        region.to_vec()
    };
    if let Some(u) = under {
        for i in 0..n {
            if u[i] >= 0.5 && cover[i] < 1.0 {
                cover[i] = 1.0;
            }
        }
    }
    if let Some(s) = subject {
        let whole: Vec<f32> = s.iter().map(|&v| if v >= 0.5 { 1.0 } else { 0.0 }).collect();
        let inner = erode(&whole, w, h, 1.0);
        for i in 0..n {
            if region[i] > 0.001 && inner[i] > 0.5 && cover[i] < 1.0 {
                cover[i] = 1.0;
            }
        }
    }

    let grey = |v: f64| -> [u8; 3] {
        let g = js_round(clamp(v, 0.0, 255.0)) as u8;
        [g, g, g]
    };

    let mut layers: Vec<PortraitGlazeLayer> = Vec::new();
    layers.push(PortraitGlazeLayer {
        kind: "base",
        suffix: String::new(),
        title: format!("明暗 {}", js_round(levels[0]) as i64),
        color: grey(levels[0]),
        blend: "normal",
        mask: cover.clone(),
    });
    for k in 1..levels.len() {
        let a = levels[k - 1];
        let b = levels[k];
        let mut mask = vec![0f32; n];
        for i in 0..n {
            mask[i] = (clamp((l[i] as f64 - a) / (b - a), 0.0, 1.0) * cover[i] as f64) as f32;
        }
        layers.push(PortraitGlazeLayer {
            kind: "value",
            suffix: format!("-v{k}"),
            title: format!("明暗 {}", js_round(b) as i64),
            color: grey(b),
            blend: "normal",
            mask,
        });
    }

    let lv_lo = levels[0];
    let lv_hi = *levels.last().unwrap();
    let mut v_val = vec![0f32; n];
    for i in 0..n {
        v_val[i] = clamp(l[i] as f64, lv_lo, lv_hi) as f32;
    }

    let mut ratios: Vec<[f64; 2]> = Vec::new();
    let mut notes = vec![format!(
        "values: luminance {:.0}..{:.0}, {} layers (a stop every {step})",
        lo,
        hi,
        levels.len()
    )];

    if !params.glazes_off {
        const EPS: f64 = 0.004;
        for c in 0..3 {
            let mut r = vec![0f32; n];
            let mut mn = f64::INFINITY;
            let mut mx = f64::NEG_INFINITY;
            for i in 0..n {
                let rv = f[c][i] as f64 / (l[i] as f64).max(8.0);
                r[i] = rv as f32;
                if inside[i] != 0.0 {
                    let rf = r[i] as f64;
                    if rf < mn { mn = rf; }
                    if rf > mx { mx = rf; }
                }
            }
            ratios.push([mn, mx]);
            let key = CHANNEL_KEYS[c];
            if mn < 1.0 - EPS {
                let floor = mn.max(0.2);
                let mut color = [255u8; 3];
                color[c] = js_round(255.0 * floor) as u8;
                let denom = 1.0 - color[c] as f64 / 255.0;
                let mut mask = vec![0f32; n];
                for i in 0..n {
                    mask[i] = (clamp((1.0 - r[i] as f64) / denom, 0.0, 1.0) * cover[i] as f64) as f32;
                }
                layers.push(PortraitGlazeLayer {
                    kind: "glaze",
                    suffix: format!("-{key}m"),
                    title: format!("罩染 {}·减", CHANNELS[c]),
                    color,
                    blend: "multiply",
                    mask,
                });
            }
            if mx > 1.0 + EPS {
                let mut color = [0u8; 3];
                color[c] = 255;
                let mut mask = vec![0f32; n];
                for i in 0..n {
                    let vi = v_val[i] as f64;
                    let share = ((r[i] as f64 - 1.0) * vi) / (255.0 - vi).max(1.0);
                    mask[i] = (clamp(share, 0.0, 1.0) * cover[i] as f64) as f32;
                }
                layers.push(PortraitGlazeLayer {
                    kind: "glaze",
                    suffix: format!("-{key}s"),
                    title: format!("罩染 {}·加", CHANNELS[c]),
                    color,
                    blend: "screen",
                    mask,
                });
            }
        }
        let gl_names: Vec<&str> = layers.iter().filter(|l| l.kind == "glaze").map(|l| &l.suffix[1..]).collect();
        let rat_s: Vec<String> = ratios
            .iter()
            .enumerate()
            .map(|(c, q)| format!("{} {:.2}..{:.2}", CHANNEL_KEYS[c], q[0], q[1]))
            .collect();
        notes.push(format!("glazes: {}, ratios {}", gl_names.join(" "), rat_s.join(" ")));
    }

    PortraitGlaze { layers, levels, ratios, notes }
}
