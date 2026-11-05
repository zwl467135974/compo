// Layer effects (R4.4) — a verbatim port of src/effects.ts: the pure CPU
// pixel math behind Photoshop's layer styles. Planes are Float32Array in
// the TS (f32 stores, f64 arithmetic); buffers are Uint8ClampedArray
// (ties-even stores) or Uint8Array (truncating stores for the colour
// planes); Math.hypot is V8's form. Every effect's semantics were
// corpus-measured against Photoshop — the comments carry the measurements.

use crate::js_hypot;
use crate::ties_even_u8_f64;

type F32Plane = Vec<f32>;

#[inline]
fn clampf(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

/// Photoshop's effect blur: a TENT — two box passes of the same fractional
/// width (overlap-normalised end taps), zero (or `pad`) outside the plane.
/// Rows then columns; f64 accumulators, f32 plane stores.
fn tent_blur(plane: &mut F32Plane, w: usize, h: usize, width: f64, pad: f64) {
    let bw = width.max(1.0);
    let half = bw / 2.0;
    let r = ((half - 0.5).ceil() as i64).max(0);
    if r == 0 {
        return; // width ≤ 1 is the identity
    }
    let f = clampf(half - (r as f64 - 0.5), 0.0, 1.0);
    let norm = 1.0 / bw;
    let rl = r as usize;

    // one box pass over a line, evaluated from x0 for len samples
    let box_line = |src: &[f64], x0: i64, dst: &mut [f64]| {
        let n = src.len() as i64;
        let at = |i: i64| -> f64 {
            if i >= 0 && i < n {
                src[i as usize]
            } else {
                pad
            }
        };
        let mut inner = 0.0;
        for i in (x0 - (r - 1))..=(x0 + (r - 1)) {
            inner += at(i);
        }
        for (k, d) in dst.iter_mut().enumerate() {
            let x = x0 + k as i64;
            *d = (inner + f * (at(x - r) + at(x + r))) * norm;
            inner += at(x + r) - at(x - r + 1);
        }
    };
    // the first pass runs r samples beyond each end so the second sees them
    let tent_line = |line: &[f64], out: &mut Vec<f64>| {
        let mut mid = vec![0.0f64; line.len() + 2 * rl];
        box_line(line, -(r as i64), &mut mid);
        out.resize(line.len(), 0.0);
        box_line(&mid, r as i64, out);
    };

    let mut tmp = vec![0.0f64; w * h];
    let mut row = vec![0.0f64; w];
    let mut out_row = vec![0.0f64; w];
    for y in 0..h {
        crate::cancel_checkpoint();
        for (x, rv) in row.iter_mut().enumerate() {
            *rv = plane[y * w + x] as f64;
        }
        tent_line(&row, &mut out_row);
        for x in 0..w {
            tmp[y * w + x] = out_row[x];
        }
    }
    let mut col = vec![0.0f64; h];
    let mut out_col = vec![0.0f64; h];
    for x in 0..w {
        crate::cancel_checkpoint();
        for (y, cv) in col.iter_mut().enumerate() {
            *cv = tmp[y * w + x];
        }
        tent_line(&col, &mut out_col);
        for y in 0..h {
            plane[y * w + x] = out_col[y] as f32;
        }
    }
}

// ── distance fields ────────────────────────────────────────────────────────

const INSIDE_EPS: f64 = 0.5 / 255.0;

/// Exact Euclidean distance transform (Felzenszwalb 1D squared distance)
/// with each pixel's nearest seed index (column-major nearest row).
fn edt_nearest(seeds: &[u8], w: usize, h: usize) -> (F32Plane, Vec<u32>) {
    let inf = 1e20f64;
    let n = w * h;
    let len = w.max(h);
    let mut f = vec![0.0f64; len];
    let mut v = vec![0i64; len];
    let mut z = vec![0.0f64; len + 1];
    let mut o = vec![0.0f64; len];
    let mut nn = vec![0i64; len];

    let dt1 = |count: usize, f: &mut [f64], v: &mut [i64], z: &mut [f64], o: &mut [f64], nn: &mut [i64]| {
        if count == 0 {
            return;
        }
        let count = count as i64;
        let mut k = 0i64;
        v[0] = 0;
        z[0] = -inf;
        z[1] = inf;
        for q in 1..count {
            let fq = f[q as usize] + (q * q) as f64;
            let mut s = (fq - (f[v[k as usize] as usize] + (v[k as usize] * v[k as usize]) as f64)) / (2 * q - 2 * v[k as usize]) as f64;
            while s <= z[k as usize] {
                k -= 1;
                s = (fq - (f[v[k as usize] as usize] + (v[k as usize] * v[k as usize]) as f64)) / (2 * q - 2 * v[k as usize]) as f64;
            }
            k += 1;
            v[k as usize] = q;
            z[k as usize] = s;
            z[(k + 1) as usize] = inf;
        }
        k = 0;
        for q in 0..count {
            while z[(k + 1) as usize] < q as f64 {
                k += 1;
            }
            o[q as usize] = (q - v[k as usize]) as f64 * (q - v[k as usize]) as f64 + f[v[k as usize] as usize];
            nn[q as usize] = v[k as usize];
        }
    };

    // column-major squared distances + nearest seed row
    let mut gc = vec![0.0f64; n];
    let mut nc = vec![0i64; n];
    for x in 0..w {
        crate::cancel_checkpoint();
        for (y, fy) in f.iter_mut().enumerate().take(h) {
            *fy = if seeds[y * w + x] != 0 { 0.0 } else { inf };
        }
        dt1(h, &mut f, &mut v, &mut z, &mut o, &mut nn);
        for y in 0..h {
            gc[x * h + y] = o[y];
            nc[x * h + y] = nn[y];
        }
    }
    let mut d = vec![0.0f32; n];
    let mut near = vec![0u32; n];
    for y in 0..h {
        crate::cancel_checkpoint();
        for (x, fx) in f.iter_mut().enumerate().take(w) {
            *fx = gc[x * h + y];
        }
        dt1(w, &mut f, &mut v, &mut z, &mut o, &mut nn);
        for x in 0..w {
            let px = nn[x];
            d[y * w + x] = o[x].sqrt() as f32;
            near[y * w + x] = (nc[px as usize * h + y] * w as i64 + px as i64) as u32;
        }
    }
    (d, near)
}

/// Distance from each pixel centre OUTSIDE the shape to its edge; inside
/// pixels read ≤ 0. The edge is placed by coverage, as Photoshop does.
fn dist_outside_plane(a: &F32Plane, w: usize, h: usize) -> F32Plane {
    let mut inside = vec![0u8; w * h];
    for (i, iv) in inside.iter_mut().enumerate() {
        *iv = if (a[i] as f64 / 255.0) > INSIDE_EPS { 1 } else { 0 };
    }
    let (d, near) = edt_nearest(&inside, w, h);
    let mut out = vec![0.0f32; a.len()];
    for i in 0..a.len() {
        out[i] = if inside[i] != 0 {
            -0.5
        } else {
            (d[i] as f64 - 0.5 + (1.0 - (a[near[i] as usize] as f64 / 255.0).min(1.0))) as f32
        };
    }
    out
}

/// Distance from each pixel centre INSIDE the shape to its edge.
fn dist_inside_plane(a: &F32Plane, w: usize, h: usize) -> F32Plane {
    let mut outside = vec![0u8; w * h];
    for (i, ov) in outside.iter_mut().enumerate() {
        *ov = if (a[i] as f64 / 255.0) <= INSIDE_EPS { 1 } else { 0 };
    }
    let (d, _) = edt_nearest(&outside, w, h);
    let mut out = vec![0.0f32; a.len()];
    for i in 0..a.len() {
        out[i] = if outside[i] != 0 { -0.5 } else { d[i] - 0.5 };
    }
    out
}

/// 5×5 chamfer distance (step 1, √2, √5) from per-pixel start values.
fn chamfer_from(start: &F32Plane, w: usize, h: usize) -> F32Plane {
    let s2 = std::f64::consts::SQRT_2;
    let s5 = 2.236068f64;
    let fwd: [(i64, i64, f64); 8] = [
        (-1, 0, 1.0),
        (-1, -1, s2),
        (0, -1, 1.0),
        (1, -1, s2),
        (-1, -2, s5),
        (1, -2, s5),
        (-2, -1, s5),
        (2, -1, s5),
    ];
    let mut d = start.clone();
    let mut relax = |x: i64, y: i64, sign: i64| {
        let i = (y as usize * w + x as usize) as usize;
        let mut best = d[i];
        for (ox, oy, wt) in fwd {
            let nx = x + ox * sign;
            let ny = y + oy * sign;
            if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 {
                continue;
            }
            let c = d[ny as usize * w + nx as usize] as f64 + wt;
            if c < best as f64 {
                best = c as f32;
            }
        }
        d[i] = best;
    };
    for y in 0..h as i64 {
        crate::cancel_checkpoint();
        for x in 0..w as i64 {
            relax(x, y, 1);
        }
    }
    for y in (0..h as i64).rev() {
        for x in (0..w as i64).rev() {
            relax(x, y, -1);
        }
    }
    d
}

/// Chamfer distance outside the shape; seeds start at their sub-pixel edge
/// offset (1 − coverage), inside pixels read −0.5.
fn chamfer_outside(a: &F32Plane, w: usize, h: usize) -> F32Plane {
    let mut start = vec![1e20f32; w * h];
    for i in 0..a.len() {
        let v = a[i] as f64 / 255.0;
        if v > INSIDE_EPS {
            start[i] = (1.0 - v.min(1.0)) as f32;
        }
    }
    let d = chamfer_from(&start, w, h);
    let mut out = vec![0.0f32; a.len()];
    for i in 0..a.len() {
        out[i] = if (a[i] as f64 / 255.0) > INSIDE_EPS { -0.5 } else { d[i] - 0.5 };
    }
    out
}

/// Grows the shape by r pixels (anti-aliased) — Photoshop's spread.
fn dilate_plane(a: &F32Plane, w: usize, h: usize, r: f64) -> F32Plane {
    if r <= 0.0 {
        return a.clone();
    }
    let d = chamfer_outside(a, w, h);
    let mut out = vec![0.0f32; a.len()];
    for i in 0..a.len() {
        let v = a[i] as f64 / 255.0;
        out[i] = (255.0
            * if d[i] < 0.0 {
                (v + r).min(1.0)
            } else {
                v.max(clampf(r + 0.5 - d[i] as f64, 0.0, 1.0))
            }) as f32;
    }
    out
}

fn erode_plane(a: &F32Plane, w: usize, h: usize, r: f64) -> F32Plane {
    if r <= 0.0 {
        return a.clone();
    }
    let mut inv = vec![0.0f32; a.len()];
    for (inv_v, av) in inv.iter_mut().zip(a.iter()) {
        *inv_v = 255.0 - av;
    }
    let d = dilate_plane(&inv, w, h, r);
    let mut out = vec![0.0f32; d.len()];
    for (ov, dv) in out.iter_mut().zip(d.iter()) {
        *ov = 255.0 - dv;
    }
    out
}

// ── chisel bevel geometry: sharp edges and their distance fields ──────────

#[derive(Clone, Copy)]
struct SharpEdge {
    /// Signed distance from the pixel's centre to the edge, positive inside.
    off: f64,
    /// The edge's unit normal pointing into the shape.
    nx: f64,
    ny: f64,
    /// The pixel's local coverage (kept for the normal refinement).
    cov: f64,
}

/// Where a unit pixel cut by a straight edge at coverage `cov` puts that
/// edge, as a signed offset from the pixel's centre.
fn edge_offset(nx: f64, ny: f64, cov: f64) -> f64 {
    let u = nx.abs().max(ny.abs());
    let v = nx.abs().min(ny.abs());
    let inside = cov > 0.5;
    let c = clampf(if inside { 1.0 - cov } else { cov }, 0.0, 0.5);
    let corner = if u > 0.0 { v / (2.0 * u) } else { 0.0 };
    let r = if c >= corner {
        (0.5 - c) * u
    } else {
        0.5 * (u + v) - (2.0 * u * v * c).sqrt()
    };
    if inside {
        r
    } else {
        -r
    }
}

/// The sharp, anti-aliased edge pixels of a silhouette.
fn sharp_edges(a: &F32Plane, w: usize, h: usize) -> Vec<Option<SharpEdge>> {
    let at = |x: i64, y: i64| -> f64 {
        if x < 0 || y < 0 || x >= w as i64 || y >= h as i64 {
            0.0
        } else {
            a[y as usize * w + x as usize] as f64 / 255.0
        }
    };
    let cov_at = |x: i64, y: i64| -> f64 {
        let v = at(x, y);
        if v <= INSIDE_EPS {
            return v;
        }
        let mut mx = v;
        for dy in -1..=1i64 {
            for dx in -1..=1i64 {
                mx = mx.max(at(x + dx, y + dy));
            }
        }
        (v / mx).min(1.0)
    };
    let solid = |x: i64, y: i64| -> bool {
        if x < 0 || y < 0 || x >= w as i64 || y >= h as i64 {
            return true; // off the map counts as covered
        }
        at(x, y) > INSIDE_EPS
    };
    let mut slot: Vec<Option<SharpEdge>> = vec![None; w * h];
    for y in 0..h as i64 {
        crate::cancel_checkpoint();
        for x in 0..w as i64 {
            if !solid(x, y) {
                continue;
            }
            let mut all_solid = true;
            'outer: for dy in -1..=1i64 {
                for dx in -1..=1i64 {
                    if !solid(x + dx, y + dy) {
                        all_solid = false;
                        break 'outer;
                    }
                }
            }
            if all_solid {
                continue;
            }
            let i = (y as usize * w + x as usize) as usize;
            let c = cov_at(x, y);
            if at(x, y) <= INSIDE_EPS || c >= 1.0 - INSIDE_EPS {
                continue;
            }
            let mut empty = false;
            let mut full = false;
            for dy in -1..=1i64 {
                for dx in -1..=1i64 {
                    if (dx == 0 && dy == 0) || x + dx < 0 || y + dy < 0 || x + dx >= w as i64 || y + dy >= h as i64 {
                        continue;
                    }
                    if at(x + dx, y + dy) <= INSIDE_EPS {
                        empty = true;
                    }
                    if cov_at(x + dx, y + dy) >= 1.0 - INSIDE_EPS {
                        full = true;
                    }
                }
            }
            if !(empty && full) {
                continue;
            }
            let cc = |px: i64, py: i64| -> f64 { cov_at(px.clamp(0, w as i64 - 1), py.clamp(0, h as i64 - 1)) };
            let gx = (cc(x + 1, y - 1) + 2.0 * cc(x + 1, y) + cc(x + 1, y + 1))
                - (cc(x - 1, y - 1) + 2.0 * cc(x - 1, y) + cc(x - 1, y + 1));
            let gy = (cc(x - 1, y + 1) + 2.0 * cc(x, y + 1) + cc(x + 1, y + 1))
                - (cc(x - 1, y - 1) + 2.0 * cc(x, y - 1) + cc(x + 1, y - 1));
            let len = js_hypot(gx, gy);
            let (nx, ny) = if len > 1e-6 { (gx / len, gy / len) } else { (0.0, 0.0) };
            slot[i] = Some(SharpEdge { off: edge_offset(nx, ny, c), nx, ny, cov: c });
        }
    }
    refine_edge_normals(&mut slot, w, h);
    slot
}

