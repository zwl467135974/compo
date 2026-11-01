// Multi-scale PatchMatch fill — ported formula-for-formula from
// editor/src/patchfill.ts (itself a port of Compositor's PatchPixels.c).
// Straight-alpha in/out, premultiplied f32 internally; the hole rebuilt
// from matching patches, coarse-to-fine.

const R: i64 = 3;
const CH: usize = 6;
const TEXTURE_WEIGHT: f64 = 6.0;
const SHARP_FINISH: f64 = 8.0;
const MAX_LEVELS: usize = 12;
const GUIDE_WEIGHT: f64 = 4000.0;

pub struct Level {
    pub w: usize,
    pub h: usize,
    pub color: Vec<f32>,
    pub guide: Option<Vec<f32>>,
    pub hole: Vec<u8>,
    pub known: Vec<u8>,
    pub source: Vec<u8>,
    pub target: Vec<u8>,
    pub counts: Vec<u8>,
    pub mmatch: Vec<i32>,
    pub distance: Vec<f32>,
    pub sources: Vec<i32>,
    pub source_count: usize,
}

/// Stage checksums for the TS-vs-Rust trace (COMPO_PF_TRACE=1): exact
/// bit-pattern sums, position-weighted, so any single-value divergence
/// shows at the first stage it appears.
fn trace(label: &str, l: &Level) {
    if std::env::var_os("COMPO_PF_TRACE").is_none() { return; }
    let mut c: u64 = 0;
    for (i, v) in l.color.iter().enumerate() { c = c.wrapping_add((v.to_bits() as u64).wrapping_mul(i as u64 + 1)); }
    let mut mm: u64 = 0;
    for (i, v) in l.mmatch.iter().enumerate() { mm = mm.wrapping_add((*v as u32 as u64).wrapping_mul(i as u64 + 1)); }
    let mut d: u64 = 0;
    for (i, v) in l.distance.iter().enumerate() { d = d.wrapping_add((v.to_bits() as u64).wrapping_mul(i as u64 + 1)); }
    eprintln!("PF {label} {}x{} color={c:016x} match={mm:016x} dist={d:016x} src={}", l.w, l.h, l.source_count);
}

fn level_alloc(l: &mut Level, w: usize, h: usize) {
    let n = w * h;
    l.w = w;
    l.h = h;
    l.color = vec![0.0; n * CH];
    l.guide = None;
    l.hole = vec![0; n];
    l.known = vec![0; n];
    l.source = vec![0; n];
    l.target = vec![0; n];
    l.counts = vec![0; n];
    l.mmatch = vec![0; n];
    l.distance = vec![0.0; n];
    l.sources = vec![0; n];
    l.source_count = 0;
}

fn next_random(state: i32) -> i32 {
    let mut x = state;
    x ^= x << 13;
    x ^= ((x as u32) >> 17) as i32; // JS `>>>`: logical, not arithmetic
    x ^= x << 5;
    if x == 0 { 0x9e3779b9u32 as i32 } else { x }
}

fn level_classify(l: &mut Level) {
    let (w, h) = (l.w, l.h);
    let stride = w + 1;
    let mut known_sat = vec![0.0f64; stride * (h + 1)];
    let mut hole_sat = vec![0.0f64; stride * (h + 1)];
    for y in 0..h {
        let (mut known_row, mut hole_row) = (0.0f64, 0.0f64);
        for x in 0..w {
            known_row += l.known[y * w + x] as f64;
            hole_row += l.hole[y * w + x] as f64;
            known_sat[(y + 1) * stride + x + 1] = known_sat[y * stride + x + 1] + known_row;
            hole_sat[(y + 1) * stride + x + 1] = hole_sat[y * stride + x + 1] + hole_row;
        }
    }
    let win = |sat: &[f64], x0: usize, y0: usize, x1: usize, y1: usize| -> f64 {
        sat[y1 * stride + x1] - sat[y0 * stride + x1] - sat[y1 * stride + x0] + sat[y0 * stride + x0]
    };
    l.source_count = 0;
    for y in 0..h {
        for x in 0..w {
            let p = y * w + x;
            let x0 = x.saturating_sub((R as usize));
            let y0 = y.saturating_sub((R as usize));
            let x1 = (x + (R as usize) + 1).min(w);
            let y1 = (y + (R as usize) + 1).min(h);
            let holes = win(&hole_sat, x0, y0, x1, y1);
            l.target[p] = if holes > 0.0 { 1 } else { 0 };
            l.counts[p] = (holes + win(&known_sat, x0, y0, x1, y1)) as u8;
            let inside = x >= (R as usize) && y >= (R as usize) && x + (R as usize) < w && y + (R as usize) < h;
            if inside
                && win(&known_sat, x - (R as usize), y - (R as usize), x + (R as usize) + 1, y + (R as usize) + 1)
                    == (2.0 * (R as f64) + 1.0) * (2.0 * (R as f64) + 1.0)
            {
                l.source[p] = 1;
                l.sources[l.source_count] = p as i32;
                l.source_count += 1;
            }
        }
    }
}

