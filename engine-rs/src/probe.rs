//! probe — the exact readout (src/probe.ts port): points give RGBA,
//! regions give mean/min/max/coverage over opaque pixels, --subject gives
//! the composition stats. Beats vision models for alignment/coverage
//! questions and costs nothing (the AGENTS.md loop: apply → render → probe).

use serde_json::{json, Value};

fn round5(v: f64) -> f64 {
    (v * 1e5).round() / 1e5
}

/// src/probe.ts subjectStats.
fn subject_stats(d: &[u8], w: usize, h: usize) -> Value {
    let alpha = 60usize;
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (w as i64, h as i64, -1i64, -1i64);
    let mut pixels = 0usize;
    let mut row_mass = vec![0i64; h];
    let (mut lum_sum, mut sat_sum) = (0.0f64, 0.0f64);
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            if d[i + 3] as usize > alpha {
                row_mass[y] += 1;
                pixels += 1;
                if (x as i64) < min_x {
                    min_x = x as i64;
                }
                if (x as i64) > max_x {
                    max_x = x as i64;
                }
                if (y as i64) < min_y {
                    min_y = y as i64;
                }
                if (y as i64) > max_y {
                    max_y = y as i64;
                }
                if d[i + 3] > 200 {
                    let (r, g, b) = (d[i] as f64, d[i + 1] as f64, d[i + 2] as f64);
                    lum_sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    let mx = r.max(g).max(b);
                    let mn = r.min(g).min(b);
                    sat_sum += if mx > 0.0 { (mx - mn) / mx } else { 0.0 };
                }
            }
        }
    }
    if max_y < 0 {
        return json!({ "bbox": null, "feetX": 0, "feetY": 0, "coreHeight": 0, "pixels": 0, "luminance": 0, "saturation": 0, "edge": false });
    }
    let (min_y, max_y) = (min_y as usize, max_y as usize);
    let band_top = min_y.max(max_y.saturating_sub((((max_y - min_y) as f64) * 0.28).max(12.0) as usize));
    let (mut fx, mut fw) = (0.0f64, 0.0f64);
    for y in band_top..=max_y.min(h - 1) {
        for x in 0..w {
            let a = d[(y * w + x) * 4 + 3] as f64;
            if a as usize > alpha {
                fx += x as f64 * a;
                fw += a;
            }
        }
    }
    let max_row = row_mass.iter().copied().max().unwrap_or(0);
    let (mut c_top, mut c_bot) = (-1i64, -1i64);
    for y in min_y..=max_y {
        if row_mass[y] as f64 >= max_row as f64 * 0.25 {
            if c_top < 0 {
                c_top = y as i64;
            }
            c_bot = y as i64;
        }
    }
    let solid = pixels.max(1) as f64;
    json!({
        "bbox": { "x0": min_x, "y0": min_y, "x1": max_x, "y1": max_y },
        "feetX": ((if fw > 0.0 { fx / fw } else { (min_x + max_x) as f64 / 2.0 }) * 10.0).round() / 10.0,
        "feetY": max_y,
        "coreHeight": if c_bot >= c_top { c_bot - c_top + 1 } else { (max_y - min_y + 1) as i64 },
        "pixels": pixels,
        "luminance": (lum_sum / solid * 10.0).round() / 10.0,
        "saturation": (sat_sum / solid * 1000.0).round() / 1000.0,
        "edge": min_x <= 1 || min_y <= 1 || max_x >= w as i64 - 2 || max_y as i64 >= h as i64 - 2,
    })
}

fn region_stats(d: &[u8], w: usize, r: (i64, i64, i64, i64)) -> Value {
    let (x, y, rw, rh) = r;
    let mut min = [255u8; 3];
    let mut max = [0u8; 3];
    let mut sum = [0f64; 3];
    let (mut counted, mut covered) = (0usize, 0usize);
    for yy in y..y + rh {
        for xx in x..x + rw {
            let i = (yy as usize * w + xx as usize) * 4;
            if d[i + 3] > 127 {
                covered += 1;
                for ch in 0..3 {
                    let v = d[i + ch];
                    sum[ch] += v as f64;
                    if v < min[ch] {
                        min[ch] = v;
                    }
                    if v > max[ch] {
                        max[ch] = v;
                    }
                }
                counted += 1;
            }
        }
    }
    let area = (rw * rh) as f64;
    json!({
        "x": x, "y": y, "w": rw, "h": rh,
        "mean": if counted > 0 { [sum[0] / counted as f64, sum[1] / counted as f64, sum[2] / counted as f64] } else { [0.0, 0.0, 0.0] },
        "min": min,
        "max": max,
        "coverage": if area > 0.0 { covered as f64 / area } else { 0.0 },
    })
}

