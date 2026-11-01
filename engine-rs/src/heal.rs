// Spot healing's Create Texture / Proximity Match modes — ported
// formula-for-formula from editor/src/heal.ts (Compositor's HealPixels.c).
// Premultiplied RGBA in/out; returns false when there is no ring.

const OUTSIDE: u8 = 0;
const RING: u8 = 1;
const HOLE: u8 = 2;

fn hash(x0: u32) -> u32 {
    let mut x = x0;
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846ca68b);
    x ^= x >> 16;
    x
}
fn unit(key: u32) -> f64 {
    (hash(key) >> 8) as f64 / 16777216.0
}

fn coverage_bounds(coverage: &[u8], width: usize, height: usize) -> (usize, usize, usize, usize) {
    let (mut x0, mut y0, mut x1, mut y1) = (width, height, 0usize, 0usize);
    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            if coverage[row + x] == 0 { continue; }
            if x < x0 { x0 = x; }
            if x + 1 > x1 { x1 = x + 1; }
            if y < y0 { y0 = y; }
            if y + 1 > y1 { y1 = y + 1; }
        }
    }
    if x1 <= x0 || y1 <= y0 { return (0, 0, 0, 0); }
    (x0, y0, x1, y1)
}

fn score(rgba: &[u8], role: &[u8], wx0: usize, wy0: usize, ww: usize, wh: usize,
         dx: i64, dy: i64, w: usize, h: usize) -> f64 {
    if dx.abs() < ww as i64 && dy.abs() < wh as i64 { return f64::INFINITY; }
    let dx = dx as i64;
    let dy = dy as i64;
    if (wx0 as i64) + dx < 0 || (wy0 as i64) + dy < 0
        || (wx0 as i64) + ww as i64 + dx > w as i64 || (wy0 as i64) + wh as i64 + dy > h as i64
    {
        return f64::INFINITY;
    }
    let (dx, dy) = (dx as usize, dy as usize);
    let (mut sum, mut n) = (0.0f64, 0usize);
    for y in 0..wh {
        for x in 0..ww {
            if role[y * ww + x] != RING { continue; }
            let t = ((wy0 + y) * w + wx0 + x) * 4;
            let s = ((wy0 + y + dy) * w + wx0 + x + dx) * 4;
            for c in 0..4 {
                let d = rgba[t + c] as f64 - rgba[s + c] as f64;
                sum += d * d;
            }
            n += 1;
        }
    }
    if n != 0 { sum / n as f64 } else { f64::INFINITY }
}

fn membrane(value: &mut [f32], role: &[u8], w: usize, h: usize, depth: u32) {
    let mut iterations = 300usize;
    if w > 32 && h > 32 && depth < 16 {
        let cw = (w + 1) >> 1;
        let ch = (h + 1) >> 1;
        let mut coarse = vec![0.0f32; cw * ch * 4];
        let mut coarse_role = vec![0u8; cw * ch];
        for y in 0..ch {
            for x in 0..cw {
                let (mut known, mut hole) = (0i32, 0i32);
                // heal.ts accumulates in plain f64; the Float32Array store
                // rounds once
                let mut known_sum = [0.0f64; 4];
                let mut hole_sum = [0.0f64; 4];
                for j in 0..2 {
                    for i in 0..2 {
                        let fx = x * 2 + i;
                        let fy = y * 2 + j;
                        if fx >= w || fy >= h { continue; }
                        let p = fy * w + fx;
                        if role[p] == RING {
                            known += 1;
                            for c in 0..4 { known_sum[c] += value[p * 4 + c] as f64; }
                        } else if role[p] == HOLE {
                            hole += 1;
                            for c in 0..4 { hole_sum[c] += value[p * 4 + c] as f64; }
                        }
                    }
                }
                let q = y * cw + x;
                if known != 0 {
                    coarse_role[q] = RING;
                    for c in 0..4 { coarse[q * 4 + c] = (known_sum[c] / known as f64) as f32; }
                } else if hole != 0 {
                    coarse_role[q] = HOLE;
                    for c in 0..4 { coarse[q * 4 + c] = (hole_sum[c] / hole as f64) as f32; }
                }
            }
        }
        membrane(&mut coarse, &coarse_role, cw, ch, depth + 1);
        for y in 0..h {
            for x in 0..w {
                let p = y * w + x;
                let q = (y >> 1) * cw + (x >> 1);
                if role[p] == HOLE && coarse_role[q] == HOLE {
                    for c in 0..4 { value[p * 4 + c] = coarse[q * 4 + c]; }
                }
            }
        }
        iterations = 40;
    }
    let omega = 1.8f64;
    for _ in 0..iterations {
        for y in 0..h {
            for x in 0..w {
                let p = y * w + x;
                if role[p] != HOLE { continue; }
                let mut sum = [0.0f64; 4];
                let mut n = 0usize;
                for (nx, ny) in [
                    (x as i64 - 1, y as i64),
                    (x as i64 + 1, y as i64),
                    (x as i64, y as i64 - 1),
                    (x as i64, y as i64 + 1),
                ] {
                    if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 { continue; }
                    let q = (ny as usize) * w + nx as usize;
                    if role[q] == OUTSIDE { continue; }
                    for c in 0..4 { sum[c] += value[q * 4 + c] as f64; }
                    n += 1;
                }
                if n == 0 { continue; }
                for c in 0..4 {
                    let v = value[p * 4 + c] as f64;
                    value[p * 4 + c] = (v + omega * (sum[c] / n as f64 - v)) as f32;
                }
            }
        }
    }
}