fn patch_distance(l: &Level, p: usize, q: usize, best: f64) -> f64 {
    let (w, h) = (l.w, l.h);
    let px = p % w;
    let py = p / w;
    let qx = q % w;
    let qy = q / w;
    let limit = if best == f64::INFINITY { f64::INFINITY } else { best * l.counts[p] as f64 };
    let mut sum = 0.0f64;
    for dy in -R..=R {
        let y = py as i64 + dy;
        if y < 0 || y >= h as i64 { continue; }
        let y = y as usize;
        let qrow = (qy as i64 + dy) as usize * w;
        for dx in -R..=R {
            let x = px as i64 + dx;
            if x < 0 || x >= w as i64 { continue; }
            let x = x as usize;
            let a = y * w + x;
            if (l.hole[a] | l.known[a]) == 0 { continue; }
            let ti = a * CH;
            let si = (qrow + qx + dx as usize) * CH;
            for c in 0..CH {
                let d = l.color[ti + c] as f64 - l.color[si + c] as f64;
                sum += d * d;
            }
            if let Some(guide) = &l.guide {
                let g = guide[a] as f64 - guide[qrow + qx + dx as usize] as f64;
                sum += g * g * GUIDE_WEIGHT;
            }
        }
        if sum >= limit { return f64::INFINITY; }
    }
    if l.counts[p] != 0 { sum / l.counts[p] as f64 } else { f64::INFINITY }
}

fn patchmatch_pass(l: &mut Level, forward: bool, seed: i32) {
    let (w, h) = (l.w, l.h);
    let step: i64 = if forward { 1 } else { -1 };
    let reach = w.max(h) as i64;
    let mut state = seed ^ 0x85ebca6bu32 as i32;
    let mut rand = || {
        state = next_random(state);
        (state as u32) as i64
    };
    for i in 0..h {
        let y = if forward { i } else { h - 1 - i };
        for j in 0..w {
            let x = if forward { j } else { w - 1 - j };
            let p = y * w + x;
            if l.target[p] == 0 { continue; }
            let mut best = l.mmatch[p];
            let mut best_distance = l.distance[p] as f64;
            let nx = x as i64 - step;
            let ny = y as i64 - step;
            if nx >= 0 && nx < w as i64 && l.target[y * w + nx as usize] != 0 {
                let m = l.mmatch[y * w + nx as usize];
                let c = m + step as i32;
                if (m % (w as i32)) + (step as i32) >= 0
                    && (m % (w as i32)) + (step as i32) < w as i32
                    && l.source[c as usize] != 0
                    && c != best
                {
                    let d = patch_distance(l, p, c as usize, best_distance);
                    if d < best_distance {
                        best = c;
                        best_distance = d;
                    }
                }
            }
            if ny >= 0 && ny < h as i64 && l.target[(ny as usize) * w + x] != 0 {
                let m = l.mmatch[(ny as usize) * w + x];
                let c = m + ((step * w as i64) as i32);
                if ((m as i64 / w as i64) + step) >= 0
                    && ((m as i64 / w as i64) + step) < h as i64
                    && l.source[c as usize] != 0
                    && c != best
                {
                    let d = patch_distance(l, p, c as usize, best_distance);
                    if d < best_distance {
                        best = c;
                        best_distance = d;
                    }
                }
            }
            let mut r = reach;
            while r >= 1 {
                let bx = (best as usize % w) as i64;
                let by = (best as usize / w) as i64;
                let cx = bx + rand() % (2 * r + 1) - r;
                let cyv = by + rand() % (2 * r + 1) - r;
                if cx < 0 || cyv < 0 || cx >= w as i64 || cyv >= h as i64 { r >>= 1; continue; }
                let c = (cyv as usize) * w + cx as usize;
                if l.source[c] == 0 || c as i32 == best { r >>= 1; continue; }
                let d = patch_distance(l, p, c, best_distance);
                if d < best_distance {
                    best = c as i32;
                    best_distance = d;
                }
                r >>= 1;
            }
            l.mmatch[p] = best;
            l.distance[p] = best_distance as f32;
        }
    }
}