const NORMAL_RADIUS: i64 = 3;
const EDGE_LINE_MIN_SPREAD: f64 = 0.7;
const EDGE_LINE_MAX_OFF: f64 = 0.25;

/// The 3×3 gradient's edge direction errs systematically; the least-squares
/// line through the neighbouring edge points gives the direction to a
/// fraction of a degree where the points lie on one.
fn refine_edge_normals(slot: &mut [Option<SharpEdge>], w: usize, h: usize) {
    let before = slot.to_vec();
    for i in 0..slot.len() {
        let Some(e) = before[i] else { continue };
        let x = (i % w) as i64;
        let y = (i / w) as i64;
        let mut near: Vec<(f64, f64)> = Vec::new();
        for dy in -NORMAL_RADIUS..=NORMAL_RADIUS {
            for dx in -NORMAL_RADIUS..=NORMAL_RADIUS {
                if dx * dx + dy * dy > NORMAL_RADIUS * NORMAL_RADIUS {
                    continue;
                }
                let (nx, ny) = (x + dx, y + dy);
                if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 {
                    continue;
                }
                let Some(o) = before[ny as usize * w + nx as usize] else { continue };
                if o.nx * e.nx + o.ny * e.ny <= 0.9 {
                    continue;
                }
                near.push((nx as f64 - o.off * o.nx, ny as f64 - o.off * o.ny));
            }
        }
        if near.len() < 3 {
            continue;
        }
        let (mut mx, mut my) = (0.0f64, 0.0f64);
        for p in &near {
            mx += p.0;
            my += p.1;
        }
        mx /= near.len() as f64;
        my /= near.len() as f64;
        let (mut sxx, mut sxy, mut syy) = (0.0f64, 0.0f64, 0.0f64);
        for p in &near {
            let (dx, dy) = (p.0 - mx, p.1 - my);
            sxx += dx * dx;
            sxy += dx * dy;
            syy += dy * dy;
        }
        // spread along and across the best line through the points
        let half = 0.5 * (sxx + syy);
        let root = (0.25 * (sxx - syy) * (sxx - syy) + sxy * sxy).sqrt();
        let n = near.len() as f64;
        let along = ((half + root) / n).max(0.0).sqrt();
        let across = ((half - root) / n).max(0.0).sqrt();
        if !(along > EDGE_LINE_MIN_SPREAD && across < EDGE_LINE_MAX_OFF) {
            continue;
        }
        let angle = 0.5 * (2.0 * sxy).atan2(sxx - syy);
        let (mut nx, mut ny) = (-angle.sin(), angle.cos());
        if nx * e.nx + ny * e.ny < 0.0 {
            nx = -nx;
            ny = -ny;
        }
        slot[i] = Some(SharpEdge { off: edge_offset(nx, ny, e.cov), nx, ny, cov: e.cov });
    }
}

const EDGE_REACH: f64 = 0.75;
const FOOT_RADIUS: i64 = 2;
const EDGE_MARGIN: f64 = 2.0;

/// Distance to a sharp edge from the pixel (dx, dy) away from its own.
fn sharp_edge_distance(e: &SharpEdge, dx: f64, dy: f64, inside: bool) -> Option<f64> {
    if e.nx == 0.0 && e.ny == 0.0 {
        return None;
    }
    let signed = e.off + dx * e.nx + dy * e.ny;
    let across = if inside { signed } else { -signed };
    if across <= 0.0 {
        return None;
    }
    let along = (dx * -e.ny + dy * e.nx).abs();
    Some(js_hypot(across, (along - EDGE_REACH).max(0.0)))
}

/// The distance from pixel p to the sharp edge whose pixel q is nearest:
/// the smallest over the edge pixels around the foot of the perpendicular.
fn edge_distance(
    sharp: &[Option<SharpEdge>],
    w: usize,
    h: usize,
    px: f64,
    py: f64,
    qx: i64,
    qy: i64,
    inside: bool,
) -> Option<f64> {
    let q = sharp[qy as usize * w + qx as usize]?;
    let mut best = sharp_edge_distance(&q, px - qx as f64, py - qy as f64, inside)?;
    let signed = q.off + (px - qx as f64) * q.nx + (py - qy as f64) * q.ny;
    let fx = (px - signed * q.nx).round() as i64;
    let fy = (py - signed * q.ny).round() as i64;
    for sy in (fy - FOOT_RADIUS).max(0)..=(fy + FOOT_RADIUS).min(h as i64 - 1) {
        for sx in (fx - FOOT_RADIUS).max(0)..=(fx + FOOT_RADIUS).min(w as i64 - 1) {
            if let Some(near) = sharp[sy as usize * w + sx as usize] {
                if let Some(d) = sharp_edge_distance(&near, px - sx as f64, py - sy as f64, inside) {
                    if d < best {
                        best = d;
                    }
                }
            }
        }
    }
    Some(best)
}

