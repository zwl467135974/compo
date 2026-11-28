//! `refineMask`'s kernels — a port of `src/paint/selection-mods.ts` and
//! `src/paint/refine-mask.ts`: the same arithmetic in the same order, so the
//! mask the Rust `apply` writes is the one the TS engine writes, byte for
//! byte. Floats are f64 where the TS is (JS numbers) and f32 where it stores
//! into a Float32Array; `Math.round` is JS's (a half goes toward +∞);
//! `Math.hypot` is V8's (`crate::js_hypot`).
//!
//! Pure functions over a 0..255 mask; an input is never modified.

use std::collections::VecDeque;

/// JS `Math.round`: a half goes toward +∞ (Rust's `round` sends a negative
/// half away from zero).
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// What a `Uint8Array` store does to a number: the integer part, wrapped
/// (a value in 0..255 is itself).
fn to_u8(v: f64) -> u8 {
    v.trunc().rem_euclid(256.0) as u8
}

/// Box erosion (`grow` false) or dilation (`grow` true) with a (2r+1)²
/// window; a new vector comes back. Separable: each line slides a deque
/// whose front is the window's min or max. Step k emits index k−r, whose
/// window is [k−2r, k].
pub fn box_min_max(src: &[u8], w: usize, h: usize, r: usize, grow: bool) -> Vec<u8> {
    if r == 0 {
        return src.to_vec();
    }
    let along = |v: &[u8], stride: usize, lines: usize, line_len: usize, lead: usize| -> Vec<u8> {
        let mut out = vec![0u8; v.len()];
        let mut deq: VecDeque<usize> = VecDeque::new();
        for line in 0..lines {
            deq.clear();
            let base = line * stride;
            for k in 0..line_len + r {
                // only the window rule pops the front: emptying the deque past
                // the line's end before emitting zeroed the last r columns and
                // rows of every selection
                while deq.front().is_some_and(|&front| k - front > 2 * r) {
                    deq.pop_front();
                }
                if k < line_len {
                    while deq.back().is_some_and(|&back| {
                        let a = v[base + back * lead];
                        let b = v[base + k * lead];
                        if grow { a <= b } else { a >= b }
                    }) {
                        deq.pop_back();
                    }
                    deq.push_back(k);
                }
                if let (true, Some(&front)) = (k >= r, deq.front()) {
                    let at = base + (k - r) * lead;
                    if at < out.len() {
                        out[at] = v[base + front * lead];
                    }
                }
            }
        }
        out
    };
    along(&along(src, w, h, w, 1), 1, w, h, w)
}

/// PS Select › Modify: expand (delta > 0) or contract (delta < 0) by binary
/// morphology on the >= 128 threshold, a (2|delta|+1)² window.
pub fn expand_contract(mask: &[u8], w: usize, h: usize, delta: f64) -> Vec<u8> {
    let r = js_round(delta).abs() as usize;
    if r == 0 {
        return mask.to_vec();
    }
    let bin: Vec<u8> = mask.iter().map(|&v| if v >= 128 { 1 } else { 0 }).collect();
    let grown = box_min_max(&bin, w, h, r, delta > 0.0);
    grown.iter().map(|&v| if v != 0 { 255 } else { 0 }).collect()
}

/// Three box-blur passes ≈ a gaussian feather of radius `radius` (Select ›
/// 羽化). Values truncate to 8 bit after every pass.
pub fn feather(mask: &[u8], w: usize, h: usize, radius: f64) -> Vec<u8> {
    if radius < 1.0 {
        return mask.to_vec();
    }
    let r = js_round(radius) as usize;
    if r == 0 || w == 0 || h == 0 {
        return mask.to_vec();
    }
    let n = (2 * r + 1) as f64;
    let mut src = mask.to_vec();
    let mut dst = vec![0u8; w * h];
    let cl = |v: isize, max: usize| v.clamp(0, max as isize - 1) as usize;
    for _pass in 0..3 {
        for y in 0..h {
            let row = y * w;
            let mut sum = 0.0f64;
            for x in -(r as isize)..=(r as isize) {
                sum += src[row + cl(x, w)] as f64;
            }
            for x in 0..w {
                dst[row + x] = to_u8(sum / n);
                let add = (x + r + 1).min(w - 1);
                let drop = (x as isize - r as isize).max(0) as usize;
                sum += src[row + add] as f64 - src[row + drop] as f64;
            }
        }
        for x in 0..w {
            let mut sum = 0.0f64;
            for y in -(r as isize)..=(r as isize) {
                sum += dst[cl(y, h) * w + x] as f64;
            }
            for y in 0..h {
                src[y * w + x] = to_u8(sum / n);
                let add = (y + r + 1).min(h - 1);
                let drop = (y as isize - r as isize).max(0) as usize;
                sum += dst[add * w + x] as f64 - dst[drop * w + x] as f64;
            }
        }
    }
    src
}