fn vote(l: &mut Level, sharpness: f64) {
    let (w, h) = (l.w, l.h);
    let (mut total, mut count) = (0.0f64, 0usize);
    for p in 0..w * h {
        if l.target[p] != 0 && l.distance[p] < f32::INFINITY {
            total += l.distance[p] as f64;
            count += 1;
        }
    }
    let spread = (2.0 * (if count != 0 { total / count as f64 } else { 1.0 }) + 1.0) / sharpness;
    let mut sum = [0.0f64; CH];
    for y in 0..h {
        for x in 0..w {
            let a = y * w + x;
            if l.hole[a] == 0 { continue; }
            sum = [0.0; CH];
            let mut weights = 0.0f64;
            for dy in -R..=R {
                let py = y as i64 - dy;
                if py < 0 || py >= h as i64 { continue; }
                for dx in -R..=R {
                    let px = x as i64 - dx;
                    if px < 0 || px >= w as i64 { continue; }
                    let p = (py as usize) * w + px as usize;
                    if l.target[p] == 0 || l.distance[p] == f32::INFINITY { continue; }
                    let q = l.mmatch[p] as usize;
                    let si = ((q / w) + dy as usize) * w + (q % w) + dx as usize;
                    let weight = (-(l.distance[p] as f64) / spread).exp();
                    for c in 0..CH { sum[c] += l.color[si * CH + c] as f64 * weight; }
                    weights += weight;
                }
            }
            if weights > 0.0 {
                for c in 0..CH { l.color[a * CH + c] = (sum[c] / weights) as f32; }
            }
        }
    }
}

fn predict(l: &Level, x: usize, y: usize, spread: f64, out: &mut [f64; 4]) -> bool {
    let (w, h) = (l.w, l.h);
    *out = [0.0; 4];
    let mut weights = 0.0f64;
    for dy in -R..=R {
        let py = y as i64 - dy;
        if py < 0 || py >= h as i64 { continue; }
        for dx in -R..=R {
            let px = x as i64 - dx;
            if px < 0 || px >= w as i64 { continue; }
            let p = (py as usize) * w + px as usize;
            if l.target[p] == 0 || l.distance[p] == f32::INFINITY { continue; }
            let q = l.mmatch[p] as usize;
            let si = ((q / w) + dy as usize) * w + (q % w) + dx as usize;
            let weight = (-(l.distance[p] as f64) / spread).exp();
            for c in 0..4 { out[c] += l.color[si * CH + c] as f64 * weight; }
            weights += weight;
        }
    }
    if weights <= 0.0 { return false; }
    for c in 0..4 { out[c] /= weights; }
    true
}

const OUTSIDE: u8 = 0;
const RING: u8 = 1;
const HOLE: u8 = 2;

/// Multigrid SOR over the hole, ring pinned (heal.ts's membrane twin).
fn heal_membrane(value: &mut [f32], role: &[u8], w: usize, h: usize, depth: u32) {
    let mut iterations = 300usize;
    if w > 32 && h > 32 && depth < 16 {
        let cw = (w + 1) >> 1;
        let ch = (h + 1) >> 1;
        let mut coarse = vec![0.0f32; cw * ch * 4];
        let mut coarse_role = vec![0u8; cw * ch];
        for y in 0..ch {
            for x in 0..cw {
                let (mut known, mut hole) = (0, 0);
                // JS accumulates in f64 plain numbers; the Float32Array store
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
        heal_membrane(&mut coarse, &coarse_role, cw, ch, depth + 1);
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
                let mut sum0 = [0.0f64; 4];
                let mut n = 0;
                for k in 0..4i64 {
                    let nx = x as i64 + if k == 0 { -1 } else if k == 1 { 1 } else { 0 };
                    let ny = y as i64 + if k == 2 { -1 } else if k == 3 { 1 } else { 0 };
                    if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 { continue; }
                    let q = (ny as usize) * w + nx as usize;
                    if role[q] == OUTSIDE { continue; }
                    for c in 0..4 { sum0[c] += value[q * 4 + c] as f64; }
                    n += 1;
                }
                if n == 0 { continue; }
                for c in 0..4 {
                    let v = value[p * 4 + c] as f64;
                    value[p * 4 + c] = (v + omega * (sum0[c] / n as f64 - v)) as f32;
                }
            }
        }
    }
}

