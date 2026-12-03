//! Portrait regions (skin / hair / cloth) — Rust mirror of
//! `src/paint/portrait-regions.ts`.

use super::fields::{
    bbox_of_pred, components, dilate, erode, fill_holes, gauss_blur, js_round, keep_largest,
    luma_plane, smooth_1d, smooth_binary,
};

pub const PARSE_BACKGROUND: u8 = 0;
pub const PARSE_SKIN: u8 = 1;
pub const PARSE_BROW_A: u8 = 2;
pub const PARSE_BROW_B: u8 = 3;
pub const PARSE_EYE_A: u8 = 4;
pub const PARSE_EYE_B: u8 = 5;
pub const PARSE_EAR_A: u8 = 7;
pub const PARSE_EAR_B: u8 = 8;
pub const PARSE_LIP_UPPER: u8 = 12;
pub const PARSE_LIP_LOWER: u8 = 13;
pub const PARSE_NECK: u8 = 14;
pub const PARSE_CLOTH: u8 = 16;
pub const PARSE_HAIR: u8 = 17;

#[derive(Clone, Copy, Debug)]
pub struct PortraitFrame {
    pub bottom: usize,
    pub keep: usize,
    pub cut_l: usize,
    pub cut_r: usize,
}

#[derive(Clone, Debug, Default)]
pub struct PortraitRegionParams {
    pub smooth: Option<f64>,
    pub snap_step: Option<f64>,
    pub snap_out: Option<f64>,
    pub dark_luma: Option<f64>,
    pub backdrop_luma: Option<f64>,
    pub cloth_keep: Option<(usize, usize)>,
    pub notch: Option<Vec<[i64; 4]>>,
    pub notch_from_ears: Option<bool>,
    pub frame_none: bool,
    pub bottom_probe: Option<(usize, usize)>,
}

pub struct PortraitRegions {
    pub skin: Vec<f32>,
    pub hair: Vec<f32>,
    pub cloth: Vec<f32>,
    pub frame: Option<PortraitFrame>,
    pub notes: Vec<String>,
}

fn union(a: &[f32], b: &[f32]) -> Vec<f32> {
    a.iter().zip(b.iter()).map(|(&x, &y)| if x != 0.0 || y != 0.0 { 1.0 } else { 0.0 }).collect()
}

fn subtract(a: &[f32], b: &[f32]) -> Vec<f32> {
    a.iter().zip(b.iter()).map(|(&x, &y)| if x != 0.0 && y == 0.0 { 1.0 } else { 0.0 }).collect()
}

fn area(m: &[f32]) -> f64 {
    m.iter().map(|&v| v as f64).sum()
}

pub fn measure_portrait_frame(d: &[u8], w: usize, h: usize, probe: (usize, usize)) -> Option<PortraitFrame> {
    let dark_luma = 110.0;
    let white_luma = 245.0;
    let lum = |x: usize, y: usize| -> f64 {
        let p = (y * w + x) * 4;
        0.299 * d[p] as f64 + 0.587 * d[p + 1] as f64 + 0.114 * d[p + 2] as f64
    };
    if w == 0 || h == 0 {
        return None;
    }
    let corners = [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)];
    if !corners.iter().all(|&(x, y)| lum(x, y) > white_luma) {
        return None;
    }
    let mut bottom = 0usize;
    let px0 = probe.0.min(w);
    let px1 = probe.1.min(w);
    'outer: for y in (0..h).rev() {
        for x in px0..px1 {
            if lum(x, y) < dark_luma {
                bottom = y;
                break 'outer;
            }
        }
    }
    if bottom == 0 {
        return None;
    }
    let mut cut_l = 0usize;
    let mut cut_r = w - 1;
    while cut_l < w - 1 && lum(cut_l, bottom - 1) > white_luma {
        cut_l += 1;
    }
    while cut_r > 0 && lum(cut_r, bottom - 1) > white_luma {
        cut_r -= 1;
    }
    Some(PortraitFrame { bottom, keep: bottom.saturating_sub(7), cut_l, cut_r })
}

#[derive(Clone, Copy)]
struct SnapRec {
    a: usize,
    p: usize,
    sn: isize,
    side: isize, // -1 or 1
}

