//! Pure pixel-field helpers for the painted-portrait kernels — Rust mirror of
//! `src/paint/portrait-fields.ts` (Rec. 601 luma throughout).

#[inline]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo { lo } else if v > hi { hi } else { v }
}

#[inline]
pub fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Rec. 601 luma of an RGBA8 pixel at `p * 4`.
#[inline]
pub fn luma_at(d: &[u8], p: usize) -> f64 {
    0.299 * d[p * 4] as f64 + 0.587 * d[p * 4 + 1] as f64 + 0.114 * d[p * 4 + 2] as f64
}

/// The luma plane of an RGBA8 picture, 0..255.
pub fn luma_plane(d: &[u8], n: usize) -> Vec<f32> {
    let mut out = vec![0f32; n];
    for p in 0..n {
        out[p] = luma_at(d, p) as f32;
    }
    out
}

/// Exact separable box blur of a Float32 field (edges clamped).
#[allow(dead_code)]
pub fn box_blur_f(src: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    if r == 0 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let ri = r as isize;
    let wi = w as isize;
    let hi = h as isize;
    let win = (2 * r + 1) as f64;
    let mut tmp = vec![0f32; w * h];
    let mut out = vec![0f32; w * h];
    for y in 0..h {
        let row = y * w;
        let mut acc = 0.0f64;
        for k in -ri..=ri {
            acc += src[row + k.clamp(0, wi - 1) as usize] as f64;
        }
        for x in 0..w {
            tmp[row + x] = (acc / win) as f32;
            let add_x = (x as isize + ri + 1).clamp(0, wi - 1) as usize;
            let sub_x = (x as isize - ri).clamp(0, wi - 1) as usize;
            acc += src[row + add_x] as f64 - src[row + sub_x] as f64;
        }
    }
    for x in 0..w {
        let mut acc = 0.0f64;
        for k in -ri..=ri {
            acc += tmp[k.clamp(0, hi - 1) as usize * w + x] as f64;
        }
        for y in 0..h {
            out[y * w + x] = (acc / win) as f32;
            let add_y = (y as isize + ri + 1).clamp(0, hi - 1) as usize;
            let sub_y = (y as isize - ri).clamp(0, hi - 1) as usize;
            acc += tmp[add_y * w + x] as f64 - tmp[sub_y * w + x] as f64;
        }
    }
    out
}

/// True separable Gaussian low-pass of a Float32 field (edges replicated).
pub fn gauss_blur(src: &[f32], w: usize, h: usize, sigma: f64) -> Vec<f32> {
    if sigma <= 0.05 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let n = w * h;
    let r = (sigma * 3.0 - 0.5).ceil().max(1.0) as usize;
    let mut k = vec![0.0f64; r + 1];
    let two_s2 = 2.0 * sigma * sigma;
    let mut sum = 0.0f64;
    for j in 0..=r {
        k[j] = (-((j * j) as f64) / two_s2).exp();
        sum += if j == 0 { k[j] } else { 2.0 * k[j] };
    }
    for v in &mut k {
        *v /= sum;
    }
    let wi = w as isize;
    let hi = h as isize;
    let mut tmp = vec![0f32; n];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = k[0] * src[row + x] as f64;
            let xi = x as isize;
            for j in 1..=r {
                let ji = j as isize;
                let lx = (xi - ji).max(0) as usize;
                let rx = (xi + ji).min(wi - 1) as usize;
                acc += k[j] * (src[row + lx] as f64 + src[row + rx] as f64);
            }
            tmp[row + x] = acc as f32;
        }
    }
    let mut out = vec![0f32; n];
    for x in 0..w {
        for y in 0..h {
            let mut acc = k[0] * tmp[y * w + x] as f64;
            let yi = y as isize;
            for j in 1..=r {
                let ji = j as isize;
                let uy = (yi - ji).max(0) as usize;
                let dy = (yi + ji).min(hi - 1) as usize;
                acc += k[j] * (tmp[uy * w + x] as f64 + tmp[dy * w + x] as f64);
            }
            out[y * w + x] = acc as f32;
        }
    }
    out
}