fn adapt_color(l: &mut Level) {
    let (w, h) = (l.w, l.h);
    let n = w * h;
    let (mut total, mut count) = (0.0f64, 0usize);
    for p in 0..n {
        if l.target[p] != 0 && l.distance[p] < f32::INFINITY {
            total += l.distance[p] as f64;
            count += 1;
        }
    }
    let spread = 2.0 * (if count != 0 { total / count as f64 } else { 1.0 }) + 1.0;
    let mut role = vec![OUTSIDE; n];
    let mut offset = vec![0.0f32; n * 4];
    let mut mean = [0.0f64; 4];
    let mut predicted = [0.0f64; 4];
    let mut edges = 0usize;
    for y in 0..h {
        for x in 0..w {
            let p = y * w + x;
            if l.hole[p] != 0 {
                role[p] = HOLE;
                continue;
            }
            if l.known[p] == 0 { continue; }
            let mut touches = false;
            for j in -1i64..=1 {
                if touches { break; }
                for i in -1i64..=1 {
                    let qx = x as i64 + i;
                    let qy = y as i64 + j;
                    if qx >= 0 && qy >= 0 && qx < w as i64 && qy < h as i64
                        && l.hole[(qy as usize) * w + qx as usize] != 0
                    {
                        touches = true;
                        break;
                    }
                }
            }
            if !touches || !predict(l, x, y, spread, &mut predicted) { continue; }
            role[p] = RING;
            for c in 0..4 {
                // f32 - f64 evaluates in f64 in JS; one rounding at the store
                offset[p * 4 + c] = (l.color[p * CH + c] as f64 - predicted[c]) as f32;
                mean[c] += offset[p * 4 + c] as f64;
            }
            edges += 1;
        }
    }
    if edges == 0 { return; }
    for p in 0..n {
        if role[p] == HOLE {
            for c in 0..4 { offset[p * 4 + c] = (mean[c] / edges as f64) as f32; }
        }
    }
    heal_membrane(&mut offset, &role, w, h, 0);
    for p in 0..n {
        if role[p] == HOLE {
            for c in 0..4 { l.color[p * CH + c] += offset[p * 4 + c]; }
        }
    }
}

fn measure(l: &mut Level) {
    for p in 0..l.w * l.h {
        if l.target[p] != 0 {
            let m = l.mmatch[p] as usize;
            l.distance[p] = patch_distance(l, p, m, f64::INFINITY) as f32;
        }
    }
}

fn settle(l: &mut Level, iterations: usize, seed: i32) {
    for i in 0..iterations {
        patchmatch_pass(l, i % 2 == 0, seed.wrapping_add((i as i32).wrapping_mul(0x632be5ab)));
        vote(l, 1.0);
        measure(l);
    }
}

