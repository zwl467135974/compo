// Content-Aware Scale — seam carving (Avidan–Shamir), a verbatim mirror of
// src/cas.ts: vertical seams (8-connected least-energy paths top→bottom)
// removed to shrink or duplicated to grow, then horizontal seams for the
// other axis (the carve runs on the transpose). Energy = the dual-gradient
// of luma PLUS alpha; DP ties prefer the leftmost path (strict <); the
// inserted pixel is the average of the neighbors that become adjacent.
// All arithmetic f64 over integer samples — both engines agree bit-for-bit.

fn luma(px: &[u8], i: usize) -> f64 {
    0.299 * px[i] as f64 + 0.587 * px[i + 1] as f64 + 0.114 * px[i + 2] as f64
}

fn energy_map(px: &[u8], w: usize, h: usize) -> Vec<f64> {
    let mut e = vec![0.0f64; w * h];
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            let xl = (if x > 0 { x - 1 } else { 0 }) * 4 + y * w * 4;
            let xr = (if x < w - 1 { x + 1 } else { w - 1 }) * 4 + y * w * 4;
            let yu = (if y > 0 { y - 1 } else { 0 }) * w * 4 + x * 4;
            let yd = (if y < h - 1 { y + 1 } else { h - 1 }) * w * 4 + x * 4;
            e[y * w + x] = (luma(px, xr) - luma(px, xl)).abs()
                + (luma(px, yd) - luma(px, yu)).abs()
                + (px[xr + 3] as f64 - px[xl + 3] as f64).abs()
                + (px[yd + 3] as f64 - px[yu + 3] as f64).abs();
        }
    }
    e
}

/// One vertical seam of least total energy; ties prefer the leftmost path.
fn lowest_seam(px: &[u8], w: usize, h: usize) -> Vec<usize> {
    let e = energy_map(px, w, h);
    let mut cost = vec![0.0f64; w * h];
    cost[..w].copy_from_slice(&e[..w]);
    for y in 1..h {
        crate::cancel_checkpoint();
        for x in 0..w {
            let mut best = cost[(y - 1) * w + x];
            if x > 0 && cost[(y - 1) * w + x - 1] < best {
                best = cost[(y - 1) * w + x - 1];
            }
            if x < w - 1 && cost[(y - 1) * w + x + 1] < best {
                best = cost[(y - 1) * w + x + 1];
            }
            cost[y * w + x] = e[y * w + x] + best;
        }
    }
    let mut bx = 0usize;
    for x in 1..w {
        if cost[(h - 1) * w + x] < cost[(h - 1) * w + bx] {
            bx = x;
        }
    }
    let mut seam = vec![0usize; h];
    seam[h - 1] = bx;
    for y in (0..h - 1).rev() {
        let x = seam[y + 1];
        let mut best = cost[y * w + x];
        let mut prev = x;
        if x > 0 && cost[y * w + x - 1] < best {
            best = cost[y * w + x - 1];
            prev = x - 1;
        }
        if x < w - 1 && cost[y * w + x + 1] < best {
            prev = x + 1;
        }
        seam[y] = prev;
    }
    seam
}

fn remove_seam(px: &[u8], w: usize, h: usize, seam: &[usize]) -> Vec<u8> {
    let mut out = vec![0u8; (w - 1) * h * 4];
    for y in 0..h {
        let sx = seam[y];
        let mut o = y * (w - 1) * 4;
        for x in 0..w {
            if x == sx {
                continue;
            }
            let i = (y * w + x) * 4;
            out[o..o + 4].copy_from_slice(&px[i..i + 4]);
            o += 4;
        }
    }
    out
}

fn insert_seam(px: &[u8], w: usize, h: usize, seam: &[usize]) -> Vec<u8> {
    let mut out = vec![0u8; (w + 1) * h * 4];
    for y in 0..h {
        let sx = seam[y];
        let mut o = y * (w + 1) * 4;
        for x in 0..w {
            let i = (y * w + x) * 4;
            out[o..o + 4].copy_from_slice(&px[i..i + 4]);
            o += 4;
            if x == sx {
                let lx = if sx >= 1 { (y * w + sx - 1) * 4 } else { i };
                let rx = if sx + 1 < w { (y * w + sx + 1) * 4 } else { i };
                for ch in 0..4 {
                    out[o + ch] = ((px[lx + ch] as u16 + px[rx + ch] as u16) / 2) as u8;
                }
                o += 4;
            }
        }
    }
    out
}

fn transpose(px: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut out = vec![0u8; px.len()];
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            let o = (x * h + y) * 4;
            out[o..o + 4].copy_from_slice(&px[i..i + 4]);
        }
    }
    out
}

fn carve_vertical(px: &[u8], w: usize, h: usize, count: i64) -> (Vec<u8>, usize) {
    let mut cur = px.to_vec();
    let mut cw = w;
    for _ in 0..count.unsigned_abs() {
        crate::cancel_checkpoint();
        let seam = lowest_seam(&cur, cw, h);
        cur = if count > 0 { remove_seam(&cur, cw, h, &seam) } else { insert_seam(&cur, cw, h, &seam) };
        cw = if count > 0 { cw - 1 } else { cw + 1 };
    }
    (cur, cw)
}

/// Content-aware scale to `out_w`×`out_h`: vertical seams carry the width
/// change first, horizontal seams the height.
pub fn content_aware_scale(px: &[u8], w: usize, h: usize, out_w: usize, out_h: usize) -> (Vec<u8>, usize, usize) {
    if out_w == w && out_h == h {
        return (px.to_vec(), w, h);
    }
    let mut cur = px.to_vec();
    let mut cw = w;
    let mut ch = h;
    let dw = w as i64 - out_w as i64; // positive = remove that many seams
    if dw != 0 {
        let (c, nw) = carve_vertical(&cur, cw, ch, dw);
        cur = c;
        cw = nw;
    }
    let dh = h as i64 - out_h as i64;
    if dh != 0 {
        let t = transpose(&cur, cw, ch);
        let (c, nh) = carve_vertical(&t, ch, cw, dh);
        cur = transpose(&c, ch, nh);
        ch = nh;
    }
    (cur, cw, ch)
}