fn bevel_dist_inside(a: &F32Plane, w: usize, h: usize, sharp: &[Option<SharpEdge>], reach: f64) -> F32Plane {
    let mut empty = vec![0u8; w * h];
    for (i, ev) in empty.iter_mut().enumerate() {
        *ev = if (a[i] as f64 / 255.0) <= INSIDE_EPS { 1 } else { 0 };
    }
    let (d, near) = edt_nearest(&empty, w, h);
    let has_sharp = sharp.iter().any(|s| s.is_some());
    let mut out = vec![0.0f32; a.len()];
    for y in 0..h {
        crate::cancel_checkpoint();
        for x in 0..w {
            let i = y * w + x;
            if empty[i] != 0 {
                out[i] = -0.5;
                continue;
            }
            if let Some(sh) = sharp[i] {
                out[i] = sh.off as f32;
                continue;
            }
            let plain = d[i] - 0.5;
            if !has_sharp || d[i] as f64 > reach + EDGE_MARGIN {
                out[i] = plain;
                continue;
            }
            let ox = (near[i] % w as u32) as i64;
            let oy = (near[i] / w as u32) as i64;
            let mut bx: i64 = -1;
            let mut by: i64 = -1;
            let mut bd = f64::INFINITY;
            for dy in -1..=1i64 {
                for dx in -1..=1i64 {
                    let (nx, ny) = (ox + dx, oy + dy);
                    if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 {
                        continue;
                    }
                    if sharp[ny as usize * w + nx as usize].is_none() {
                        continue;
                    }
                    let dd = ((nx - x as i64) * (nx - x as i64) + (ny - y as i64) * (ny - y as i64)) as f64;
                    if dd < bd {
                        bd = dd;
                        bx = nx;
                        by = ny;
                    }
                }
            }
            let refined = if bx >= 0 {
                edge_distance(sharp, w, h, x as f64, y as f64, bx, by, true)
            } else {
                None
            };
            out[i] = refined.map_or(plain, |r| r.min(plain as f64) as f32);
        }
    }
    out
}

fn bevel_dist_outside(a: &F32Plane, w: usize, h: usize, sharp: &[Option<SharpEdge>], reach: f64) -> F32Plane {
    let mut inside = vec![0u8; w * h];
    for (i, iv) in inside.iter_mut().enumerate() {
        *iv = if (a[i] as f64 / 255.0) > INSIDE_EPS { 1 } else { 0 };
    }
    let (d, near) = edt_nearest(&inside, w, h);
    let mut out = vec![0.0f32; a.len()];
    for y in 0..h {
        crate::cancel_checkpoint();
        for x in 0..w {
            let i = y * w + x;
            if let Some(sh) = sharp[i] {
                out[i] = -sh.off as f32;
                continue;
            }
            if inside[i] != 0 {
                out[i] = -0.5;
                continue;
            }
            let q = near[i] as usize;
            let (qx, qy) = ((q % w) as i64, (q / w) as i64);
            let Some(eq) = sharp[q] else {
                out[i] = d[i] - (((a[q] as f64 / 255.0).min(1.0) - 0.5) as f32);
                continue;
            };
            let measured = if d[i] as f64 <= reach + EDGE_MARGIN {
                edge_distance(sharp, w, h, x as f64, y as f64, qx, qy, false)
            } else {
                sharp_edge_distance(&eq, x as f64 - qx as f64, y as f64 - qy as f64, false)
            };
            out[i] = measured.unwrap_or(d[i] as f64 - eq.off) as f32;
        }
    }
    out
}

/// Chiselled bevel height: linear ramps of constant slope 1/(size+1) per
/// pixel (Photoshop 27.11, measured across straight edges). paint: 0 outer,
/// 1 inner, 2 both.
fn bevel_chisel_h(paint: u8, size: f64, din: f64, dout: f64, soft: bool) -> f64 {
    let ramp = size + 1.0;
    match paint {
        0 => {
            if !soft {
                let top = (size + 2.0) / ramp;
                if dout > 0.0 {
                    clampf((size + 1.5 - dout) / ramp, 0.0, top)
                } else {
                    top
                }
            } else if dout > 0.0 {
                1.0 - clampf((dout + 0.5) / ramp, 0.0, 1.0)
            } else {
                (size + 2.0) / ramp
            }
        }
        2 => {
            let half = size / 2.0 + 0.5;
            // A/B'd (COMPO_FX_CHISEL_BOTH=ridge, 2026-11-04): the ridge form
            // regressed the whole emboss/pillow chisel family (2.2-2.4 →
            // 16-18) — the valley profile stays.
            if din > 0.0 {
                0.5 + 0.5 * clampf(din / half, 0.0, 1.0)
            } else {
                0.5 - 0.5 * clampf(dout / half, 0.0, 1.0)
            }
        }
        _ => {
            if soft {
                if din > 0.0 {
                    clampf((din + 1.5) / ramp, 0.0, (size + 2.0) / ramp)
                } else {
                    0.0
                }
            } else if din > 0.0 {
                clampf((din + 0.5) / ramp, 0.0, 1.0)
            } else {
                0.0
            }
        }
    }
}

// ── contour curves ─────────────────────────────────────────────────────────

/// Natural-cubic-spline LUT of a contour curve in 0..255 space, sampled at
/// n=1024 points (Float32Array stores).
fn contour_spline_lut(points: &[(f64, f64)]) -> F32Plane {
    let n = 1024;
    let mut pts = points.to_vec();
    pts.sort_by(|a, b| a.0.total_cmp(&b.0));
    let m = pts.len();
    let mut m2 = vec![0.0f64; m];
    if m > 2 {
        let mut c = vec![0.0f64; m];
        let mut dd = vec![0.0f64; m];
        for i in 1..m - 1 {
            let h0 = pts[i].0 - pts[i - 1].0;
            let h1 = pts[i + 1].0 - pts[i].0;
            let a = h0 / 6.0;
            let b = (h0 + h1) / 3.0;
            let cc = h1 / 6.0;
            let rhs = (pts[i + 1].1 - pts[i].1) / (if h1 == 0.0 { 1.0 } else { h1 })
                - (pts[i].1 - pts[i - 1].1) / (if h0 == 0.0 { 1.0 } else { h0 });
            let denom = b - a * c[i - 1];
            c[i] = cc / denom;
            dd[i] = (rhs - a * dd[i - 1]) / denom;
        }
        for i in (1..m - 1).rev() {
            m2[i] = dd[i] - c[i] * m2[i + 1];
        }
    }
    let mut lut = vec![0.0f32; n];
    for (k, lv) in lut.iter_mut().enumerate() {
        let v = (k as f64 / (n - 1) as f64) * 255.0;
        if v <= pts[0].0 {
            *lv = clampf(pts[0].1, 0.0, 255.0) as f32;
            continue;
        }
        if v >= pts[m - 1].0 {
            *lv = clampf(pts[m - 1].1, 0.0, 255.0) as f32;
            continue;
        }
        let mut j = 0usize;
        while j < m - 2 && pts[j + 1].0 < v {
            j += 1;
        }
        let h = if pts[j + 1].0 - pts[j].0 == 0.0 { 1.0 } else { pts[j + 1].0 - pts[j].0 };
        let aa = (pts[j + 1].0 - v) / h;
        let bb = (v - pts[j].0) / h;
        *lv = clampf(
            aa * pts[j].1 + bb * pts[j + 1].1
                + ((aa * aa * aa - aa) * m2[j] + (bb * bb * bb - bb) * m2[j + 1]) * h * h / 6.0,
            0.0,
            255.0,
        ) as f32;
    }
    lut
}

fn lut_at(lut: &F32Plane, v01: f64) -> f64 {
    let x = clampf(v01, 0.0, 1.0) * (lut.len() - 1) as f64;
    let i = x.floor();
    let j = (i + 1.0).min((lut.len() - 1) as f64);
    let a = lut[i as usize] as f64;
    let b = lut[j as usize] as f64;
    a + (b - a) * (x - i)
}

fn plane_lut(plane: &mut F32Plane, lut: &F32Plane) {
    for v in plane.iter_mut() {
        *v = lut_at(lut, *v as f64 / 255.0) as f32;
    }
}

/// A glow's coverage transfer: contour applied over the Range — the default
/// 50% doubles a blurred edge's 0.5 to full strength.
fn glow_lut(contour: Option<&[(f64, f64)]>, range: f64) -> Option<F32Plane> {
    let base = contour.filter(|c| c.len() >= 2).map(|c| contour_spline_lut(c));
    let r = clampf(range, 0.01, 1.0);
    if r >= 0.999 {
        return base;
    }
    let n = 1024;
    let mut lut = vec![0.0f32; n];
    for (k, lv) in lut.iter_mut().enumerate() {
        let v = ((k as f64 / (n - 1) as f64) / r).min(1.0);
        *lv = match &base {
            Some(b) => lut_at(b, v) as f32,
            None => (v * 255.0) as f32,
        };
    }
    Some(lut)
}

/// Satin's coverage transfer: the contour read from its far end,
/// |c(1−v) − c(1)|.
fn satin_lut(contour: &[(f64, f64)]) -> Option<F32Plane> {
    if contour.len() < 2 {
        return None;
    }
    let base = contour_spline_lut(contour);
    let end = base[base.len() - 1] as f64;
    let n = base.len();
    let mut lut = vec![0.0f32; n];
    for (k, lv) in lut.iter_mut().enumerate() {
        *lv = (lut_at(&base, 1.0 - k as f64 / (n - 1) as f64) - end).abs() as f32;
    }
    Some(lut)
}

// ── the stroke band and simple plane ops ───────────────────────────────────

/// The stroke band of the silhouette at `position` (anti-aliased) — the
/// chamfer ramp approximation (the reference's square-window max paints past
/// Photoshop's ink on small text strokes; REVERTED 2026-10-26).
fn stroke_band(sil: &F32Plane, w: usize, h: usize, size: f64, position: u8) -> F32Plane {
    let mut band = vec![0.0f32; sil.len()];
    match position {
        0 => {
            // inside
            let er = erode_plane(sil, w, h, size);
            for (b, (s, e)) in band.iter_mut().zip(sil.iter().zip(er.iter())) {
                *b = clampf(*s as f64 - *e as f64, 0.0, 255.0) as f32;
            }
        }
        1 | 3 | 4 => {
            // center (full band | inner half | outer half): a center stroke's
            // inner half paints over the layer, its outer half slides beneath
            let grown = dilate_plane(sil, w, h, size / 2.0);
            let er = erode_plane(sil, w, h, size / 2.0);
            for (b, (g, (e, s))) in band.iter_mut().zip(grown.iter().zip(er.iter().zip(sil.iter()))) {
                *b = match position {
                    3 => clampf(*s as f64 - *e as f64, 0.0, 255.0),
                    4 => clampf(*g as f64 - *s as f64, 0.0, 255.0),
                    _ => clampf(*g as f64 - *e as f64, 0.0, 255.0),
                } as f32;
            }
        }
        _ => {
            // outside
            let grown = dilate_plane(sil, w, h, size);
            for (b, (g, s)) in band.iter_mut().zip(grown.iter().zip(sil.iter())) {
                *b = clampf(*g as f64 - *s as f64, 0.0, 255.0) as f32;
            }
        }
    }
    band
}