/// Normalized convolution: blur(src*wgt) / blur(wgt).
pub fn normalized_blur(src: &[f32], wgt: &[f32], w: usize, h: usize, sigma: f64) -> Vec<f32> {
    let mut num = vec![0f32; w * h];
    for i in 0..num.len() {
        num[i] = (src[i] as f64 * wgt[i] as f64) as f32;
    }
    let bn = gauss_blur(&num, w, h, sigma);
    let bd = gauss_blur(wgt, w, h, sigma);
    for i in 0..num.len() {
        num[i] = if bd[i] > 0.02 { (bn[i] as f64 / bd[i] as f64) as f32 } else { src[i] };
    }
    num
}

/// True square max-filter of radius `ri` (separable).
pub fn max_filter(src: &[f32], w: usize, h: usize, ri: usize) -> Vec<f32> {
    let mut tmp = vec![0f32; w * h];
    let mut out = vec![0f32; w * h];
    let r = ri as isize;
    let wi = w as isize;
    let hi = h as isize;
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut m = 0.0f32;
            let x0 = (x as isize - r).max(0) as usize;
            let x1 = (x as isize + r).min(wi - 1) as usize;
            for xx in x0..=x1 {
                if src[row + xx] > m {
                    m = src[row + xx];
                }
            }
            tmp[row + x] = m;
        }
    }
    for x in 0..w {
        for y in 0..h {
            let mut m = 0.0f32;
            let y0 = (y as isize - r).max(0) as usize;
            let y1 = (y as isize + r).min(hi - 1) as usize;
            for yy in y0..=y1 {
                if tmp[yy * w + x] > m {
                    m = tmp[yy * w + x];
                }
            }
            out[y * w + x] = m;
        }
    }
    out
}

pub fn dilate(bin: &[f32], w: usize, h: usize, r: f64) -> Vec<f32> {
    if r <= 0.0 {
        return bin.to_vec();
    }
    max_filter(bin, w, h, js_round(r).max(1.0) as usize)
}

pub fn erode(bin: &[f32], w: usize, h: usize, r: f64) -> Vec<f32> {
    if r <= 0.0 {
        return bin.to_vec();
    }
    let mut inv = vec![0f32; w * h];
    for i in 0..inv.len() {
        inv[i] = if bin[i] > 0.5 { 0.0 } else { 1.0 };
    }
    let mut m = max_filter(&inv, w, h, js_round(r).max(1.0) as usize);
    for v in &mut m {
        *v = if *v > 0.5 { 0.0 } else { 1.0 };
    }
    m
}

pub fn smooth_binary(bin: &[f32], w: usize, h: usize, sigma: f64) -> Vec<f32> {
    let mut b = gauss_blur(bin, w, h, sigma);
    for v in &mut b {
        *v = if *v >= 0.5 { 1.0 } else { 0.0 };
    }
    b
}

#[derive(Clone, Copy, Debug)]
pub struct Component {
    pub size: usize,
    pub label: i32,
}

/// 4-connected components of a non-zero mask, sorted largest first.
pub fn components(bin: &[f32], w: usize, h: usize) -> (Vec<i32>, Vec<Component>) {
    let n = w * h;
    let mut lab = vec![0i32; n];
    let mut sizes: Vec<usize> = vec![0];
    let mut stack: Vec<usize> = Vec::with_capacity(1024);
    let mut next: i32 = 0;
    for start in 0..n {
        if bin[start] == 0.0 || lab[start] != 0 {
            continue;
        }
        next += 1;
        stack.push(start);
        lab[start] = next;
        let mut size = 0usize;
        while let Some(p) = stack.pop() {
            size += 1;
            let x = p % w;
            if x > 0 && bin[p - 1] != 0.0 && lab[p - 1] == 0 {
                lab[p - 1] = next;
                stack.push(p - 1);
            }
            if x + 1 < w && bin[p + 1] != 0.0 && lab[p + 1] == 0 {
                lab[p + 1] = next;
                stack.push(p + 1);
            }
            if p >= w && bin[p - w] != 0.0 && lab[p - w] == 0 {
                lab[p - w] = next;
                stack.push(p - w);
            }
            if p + w < n && bin[p + w] != 0.0 && lab[p + w] == 0 {
                lab[p + w] = next;
                stack.push(p + w);
            }
        }
        sizes.push(size);
    }
    let mut comps: Vec<Component> = sizes
        .iter()
        .enumerate()
        .skip(1)
        .map(|(label, &size)| Component { size, label: label as i32 })
        .collect();
    comps.sort_by(|a, b| b.size.cmp(&a.size));
    (lab, comps)
}