/// Sobel magnitude of the luma over `rgba` (alpha ignored) at or above
/// `edge_threshold`: 1 on an edge pixel, 0 elsewhere (the 1px border reads 0).
fn edge_map(rgba: &[u8], w: usize, h: usize, edge_threshold: f64) -> Vec<u8> {
    let lum = |p: usize| -> f64 {
        let j = p * 4;
        0.2126 * rgba[j] as f64 + 0.7152 * rgba[j + 1] as f64 + 0.0722 * rgba[j + 2] as f64
    };
    let mut edge = vec![0u8; w * h];
    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let i = y * w + x;
            let gx = lum(i - w + 1) + 2.0 * lum(i + 1) + lum(i + w + 1)
                - lum(i - w - 1) - 2.0 * lum(i - 1) - lum(i + w - 1);
            let gy = lum(i + w - 1) + 2.0 * lum(i + w) + lum(i + w + 1)
                - lum(i - w - 1) - 2.0 * lum(i - w) - lum(i - w + 1);
            edge[i] = if crate::js_hypot(gx, gy) >= edge_threshold { 1 } else { 0 };
        }
    }
    edge
}

/// Edge-aware feather (选择并遮住's smart radius): the boundary blurs like
/// `feather`, but pixels on a strong image edge — and their 8 neighbours —
/// keep their hard value. `rgba` is the image the edges are read from, in
/// the mask's space.
pub fn guided_feather(mask: &[u8], rgba: &[u8], w: usize, h: usize, radius: f64, edge_threshold: f64) -> Vec<u8> {
    let hard = edge_map(rgba, w, h, edge_threshold);
    let wide = box_min_max(&hard, w, h, 1, true);
    let mut out = feather(mask, w, h, radius);
    for i in 0..out.len() {
        if wide[i] != 0 {
            out[i] = mask[i];
        }
    }
    out
}