/// The 3-pass box blur shadows/inner shadows ride (edge-clamped).
fn blur_plane(plane: &mut F32Plane, w: usize, h: usize, r: f64) {
    if r < 0.5 {
        return;
    }
    let rr = (r / 3.0f64.sqrt()).round().max(1.0) as i64;
    let win = (2 * rr + 1) as f64;
    let n = plane.len();
    let mut tmp = vec![0.0f32; n];
    for _pass in 0..3 {
        for y in 0..h {
            crate::cancel_checkpoint();
            let row = y * w;
            let mut sum = 0.0f64;
            for x in -rr..=rr {
                sum += plane[row + (x.clamp(0, w as i64 - 1) as usize)] as f64;
            }
            for x in 0..w {
                tmp[row + x] = (sum / win) as f32;
                sum += plane[row + ((x as i64 + rr + 1).min(w as i64 - 1) as usize)] as f64
                    - plane[row + ((x as i64 - rr).max(0) as usize)] as f64;
            }
        }
        for x in 0..w {
            crate::cancel_checkpoint();
            let mut sum = 0.0f64;
            for y in -rr..=rr {
                sum += tmp[(y.clamp(0, h as i64 - 1) as usize) * w + x] as f64;
            }
            for y in 0..h {
                plane[y * w + x] = (sum / win) as f32;
                sum += tmp[((y as i64 + rr + 1).min(h as i64 - 1) as usize) * w + x] as f64
                    - tmp[((y as i64 - rr).max(0) as usize) * w + x] as f64;
            }
        }
    }
}

fn alpha_plane_of(rgba: &[u8]) -> F32Plane {
    rgba.chunks_exact(4).map(|p| p[3] as f32).collect()
}

fn level_plane(plane: &mut F32Plane, black: f64, slope: f64) {
    for v in plane.iter_mut() {
        *v = clampf((*v as f64 - black) * slope, 0.0, 255.0) as f32;
    }
}

/// Content moves BY (dx, dy): out[x] samples the source at x−dx (edge-clamp).
fn offset_plane(plane: &F32Plane, w: usize, h: usize, dx: i64, dy: i64) -> F32Plane {
    let mut out = vec![0.0f32; plane.len()];
    for y in 0..h as i64 {
        crate::cancel_checkpoint();
        let sy = (y + dy).clamp(0, h as i64 - 1) as usize;
        for x in 0..w as i64 {
            let sx = (x - dx).clamp(0, w as i64 - 1) as usize;
            out[y as usize * w + x as usize] = plane[sy * w + sx];
        }
    }
    out
}

/// Exact binary dilation of the silhouette by px pixels (sliding presence
/// counter, O(n)).
fn dilate_silhouette(sil: &F32Plane, w: usize, h: usize, px: f64) -> F32Plane {
    if px < 1.0 {
        return sil.clone();
    }
    let r = px.round() as i64;
    let pass = |src: &[u8], w: usize, h: usize| -> Vec<u8> {
        let mut dst = vec![0u8; src.len()];
        for y in 0..h {
            let row = y * w;
            let mut count = 0i64;
            for x in 0..(w + r as usize) {
                if x < w && src[row + x] != 0 {
                    count += 1;
                }
                if x as i64 - r - 1 >= 0 && src[row + (x as i64 - r - 1) as usize] != 0 {
                    count -= 1;
                }
                if x as i64 >= r && count > 0 {
                    dst[row + (x as i64 - r) as usize] = 1;
                }
            }
        }
        dst
    };
    let mut bin = vec![0u8; w * h];
    for (b, s) in bin.iter_mut().zip(sil.iter()) {
        *b = if *s >= 128.0 { 1 } else { 0 };
    }
    let horiz = pass(&bin, w, h);
    // second pass on the column-major view
    let mut col_major = vec![0u8; w * h];
    for y in 0..h {
        for x in 0..w {
            col_major[x * h + y] = horiz[y * w + x];
        }
    }
    let vert_col = pass(&col_major, h, w);
    let mut out = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            out[y * w + x] = if vert_col[x * h + y] != 0 { 255.0 } else { 0.0 };
        }
    }
    out
}

/// Colorizes an alpha plane into an RGBA buffer (straight alpha); `colors`
/// (plane.len × 3, truncating stores) overrides `color`.
fn colorize(plane: &F32Plane, color: [f64; 3], opacity: f64, out: &mut [u8], colors: Option<&[u8]>) {
    for (pi, o) in out.chunks_exact_mut(4).enumerate() {
        if let Some(cs) = colors {
            o[0] = cs[pi * 3];
            o[1] = cs[pi * 3 + 1];
            o[2] = cs[pi * 3 + 2];
        } else {
            o[0] = ties_even_u8_f64(color[0]);
            o[1] = ties_even_u8_f64(color[1]);
            o[2] = ties_even_u8_f64(color[2]);
        }
        o[3] = ties_even_u8_f64(clampf(plane[pi] as f64 * opacity, 0.0, 255.0));
    }
}

/// Linear-gradient sample of sorted stops.
fn sample_stops(stops: &[crate::adjustments::Stop], t: f64) -> [f64; 3] {
    if t <= stops[0].pos {
        return stops[0].color;
    }
    let last = stops[stops.len() - 1].clone();
    if t >= last.pos {
        return last.color;
    }
    for s in 1..stops.len() {
        if t <= stops[s].pos {
            let a = &stops[s - 1];
            let b = &stops[s];
            let k = if b.pos == a.pos { 0.0 } else { (t - a.pos) / (b.pos - a.pos) };
            return [
                a.color[0] + (b.color[0] - a.color[0]) * k,
                a.color[1] + (b.color[1] - a.color[1]) * k,
                a.color[2] + (b.color[2] - a.color[2]) * k,
            ];
        }
    }
    last.color
}

/// Straight-alpha source-over of src onto target, in place (f64, ties-even).
fn over_in_place(target: &mut [u8], src: &[u8]) {
    for (t, s) in target.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
        let a = s[3] as f64 / 255.0;
        let ba = t[3] as f64 / 255.0;
        let na = a + ba * (1.0 - a);
        if na > 0.0 {
            for c in 0..3 {
                t[c] = ties_even_u8_f64((s[c] as f64 * a + t[c] as f64 * ba * (1.0 - a)) / na);
            }
        }
        t[3] = ties_even_u8_f64(na * 255.0);
    }
}

// ── effect-plane blending (separable255 + the W3C color mode) ──────────────

fn separable255(mode: crate::blend::Mode, d: f64, s: f64) -> f64 {
    use crate::blend::Mode::*;
    let color_dodge = |d: f64, s: f64| if s >= 1.0 { 1.0 } else { (d / (1.0 - s)).min(1.0) };
    let color_burn = |d: f64, s: f64| if s <= 0.0 { 0.0 } else { 1.0 - ((1.0 - d) / s).min(1.0) };
    match mode {
        Screen => d + (255.0 - d) * s / 255.0,
        Multiply => d * s / 255.0,
        Overlay => {
            if d <= 127.5 {
                2.0 * d * s / 255.0
            } else {
                255.0 - 2.0 * (255.0 - d) * (255.0 - s) / 255.0
            }
        }
        HardLight => {
            if s <= 127.5 {
                2.0 * d * s / 255.0
            } else {
                255.0 - 2.0 * (255.0 - d) * (255.0 - s) / 255.0
            }
        }
        SoftLight => {
            let cb = d / 255.0;
            let cs = s / 255.0;
            if cs <= 0.5 {
                255.0 * (cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb))
            } else {
                let dd = if cb <= 0.25 {
                    ((16.0 * cb - 12.0) * cb + 4.0) * cb
                } else {
                    cb.sqrt()
                };
                255.0 * (cb + (2.0 * cs - 1.0) * (dd - cb))
            }
        }
        ColorDodge => {
            if s >= 255.0 {
                255.0
            } else {
                (d * 255.0 / (255.0 - s)).min(255.0)
            }
        }
        ColorBurn => {
            if s <= 0.0 {
                0.0
            } else {
                255.0 - ((255.0 - d) * 255.0 / s).min(255.0)
            }
        }
        LinearBurn => (d + s - 255.0).max(0.0),
        LinearDodge => (d + s).min(255.0),
        VividLight => {
            if s <= 127.5 {
                if s * 2.0 <= 0.0 {
                    0.0
                } else {
                    255.0 - ((255.0 - d) * 255.0 / (s * 2.0)).min(255.0)
                }
            } else if s * 2.0 - 255.0 >= 255.0 {
                255.0
            } else {
                (d * 255.0 / (255.0 - (s * 2.0 - 255.0))).min(255.0)
            }
        }
        LinearLight => (s + 2.0 * d - 255.0).clamp(0.0, 255.0),
        PinLight => {
            if s <= 127.5 {
                d.min(2.0 * s)
            } else {
                d.max(2.0 * s - 255.0)
            }
        }
        HardMix => {
            let v = if s <= 127.5 {
                if s * 2.0 <= 0.0 {
                    0.0
                } else {
                    255.0 - ((255.0 - d) * 255.0 / (s * 2.0)).min(255.0)
                }
            } else if s * 2.0 - 255.0 >= 255.0 {
                255.0
            } else {
                (d * 255.0 / (255.0 - (s * 2.0 - 255.0))).min(255.0)
            };
            if v >= 127.5 {
                255.0
            } else {
                0.0
            }
        }
        Difference => (d - s).abs(),
        Exclusion => d + s - 2.0 * d * s / 255.0,
        Subtract => (d - s).max(0.0),
        Divide => {
            if s >= 255.0 {
                if d > 0.0 {
                    255.0
                } else {
                    0.0
                }
            } else {
                (d * 255.0 / (255.0 - s)).min(255.0)
            }
        }
        _ => s,
    }
}