fn measure_texture(l: &mut Level) {
    let (w, h) = (l.w, l.h);
    let stride = w + 1;
    let mut edge = vec![0.0f32; w * h * 2];
    let mut sat = vec![0.0f64; stride * (h + 1) * 3];
    let luma = |l: &Level, q: usize| -> f64 {
        (l.color[q * CH] as f64 + l.color[q * CH + 1] as f64 + l.color[q * CH + 2] as f64) / 3.0
    };
    for y in 0..h {
        for x in 0..w {
            let p = y * w + x;
            if l.known[p] == 0 { continue; }
            if x > 0 && x + 1 < w && l.known[p - 1] != 0 && l.known[p + 1] != 0 {
                edge[p * 2] = ((luma(l, p + 1) - luma(l, p - 1)) / 2.0).abs() as f32;
            }
            if y > 0 && y + 1 < h && l.known[p - w] != 0 && l.known[p + w] != 0 {
                edge[p * 2 + 1] = ((luma(l, p + w) - luma(l, p - w)) / 2.0).abs() as f32;
            }
        }
    }
    for y in 0..h {
        let mut row = [0.0f64; 3];
        for x in 0..w {
            let p = y * w + x;
            row[0] += edge[p * 2] as f64;
            row[1] += edge[p * 2 + 1] as f64;
            row[2] += l.known[p] as f64;
            for k in 0..3 {
                sat[((y + 1) * stride + x + 1) * 3 + k] = sat[(y * stride + x + 1) * 3 + k] + row[k];
            }
        }
    }
    for y in 0..h {
        for x in 0..w {
            let p = y * w + x;
            if l.known[p] == 0 { continue; }
            let x0 = x.saturating_sub(2);
            let y0 = y.saturating_sub(2);
            let x1 = (x + 3).min(w);
            let y1 = (y + 3).min(h);
            let mut v = [0.0f64; 3];
            for k in 0..3 {
                v[k] = sat[(y1 * stride + x1) * 3 + k] - sat[(y0 * stride + x1) * 3 + k]
                    - sat[(y1 * stride + x0) * 3 + k] + sat[(y0 * stride + x0) * 3 + k];
            }
            l.color[p * CH + 4] = (v[0] / v[2] * TEXTURE_WEIGHT) as f32;
            l.color[p * CH + 5] = (v[1] / v[2] * TEXTURE_WEIGHT) as f32;
        }
    }
}

fn downsample(f: &Level, c: &mut Level) {
    let w = (f.w + 1) >> 1;
    let h = (f.h + 1) >> 1;
    level_alloc(c, w, h);
    for y in 0..h {
        for x in 0..w {
            let mut present = 0usize;
            let mut known = 0usize;
            let mut hole = 0u8;
            let mut all = [0.0f64; CH];
            let mut sure = [0.0f64; CH];
            for j in 0..2 {
                for i in 0..2 {
                    let fx = 2 * x + i;
                    let fy = 2 * y + j;
                    if fx >= f.w || fy >= f.h { continue; }
                    let fq = fy * f.w + fx;
                    present += 1;
                    known += f.known[fq] as usize;
                    hole |= f.hole[fq];
                    for c in 0..CH {
                        all[c] += f.color[fq * CH + c] as f64;
                        if f.known[fq] != 0 { sure[c] += f.color[fq * CH + c] as f64; }
                    }
                }
            }
            let p = y * w + x;
            c.hole[p] = hole;
            c.known[p] = if hole == 0 && known == present { 1 } else { 0 };
            for c2 in 0..CH {
                c.color[p * CH + c2] = if known != 0 { (sure[c2] / known as f64) as f32 } else { (all[c2] / present as f64) as f32 };
            }
        }
    }
    if let Some(fg) = &f.guide {
        let mut cg = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let (mut g, mut n) = (0.0f32, 0usize);
                for j in 0..2 {
                    for i in 0..2 {
                        let fx = 2 * x + i;
                        let fy = 2 * y + j;
                        if fx >= f.w || fy >= f.h { continue; }
                        g += fg[fy * f.w + fx];
                        n += 1;
                    }
                }
                cg[y * w + x] = if n != 0 { g / n as f32 } else { 0.0 };
            }
        }
        c.guide = Some(cg);
    }
    level_classify(c);
}

fn fill_inward(l: &mut Level) {
    let (w, h) = (l.w, l.h);
    let n = w * h;
    let mut done = vec![0u8; n];
    let mut next = vec![0u8; n];
    let mut mean = [0.0f64; CH];
    let mut known = 0usize;
    for p in 0..n {
        done[p] = l.known[p];
        if l.known[p] != 0 {
            known += 1;
            for c in 0..CH { mean[c] += l.color[p * CH + c] as f64; }
        }
    }
    let mut changed = true;
    while changed {
        changed = false;
        next.copy_from_slice(&done);
        for y in 0..h {
            for x in 0..w {
                let p = y * w + x;
                if l.hole[p] == 0 || done[p] != 0 { continue; }
                let mut sum = [0.0f64; CH];
                let mut around = 0usize;
                for j in -1i64..=1 {
                    for i in -1i64..=1 {
                        if i == 0 && j == 0 { continue; }
                        let qx = x as i64 + i;
                        let qy = y as i64 + j;
                        if qx < 0 || qy < 0 || qx >= w as i64 || qy >= h as i64 { continue; }
                        if done[(qy as usize) * w + qx as usize] == 0 { continue; }
                        for c in 0..CH { sum[c] += l.color[((qy as usize) * w + qx as usize) * CH + c] as f64; }
                        around += 1;
                    }
                }
                if around == 0 { continue; }
                for c in 0..CH { l.color[p * CH + c] = (sum[c] / around as f64) as f32; }
                next[p] = 1;
                changed = true;
            }
        }
        done.copy_from_slice(&next);
    }
    for p in 0..n {
        if l.hole[p] != 0 && done[p] == 0 {
            for c in 0..CH {
                l.color[p * CH + c] = if known != 0 { (mean[c] / known as f64) as f32 } else { 0.0 };
            }
        }
    }
}