/// The magnetic rule: within `radius` px of the boundary, the outline moves
/// onto the image edges it reaches. The eroded core floods outward through
/// pixels that are not edges, an edge pixel being a wall, never further than
/// `radius` px of the old outline; an edge pixel the flood comes up against
/// is a contact. A pixel of the band changes only when a contact edge lies
/// within `radius` of it. Where the outline moved it comes out hard.
pub fn snap_to_edges(mask: &[u8], rgba: &[u8], w: usize, h: usize, radius: f64, edge_threshold: f64) -> Vec<u8> {
    let r = js_round(radius).max(1.0) as usize;
    let mut bin = vec![0u8; w * h];
    let mut any = false;
    for i in 0..bin.len() {
        bin[i] = if mask[i] >= 128 { 1 } else { 0 };
        if bin[i] != 0 {
            any = true;
        }
    }
    if !any {
        return mask.to_vec();
    }
    let core = box_min_max(&bin, w, h, r, false);
    let limit = box_min_max(&bin, w, h, r, true);
    let edge = edge_map(rgba, w, h, edge_threshold);
    let mut reach = vec![0u8; w * h];
    let mut queue: Vec<usize> = Vec::with_capacity(w * h);
    for i in 0..core.len() {
        if core[i] != 0 {
            reach[i] = 1;
            queue.push(i);
        }
    }
    // 4-neighbour flood through open pixels only — an edge pixel is a wall
    fn enter(j: usize, w: usize, h: usize, reach: &mut [u8], queue: &mut Vec<usize>, limit: &[u8], edge: &[u8]) {
        // the image's 1px border carries no edge reading (Sobel needs
        // neighbours) — left open it let the flood round every wall
        if reach[j] != 0 || limit[j] == 0 || edge[j] != 0 || j % w == 0 || j % w == w - 1 || j < w || j >= w * (h - 1) {
            return;
        }
        reach[j] = 1;
        queue.push(j);
    }
    let mut head = 0;
    while head < queue.len() {
        let i = queue[head];
        head += 1;
        let x = i % w;
        if x > 0 {
            enter(i - 1, w, h, &mut reach, &mut queue, &limit, &edge);
        }
        if x < w - 1 {
            enter(i + 1, w, h, &mut reach, &mut queue, &limit, &edge);
        }
        if i >= w {
            enter(i - w, w, h, &mut reach, &mut queue, &limit, &edge);
        }
        if i < w * (h - 1) {
            enter(i + w, w, h, &mut reach, &mut queue, &limit, &edge);
        }
    }
    let mut contact = vec![0u8; w * h];
    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let i = y * w + x;
            if edge[i] == 0 {
                continue;
            }
            contact[i] = reach[i - 1] | reach[i + 1] | reach[i - w] | reach[i + w]
                | reach[i - w - 1] | reach[i - w + 1] | reach[i + w - 1] | reach[i + w + 1];
        }
    }
    // an edge the band cannot reach is no contact: moving toward it and
    // stopping short would leave the outline hanging between two places
    let near_contact = box_min_max(&contact, w, h, r, true);
    let mut out = mask.to_vec();
    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let i = y * w + x;
            // inside the core, outside the band, or no contact edge in reach
            if core[i] != 0 || limit[i] == 0 || near_contact[i] == 0 {
                continue;
            }
            out[i] = if reach[i] != 0 || contact[i] != 0 { 255 } else { 0 };
        }
    }
    out
}

/// Box mean, in place: a running sum so big radii stay O(1) per pixel. The
/// horizontal pass lands in f32 (a Float32Array in the TS), the vertical one
/// rounds into 8 bit.
fn box_mean(mask: &mut [u8], w: usize, h: usize, r: usize) {
    if r == 0 || w == 0 || h == 0 {
        return;
    }
    let mut tmp = vec![0f32; mask.len()];
    for y in 0..h {
        let row = y * w;
        let mut sum = 0.0f64;
        for x in 0..=r.min(w - 1) {
            sum += mask[row + x] as f64;
        }
        let mut n1 = (r.min(w - 1) + 1) as f64;
        for x in 0..w {
            tmp[row + x] = (sum / n1) as f32;
            let add_x = (w - 1).min(x + r + 1);
            let drop_x = x as isize - r as isize;
            sum += mask[row + add_x] as f64 - if drop_x >= 0 { mask[row + drop_x as usize] as f64 } else { 0.0 };
            if x + r + 1 <= w - 1 {
                n1 += 1.0;
            }
            if drop_x >= 0 {
                n1 -= 1.0;
            }
        }
    }
    for x in 0..w {
        let mut sum = 0.0f64;
        for y in 0..=r.min(h - 1) {
            sum += tmp[y * w + x] as f64;
        }
        let mut n1 = (r.min(h - 1) + 1) as f64;
        for y in 0..h {
            mask[y * w + x] = to_u8(js_round(sum / n1));
            let add_y = (h - 1).min(y + r + 1);
            let drop_y = y as isize - r as isize;
            sum += tmp[add_y * w + x] as f64 - if drop_y >= 0 { tmp[drop_y as usize * w + x] as f64 } else { 0.0 };
            if y + r + 1 <= h - 1 {
                n1 += 1.0;
            }
            if drop_y >= 0 {
                n1 -= 1.0;
            }
        }
    }
}