fn snap_to_neighbour(
    region_in: &[f32],
    near: &[f32],
    ls: &[f32],
    w: usize,
    h: usize,
    step: f64,
    out_r: f64,
    in_r: isize,
) -> Vec<f32> {
    let n = w * h;
    let near_zone = dilate(near, w, h, 8.0);
    let mut by_row = region_in.to_vec();
    let mut by_col = region_in.to_vec();
    let out_i = out_r as isize;

    let find_step = |end: isize, n_dir: isize, lim: isize, get: &dyn Fn(isize) -> f64| -> isize {
        let mut best = 0.0f64;
        let mut bx = end;
        for k in -in_r..=out_i {
            let cand = end + n_dir * k;
            if cand + 4 >= lim || cand - 4 < 0 {
                continue;
            }
            let mut nb = 0.0f64;
            let mut rg = 0.0f64;
            for kk in 1..=4isize {
                nb += get(cand + kk * n_dir);
                rg += get(cand - kk * n_dir);
            }
            let st = (nb - rg) / 4.0;
            let score = st * (1.0 - 0.05 * (k.abs() as f64));
            if st >= step && score > best {
                best = score;
                bx = cand;
            }
        }
        bx
    };

    let lay_tracks = |recs: &[SnapRec], raster: &mut dyn FnMut(SnapRec, f64)| {
        let mut tracks: Vec<Vec<SnapRec>> = Vec::new();
        for &r in recs {
            let mut best: Option<usize> = None;
            let mut gap = 9isize;
            for (ti, t) in tracks.iter().enumerate() {
                let last = *t.last().unwrap();
                let da = r.a as isize - last.a as isize;
                let dp = (r.p as isize - last.p as isize).abs();
                if da < 0 || da > 2 || dp > gap || last.side != r.side {
                    continue;
                }
                best = Some(ti);
                gap = dp;
            }
            if let Some(ti) = best {
                tracks[ti].push(r);
            } else {
                tracks.push(vec![r]);
            }
        }
        for t in tracks {
            let win = (if t.len() % 2 == 1 { t.len() } else { t.len().saturating_sub(1) }).min(11).max(1);
            let vals: Vec<f32> = t.iter().map(|r| r.sn as f32).collect();
            let sm = smooth_1d(&vals, win);
            for (r, pos) in t.into_iter().zip(sm.into_iter()) {
                raster(r, pos as f64);
            }
        }
    };

    // rows
    {
        let mut recs: Vec<SnapRec> = Vec::new();
        for y in 2..h.saturating_sub(2) {
            let mut x = 1usize;
            while x < w {
                if region_in[y * w + x] == 0.0 || region_in[y * w + x - 1] != 0.0 {
                    x += 1;
                    continue;
                }
                let mut e = x;
                while e + 1 < w && region_in[y * w + e + 1] != 0.0 {
                    e += 1;
                }
                for (end, side) in [(x, -1isize), (e, 1isize)] {
                    let out = end as isize + side;
                    if out < 6 || out >= w as isize - 6 || near_zone[y * w + out as usize] == 0.0 {
                        continue;
                    }
                    let sn = find_step(end as isize, side, w as isize, &|k| ls[y * w + k as usize] as f64);
                    recs.push(SnapRec { a: y, p: end, side, sn });
                }
                x = e + 1;
            }
        }
        lay_tracks(&recs, &mut |r, pos| {
            let lo = js_round(r.p as f64 - out_r) as isize;
            let hi = js_round(r.p as f64 + out_r) as isize;
            for xx in lo..=hi {
                if xx < 0 || xx >= w as isize {
                    continue;
                }
                let val = if r.side == -1 {
                    if (xx as f64) >= pos { 1.0 } else { 0.0 }
                } else {
                    if (xx as f64) <= pos { 1.0 } else { 0.0 }
                };
                by_row[r.a * w + xx as usize] = val;
            }
        });
    }

    // columns
    {
        let mut recs: Vec<SnapRec> = Vec::new();
        for x in 2..w.saturating_sub(2) {
            let mut y = 1usize;
            while y < h {
                if region_in[y * w + x] == 0.0 || region_in[(y - 1) * w + x] != 0.0 {
                    y += 1;
                    continue;
                }
                let mut e = y;
                while e + 1 < h && region_in[(e + 1) * w + x] != 0.0 {
                    e += 1;
                }
                for (end, side) in [(y, -1isize), (e, 1isize)] {
                    let out = end as isize + side;
                    if out < 6 || out >= h as isize - 6 || near_zone[out as usize * w + x] == 0.0 {
                        continue;
                    }
                    let sn = find_step(end as isize, side, h as isize, &|k| ls[k as usize * w + x] as f64);
                    recs.push(SnapRec { a: x, p: end, side, sn });
                }
                y = e + 1;
            }
        }
        lay_tracks(&recs, &mut |r, pos| {
            let lo = js_round(r.p as f64 - out_r) as isize;
            let hi = js_round(r.p as f64 + out_r) as isize;
            for yy in lo..=hi {
                if yy < 0 || yy >= h as isize {
                    continue;
                }
                let val = if r.side == -1 {
                    if (yy as f64) >= pos { 1.0 } else { 0.0 }
                } else {
                    if (yy as f64) <= pos { 1.0 } else { 0.0 }
                };
                by_col[yy as usize * w + r.a] = val;
            }
        });
    }

    let b = gauss_blur(region_in, w, h, 3.0);
    let mut out = vec![0f32; n];
    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let i = y * w + x;
            let gx = (b[i + 1] - b[i - 1]).abs();
            let gy = (b[i + w] - b[i - w]).abs();
            out[i] = if gx >= gy { by_row[i] } else { by_col[i] };
        }
    }
    fill_holes(&smooth_binary(&out, w, h, 1.1), w, h)
}