/// mode: 1 Create Texture, 2 Proximity Match, 0 = 2 with a wider search.
pub fn spot_heal(rgba: &mut [u8], coverage: &[u8], width: usize, height: usize,
                 opacity: f64, mode: u32, seed: i32) -> bool {
    let (bx0, by0, bx1, by1) = coverage_bounds(coverage, width, height);
    if bx1 <= bx0 { return true; }
    let bw = bx1 - bx0;
    let bh = by1 - by0;
    let size = bw.max(bh);
    let mut ring = (size / 8) as i64;
    if ring < 2 { ring = 2; }
    if ring > 16 { ring = 16; }
    let wx0 = (bx0 as i64 - ring).max(0) as usize;
    let wy0 = (by0 as i64 - ring).max(0) as usize;
    let wx1 = (bx1 + ring as usize).min(width);
    let wy1 = (by1 + ring as usize).min(height);
    let ww = wx1 - wx0;
    let wh = wy1 - wy0;
    let wn = ww * wh;

    let mut role = vec![OUTSIDE; wn];
    let mut near = vec![0u8; wn];
    let mut prefix = vec![0i32; ww.max(wh) + 1];
    let mut value = vec![0.0f32; wn * 4];
    for y in 0..wh {
        for x in 0..ww {
            role[y * ww + x] = if coverage[(wy0 + y) * width + (wx0 + x)] != 0 { HOLE } else { OUTSIDE };
        }
    }
    // the ring: square dilation, row pass then column pass
    for y in 0..wh {
        prefix[0] = 0;
        for x in 0..ww {
            prefix[x + 1] = prefix[x] + if role[y * ww + x] == HOLE { 1 } else { 0 };
        }
        for x in 0..ww {
            let lo = (x as i64 - ring).max(0) as usize;
            let hi = (x as usize + ring as usize + 1).min(ww);
            near[y * ww + x] = if prefix[hi] - prefix[lo] > 0 { 1 } else { 0 };
        }
    }
    for x in 0..ww {
        prefix[0] = 0;
        for y in 0..wh {
            prefix[y + 1] = prefix[y] + near[y * ww + x] as i32;
        }
        for y in 0..wh {
            let lo = (y as i64 - ring).max(0) as usize;
            let hi = (y as usize + ring as usize + 1).min(wh);
            if role[y * ww + x] == OUTSIDE && prefix[hi] - prefix[lo] > 0 {
                role[y * ww + x] = RING;
            }
        }
    }
    let ring_count: usize = role.iter().filter(|r| **r == RING).count();
    if ring_count == 0 { return false; }

    let (mut ox, mut oy) = (0i64, 0i64);
    let mut have_source = false;
    if mode != 1 {
        let factors = [1.05f64, 1.35, 1.75, 2.25, 2.8];
        let count = if mode == 2 { 2 } else { 5 };
        let mut best = f64::INFINITY;
        for f in 0..count {
            for a in 0..24 {
                let angle = a as f64 * std::f64::consts::PI / 12.0;
                let dx = (angle.cos() * factors[f] * ww as f64).round() as i64;
                let dy = (angle.sin() * factors[f] * wh as f64).round() as i64;
                let mut s = score(rgba, &role, wx0, wy0, ww, wh, dx, dy, width, height);
                if !s.is_finite() { continue; }
                s *= if mode == 2 { 1.0 + 0.6 * f as f64 } else { 1.0 + 0.1 * f as f64 };
                if s < best { best = s; ox = dx; oy = dy; }
            }
        }
        if best.is_finite() {
            let (cx, cy) = (ox, oy);
            let mut refined = score(rgba, &role, wx0, wy0, ww, wh, cx, cy, width, height);
            for j in -3i64..=3 {
                for i in -3i64..=3 {
                    let s = score(rgba, &role, wx0, wy0, ww, wh, cx + i, cy + j, width, height);
                    if s < refined { refined = s; ox = cx + i; oy = cy + j; }
                }
            }
            have_source = true;
        }
    }

    let mut mean = [0.0f64; 4];
    let mut detail = [0.0f64; 3];
    for y in 0..wh {
        for x in 0..ww {
            let p = y * ww + x;
            if role[p] != RING { continue; }
            let ix = wx0 + x;
            let iy = wy0 + y;
            let t = (iy * width + ix) * 4;
            let s = if have_source { ((iy as i64 + oy) as usize * width + ix + ox as usize) * 4 } else { usize::MAX };
            for c in 0..4 {
                value[p * 4 + c] = rgba[t + c] as f32 - if s != usize::MAX { rgba[s + c] as f32 } else { 0.0 };
                mean[c] += value[p * 4 + c] as f64;
            }
            if !have_source {
                for c in 0..3 {
                    let mut around = 0.0f64;
                    let mut n = 0usize;
                    for (nx, ny) in [
                        (ix as i64 - 1, iy as i64),
                        (ix as i64 + 1, iy as i64),
                        (ix as i64, iy as i64 - 1),
                        (ix as i64, iy as i64 + 1),
                    ] {
                        if nx < 0 || ny < 0 || nx >= width as i64 || ny >= height as i64 { continue; }
                        around += rgba[((ny as usize) * width + nx as usize) * 4 + c] as f64;
                        n += 1;
                    }
                    if n != 0 {
                        let dd = rgba[t + c] as f64 - around / n as f64;
                        detail[c] += dd * dd;
                    }
                }
            }
        }
    }
    for c in 0..4 { mean[c] /= ring_count as f64; }
    for p in 0..wn {
        if role[p] == HOLE {
            for c in 0..4 { value[p * 4 + c] = mean[c] as f32; }
        }
    }
    membrane(&mut value, &role, ww, wh, 0);
    for c in 0..3 { detail[c] = (detail[c] / ring_count as f64).sqrt() * 0.9; }

    for y in 0..wh {
        for x in 0..ww {
            let p = y * ww + x;
            if role[p] != HOLE { continue; }
            let ix = wx0 + x;
            let iy = wy0 + y;
            let t = (iy * width + ix) * 4;
            let s = if have_source { ((iy as i64 + oy) as usize * width + ix + ox as usize) * 4 } else { usize::MAX };
            let amount = coverage[iy * width + ix] as f64 / 255.0 * opacity;
            let mut grain = 0.0f64;
            if !have_source {
                let key = hash((seed as u32) ^ hash((iy * width + ix) as u32));
                let u1 = unit(key);
                let u2 = unit(key ^ 0x68e31da4);
                grain = (-2.0 * (1.0 - u1).ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos();
            }
            let mut out = [0.0f64; 4];
            for c in 0..4 {
                let healed = (if s != usize::MAX { rgba[s + c] as f64 } else { 0.0 })
                    + value[p * 4 + c] as f64
                    + if c < 3 { grain * detail[c] } else { 0.0 };
                out[c] = rgba[t + c] as f64 + (healed - rgba[t + c] as f64) * amount;
            }
            let alpha = out[3].clamp(0.0, 255.0);
            rgba[t + 3] = ((alpha + 0.5).floor()) as u8; // Math.round
            for c in 0..3 {
                let v = out[c].clamp(0.0, alpha);
                rgba[t + c] = ((v + 0.5).floor()) as u8;
            }
        }
    }
    true
}