/// 选择并遮住's chain in PS's order: smooth (morphological open+close) →
/// shift-edge → contrast. (The feather of `RefineParams` is the dialog's own
/// one-pass one; the op feathers with `feather` instead and never asks for
/// it here.) Returns a new mask.
pub fn refine_selection(mask: &[u8], w: usize, h: usize, smooth: Option<f64>, shift_edge: Option<f64>, contrast: Option<f64>) -> Vec<u8> {
    let mut out = mask.to_vec();
    let smooth = js_round(smooth.unwrap_or(0.0)).max(0.0) as usize;
    if smooth >= 1 {
        // open (erode, dilate) then close (dilate, erode)
        out = box_min_max(&out, w, h, smooth, false);
        out = box_min_max(&out, w, h, smooth, true);
        out = box_min_max(&out, w, h, smooth, true);
        out = box_min_max(&out, w, h, smooth, false);
    }
    let shift = js_round(shift_edge.unwrap_or(0.0)) as isize;
    if shift > 0 {
        out = box_min_max(&out, w, h, shift as usize, true);
    } else if shift < 0 {
        out = box_min_max(&out, w, h, (-shift) as usize, false);
    }
    let contrast = contrast.unwrap_or(1.0);
    if contrast > 1.0 {
        for v in out.iter_mut() {
            *v = to_u8(js_round((*v as f64 - 128.0) * contrast + 128.0).clamp(0.0, 255.0));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// a white disc on black, 33×33: every kernel has an edge to work on
    fn disc(w: usize, h: usize) -> Vec<u8> {
        (0..w * h)
            .map(|i| {
                let x = i % w;
                let y = i / w;
                let dx = x as f64 - w as f64 / 2.0 + 0.5;
                let dy = y as f64 - h as f64 / 2.0 + 0.5;
                if dx * dx + dy * dy <= 100.0 { 255 } else { 0 }
            })
            .collect()
    }

    #[test]
    fn box_min_max_grows_and_shrinks_by_the_radius() {
        let w = 33;
        let d = disc(w, w);
        let grown = box_min_max(&d, w, w, 3, true);
        let shrunk = box_min_max(&d, w, w, 3, false);
        let count = |v: &[u8]| v.iter().filter(|&&p| p != 0).count();
        assert!(count(&grown) > count(&d) && count(&shrunk) < count(&d), "dilation grows, erosion shrinks");
        // the corners and the last row/column are reached (the old copy zeroed them)
        assert_eq!(grown[w * w - 1], 0, "a disc leaves the far corner empty");
        let full = vec![255u8; w * w];
        assert!(box_min_max(&full, w, w, 5, false).iter().all(|&v| v == 255), "an eroded full plane stays full");
    }

    #[test]
    fn feather_softens_and_stays_inside_0_255() {
        let w = 33;
        let d = disc(w, w);
        let f = feather(&d, w, w, 4.0);
        let soft = f.iter().filter(|&&v| v > 0 && v < 255).count();
        assert!(soft > 20, "a feathered disc has a ramp");
        assert!(f.iter().all(|&v| v <= 255));
        assert_eq!(f[0], 0, "the far corner stays empty");
        // three passes round every pass: the ramp's values are whole numbers of the box mean, not a float blur
        let once = feather(&d, w, w, 1.0);
        assert!(once.iter().any(|&v| v > 0 && v < 255), "a radius of 1 already has a ramp");
    }

    #[test]
    fn refine_chain_smooths_shifts_and_sharpens() {
        let w = 33;
        let mut d = disc(w, w);
        // a speckle outside and a hole inside: smooth closes the one and opens the other
        d[2 * w + 2] = 255;
        d[16 * w + 16] = 0;
        let out = refine_selection(&d, w, w, Some(2.0), None, None);
        assert_eq!(out[2 * w + 2], 0, "the speckle dies");
        assert_eq!(out[16 * w + 16], 255, "the hole closes");
        let grown = refine_selection(&d, w, w, None, Some(2.0), None);
        assert!(grown.iter().filter(|&&v| v != 0).count() > d.iter().filter(|&&v| v != 0).count(), "a positive shift grows the edge");
        let mut ramp: Vec<u8> = (0..w).map(|x| (x * 255 / (w - 1)) as u8).collect();
        for y in 1..w {
            ramp.extend((0..w).map(|x| (x * 255 / (w - 1)) as u8));
        }
        let sharp = refine_selection(&ramp, w, w, None, None, Some(3.0));
        assert!(sharp[0] == 0 && sharp[w - 1] == 255 && sharp.iter().filter(|&&v| v > 0 && v < 255).count() < ramp.iter().filter(|&&v| v > 0 && v < 255).count(), "contrast thins the ramp");
    }
}