fn default_probe(labels: &[u8], w: usize, h: usize) -> (usize, usize) {
    let cloth = bbox_of_pred(w, h, |i| labels[i] == PARSE_CLOTH);
    let b = cloth.or_else(|| bbox_of_pred(w, h, |i| labels[i] != PARSE_BACKGROUND));
    let Some([x0, _, x1, _]) = b else { return (0, w); };
    let share = if cloth.is_some() { 1.0 / 3.0 } else { 1.0 / 5.0 };
    let pad = ((x1 - x0) as f64 * (1.0 - share)) / 2.0;
    (js_round(x0 as f64 + pad) as usize, js_round(x1 as f64 - pad) as usize)
}

pub fn plan_portrait_regions(
    d: &[u8],
    labels: &[u8],
    w: usize,
    h: usize,
    params: &PortraitRegionParams,
) -> PortraitRegions {
    let n = w * h;
    if labels.len() != n {
        crate::fail(&format!(
            "portraitRegions: the label map ({} px) does not match the picture ({n} px)",
            labels.len()
        ));
    }
    let mut notes: Vec<String> = Vec::new();
    let smooth = params.smooth.unwrap_or(3.6);
    let step = params.snap_step.unwrap_or(35.0);
    let out_r = params.snap_out.unwrap_or(10.0);
    let dark_luma = params.dark_luma.unwrap_or(62.0);
    let backdrop_luma = params.backdrop_luma.unwrap_or(200.0);
    let (cloth_n, cloth_min) = params.cloth_keep.unwrap_or((3, 3000));

    let of = |classes: &[u8]| -> Vec<f32> {
        let mut m = vec![0f32; n];
        for i in 0..n {
            if classes.contains(&labels[i]) {
                m[i] = 1.0;
            }
        }
        m
    };
    let l = luma_plane(d, n);

    let mut skin = of(&[PARSE_SKIN, PARSE_EAR_A, PARSE_EAR_B, PARSE_NECK]);
    skin = fill_holes(&smooth_binary(&skin, w, h, smooth), w, h);
    skin = keep_largest(&skin, w, h, 1, 0);
    notes.push(format!("skin px {}", area(&skin) as u64));

    let mut hair = keep_largest(&fill_holes(&smooth_binary(&of(&[PARSE_HAIR]), w, h, smooth), w, h), w, h, 1, 0);
    notes.push(format!("hair px {}", area(&hair) as u64));

    let mut dark = vec![0f32; n];
    for i in 0..n {
        if (l[i] as f64) < dark_luma {
            dark[i] = 1.0;
        }
    }
    let mut cloth = keep_largest(
        &fill_holes(&smooth_binary(&union(&of(&[PARSE_CLOTH]), &subtract(&dark, &hair)), w, h, smooth), w, h),
        w, h, cloth_n, cloth_min,
    );
    notes.push(format!("cloth px {}", area(&cloth) as u64));

    let mut backdrop = vec![0f32; n];
    for i in 0..n {
        if labels[i] == PARSE_BACKGROUND && (l[i] as f64) > backdrop_luma {
            backdrop[i] = 1.0;
        }
    }
    let ls = gauss_blur(&l, w, h, 1.0);

    let hair_before = hair.clone();
    hair = keep_largest(&snap_to_neighbour(&hair, &skin, &ls, w, h, step, out_r, 4), w, h, 1, 0);
    {
        let near = dilate(&skin, w, h, 12.0);
        let mut add = 0usize;
        for i in 0..n {
            if near[i] != 0.0 && hair_before[i] != 0.0 && hair[i] == 0.0 {
                skin[i] = 1.0;
                add += 1;
            }
        }
        skin = smooth_binary(&skin, w, h, 1.2);
        notes.push(format!("skin gained {add} px from the snapped hair"));
    }
    hair = keep_largest(&snap_to_neighbour(&hair, &backdrop, &ls, w, h, step, out_r, 8), w, h, 1, 0);

    {
        let before = cloth.clone();
        let mut snapped = smooth_binary(&snap_to_neighbour(&cloth, &skin, &ls, w, h, step, out_r, 4), w, h, 1.2);
        snapped = keep_largest(&snapped, w, h, cloth_n, cloth_min);
        let near_neck = dilate(&skin, w, h, 8.0);
        let (mut to_skin, mut from_skin) = (0usize, 0usize);
        for i in 0..n {
            if before[i] != 0.0 && snapped[i] == 0.0 {
                if near_neck[i] != 0.0 {
                    skin[i] = 1.0;
                    to_skin += 1;
                }
            } else if before[i] == 0.0 && snapped[i] != 0.0 && skin[i] != 0.0 {
                skin[i] = 0.0;
                from_skin += 1;
            }
        }
        skin = smooth_binary(&skin, w, h, 1.2);
        cloth = snapped;
        notes.push(format!("neckline snapped: cloth → skin {to_skin} px, skin → cloth {from_skin} px"));
        cloth = keep_largest(
            &smooth_binary(&snap_to_neighbour(&cloth, &backdrop, &ls, w, h, step, out_r, 8), w, h, 1.2),
            w, h, cloth_n, cloth_min,
        );
    }

    // unassigned pixels inside the subject
    {
        let mut owner = vec![0u8; n];
        for i in 0..n {
            owner[i] = if hair[i] != 0.0 { 2 } else if skin[i] != 0.0 { 1 } else if cloth[i] != 0.0 { 3 } else { 0 };
        }
        let all: Vec<f32> = owner.iter().map(|&o| if o != 0 { 1.0 } else { 0.0 }).collect();
        let filled = fill_holes(&all, w, h);
        let mut gap: Vec<usize> = (0..n).filter(|&i| filled[i] != 0.0 && owner[i] == 0).collect();
        let mut left = gap.len();
        for _pass in 0..200 {
            if left == 0 {
                break;
            }
            let mut next: Vec<usize> = Vec::new();
            for &i in &gap {
                if owner[i] != 0 {
                    continue;
                }
                let x = i % w;
                let mut votes = [0usize; 4];
                if x > 0 && owner[i - 1] != 0 { votes[owner[i - 1] as usize] += 1; }
                if x + 1 < w && owner[i + 1] != 0 { votes[owner[i + 1] as usize] += 1; }
                if i >= w && owner[i - w] != 0 { votes[owner[i - w] as usize] += 1; }
                if i + w < n && owner[i + w] != 0 { votes[owner[i + w] as usize] += 1; }
                let mut best = 0usize;
                for k in 1..=3 {
                    if votes[k] > votes[best] {
                        best = k;
                    }
                }
                if best != 0 {
                    owner[i] = best as u8;
                } else {
                    next.push(i);
                }
            }
            if next.len() == left {
                break;
            }
            left = next.len();
            gap = next;
        }
        let mut added = 0usize;
        for i in 0..n {
            if owner[i] == 0 || hair[i] != 0.0 || skin[i] != 0.0 || cloth[i] != 0.0 {
                continue;
            }
            match owner[i] {
                2 => hair[i] = 1.0,
                1 => skin[i] = 1.0,
                _ => cloth[i] = 1.0,
            }
            added += 1;
        }
        notes.push(format!("unassigned pixels inside the subject assigned: {added}, left: {left}"));
    }

    // hair notch above each ear
    let notch: Vec<[i64; 4]> = if let Some(n_boxes) = &params.notch {
        n_boxes.clone()
    } else if params.notch_from_ears != Some(false) {
        let mut boxes = Vec::new();
        let (lab, comps) = components(&of(&[PARSE_EAR_A, PARSE_EAR_B]), w, h);
        for c in comps {
            if c.size < 60 {
                continue;
            }
            if let Some([bx0, by0, _, _]) = bbox_of_pred(w, h, |i| lab[i] == c.label) {
                boxes.push([
                    bx0 as i64 + 3,
                    by0 as i64 + 7,
                    ((bx0 + 53).min(w - 1)) as i64,
                    ((by0 + 63).min(h - 1)) as i64,
                ]);
            }
        }
        boxes
    } else {
        Vec::new()
    };
    for &[bx0, by0, bx1, by1] in &notch {
        let mut local = vec![0f32; n];
        let y0 = bx0.min(by0);
        let _ = y0;
        let yy0 = by0.max(0) as usize;
        let yy1 = by1.min(h as i64 - 1).max(-1);
        let xx0 = bx0.max(0) as usize;
        let xx1 = bx1.min(w as i64 - 1).max(-1);
        if yy1 >= yy0 as i64 && xx1 >= xx0 as i64 {
            for y in yy0..=(yy1 as usize) {
                for x in xx0..=(xx1 as usize) {
                    let i = y * w + x;
                    if skin[i] > 0.5 {
                        local[i] = 1.0;
                    }
                }
            }
        }
        let closed = dilate(&erode(&local, w, h, 7.0), w, h, 7.0);
        for i in 0..n {
            if closed[i] > 0.5 {
                skin[i] = 1.0;
                hair[i] = 0.0;
            }
        }
    }
    if !notch.is_empty() {
        notes.push(format!("hair notch closed over {} ear{}", notch.len(), if notch.len() == 1 { "" } else { "s" }));
    }
    skin = smooth_binary(&skin, w, h, 1.5);

    cloth = subtract(&cloth, &union(&skin, &hair));
    skin = subtract(&skin, &hair);

    let near_inner_raw: Vec<f32> = (0..n).map(|i| if skin[i] != 0.0 || cloth[i] != 0.0 { 1.0 } else { 0.0 }).collect();
    let near_inner = dilate(&near_inner_raw, w, h, 3.0);
    let hair_wide = dilate(&hair, w, h, 2.0);
    let mut hair_overlap = vec![0f32; n];
    for i in 0..n {
        if hair[i] != 0.0 || (hair_wide[i] != 0.0 && near_inner[i] != 0.0) {
            hair_overlap[i] = 1.0;
        }
    }
    let mut skin_m = gauss_blur(&dilate(&skin, w, h, 2.0), w, h, 1.0);
    let mut hair_m = gauss_blur(&hair_overlap, w, h, 1.0);
    let mut cloth_m = gauss_blur(&cloth, w, h, 1.0);

    {
        let cloth_near = dilate(&cloth, w, h, 8.0);
        let soft = gauss_blur(&hair_overlap, w, h, 3.0);
        for i in 0..n {
            if cloth_near[i] != 0.0 && soft[i] > hair_m[i] {
                hair_m[i] = soft[i];
            }
        }
    }

    let frame = if params.frame_none {
        None
    } else {
        let probe = params.bottom_probe.unwrap_or_else(|| default_probe(labels, w, h));
        measure_portrait_frame(d, w, h, probe)
    };
    if let Some(f) = frame {
        for m in [&mut skin_m, &mut hair_m, &mut cloth_m] {
            if f.keep > 0 && f.bottom > f.keep {
                for y in f.keep..f.bottom {
                    for x in 0..w {
                        m[y * w + x] = m[(f.keep - 1) * w + x];
                    }
                }
            }
            for y in f.bottom..h {
                for x in 0..w {
                    m[y * w + x] = 0.0;
                }
            }
            for i in 0..n {
                let x = i % w;
                if x < f.cut_l || x > f.cut_r {
                    m[i] = 0.0;
                }
            }
        }
        notes.push(format!("regions cut straight at the photo bottom y = {}, and at its sides x {} | {}", f.bottom, f.cut_l, f.cut_r));
    }

    PortraitRegions { skin: skin_m, hair: hair_m, cloth: cloth_m, frame, notes }
}