const LUM: fn(f64, f64, f64) -> f64 = |r, g, b| 0.3 * r + 0.59 * g + 0.11 * b;

fn clip_color_w3c(c: &mut [f64; 3]) {
    let l = LUM(c[0], c[1], c[2]);
    let n = c[0].min(c[1]).min(c[2]);
    let x = c[0].max(c[1]).max(c[2]);
    if n < 0.0 {
        for k in 0..3 {
            c[k] = l + ((c[k] - l) * l) / (if l - n == 0.0 { 1.0 } else { l - n });
        }
    }
    if x > 1.0 {
        for k in 0..3 {
            c[k] = l + ((c[k] - l) * (1.0 - l)) / (if x - l == 0.0 { 1.0 } else { x - l });
        }
    }
}

/// W3C `color` mode: the backdrop's luminance carrying the source's
/// hue+saturation (bevel's "Clr" shadow sides).
fn blend_color_mode(bd: &[f64; 3], sr: &[f64; 3]) -> [f64; 3] {
    let d = LUM(bd[0], bd[1], bd[2]) - LUM(sr[0], sr[1], sr[2]);
    let mut out = [sr[0] + d, sr[1] + d, sr[2] + d];
    clip_color_w3c(&mut out);
    out
}

/// Blend one colourized effect plane into dst at the plane's coverage:
/// `out = out·(1−α) + blend(out, colour)·α` — a multiply against a
/// transparent backdrop degrades to plain over.
fn blend_effect_plane(dst: &mut [u8], src: &[u8], mode: Option<crate::blend::Mode>) {
    use crate::blend::Mode;
    let Some(mode) = mode else {
        over_in_place(dst, src);
        return;
    };
    if mode == Mode::Normal {
        over_in_place(dst, src);
        return;
    }
    let non_sep = matches!(mode, Mode::ColorMode | Mode::Hue | Mode::Saturation | Mode::Luminosity);
    for i in (0..dst.len()).step_by(4) {
        let a = src[i + 3] as f64 / 255.0;
        if a <= 0.0 {
            continue;
        }
        let below = dst[i + 3] as f64 / 255.0;
        let plain = below <= 0.0 && mode == Mode::Multiply;
        if non_sep {
            let bd = [dst[i] as f64 / 255.0, dst[i + 1] as f64 / 255.0, dst[i + 2] as f64 / 255.0];
            let sr = [src[i] as f64 / 255.0, src[i + 1] as f64 / 255.0, src[i + 2] as f64 / 255.0];
            let c = blend_color_mode(&bd, &sr);
            for k in 0..3 {
                let backdrop = dst[i + k] as f64;
                dst[i + k] = ties_even_u8_f64(backdrop * (1.0 - a) + (c[k] * 255.0).clamp(0.0, 255.0) * a);
            }
        } else {
            for k in 0..3 {
                let backdrop = dst[i + k] as f64;
                let source = src[i + k] as f64;
                let blended = if plain { source } else { separable255(mode, backdrop, source) };
                dst[i + k] = ties_even_u8_f64(backdrop * (1.0 - a) + blended * a);
            }
        }
        dst[i + 3] = dst[i + 3].max(src[i + 3]);
    }
}

// ── the stack (applyEffectsSplit) ──────────────────────────────────────────

pub struct PatternPx {
    pub data: Vec<u8>, // straight RGBA at native size
    pub w: usize,
    pub h: usize,
}

pub struct EffectsSplit {
    /// base with the interior (over) effects applied — composites normally
    pub base: Vec<u8>,
    /// colorized under-effects: each blends against the DOCUMENT backdrop
    /// with its mode. Order = paint order.
    pub under: Vec<(Vec<u8>, Option<crate::blend::Mode>)>,
}

struct PlaneEffect {
    plane: F32Plane,
    color: [f64; 3],
    opacity: f64,
    colors: Option<Vec<u8>>,
    blend: Option<crate::blend::Mode>,
    raw: bool,
}

fn jf(v: Option<&serde_json::Value>, k: &str) -> f64 {
    v.and_then(|o| o.get(k)).and_then(|x| x.as_f64()).unwrap_or(0.0)
}
fn jcontour(v: &serde_json::Value) -> Vec<(f64, f64)> {
    v.get("contour")
        .and_then(|c| c.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|p| Some((p.get("x")?.as_f64()?, p.get("y")?.as_f64()?)))
                .collect()
        })
        .unwrap_or_default()
}
fn jcolor(v: Option<&serde_json::Value>) -> [f64; 3] {
    v.and_then(|o| o.get("color"))
        .and_then(|c| c.as_array())
        .map(|a| {
            let mut out = [0.0; 3];
            for (i, x) in a.iter().take(3).enumerate() {
                out[i] = x.as_f64().unwrap_or(0.0);
            }
            out
        })
        .unwrap_or([0.0, 0.0, 0.0])
}
/// Per-pixel gradient colors along the layer bounds (the gradientOverlay
/// axis: 0° runs left→right) — the fill for a PSD gradient stroke.
fn stroke_gradient_colors(w: usize, h: usize, st: &serde_json::Value) -> Option<Vec<u8>> {
    let stops = jstops(Some(st.get("gradient")?), "stops");
    if stops.len() < 2 {
        return None;
    }
    let rad = jf(st.get("gradient"), "angle") * std::f64::consts::PI / 180.0;
    let (ux, uy) = (rad.cos(), -rad.sin());
    let extent = w as f64 * ux.abs() + h as f64 * uy.abs();
    let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
    let mut colors = vec![0u8; w * h * 3];
    for y in 0..h {
        for x in 0..w {
            let t = if extent > 0.0 {
                clampf(((x as f64 - cx) * ux + (y as f64 - cy) * uy) / extent + 0.5, 0.0, 1.0)
            } else {
                0.0
            };
            let [r, g, b] = sample_stops(&stops, t);
            let p3 = (y * w + x) * 3;
            colors[p3] = r as u8;
            colors[p3 + 1] = g as u8;
            colors[p3 + 2] = b as u8;
        }
    }
    Some(colors)
}