fn match_randomly(l: &mut Level, seed: i32) {
    let mut state = seed | 1;
    for p in 0..l.w * l.h {
        if l.target[p] != 0 {
            state = next_random(state);
            l.mmatch[p] = l.sources[((state as u32) as usize) % l.source_count];
        }
    }
}

fn upsample(coarse: &Level, f: &mut Level, seed: i32) {
    let w = f.w;
    let mut state = seed | 1;
    let mut rand = || {
        state = next_random(state);
        (state as u32) as usize
    };
    for y in 0..f.h {
        for x in 0..w {
            let p = y * w + x;
            let c = (y >> 1) * coarse.w + (x >> 1);
            if f.hole[p] != 0 {
                for ch in 0..CH { f.color[p * CH + ch] = coarse.color[c * CH + ch]; }
            }
            if f.target[p] == 0 { continue; }
            let mut candidate: i32 = -1;
            if coarse.target[c] != 0 {
                let m = coarse.mmatch[c] as usize;
                let mx = 2 * (m % coarse.w) + (x & 1);
                let my = 2 * (m / coarse.w) + (y & 1);
                if mx < w && my < f.h && f.source[my * w + mx] != 0 {
                    candidate = (my * w + mx) as i32;
                }
            }
            f.mmatch[p] = if candidate >= 0 { candidate } else { f.sources[rand() % f.source_count] };
        }
    }
}