pub fn keep_largest(bin: &[f32], w: usize, h: usize, n_keep: usize, min_size: usize) -> Vec<f32> {
    let (lab, comps) = components(bin, w, h);
    let keep: std::collections::HashSet<i32> = comps
        .into_iter()
        .take(n_keep)
        .filter(|c| c.size >= min_size)
        .map(|c| c.label)
        .collect();
    let mut out = vec![0f32; w * h];
    for i in 0..out.len() {
        out[i] = if keep.contains(&lab[i]) { 1.0 } else { 0.0 };
    }
    out
}

pub fn fill_holes(bin: &[f32], w: usize, h: usize) -> Vec<f32> {
    let n = w * h;
    let mut outside = vec![0u8; n];
    let mut stack: Vec<usize> = Vec::with_capacity(w * 2 + h * 2);
    let push = |p: usize, outside: &mut [u8], stack: &mut Vec<usize>| {
        if outside[p] == 0 && bin[p] == 0.0 {
            outside[p] = 1;
            stack.push(p);
        }
    };
    if w > 0 && h > 0 {
        for x in 0..w {
            push(x, &mut outside, &mut stack);
            push((h - 1) * w + x, &mut outside, &mut stack);
        }
        for y in 0..h {
            push(y * w, &mut outside, &mut stack);
            push(y * w + w - 1, &mut outside, &mut stack);
        }
    }
    while let Some(p) = stack.pop() {
        let x = p % w;
        if x > 0 { push(p - 1, &mut outside, &mut stack); }
        if x + 1 < w { push(p + 1, &mut outside, &mut stack); }
        if p >= w { push(p - w, &mut outside, &mut stack); }
        if p + w < n { push(p + w, &mut outside, &mut stack); }
    }
    let mut out = vec![0f32; n];
    for i in 0..n {
        out[i] = if bin[i] != 0.0 || outside[i] == 0 { 1.0 } else { 0.0 };
    }
    out
}

pub fn bbox_of_pred<F: Fn(usize) -> bool>(w: usize, h: usize, pred: F) -> Option<[usize; 4]> {
    let (mut x0, mut y0) = (w, h);
    let (mut x1, mut y1) = (0usize, 0usize);
    let mut found = false;
    for i in 0..(w * h) {
        if !pred(i) {
            continue;
        }
        let x = i % w;
        let y = i / w;
        if !found {
            x0 = x; y0 = y; x1 = x; y1 = y;
            found = true;
        } else {
            if x < x0 { x0 = x; }
            if y < y0 { y0 = y; }
            if x > x1 { x1 = x; }
            if y > y1 { y1 = y; }
        }
    }
    if found { Some([x0, y0, x1, y1]) } else { None }
}

pub fn smooth_1d(v: &[f32], win: usize) -> Vec<f32> {
    if v.is_empty() {
        return Vec::new();
    }
    let r = (win / 2) as isize;
    let len = v.len() as isize;
    let mut out = vec![0f32; v.len()];
    let at = |i: isize| v[i.clamp(0, len - 1) as usize] as f64;
    let mut acc = 0.0f64;
    for k in -r..=r {
        acc += at(k);
    }
    let div = (2 * r + 1) as f64;
    for i in 0..v.len() {
        out[i] = (acc / div) as f32;
        acc += at(i as isize + r + 1) - at(i as isize - r);
    }
    out
}