fn jstops(v: Option<&serde_json::Value>, key: &str) -> Vec<crate::adjustments::Stop> {
    v.and_then(|o| o.get(key))
        .and_then(|s| s.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|p| {
                    Some(crate::adjustments::Stop {
                        pos: p.get("pos")?.as_f64()?,
                        color: jcolor(Some(p)),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}
fn on(e: Option<&serde_json::Value>) -> bool {
    match e {
        Some(v) => v.get("enabled").and_then(|x| x.as_bool()).unwrap_or(true),
        None => false,
    }
}
fn mode_of(e: &serde_json::Value, key: &str) -> Option<crate::blend::Mode> {
    e.get(key).and_then(|v| v.as_str()).and_then(crate::blend::parse)
}

/// Renders the effects stack for one layer's flattened pixels (STRAIGHT
/// RGBA), split into base + under planes.
#[allow(clippy::too_many_lines)]
pub fn apply_effects_split(
    base: &[u8],
    w: usize,
    h: usize,
    effects: &serde_json::Value,
    pattern: Option<&PatternPx>,
) -> EffectsSplit {
    let e = |k: &str| effects.get(k).filter(|v| on(Some(v)));
    // PS colour overlay replaces the fill's colour inside the silhouette at
    // the effect's opacity — the layer's own alpha is UNTOUCHED. Recolour
    // first so every downstream consumer sees the overlay as the colour.
    let mut px = base.to_vec();
    if let Some(co) = e("colorOverlay") {
        let c = jcolor(Some(co));
        let op = jf(Some(co), "opacity");
        for p in px.chunks_exact_mut(4) {
            for c2 in 0..3 {
                let v = p[c2] as f64;
                p[c2] = ties_even_u8_f64(v + (c[c2] - v) * op);
            }
        }
    }
    let sil: F32Plane = alpha_plane_of(&px);
    let mut under: Vec<PlaneEffect> = Vec::new();
    let mut over: Vec<PlaneEffect> = Vec::new();

    if let Some(sh) = e("shadow") {
        let rad = jf(Some(sh), "angle") * std::f64::consts::PI / 180.0;
        let mut plane = alpha_plane_of(&px);
        blur_plane(&mut plane, w, h, jf(Some(sh), "blur"));
        let shifted = offset_plane(
            &plane,
            w,
            h,
            (rad.cos() * jf(Some(sh), "distance")).round() as i64,
            (-rad.sin() * jf(Some(sh), "distance")).round() as i64,
        );
        under.push(PlaneEffect { plane: shifted, color: jcolor(Some(sh)), opacity: jf(Some(sh), "opacity"), colors: None, blend: None, raw: false });
    }

    // the glow coverage map (precise = distance fields, softer = dilate +
    // tent), through the contour × Range, clipped inside the silhouette
    let glow_map_plane = |spec: &serde_json::Value, sil: &F32Plane, inner: bool| -> F32Plane {
        let spread = jf(Some(spec), "spread");
        let technique = spec.get("technique").and_then(|v| v.as_str()).unwrap_or("softer");
        let size = jf(Some(spec), "size");
        let mut m: F32Plane = if technique == "precise" {
            // coverage falls linearly from 0.5 at the edge to 0 at size+1 px,
            // solid within the spread/choke
            let d = if inner {
                dist_inside_plane(sil, w, h)
            } else {
                dist_outside_plane(sil, w, h)
            };
            let solid = size * spread;
            let soft = (size + 1.0 - solid).max(1e-3);
            let mut out = vec![0.0f32; sil.len()];
            for (o, dv) in out.iter_mut().zip(d.iter()) {
                let dd = *dv as f64 + 0.5;
                *o = (if dd <= solid {
                    255.0
                } else {
                    255.0 * 0.5 * clampf(1.0 - (dd - solid) / soft, 0.0, 1.0)
                }) as f32;
            }
            out
        } else {
            // softer: spread is whole-pixel dilation, the blur keeps the
            // rest; the inverted plane pads with 255 beyond the rect
            let mut src = vec![0.0f32; sil.len()];
            for (s, sv) in src.iter_mut().zip(sil.iter()) {
                *s = if inner { 255.0 - *sv } else { *sv };
            }
            let mut out = dilate_plane(&src, w, h, (size * spread).round());
            tent_blur(&mut out, w, h, size * (1.0 - spread), if inner { 255.0 } else { 0.0 });
            out
        };
        let contour = jcontour(spec);
        let range = spec.get("range").and_then(|v| v.as_f64()).unwrap_or(0.5);
        if let Some(lut) = glow_lut(if contour.len() >= 2 { Some(&contour) } else { None }, range) {
            plane_lut(&mut m, &lut);
        }
        // a centre-source inner glow is the inverse of the edge glow, taken
        // AFTER the contour and Range (measured: exactly 1 − the edge glow)
        if inner && spec.get("source").and_then(|v| v.as_str()).unwrap_or("edge") == "center" {
            for mv in m.iter_mut() {
                *mv = 255.0 - *mv;
            }
        }
        if inner {
            for (mv, sv) in m.iter_mut().zip(sil.iter()) {
                *mv = (*mv).min(*sv);
            }
        }
        m
    };

    if let Some(og) = e("outerGlow") {
        let plane = glow_map_plane(og, &sil, false);
        if let Some(grad) = og.get("gradient") {
            // a gradient runs ALONG the glow: strength v colours with the
            // gradient at 1−v (first stop hugs the edge), opaque from range²
            let range = og.get("range").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let gain = 1.0 / clampf(range, 0.01, 1.0).powi(2);
            let stops = jstops(Some(og), "gradient");
            let grad_stops = og
                .get("gradient")
                .and_then(|g| g.get("stops"))
                .and_then(|s| s.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|p| {
                            Some(crate::adjustments::Stop { pos: p.get("pos")?.as_f64()?, color: jcolor(Some(p)) })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let mut colors = vec![0u8; sil.len() * 3];
            let mut strength = vec![0.0f32; sil.len()];
            for p in 0..sil.len() {
                strength[p] = ((255.0 * gain * plane[p] as f64 / 255.0).min(255.0)) as f32;
                let [r, g2, b2] = sample_stops(&grad_stops, 1.0 - plane[p] as f64 / 255.0);
                colors[p * 3] = r as u8;
                colors[p * 3 + 1] = g2 as u8;
                colors[p * 3 + 2] = b2 as u8;
            }
            let _ = stops;
            under.push(PlaneEffect {
                plane: strength,
                color: grad_stops.first().map(|s| s.color).unwrap_or([0.0, 0.0, 0.0]),
                opacity: jf(Some(og), "opacity"),
                colors: Some(colors),
                blend: None,
                raw: false,
            });
        } else {
            let blend = if og.get("blend").and_then(|v| v.as_str()) == Some("normal") {
                None
            } else {
                Some(crate::blend::Mode::Screen)
            };
            under.push(PlaneEffect { plane, color: jcolor(Some(og)), opacity: jf(Some(og), "opacity"), colors: None, blend, raw: false });
        }
    }

    let stroke_pos = |st: &serde_json::Value| -> u8 {
        match st.get("position").and_then(|v| v.as_str()) {
            Some("center") => 1,
            Some("inside") => 0,
            _ => {
                if st.get("inside").and_then(|v| v.as_bool()).unwrap_or(false) {
                    0
                } else {
                    2
                }
            }
        }
    };
    if let Some(st) = e("stroke") {
        let inside = st.get("inside").and_then(|v| v.as_bool()).unwrap_or(false);
        if !inside {
            // a center stroke's inner half paints over the layer (below, next
            // to the inside stroke) — only its outer half slides beneath it
            let pos = match stroke_pos(st) {
                1 => 4, // center → outer half
                other => other,
            };
            let mut band = stroke_band(&sil, w, h, jf(Some(st), "size"), pos);
            // PSD strokes carry union (Photoshop's beside semantics, #846):
            // the band is applied beneath at clip(t/(1−a)) so band + glyph
            // fill the boundary pixel exactly, where plain-under leaves a
            // (1−a)·t backdrop term in the AA fringe (psd-tools'
            // _add_stroke_effects; corpus 我超勇猛 text).
            if st.get("union").and_then(|v| v.as_bool()).unwrap_or(false) {
                for (b, s) in band.iter_mut().zip(sil.iter()) {
                    let sa = *s as f64;
                    if *b > 0.0 && sa < 255.0 {
                        *b = ((*b as f64) * 255.0 / (255.0 - sa)).min(255.0) as f32;
                    }
                }
            }
            let grad_colors = stroke_gradient_colors(w, h, st);
            under.push(PlaneEffect { plane: band, color: jcolor(Some(st)), opacity: jf(Some(st), "opacity"), colors: grad_colors, blend: None, raw: false });
        }
    }

    if let Some(go) = e("gradientOverlay") {
        // gradient axis across the layer bounds: 0° runs left→right
        let rad = jf(Some(go), "angle") * std::f64::consts::PI / 180.0;
        let (ux, uy) = (rad.cos(), -rad.sin());
        let extent = w as f64 * ux.abs() + h as f64 * uy.abs();
        let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
        let stops = jstops(Some(go), "stops");
        // v11: per-stop opacity scales the plane (colorize reads plane ×
        // opacity as the alpha) — identity until a stop carries `a`
        let raw_stops = go.get("stops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let alphas: Vec<(f64, f64)> = raw_stops
            .iter()
            .filter_map(|st| {
                let pos = st.get("pos")?.as_f64()?;
                let a = st.get("a").and_then(|v| v.as_f64()).unwrap_or(1.0);
                Some((pos, a))
            })
            .collect();
        let fade = alphas.iter().any(|(_, a)| *a < 1.0);
        let mut colors = vec![0u8; sil.len() * 3];
        let mut plane = sil.clone();
        for y in 0..h {
            for x in 0..w {
                let p = y * w + x;
                let t = if extent > 0.0 {
                    clampf(((x as f64 - cx) * ux + (y as f64 - cy) * uy) / extent + 0.5, 0.0, 1.0)
                } else {
                    0.0
                };
                let [r, g2, b2] = sample_stops(&stops, t);
                let p3 = p * 3;
                colors[p3] = r as u8;
                colors[p3 + 1] = g2 as u8;
                colors[p3 + 2] = b2 as u8;
                if fade {
                    // same segment lerp as sample_stops, over the `a` field
                    let a_at = |t: f64| -> f64 {
                        if t <= alphas[0].0 {
                            return alphas[0].1;
                        }
                        let last = alphas[alphas.len() - 1];
                        if t >= last.0 {
                            return last.1;
                        }
                        for s in 1..alphas.len() {
                            if t <= alphas[s].0 {
                                let (p0, a0) = alphas[s - 1];
                                let (p1, a1) = alphas[s];
                                let k = if p1 == p0 { 0.0 } else { (t - p0) / (p1 - p0) };
                                return a0 + (a1 - a0) * k;
                            }
                        }
                        last.1
                    };
                    plane[p] = sil[p] * a_at(t) as f32;
                }
            }
        }
        over.push(PlaneEffect { plane, color: stops.first().map(|s| s.color).unwrap_or([0.0, 0.0, 0.0]), opacity: jf(Some(go), "opacity"), colors: Some(colors), blend: None, raw: false });
    }

    if let (Some(po), Some(pat)) = (e("patternOverlay"), pattern) {
        // PS pattern overlay, psd-tools' measured semantics (their composite
        // sits at 0.13 from PS's own re-save): the tile RESIZES to
        // int(dims × scale) with bilinear, then tiles 1:1 from the layer
        // rect's origin — the descriptor's phase/align play no part in the
        // rendered output. Nearest point sampling of the unscaled tile left
        // the downscaled texture aliased (corpus 我超勇猛 background ±10)
        let s = (jf(Some(po), "scale") / 100.0).max(0.05);
        let pw = pat.w.max(1) as f64;
        let ph = pat.h.max(1) as f64;
        let tw = ((pw * s).trunc() as usize).max(1);
        let th = ((ph * s).trunc() as usize).max(1);
        let data = &pat.data;
        let texel = |tx: usize, ty: usize| -> [f64; 3] {
            let si = (ty * pw as usize + tx) * 4;
            [data[si] as f64, data[si + 1] as f64, data[si + 2] as f64]
        };
        // PIL's bilinear (psd-tools resizes through it) CLAMPS at the source
        // edges — wrap-sampling left a wrong-value line at every tile seam
        let clampi = |v: i64, hi: i64| v.clamp(0, hi) as usize;
        let mut tile = vec![0u8; tw * th * 4];
        for ty in 0..th {
            let sy = (ty as f64 + 0.5) * (ph / th as f64) - 0.5;
            let y0 = sy.floor() as i64;
            let ky = sy - y0 as f64;
            let yc0 = clampi(y0, ph as i64 - 1);
            let yc1 = clampi(y0 + 1, ph as i64 - 1);
            for tx in 0..tw {
                let sx = (tx as f64 + 0.5) * (pw / tw as f64) - 0.5;
                let x0 = sx.floor() as i64;
                let kx = sx - x0 as f64;
                let xc0 = clampi(x0, pw as i64 - 1);
                let xc1 = clampi(x0 + 1, pw as i64 - 1);
                let c00 = texel(xc0, yc0); let c10 = texel(xc1, yc0);
                let c01 = texel(xc0, yc1); let c11 = texel(xc1, yc1);
                let ti = (ty * tw + tx) * 4;
                for ch in 0..3 {
                    let top = c00[ch] + (c10[ch] - c00[ch]) * kx;
                    let bot = c01[ch] + (c11[ch] - c01[ch]) * kx;
                    tile[ti + ch] = (top + (bot - top) * ky).round() as u8;
                }
            }
        }
        let mut colors = vec![0u8; sil.len() * 3];
        for y in 0..h {
            let ty = y % th;
            for x in 0..w {
                let tx = x % tw;
                let si = (ty * tw + tx) * 4;
                let p3 = (y * w + x) * 3;
                colors[p3] = tile[si];
                colors[p3 + 1] = tile[si + 1];
                colors[p3 + 2] = tile[si + 2];
            }
        }
        let blend = po
            .get("blend")
            .and_then(|v| v.as_str())
            .and_then(crate::blend::parse)
            .filter(|m| *m != crate::blend::Mode::Normal);
        over.push(PlaneEffect { plane: sil.clone(), color: [0.0, 0.0, 0.0], opacity: jf(Some(po), "opacity"), colors: Some(colors), blend, raw: false });
    }

    if let Some(sa) = e("satin") {
        // two tent-blurred copies offset toward/away from the light, their
        // difference; shift FIRST, then tent (blur-then-shift halves corners)
        let rad = jf(Some(sa), "angle") * std::f64::consts::PI / 180.0;
        let dist = jf(Some(sa), "distance").max(1.0);
        let dx = (-rad.cos() * dist).round() as i64;
        let dy = (-rad.sin() * dist).round() as i64;
        let mut off_a = offset_plane(&alpha_plane_of(&px), w, h, dx, dy);
        let mut off_b = offset_plane(&alpha_plane_of(&px), w, h, -dx, -dy);
        tent_blur(&mut off_a, w, h, jf(Some(sa), "blur").max(1.0), 0.0);
        tent_blur(&mut off_b, w, h, jf(Some(sa), "blur").max(1.0), 0.0);
        let mut bands = vec![0.0f32; sil.len()];
        for (b, (a2, b2)) in bands.iter_mut().zip(off_a.iter().zip(off_b.iter())) {
            *b = clampf((a2 - b2).abs() as f64, 0.0, 255.0) as f32;
        }
        let contour = jcontour(sa);
        if let Some(lut) = satin_lut(&contour) {
            plane_lut(&mut bands, &lut);
        }
        // Photoshop inverts the contour's OUTPUT (measured)
        if sa.get("invert").and_then(|v| v.as_bool()).unwrap_or(false) {
            for b in bands.iter_mut() {
                *b = 255.0 - *b;
            }
        }
        for (b, sv) in bands.iter_mut().zip(sil.iter()) {
            *b = (*b).min(*sv);
        }
        let blend = sa
            .get("blend")
            .and_then(|v| v.as_str())
            .and_then(crate::blend::parse)
            .filter(|m| *m != crate::blend::Mode::Normal);
        over.push(PlaneEffect { plane: bands, color: jcolor(Some(sa)), opacity: jf(Some(sa), "opacity"), colors: None, blend, raw: false });
    }

    if let Some(ig) = e("innerGlow") {
        let plane = glow_map_plane(ig, &sil, true);
        if let Some(grad) = ig.get("gradient") {
            let range = ig.get("range").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let gain = 1.0 / clampf(range, 0.01, 1.0).powi(2);
            let grad_stops = grad
                .get("stops")
                .and_then(|s| s.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|p| {
                            Some(crate::adjustments::Stop { pos: p.get("pos")?.as_f64()?, color: jcolor(Some(p)) })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let mut colors = vec![0u8; sil.len() * 3];
            let mut strength = vec![0.0f32; sil.len()];
            for p in 0..sil.len() {
                strength[p] = ((255.0 * gain * plane[p] as f64 / 255.0).min(255.0)) as f32;
                let [r, g2, b2] = sample_stops(&grad_stops, 1.0 - plane[p] as f64 / 255.0);
                colors[p * 3] = r as u8;
                colors[p * 3 + 1] = g2 as u8;
                colors[p * 3 + 2] = b2 as u8;
            }
            over.push(PlaneEffect { plane: strength, color: grad_stops.first().map(|s| s.color).unwrap_or([0.0, 0.0, 0.0]), opacity: jf(Some(ig), "opacity"), colors: Some(colors), blend: None, raw: false });
        } else {
            let blend = if ig.get("blend").and_then(|v| v.as_str()) == Some("normal") {
                None
            } else {
                Some(crate::blend::Mode::Screen)
            };
            over.push(PlaneEffect { plane, color: jcolor(Some(ig)), opacity: jf(Some(ig), "opacity"), colors: None, blend, raw: false });
        }
    }

    if let Some(is) = e("innerShadow") {
        let rad = jf(Some(is), "angle") * std::f64::consts::PI / 180.0;
        let mut occ = alpha_plane_of(&px);
        blur_plane(&mut occ, w, h, jf(Some(is), "blur"));
        let mut shifted = offset_plane(
            &occ,
            w,
            h,
            (rad.cos() * jf(Some(is), "distance")).round() as i64,
            (-rad.sin() * jf(Some(is), "distance")).round() as i64,
        );
        for (s, sv) in shifted.iter_mut().zip(sil.iter()) {
            *s = clampf(*sv as f64 - *s as f64, 0.0, 255.0) as f32; // inside, unoccluded
        }
        over.push(PlaneEffect { plane: shifted, color: jcolor(Some(is)), opacity: jf(Some(is), "opacity"), colors: None, blend: None, raw: false });
    }

    // Photoshop's interior stack paints the inside stroke UNDER the bevel
    // (photocraft composite: interior → strokes → bevel) — the stroke emboss
    // shades on top of the stroke band, so painting the stroke after the bevel
    // planes erased it (corpus bevel-stroke-emboss-*: the band read flat).
    if let Some(st) = e("stroke") {
        let pos = stroke_pos(st);
        if pos == 0 || pos == 1 {
            // inside strokes (and a center stroke's inner half) paint over the
            // layer, before the bevel
            let band = stroke_band(&sil, w, h, jf(Some(st), "size"), if pos == 1 { 3 } else { 0 });
            let grad_colors = stroke_gradient_colors(w, h, st);
            over.push(PlaneEffect { plane: band, color: jcolor(Some(st)), opacity: jf(Some(st), "opacity"), colors: grad_colors, blend: None, raw: false });
        }
    }

    if let Some(be) = e("bevelEmboss") {
        apply_bevel(be, effects.get("stroke").filter(|v| on(Some(v))), &px, &sil, w, h, &mut under, &mut over);
    }


    // assembly: under planes colorize into their own buffers; the base takes
    // px, then each over plane (clipped to the base's alpha unless raw)
    // colorizes and blends in
    let mut out = vec![0u8; base.len()];
    let mut tmp = vec![0u8; base.len()];
    let under_out: Vec<(Vec<u8>, Option<crate::blend::Mode>)> = under
        .iter()
        .map(|u| {
            let mut buf = vec![0u8; base.len()];
            colorize(&u.plane, u.color, u.opacity, &mut buf, u.colors.as_deref());
            (buf, u.blend)
        })
        .collect();
    over_in_place(&mut out, &px);
    for o in &over {
        let clipped: F32Plane = if o.raw {
            o.plane.clone()
        } else {
            let mut c = vec![0.0f32; o.plane.len()];
            for (cv, (p, s)) in c.iter_mut().zip(o.plane.iter().zip(sil.iter())) {
                *cv = (*p).min(*s);
            }
            c
        };
        colorize(&clipped, o.color, o.opacity, &mut tmp, o.colors.as_deref());
        blend_effect_plane(&mut out, &tmp, o.blend);
    }
    let _ = level_plane; // (kept: part of the ported surface)
    EffectsSplit { base: out, under: under_out }
}

// ── bevel & emboss (the deep water) ────────────────────────────────────────

/// The bevel: a height field (smooth = tent-blurred shape, chisel = linear
/// ramps of the distance to the edge), gradient → surface normal, Lambertian
/// dot with the light, gloss contour per side, painted screen/multiply.
#[allow(clippy::too_many_lines)]
fn apply_bevel(
    e: &serde_json::Value,
    stroke: Option<&serde_json::Value>,
    px: &[u8],
    sil: &F32Plane,
    w: usize,
    h: usize,
    under: &mut Vec<PlaneEffect>,
    over: &mut Vec<PlaneEffect>,
) {
    let g = |k: &str| jf(Some(e), k);
    let style = e.get("style").and_then(|v| v.as_str()).unwrap_or("inner");
    let rad = g("angle") * std::f64::consts::PI / 180.0;
    let alt = (e.get("altitude").and_then(|v| v.as_f64()).unwrap_or(30.0)) * std::f64::consts::PI / 180.0;
    let hi_blend = e.get("highlightBlend").and_then(|v| v.as_str()).and_then(crate::blend::parse).unwrap_or(crate::blend::Mode::Screen);
    let sh_blend = e.get("shadowBlend").and_then(|v| v.as_str()).and_then(crate::blend::parse).unwrap_or(crate::blend::Mode::Multiply);
    let hi_op = e.get("highlightOpacity").and_then(|v| v.as_f64()).unwrap_or_else(|| g("opacity"));
    let sh_op = e.get("shadowOpacity").and_then(|v| v.as_f64()).unwrap_or_else(|| g("opacity"));
    // stroke emboss: the height field is the SILHOUETTE's outer ramp — the
    // stroke band only masks where it paints
    let mut field = sil.clone();
    let mut region_inside = sil.clone();
    let mut stroke_paint: Option<u8> = None;
    if style == "stroke" {
        if let Some(st) = stroke {
            let pos = match st.get("position").and_then(|v| v.as_str()) {
                Some("center") => 1,
                Some("inside") => 0,
                _ => 2,
            };
            region_inside = stroke_band(sil, w, h, jf(Some(st), "size"), pos);
            stroke_paint = Some(match pos {
                0 => 1,  // inner
                1 => 2,  // both
                _ => 0,  // outer
            });
        }
    }
    let is_emboss_pair = style == "emboss" || style == "pillow";
    let paint: u8 = stroke_paint.unwrap_or(if style == "outer" {
        0
    } else if is_emboss_pair {
        2
    } else {
        1
    });
    let size = g("size").max(1.0);
    let width = if is_emboss_pair { (size / 2.0).ceil().max(1.0) } else { size };
    let sign = if e.get("direction").and_then(|v| v.as_str()) == Some("down") { -1.0 } else { 1.0 };
    let smooth = e.get("technique").and_then(|v| v.as_str()).unwrap_or("smooth") == "smooth";
    let depth_scale = (g("depth") / 100.0) * if smooth { width } else { size / 2.0 } * sign;
    let chisel_soft = if e.get("technique").and_then(|v| v.as_str()) == Some("chiselSoft") {
        (size / 4.0).max(1.0)
    } else {
        0.0
    };
    // height field in 0..255
    let mut height: F32Plane;
    if smooth {
        height = field.clone();
        tent_blur(&mut height, w, h, width, 0.0);
    } else {
        let sharp = sharp_edges(&field, w, h);
        let din = bevel_dist_inside(&field, w, h, &sharp, size);
        let dout = bevel_dist_outside(&field, w, h, &sharp, size);
        height = vec![0.0f32; field.len()];
        let soft = chisel_soft > 0.0;
        for (hv, (di, do2)) in height.iter_mut().zip(din.iter().zip(dout.iter())) {
            *hv = (255.0 * bevel_chisel_h(paint, size, *di as f64, *do2 as f64, soft)) as f32;
        }
        // inner/outer Chisel Soft are not blurred; emboss styles keep it
        if soft && paint == 2 {
            tent_blur(&mut height, w, h, chisel_soft, 0.0);
        }
    }
    // the Contour element remaps the height profile; Range is the input
    // WINDOW on the tent height: input = (h − (1−range)) / range (the
    // default 0.5 is the classic 2h−1; measured on the corpus)
    let contour = jcontour(e);
    if contour.len() >= 2 {
        let cl = contour_spline_lut(&contour);
        if smooth {
            let r = e.get("contourRange").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let lo = 1.0 - r;
            for hv in height.iter_mut() {
                *hv = lut_at(&cl, clampf((*hv as f64 / 255.0 - lo) / r, 0.0, 1.0)) as f32;
            }
        } else {
            plane_lut(&mut height, &cl);
        }
    }
    let soften = e.get("soften").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if soften >= 1.0 {
        tent_blur(&mut height, w, h, soften, 0.0);
    }
    let gloss_contour = e
        .get("glossContour")
        .and_then(|c| c.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|p| Some((p.get("x")?.as_f64()?, p.get("y")?.as_f64()?)))
                .collect::<Vec<_>>()
        })
        .filter(|c| c.len() >= 2);
    let gloss_lut = gloss_contour.as_deref().map(contour_spline_lut);
    // light unit vector: azimuth × altitude (screen y grows downward)
    let (lvx, lvy, lvz) = (rad.cos() * alt.cos(), -rad.sin() * alt.cos(), alt.sin());
    let se = alt.sin();
    let reach_past = paint == 2 || (paint == 0 && !smooth);
    let h_at = |x: i64, y: i64| -> f64 {
        if x < 0 || y < 0 || x >= w as i64 || y >= h as i64 {
            0.0
        } else {
            height[y as usize * w + x as usize] as f64 / 255.0
        }
    };
    const H_EPS: f64 = 1.0 / 2550.0;
    let on_bevel = |x: i64, y: i64| -> bool {
        h_at(x, y) > H_EPS
            || (reach_past
                && (h_at(x + 1, y) > H_EPS || h_at(x - 1, y) > H_EPS || h_at(x, y + 1) > H_EPS || h_at(x, y - 1) > H_EPS))
    };
    let shade_into = |depth: f64, region_kind: u8| -> (F32Plane, F32Plane) {
        let mut hi = vec![0.0f32; field.len()];
        let mut sh = vec![0.0f32; field.len()];
        let e_hi = (1.0 - se).max(1e-3);
        let e_sh = se.max(1e-3);
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                let gx = (h_at(x as i64 + 1, y as i64) - h_at(x as i64 - 1, y as i64)) * 0.5 * depth;
                let gy = (h_at(x as i64, y as i64 + 1) - h_at(x as i64, y as i64 - 1)) * 0.5 * depth;
                let len = (gx * gx + gy * gy + 1.0).sqrt();
                let shade = (-gx * lvx - gy * lvy + lvz) / len;
                let k = shade - se;
                // ONE signed shading map, 128 = neutral; the gloss contour is
                // a LUT over it (the region mask never touches the input).
                // photocraft's difference form (lut(shade) − lut(se)) was
                // A/B'd on the corpus and REGRESSED gloss-ramp-peak (pass →
                // 45.13 mean) — the corpus keeps this form.
                let region = if stroke_paint.is_some() || region_kind == 0 {
                    region_inside[i] as f64 / 255.0
                } else if (field[i] as f64 / 255.0) < 1.0 - INSIDE_EPS && on_bevel(x as i64, y as i64) {
                    1.0
                } else {
                    0.0
                };
                let v = if k > 0.0 {
                    128.0 + clampf(k / e_hi, 0.0, 1.0) * 127.0
                } else {
                    128.0 - clampf(-k / e_sh, 0.0, 1.0) * 128.0
                };
                let m = match &gloss_lut {
                    Some(gl) => lut_at(gl, clampf(v, 0.0, 255.0) / 255.0),
                    None => v,
                };
                if m > 128.0 {
                    hi[i] = (((m - 128.0) / 127.0) * region * 255.0) as f32;
                } else {
                    sh[i] = (((128.0 - m) / 128.0) * region * 255.0) as f32;
                }
            }
        }
        (hi, sh)
    };
    let (hc, sc) = (jcolor_key(e, "highlightColor"), jcolor_key(e, "shadowColor"));
    if paint == 0 || paint == 1 {
        let (hi, sh) = shade_into(depth_scale, if paint == 0 { 1 } else { 0 });
        if paint == 0 {
            // outer bevels shade OUTSIDE the silhouette — must blend against
            // the document backdrop, never clip
            under.push(PlaneEffect { plane: sh, color: sc, opacity: sh_op, blend: Some(sh_blend), colors: None, raw: true });
            under.push(PlaneEffect { plane: hi, color: hc, opacity: hi_op, blend: Some(hi_blend), colors: None, raw: true });
        } else {
            over.push(PlaneEffect { plane: hi, color: hc, opacity: hi_op, blend: Some(hi_blend), colors: None, raw: stroke_paint.is_some() });
            over.push(PlaneEffect { plane: sh, color: sc, opacity: sh_op, blend: Some(sh_blend), colors: None, raw: stroke_paint.is_some() });
        }
    } else {
        // emboss pairs: the inside half blends with the layer's own pixels;
        // the outside half blends against the document backdrop
        let (i_hi, i_sh) = shade_into(depth_scale, 0);
        let (o_hi, o_sh) = shade_into(if style == "pillow" { -depth_scale } else { depth_scale }, 1);
        under.push(PlaneEffect { plane: o_sh, color: sc, opacity: sh_op, blend: Some(sh_blend), colors: None, raw: true });
        under.push(PlaneEffect { plane: o_hi, color: hc, opacity: hi_op, blend: Some(hi_blend), colors: None, raw: true });
        over.push(PlaneEffect { plane: i_hi, color: hc, opacity: hi_op, blend: Some(hi_blend), colors: None, raw: true });
        over.push(PlaneEffect { plane: i_sh, color: sc, opacity: sh_op, blend: Some(sh_blend), colors: None, raw: true });
    }
    let _ = px;
}

fn jcolor_key(e: &serde_json::Value, key: &str) -> [f64; 3] {
    e.get(key)
        .and_then(|c| c.as_array())
        .map(|a| {
            let mut out = [0.0; 3];
            for (i, x) in a.iter().take(3).enumerate() {
                out[i] = x.as_f64().unwrap_or(0.0);
            }
            out
        })
        .unwrap_or([0.0, 0.0, 0.0])
}



/// How far a layer's effects can paint outside its own rect (compose.ts
/// effectsMargin): PS "sizes" are radii; over-estimating only costs area.
pub fn effects_margin(effects: &serde_json::Value) -> f64 {
    let on = |v: Option<&serde_json::Value>| v.map(|e| e.get("enabled").and_then(|x| x.as_bool()).unwrap_or(true)).unwrap_or(false);
    let f = |v: Option<&serde_json::Value>, k: &str| v.and_then(|e| e.get(k)).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let mut m = 0.0f64;
    let stroke = effects.get("stroke");
    if on(stroke) {
        let pos = stroke.and_then(|s| s.get("position")).and_then(|v| v.as_str()).map(String::from)
            .unwrap_or_else(|| if stroke.and_then(|s| s.get("inside")).and_then(|v| v.as_bool()).unwrap_or(false) { "inside".into() } else { "outside".into() });
        let size = f(stroke, "size");
        m = m.max(match pos.as_str() {
            "outside" => size,
            "center" => size / 2.0,
            _ => 0.0,
        });
    }
    let shadow = effects.get("shadow");
    if on(shadow) {
        m = m.max(f(shadow, "distance") + f(shadow, "blur") * 2.0);
    }
    let og = effects.get("outerGlow");
    if on(og) {
        m = m.max(f(og, "size") * 2.0);
    }
    let be = effects.get("bevelEmboss");
    if on(be) {
        m = m.max(f(be, "size") * 2.0);
    }
    m.ceil() + 2.0
}

#[cfg(test)]
mod stroke_union_tests {
    use super::*;

    fn soft_edge() -> Vec<u8> {
        // 16x8: hard right half, one 50% column at x=7
        let mut px = vec![0u8; 16 * 8 * 4];
        for y in 0..8 {
            for x in 0..16 {
                let i = (y * 16 + x) * 4;
                px[i] = 40; px[i + 1] = 20; px[i + 2] = 60;
                px[i + 3] = if x >= 8 { 255 } else if x == 7 { 128 } else { 0 };
            }
        }
        px
    }

    #[test]
    fn union_scales_the_beside_band_to_fill_the_boundary_pixel() {
        let fx = serde_json::json!({
            "stroke": { "size": 8.0, "color": [208.0, 240.0, 246.0], "opacity": 1.0,
                        "inside": false, "position": "outside", "union": true }
        });
        let split = apply_effects_split(&soft_edge(), 16, 8, &fx, None);
        let plane = &split.under[0].0;
        // boundary pixel x=7 (a=128): band 127 scaled by 255/127 -> full paint
        assert_eq!(plane[(0 * 16 + 7) * 4 + 3], 255, "union boundary alpha");
        let fx2 = serde_json::json!({
            "stroke": { "size": 8.0, "color": [208.0, 240.0, 246.0], "opacity": 1.0,
                        "inside": false, "position": "outside" }
        });
        let split2 = apply_effects_split(&soft_edge(), 16, 8, &fx2, None);
        let plane2 = &split2.under[0].0;
        assert_eq!(plane2[(0 * 16 + 7) * 4 + 3], 127, "plain-under boundary alpha");
        // pure-outside pixels (a=0) keep the raw band in both
        assert_eq!(plane[(0 * 16 + 3) * 4 + 3], plane2[(0 * 16 + 3) * 4 + 3]);
    }
}