/// Math.round: half toward +∞ (f64::round goes half away from zero).
fn js_round_f64(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// The deep probe (probe.ts's --deep): points and regions read the float
/// composite — straight color 0..1, HDR above 1, 5-decimal rounding.
pub fn probe_deep_json(
    w: usize,
    h: usize,
    plane: &[f32],
    points: &[(i64, i64)],
    regions: &[(i64, i64, i64, i64)],
) -> Value {
    for (x, y) in points {
        if *x < 0 || *y < 0 || *x >= w as i64 || *y >= h as i64 {
            crate::fail(&format!("probe point ({x}, {y}) is outside the {w}×{h} canvas"));
        }
    }
    for (i, (x, y, rw, rh)) in regions.iter().enumerate() {
        if *x < 0 || *y < 0 || *rw < 1 || *rh < 1 || x + rw > w as i64 || y + rh > h as i64 {
            crate::fail(&format!("probe region {i} ({x}, {y}, {rw}, {rh}) is outside the {w}×{h} canvas"));
        }
    }
    let pts: Vec<Value> = points
        .iter()
        .map(|&(x, y)| {
            let i = (y as usize * w + x as usize) * 4;
            let a = plane[i + 3] as f64;
            let ch = |c: usize| if a > 0.0 { plane[i + c] as f64 / a } else { 0.0 };
            json!({ "x": x, "y": y, "r": round5(ch(0)), "g": round5(ch(1)), "b": round5(ch(2)), "a": round5(a) })
        })
        .collect();
    let regs: Vec<Value> = regions
        .iter()
        .map(|&(x, y, rw, rh)| {
            let (mut mn, mut mx, mut sum) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], [0.0f64; 3]);
            let (mut counted, mut covered) = (0usize, 0usize);
            for yy in y..(y + rh) {
                for xx in x..(x + rw) {
                    let i = (yy as usize * w + xx as usize) * 4;
                    if plane[i + 3] as f64 > 0.5 {
                        covered += 1;
                        let a = plane[i + 3] as f64;
                        for ch in 0..3 {
                            let v = if a > 0.0 { plane[i + ch] as f64 / a } else { 0.0 };
                            sum[ch] += v;
                            mn[ch] = mn[ch].min(v);
                            mx[ch] = mx[ch].max(v);
                        }
                        counted += 1;
                    }
                }
            }
            let area = (rw * rh) as f64;
            json!({
                "x": x, "y": y, "w": rw, "h": rh,
                "mean": if counted > 0 { [round5(sum[0] / counted as f64), round5(sum[1] / counted as f64), round5(sum[2] / counted as f64)] } else { [0.0, 0.0, 0.0] },
                "min": if counted > 0 { [round5(mn[0]), round5(mn[1]), round5(mn[2])] } else { [0.0, 0.0, 0.0] },
                "max": if counted > 0 { [round5(mx[0]), round5(mx[1]), round5(mx[2])] } else { [0.0, 0.0, 0.0] },
                "coverage": if area > 0.0 { covered as f64 / area } else { 0.0 },
            })
        })
        .collect();
    json!({ "canvas": { "width": w, "height": h }, "points": pts, "regions": regs })
}

/// The probe output (render must already have run; px = straight RGBA).
pub fn probe_json(
    w: usize,
    h: usize,
    px: &[u8],
    points: &[(i64, i64)],
    regions: &[(i64, i64, i64, i64)],
    subject: bool,
    cmyk_profile: Option<&crate::psd::icc::IccProfile>,
) -> Value {
    for (x, y) in points {
        if *x < 0 || *y < 0 || *x >= w as i64 || *y >= h as i64 {
            crate::fail(&format!("probe point ({x}, {y}) is outside the {w}×{h} canvas"));
        }
    }
    for (i, (x, y, rw, rh)) in regions.iter().enumerate() {
        if *x < 0 || *y < 0 || *rw < 1 || *rh < 1 || x + rw > w as i64 || y + rh > h as i64 {
            crate::fail(&format!("probe region {i} ({x}, {y}, {rw}, {rh}) is outside the {w}×{h} canvas"));
        }
    }
    let pts: Vec<Value> = points.iter().map(|(x, y)| {
        let i = (*y as usize * w + *x as usize) * 4;
        let mut pt = json!({ "x": x, "y": y, "r": px[i], "g": px[i + 1], "b": px[i + 2], "a": px[i + 3] });
        // --cmyk: the ink percentages at each point (probe.ts rgbToInks)
        if let Some(profile) = cmyk_profile {
            let (c, m, y2, k) = crate::psd::cmyk::rgb_to_inks(profile, px[i] as f64, px[i + 1] as f64, px[i + 2] as f64);
            let r10 = |v: f64| (v * 10.0).round() / 10.0;
            pt["cmyk"] = json!({ "profile": "RSWOP", "c": r10(c), "m": r10(m), "y": r10(y2), "k": r10(k) });
        }
        pt
    }).collect();
    let regs: Vec<Value> = regions.iter().map(|r| region_stats(px, w, *r)).collect();
    let mut out = json!({ "canvas": { "width": w, "height": h }, "points": pts, "regions": regs });
    if subject {
        out["subject"] = subject_stats(px, w, h);
    }
    out
}