/// Fill the hole (nonzero bytes) from matching patches. Straight RGBA in/out.
pub fn patch_fill(rgba: &mut [u8], w: usize, h: usize, hole: &[u8], seed: i32) -> bool {
    let mut x0 = w;
    let mut y0 = h;
    let mut x1 = 0usize;
    let mut y1 = 0usize;
    for y in 0..h {
        for x in 0..w {
            if hole[y * w + x] == 0 { continue; }
            if x < x0 { x0 = x; }
            if x + 1 > x1 { x1 = x + 1; }
            if y < y0 { y0 = y; }
            if y + 1 > y1 { y1 = y + 1; }
        }
    }
    if x1 <= x0 { return true; }
    let size = (x1 - x0).max(y1 - y0);
    let margin = if size < 64 { 64 } else { size };
    let bx0 = x0.saturating_sub(margin);
    let by0 = y0.saturating_sub(margin);
    let bx1 = (x1 + margin).min(w);
    let by1 = (y1 + margin).min(h);

    let mut levels: Vec<Level> = (0..MAX_LEVELS).map(|_| Level {
        w: 0, h: 0, color: vec![], guide: None, hole: vec![], known: vec![], source: vec![],
        target: vec![], counts: vec![], mmatch: vec![], distance: vec![], sources: vec![], source_count: 0,
    }).collect();
    let fine = &mut levels[0];
    level_alloc(fine, bx1 - bx0, by1 - by0);
    for y in 0..fine.h {
        for x in 0..fine.w {
            let si = ((by0 + y) * w + bx0 + x) * 4;
            let p = y * fine.w + x;
            fine.hole[p] = if hole[(by0 + y) * w + bx0 + x] != 0 { 1 } else { 0 };
            fine.known[p] = if fine.hole[p] == 0 && rgba[si + 3] == 255 { 1 } else { 0 };
            let a = rgba[si + 3] as f64 / 255.0;
            for c in 0..4 { fine.color[p * CH + c] = (rgba[si + c] as f64 * a) as f32; }
        }
    }
    level_classify(fine);
    measure_texture(fine);
    trace("init", fine);
    if fine.source_count == 0 { return false; }
    let mut count = 1usize;
    let mut span = size as i64;
    while span > 4 * (2 * R + 1) && count < MAX_LEVELS {
        let fw = levels[count - 1].w;
        let fh = levels[count - 1].h;
        if (fw as i64) < 8 * (2 * R + 1) || (fh as i64) < 8 * (2 * R + 1) { break; }
        let f_clone = Level {
            w: levels[count - 1].w, h: levels[count - 1].h,
            color: levels[count - 1].color.clone(),
            guide: levels[count - 1].guide.clone(),
            hole: levels[count - 1].hole.clone(),
            known: levels[count - 1].known.clone(),
            source: levels[count - 1].source.clone(),
            target: levels[count - 1].target.clone(),
            counts: levels[count - 1].counts.clone(),
            mmatch: levels[count - 1].mmatch.clone(),
            distance: levels[count - 1].distance.clone(),
            sources: levels[count - 1].sources.clone(),
            source_count: levels[count - 1].source_count,
        };
        downsample(&f_clone, &mut levels[count]);
        trace(&format!("down{count}"), &levels[count]);
        if levels[count].source_count == 0 { break; }
        count += 1;
        span >>= 1;
    }
    let coarsest_idx = count - 1;
    fill_inward(&mut levels[coarsest_idx]);
    trace("fill", &levels[coarsest_idx]);
    match_randomly(&mut levels[coarsest_idx], seed);
    trace("rand", &levels[coarsest_idx]);
    measure(&mut levels[coarsest_idx]);
    trace("meas-c", &levels[coarsest_idx]);
    settle(&mut levels[coarsest_idx], 12, seed);
    trace("settle-c", &levels[coarsest_idx]);
    for i in (0..count - 1).rev() {
        let c_clone = Level {
            w: levels[i + 1].w, h: levels[i + 1].h,
            color: levels[i + 1].color.clone(),
            guide: levels[i + 1].guide.clone(),
            hole: levels[i + 1].hole.clone(),
            known: levels[i + 1].known.clone(),
            source: levels[i + 1].source.clone(),
            target: levels[i + 1].target.clone(),
            counts: levels[i + 1].counts.clone(),
            mmatch: levels[i + 1].mmatch.clone(),
            distance: levels[i + 1].distance.clone(),
            sources: levels[i + 1].sources.clone(),
            source_count: levels[i + 1].source_count,
        };
        upsample(&c_clone, &mut levels[i], seed.wrapping_add(i as i32));
        trace(&format!("up{i}"), &levels[i]);
        measure(&mut levels[i]);
        trace(&format!("meas{i}a"), &levels[i]);
        vote(&mut levels[i], 1.0);
        trace(&format!("vote{i}"), &levels[i]);
        measure(&mut levels[i]);
        trace(&format!("meas{i}b"), &levels[i]);
        settle(&mut levels[i], if i == 0 { 4 } else { 6 }, seed.wrapping_add(0x1000 * (i as i32 + 1)));
        trace(&format!("settle{i}"), &levels[i]);
    }
    vote(&mut levels[0], SHARP_FINISH);
    trace("votefinal", &levels[0]);
    adapt_color(&mut levels[0]);
    trace("adapt", &levels[0]);
    let fine = &levels[0];
    for y in 0..fine.h {
        for x in 0..fine.w {
            let p = y * fine.w + x;
            if fine.hole[p] == 0 { continue; }
            let t = ((by0 + y) * w + bx0 + x) * 4;
            // patchfill.ts: float alpha, Math.round; RGB un-premultiplies by the
            // FLOAT alpha in f64 and stores ties-even (a NaN alpha stores zeros)
            let a_raw = fine.color[p * CH + 3];
            let alpha = if a_raw.is_nan() { 0.0f32 } else { a_raw.clamp(0.0, 255.0) };
            rgba[t + 3] = (alpha as f64 + 0.5).floor() as u8;
            for c in 0..3 {
                let prem = fine.color[p * CH + c].clamp(0.0, alpha);
                let v = if alpha > 0.0 { (prem as f64 * 255.0) / alpha as f64 } else { 0.0 };
                rgba[t + c] = crate::ties_even_u8_f64(v);
            }
        }
    }
    true
}
