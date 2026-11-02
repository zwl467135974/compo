//! Skia's analytic anti-aliasing rasterizer, ported statement-for-statement
//! for CONVEX paths (the two shapes the engine draws through it: a rotated
//! image's device-space quad, and canvas ellipses). Sources:
//!   src/core/SkAnalyticEdge.cpp/.h   — fixed-point edges, SnapY, quick_inverse
//!   src/core/SkScan_AAAPath.cpp      — aaa_walk_convex_edges, blit_trapezoid_row,
//!                                       blit_aaa_trapezoid_row, the alpha formulas
//!   src/core/SkEdgeBuilder.cpp       — conic→quads (tol 0.25), y-extrema chops
//!   src/core/SkGeometry.cpp/.h       — SkConic chop/subdivide, quad chops
//! Coordinates are Skia's: FDot6 (1/64 px) on the way in, SkFixed (1/65536)
//! inside; point→FDot6 TRUNCATES (C cast of an f32 product). Not ported:
//! cubics, the concave aaa_walk_edges, vertical-edge combining (our shapes
//! never produce them), and the RLE run encoding (we accumulate into a
//! coverage buffer with the same add/set semantics the blitters have).

const SK_FIXED1: i32 = 1 << 16;
const SK_MAX_S32: i32 = i32::MAX;
const INVERSE_TABLE_SIZE: i32 = 1024; // SK_FDot6One * 16

/// quick_inverse — table[i] = −round((1<<22)/(1024−i)), i = 0..1024; entry
/// 1024 is 0. The closed form never lands on an exact .5 (an odd part of
/// the denominator would have to divide 2^23), so f64 round is exact.
/// Spot-checked against the source array (−4096, −4100, …, −4194304, 0).
fn quick_inverse(x: i32) -> i32 {
    #[inline]
    fn table(i: i32) -> i32 {
        if i >= 1024 {
            0
        } else {
            -((((1i64 << 22) as f64) / ((1024 - i) as f64)).round() as i32)
        }
    }
    if x > 0 { -table(1024 - x) } else { table(1024 + x) }
}

fn quick_div(a: i32, b: i32) -> i32 {
    const MIN_BITS: i32 = 3;
    const MAX_ABS_A: i32 = 1 << (31 - (22 - MIN_BITS));
    let abs_a = a.wrapping_abs();
    let abs_b = b.wrapping_abs();
    if abs_b >= (1 << MIN_BITS) && abs_b < INVERSE_TABLE_SIZE && abs_a < MAX_ABS_A {
        (((a as i64) * (quick_inverse(b) as i64)) >> 6) as i32
    } else {
        (((a as i64) << 16) / (b as i64)) as i32 // SkFDot6Div
    }
}

fn sk_fixed_mul(a: i32, b: i32) -> i32 {
    (((a as i64) * (b as i64)) >> 16) as i32
}

/// SkAnalyticEdge::SnapY — snap y to the 1/4-px grid in unsigned arithmetic
fn snap_y(y: i32) -> i32 {
    ((((y as u32).wrapping_add((SK_FIXED1 as u32) >> 3)) >> 14) << 14) as i32
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Line,
    Quad,
}

/// SkAnalyticEdge (+ the SkAnalyticQuadraticEdge fields)
#[derive(Clone)]
struct AEdge {
    x: i32,
    dx: i32,
    upper_x: i32,
    y: i32,
    upper_y: i32,
    lower_y: i32,
    dy: i32,
    kind: Kind,
    curve_count: i32,
    curve_shift: u32,
    winding: i32,
    qx: i32, qy: i32,
    qdx: i32, qdy: i32,
    qddx: i32, qddy: i32,
    qlast_x: i32, qlast_y: i32,
    snapped_x: i32, snapped_y: i32,
}

impl AEdge {
    fn blank() -> Self {
        AEdge { x: 0, dx: 0, upper_x: 0, y: 0, upper_y: 0, lower_y: 0, dy: 0,
            kind: Kind::Line, curve_count: 0, curve_shift: 0, winding: 1,
            qx: 0, qy: 0, qdx: 0, qdy: 0, qddx: 0, qddy: 0, qlast_x: 0, qlast_y: 0,
            snapped_x: 0, snapped_y: 0 }
    }

    /// SkAnalyticEdge::setLine — default (non-EVEN_ROUNDING): fdot6 =
    /// int(p·4·64) in f32, up-shifted to fixed, y snapped
    fn set_line(p0: (f32, f32), p1: (f32, f32)) -> Option<AEdge> {
        const ACC: i32 = 2;
        let fd6 = |v: f32| (v * (1 << ACC) as f32 * 64.0f32) as i32;
        let x0 = (fd6(p0.0) << 10) >> ACC;
        let y0 = snap_y((fd6(p0.1) << 10) >> ACC);
        let x1 = (fd6(p1.0) << 10) >> ACC;
        let y1 = snap_y((fd6(p1.1) << 10) >> ACC);

        let (x0, y0, x1, y1, winding) = if y0 > y1 { (x1, y1, x0, y0, -1) } else { (x0, y0, x1, y1, 1) };
        let dy = (y1 - y0) >> 10;
        if dy == 0 {
            return None; // zero-height line
        }
        let dx = (x1 - x0) >> 10;
        let slope = quick_div(dx, dy);
        let abs_slope = slope.wrapping_abs();
        let mut e = AEdge::blank();
        e.x = x0;
        e.dx = slope;
        e.upper_x = x0;
        e.y = y0;
        e.upper_y = y0;
        e.lower_y = y1;
        e.dy = if dx == 0 || slope == 0 {
            SK_MAX_S32
        } else if abs_slope < INVERSE_TABLE_SIZE {
            quick_inverse(abs_slope)
        } else {
            quick_div(dy, dx).wrapping_abs()
        };
        e.kind = Kind::Line;
        e.winding = winding;
        Some(e)
    }

    /// SkAnalyticEdge::updateLine — curve-segment continuation
    fn update_line(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, slope: i32) -> bool {
        let (x0, y0, x1, y1) = if y0 > y1 {
            self.winding = -self.winding;
            (x1, y1, x0, y0)
        } else { (x0, y0, x1, y1) };
        let dx = (x1 - x0) >> 10;
        let dy = (y1 - y0) >> 10;
        if dy == 0 {
            return false;
        }
        let abs_slope = (slope >> 10).wrapping_abs();
        self.x = x0;
        self.dx = slope;
        self.upper_x = x0;
        self.y = y0;
        self.upper_y = y0;
        self.lower_y = y1;
        self.dy = if dx == 0 || slope == 0 {
            SK_MAX_S32
        } else if abs_slope < INVERSE_TABLE_SIZE {
            quick_inverse(abs_slope)
        } else {
            quick_div(dy, dx).wrapping_abs()
        };
        true
    }

    /// goY(y)
    fn go_y(&mut self, y: i32) {
        if y == self.y + SK_FIXED1 {
            self.x += self.dx;
            self.y = y;
        } else if y != self.y {
            self.x = self.upper_x + sk_fixed_mul(self.dx, y - self.upper_y);
            self.y = y;
        }
    }

    /// goY(y, yShift)
    fn go_y_shift(&mut self, y: i32, y_shift: u32) {
        self.y = y;
        self.x += self.dx >> y_shift;
    }

    fn update(&mut self, y: i32) -> bool {
        let _ = y;
        if self.curve_count > 0 {
            self.update_quadratic()
        } else {
            false
        }
    }

    /// SkAnalyticQuadraticEdge::setQuadratic
    fn set_quadratic(pts: [(f32, f32); 3]) -> Option<AEdge> {
        let mut e = AEdge::blank();
        if !e.set_quadratic_without_update(pts, 2) {
            return None;
        }
        e.qx >>= 2; e.qy >>= 2;
        e.qdx >>= 2; e.qdy >>= 2;
        e.qddx >>= 2; e.qddy >>= 2;
        e.qlast_x >>= 2; e.qlast_y >>= 2;
        e.qy = snap_y(e.qy);
        e.qlast_y = snap_y(e.qlast_y);
        e.kind = Kind::Quad;
        e.snapped_x = e.qx;
        e.snapped_y = e.qy;
        if e.update_quadratic() { Some(e) } else { None }
    }

    fn set_quadratic_without_update(&mut self, pts: [(f32, f32); 3], shift_in: u32) -> bool {
        let scale = (1u32 << (shift_in + 6)) as f32;
        let i = |v: f32| (v * scale) as i32;
        let (mut x0, mut y0) = (i(pts[0].0), i(pts[0].1));
        let (x1, y1) = (i(pts[1].0), i(pts[1].1));
        let (mut x2, mut y2) = (i(pts[2].0), i(pts[2].1));

        let mut winding = 1;
        if y0 > y2 {
            std::mem::swap(&mut x0, &mut x2);
            std::mem::swap(&mut y0, &mut y2);
            winding = -1;
        }
        if ((y0 + 32) >> 6) == ((y2 + 32) >> 6) {
            return false; // zero-height quad
        }

        let dx = ((x1 << 1) - x0 - x2) >> 2;
        let dy = ((y1 << 1) - y0 - y2) >> 2;
        let mut shift = diff_to_shift(dx, dy, shift_in);
        if shift == 0 {
            shift = 1;
        } else if shift > 6 {
            shift = 6;
        }

        self.winding = winding;
        self.kind = Kind::Quad;
        self.curve_count = 1i32 << shift;
        self.curve_shift = shift - 1;

        let a_x = (x0 - x1 - x1 + x2) << 9; // half real value
        let b_x = (x1 - x0) << 10;
        self.qx = x0 << 10;
        self.qdx = b_x + (a_x >> shift);
        self.qddx = a_x >> (shift - 1);
        let a_y = (y0 - y1 - y1 + y2) << 9;
        let b_y = (y1 - y0) << 10;
        self.qy = y0 << 10;
        self.qdy = b_y + (a_y >> shift);
        self.qddy = a_y >> (shift - 1);
        self.qlast_x = x2 << 10;
        self.qlast_y = y2 << 10;
        true
    }

    /// SkAnalyticQuadraticEdge::updateQuadratic
    fn update_quadratic(&mut self) -> bool {
        let mut success = false;
        let mut count = self.curve_count;
        let mut oldx = self.qx;
        let mut oldy = self.qy;
        let mut dx = self.qdx;
        let mut dy = self.qdy;
        let (mut newx, mut newy, mut new_snapped_x, mut new_snapped_y) = (0, 0, 0, 0);
        let shift = self.curve_shift;

        loop {
            let slope;
            count -= 1;
            if count > 0 {
                newx = oldx + (dx >> shift);
                newy = oldy + (dy >> shift);
                if (dy >> shift).wrapping_abs() >= SK_FIXED1 * 2
                    && (((dy.wrapping_abs() as i64) << 6) > dx.wrapping_abs() as i64)
                {
                    // snap mid-curve y to integers
                    let diff_y = (newy - self.snapped_y) >> 10;
                    slope = if diff_y != 0 {
                        quick_div((newx - self.snapped_x) >> 10, diff_y)
                    } else { SK_MAX_S32 };
                    new_snapped_y = self.qlast_y.min((newy + SK_FIXED1 / 2) & !0xFFFF);
                    new_snapped_x = newx - sk_fixed_mul(slope, newy - new_snapped_y);
                } else {
                    new_snapped_y = self.qlast_y.min(snap_y(newy));
                    new_snapped_x = newx;
                    let diff_y = (new_snapped_y - self.snapped_y) >> 10;
                    slope = if diff_y != 0 {
                        quick_div((newx - self.snapped_x) >> 10, diff_y)
                    } else { SK_MAX_S32 };
                }
                dx += self.qddx;
                dy += self.qddy;
            } else {
                newx = self.qlast_x;
                newy = self.qlast_y;
                new_snapped_y = newy;
                new_snapped_x = newx;
                let diff_y = (newy - self.snapped_y) >> 10;
                slope = if diff_y != 0 {
                    quick_div((newx - self.snapped_x) >> 10, diff_y)
                } else { SK_MAX_S32 };
            }
            if slope < SK_MAX_S32 {
                success = self.update_line(self.snapped_x, self.snapped_y, new_snapped_x, new_snapped_y, slope);
            }
            oldx = newx;
            oldy = newy;
            if !(count > 0 && !success) {
                break;
            }
        }

        self.qx = newx;
        self.qy = newy;
        self.qdx = dx;
        self.qdy = dy;
        self.snapped_x = new_snapped_x;
        self.snapped_y = new_snapped_y;
        self.curve_count = count;
        success
    }

    /// keepContinuous for quads
    fn keep_continuous(&mut self) {
        self.snapped_x = self.x;
        self.snapped_y = self.y;
    }
}

fn cheap_distance(mut dx: i32, mut dy: i32) -> i32 {
    dx = dx.wrapping_abs();
    dy = dy.wrapping_abs();
    if dx > dy { dx + (dy >> 1) } else { dy + (dx >> 1) }
}

fn diff_to_shift(dx: i32, dy: i32, shift_aa: u32) -> u32 {
    let mut dist = cheap_distance(dx, dy);
    dist = (dist + (1 << (2 + shift_aa))) >> (3 + shift_aa);
    ((32 - dist.leading_zeros() as i32) >> 1) as u32
}

// ------------------------------------------------- conic → quads (SkGeometry)

const MAX_CONIC_TO_QUAD_POW2: u32 = 5;

fn subdivide_w_value(w: f32) -> f32 {
    (0.5f32 + w * 0.5f32).sqrt()
}

#[derive(Clone, Copy)]
struct Conic {
    pts: [(f32, f32); 3],
    w: f32,
}

impl Conic {
    /// SkConic::chop — element-wise f32
    fn chop(&self) -> [Conic; 2] {
        let scale = 1.0f32 / (1.0f32 + self.w);
        let (p0, p1, p2) = (self.pts[0], self.pts[1], self.pts[2]);
        let ws = self.w * scale;
        let t0 = (p0.0 * scale, p0.1 * scale);
        let t1 = (p1.0 * ws, p1.1 * ws);
        let t2 = (p2.0 * scale, p2.1 * scale);
        let np1 = (t0.0 + t1.0, t0.1 + t1.1);
        let np3 = (t1.0 + t2.0, t1.1 + t2.1);
        let np2 = (0.5f32 * t0.0 + t1.0 + 0.5f32 * t2.0, 0.5f32 * t0.1 + t1.1 + 0.5f32 * t2.1);
        let new_w = subdivide_w_value(self.w);
        [
            Conic { pts: [p0, np1, np2], w: new_w },
            Conic { pts: [np2, np3, p2], w: new_w },
        ]
    }

    /// SkConic::computeQuadPOW2(tol) — Floater's error bound halved per level
    fn compute_quad_pow2(&self, tol: f32) -> u32 {
        let a = self.w - 1.0f32;
        let k = a / (4.0f32 * (2.0f32 + a));
        let x = k * (self.pts[0].0 - 2.0f32 * self.pts[1].0 + self.pts[2].0);
        let y = k * (self.pts[0].1 - 2.0f32 * self.pts[1].1 + self.pts[2].1);
        let mut error = (x * x + y * y).sqrt();
        let mut pow2 = 0u32;
        while pow2 < MAX_CONIC_TO_QUAD_POW2 {
            if error <= tol {
                break;
            }
            error *= 0.25f32;
            pow2 += 1;
        }
        pow2
    }

    /// SkConic::chopIntoQuadsPOW2 (the extreme-w pair-of-lines special case
    /// never fires for oval conics, w = √2/2)
    fn chop_into_quads(&self, pow2: u32) -> Vec<(f32, f32)> {
        let mut pts = vec![self.pts[0]];
        subdivide(self, &mut pts, pow2);
        pts
    }
}

fn between(a: f32, b: f32, c: f32) -> bool {
    (a - b) * (c - b) <= 0.0
}

fn subdivide(src: &Conic, pts: &mut Vec<(f32, f32)>, level: u32) {
    if level == 0 {
        pts.push(src.pts[1]);
        pts.push(src.pts[2]);
    } else {
        let mut dst = src.chop();
        let start_y = src.pts[0].1;
        let end_y = src.pts[2].1;
        if between(start_y, src.pts[1].1, end_y) {
            // keep the chopped conics y-monotonic (the scan converter hangs
            // otherwise)
            let mid_y = dst[0].pts[2].1;
            if !between(start_y, mid_y, end_y) {
                let closer_y = if (mid_y - start_y).abs() < (mid_y - end_y).abs() { start_y } else { end_y };
                dst[0].pts[2].1 = closer_y;
                dst[1].pts[0].1 = closer_y;
            }
            if !between(start_y, dst[0].pts[1].1, dst[0].pts[2].1) {
                dst[0].pts[1].1 = start_y;
            }
            if !between(dst[1].pts[0].1, dst[1].pts[1].1, end_y) {
                dst[1].pts[1].1 = end_y;
            }
        }
        subdivide(&dst[0], pts, level - 1);
        subdivide(&dst[1], pts, level - 1);
    }
}

fn is_not_monotonic(a: f32, b: f32, c: f32) -> bool {
    let ab = a - b;
    let mut bc = b - c;
    if ab < 0.0 {
        bc = -bc;
    }
    ab == 0.0 || bc < 0.0
}

fn valid_unit_divide(numer: f32, denom: f32) -> Option<f32> {
    let mut numer = numer;
    let mut denom = denom;
    if numer < 0.0 {
        numer = -numer;
        denom = -denom;
    }
    if denom == 0.0 || numer == 0.0 || numer >= denom {
        return None;
    }
    let r = numer / denom;
    if r > 0.0 && r < 1.0 { Some(r) } else { None }
}

fn chop_quad_at(src: [(f32, f32); 3], t: f32) -> [(f32, f32); 5] {
    let interp = |a: f32, b: f32| a + (b - a) * t;
    let p01 = (interp(src[0].0, src[1].0), interp(src[0].1, src[1].1));
    let p12 = (interp(src[1].0, src[2].0), interp(src[1].1, src[2].1));
    let p012 = (interp(p01.0, p12.0), interp(p01.1, p12.1));
    [src[0], p01, p012, p12, src[2]]
}

/// SkChopQuadAtYExtrema
fn chop_quad_at_y_extrema(src: [(f32, f32); 3]) -> ([(f32, f32); 5], usize) {
    let a = src[0].1;
    let mut b = src[1].1;
    let c = src[2].1;
    if is_not_monotonic(a, b, c) {
        if let Some(t) = valid_unit_divide(a - b, a - b - b + c) {
            let mut dst = chop_quad_at(src, t);
            dst[1].1 = dst[2].1; // flatten_double_quad_extrema
            dst[3].1 = dst[2].1;
            return (dst, 1);
        }
        b = if (a - b).abs() < (b - c).abs() { a } else { c };
    }
    ([src[0], (src[1].0, b), src[2], src[2], src[2]], 0)
}

// ------------------------------------------------------ the alpha formulas

fn trapezoid_to_alpha(l1: i32, l2: i32) -> u8 {
    (((l1 + l2) / 2) >> 8) as u8
}

fn partial_triangle_to_alpha(a: i32, b: i32) -> u8 {
    let area = (a >> 11) * (a >> 11) * (b >> 11);
    ((area >> 8) & 0xFF) as u8
}

/// get_partial_alpha(alpha, fullAlpha) — the SkAlpha×SkAlpha form
fn partial_alpha_mul(alpha: u8, full_alpha: u8) -> u8 {
    (((alpha as i32) * (full_alpha as i32)) >> 8) as u8
}

/// get_partial_alpha(alpha, partialHeight) — the SkAlpha×SkFixed form
fn partial_alpha_height(alpha: u8, partial_height: i32) -> u8 {
    (((alpha as i64) * (partial_height as i64) + (1 << 15)) >> 16) as u8
}

/// fixed_to_alpha — SK_Fixed1 maps to 255, not 256
fn fixed_to_alpha(f: i32) -> u8 {
    partial_alpha_height(0xFF, f)
}

fn fixed_floor(v: i32) -> i32 {
    v >> 16
}
fn fixed_ceil_int(v: i32) -> i32 {
    (v + SK_FIXED1 - 1) >> 16
}
fn fixed_ceil(v: i32) -> i32 {
    (v + SK_FIXED1 - 1) & !(SK_FIXED1 - 1)
}
fn fixed_floor_fixed(v: i32) -> i32 {
    v & !(SK_FIXED1 - 1)
}

// ------------------------------------------------------------ the coverage

/// Accumulator with the two write semantics the blitters use: additive
/// (blitAntiH paths — clamp at 0xFF) and direct set (the real blitter's
/// blitV/blitRect/blitAntiRect/blitAntiH-array paths)
struct Coverage {
    w: i32,
    left: i32,
    top: i32,
    a: Vec<u8>,
}

impl Coverage {
    fn new(w: i32, h: i32, left: i32, top: i32) -> Self {
        Coverage { w: w.max(1), left, top, a: vec![0u8; (w.max(1) as usize) * (h.max(1) as usize)] }
    }
    #[inline]
    fn index(&self, x: i32, y: i32) -> Option<usize> {
        let (x, y) = (x - self.left, y - self.top);
        if x < 0 || y < 0 || x >= self.w {
            return None;
        }
        let h = (self.a.len() / self.w as usize) as i32;
        if y >= h {
            return None;
        }
        Some((y * self.w + x) as usize)
    }
    #[inline]
    fn add(&mut self, x: i32, y: i32, alpha: u8) {
        if let Some(i) = self.index(x, y) {
            self.a[i] = self.a[i].saturating_add(alpha).min(0xFF);
        }
    }
    #[inline]
    fn set(&mut self, x: i32, y: i32, alpha: u8) {
        if let Some(i) = self.index(x, y) {
            self.a[i] = alpha;
        }
    }
}

/// compute_alpha_above_line — region ABOVE the line (l,y)-(r,y+1) covered;
/// alphas[0] is the pixel containing l (l < SK_Fixed1, l ≤ r)
fn compute_alpha_above_line(alphas: &mut [u8], l: i32, r: i32, d_y: i32, full_alpha: u8) {
    let rc = fixed_ceil_int(r);
    if rc == 0 {
        // nothing
    } else if rc == 1 {
        alphas[0] = partial_alpha_mul((((rc << 17) - l - r) >> 9) as u8, full_alpha);
    } else {
        let first = SK_FIXED1 - l;
        let last = r - ((rc - 1) << 16);
        let first_h = sk_fixed_mul(first, d_y);
        alphas[0] = (sk_fixed_mul(first, first_h) >> 9) as u8;
        let mut alpha16 = first_h.saturating_add(d_y >> 1);
        for a in alphas.iter_mut().take((rc - 1) as usize).skip(1) {
            *a = (alpha16 >> 8) as u8;
            alpha16 = alpha16.saturating_add(d_y);
        }
        if let Some(last_slot) = alphas.get_mut((rc - 1) as usize) {
            *last_slot = full_alpha.wrapping_sub(partial_triangle_to_alpha(last, d_y));
        }
    }
}

/// compute_alpha_below_line — region BELOW the line covered
fn compute_alpha_below_line(alphas: &mut [u8], l: i32, r: i32, d_y: i32, full_alpha: u8) {
    let rc = fixed_ceil_int(r);
    if rc == 0 {
        // nothing
    } else if rc == 1 {
        alphas[0] = partial_alpha_mul(trapezoid_to_alpha(l, r), full_alpha);
    } else {
        let first = SK_FIXED1 - l;
        let last = r - ((rc - 1) << 16);
        let last_h = sk_fixed_mul(last, d_y);
        if let Some(slot) = alphas.get_mut((rc - 1) as usize) {
            *slot = (sk_fixed_mul(last, last_h) >> 9) as u8;
        }
        let mut alpha16 = last_h.saturating_add(d_y >> 1);
        for i in (1..(rc - 1) as usize).rev() {
            if let Some(slot) = alphas.get_mut(i) {
                *slot = ((alpha16 >> 8) & 0xFF) as u8;
                alpha16 = alpha16.saturating_add(d_y);
            }
        }
        if let Some(slot) = alphas.get_mut(0) {
            *slot = full_alpha.wrapping_sub(partial_triangle_to_alpha(first, d_y));
        }
    }
}

// The blit helpers mirror the C's maskRow/non-mask branches exactly:
//   single: full-height → set (mask assignment / blitV); partial → add the
//   fullAlpha-scaled value. two: maskRow adds the as-computed pair raw;
//   non-mask full → blitAntiH2 sets; non-mask partial → adds the SCALED
//   pair (the call site bakes fullAlpha into one of the two — Skia scales
//   both here regardless). full: mask/partial add raw, non-mask full sets.

fn blit_single_alpha(cov: &mut Coverage, y: i32, x: i32, alpha: u8, full_alpha: u8, use_mask: bool) {
    if full_alpha == 0xFF {
        cov.set(x, y, alpha);
    } else {
        cov.add(x, y, partial_alpha_mul(alpha, full_alpha));
    }
}

fn blit_two_alphas(cov: &mut Coverage, y: i32, x: i32, a1: u8, a2: u8, full_alpha: u8, use_mask: bool) {
    if use_mask {
        cov.add(x, y, a1);
        cov.add(x + 1, y, a2);
    } else if full_alpha == 0xFF {
        cov.set(x, y, a1);
        cov.set(x + 1, y, a2);
    } else {
        cov.add(x, y, partial_alpha_mul(a1, full_alpha));
        cov.add(x + 1, y, partial_alpha_mul(a2, full_alpha));
    }
}

fn blit_full_alpha(cov: &mut Coverage, y: i32, x: i32, len: i32, full_alpha: u8, use_mask: bool) {
    for i in 0..len {
        if use_mask || full_alpha != 0xFF {
            cov.add(x + i, y, full_alpha);
        } else {
            cov.set(x + i, y, full_alpha);
        }
    }
}

/// blit_aaa_trapezoid_row — a trapezoid against possibly-vertical edges:
/// alphas[] start at fullAlpha, subtract the below-line tail on the left and
/// the above-line tail on the right (the excluded triangles B and C)
#[allow(clippy::too_many_arguments)]
fn blit_aaa_trapezoid_row(
    cov: &mut Coverage,
    y: i32,
    ul: i32,
    ur: i32,
    ll: i32,
    lr: i32,
    l_dy: i32,
    r_dy: i32,
    full_alpha: u8,
    use_mask: bool,
) {
    let l = fixed_floor(ul);
    let r = fixed_ceil_int(lr);
    let len = r - l;
    if len <= 0 {
        return;
    }
    if len == 1 {
        let alpha = trapezoid_to_alpha(ur - ul, lr - ll);
        blit_single_alpha(cov, y, l, alpha, full_alpha, use_mask);
        return;
    }
    let len = len as usize;
    let mut alphas = vec![full_alpha; len];

    // the two tails use THEIR OWN pixel bases (uL = floor(ul),
    // uR = floor(ur)) — temp[j] is pixel (base+j)'s excluded alpha and the
    // subtraction walks absolute pixel i (Skia's tempAlphas + uX − L trick)
    let u_l = fixed_floor(ul); // == l
    let l_l = fixed_ceil_int(ll);
    if u_l + 2 == l_l {
        // two triangles spanning exactly two pixels
        let first = (u_l << 16) + SK_FIXED1 - ul;
        let second = ll - ul - first;
        let a1 = full_alpha.wrapping_sub(partial_triangle_to_alpha(first, l_dy));
        let a2 = partial_triangle_to_alpha(second, l_dy);
        if len > 0 {
            alphas[0] = alphas[0].saturating_sub(a1);
        }
        if len > 1 {
            alphas[1] = alphas[1].saturating_sub(a2);
        }
    } else {
        let n = (l_l - u_l).max(1) as usize + 1;
        let mut temp = vec![0u8; n];
        compute_alpha_below_line(&mut temp, ul - (u_l << 16), ll - (u_l << 16), l_dy, full_alpha);
        for i in u_l..l_l {
            let j = (i - u_l) as usize;
            if let Some(slot) = alphas.get_mut((i - l) as usize) {
                *slot = slot.saturating_sub(temp[j]);
            }
        }
    }

    let u_r = fixed_floor(ur);
    let l_r = fixed_ceil_int(lr);
    if u_r + 2 == l_r {
        let first = (u_r << 16) + SK_FIXED1 - ur;
        let second = lr - ur - first;
        let a1 = partial_triangle_to_alpha(first, r_dy);
        let a2 = full_alpha.wrapping_sub(partial_triangle_to_alpha(second, r_dy));
        if (u_r - l) as usize + 1 < len {
            let i0 = (u_r - l) as usize;
            alphas[i0] = alphas[i0].saturating_sub(a1);
            alphas[i0 + 1] = alphas[i0 + 1].saturating_sub(a2);
        }
    } else {
        let n = (l_r - u_r).max(1) as usize + 1;
        let mut temp = vec![0u8; n];
        compute_alpha_above_line(&mut temp, ur - (u_r << 16), lr - (u_r << 16), r_dy, full_alpha);
        for i in u_r..l_r {
            let j = (i - u_r) as usize;
            if let Some(slot) = alphas.get_mut((i - l) as usize) {
                *slot = slot.saturating_sub(temp[j]);
            }
        }
    }

    for (i, &a) in alphas.iter().enumerate() {
        if use_mask || full_alpha != 0xFF {
            cov.add(l + i as i32, y, a);
        } else {
            cov.set(l + i as i32, y, a);
        }
    }
}

/// blit_trapezoid_row — one pixel row of the strip between the left line
/// (ul→ll) and the right line (ur→lr)
#[allow(clippy::too_many_arguments)]
fn blit_trapezoid_row(
    cov: &mut Coverage,
    y: i32,
    ul: i32,
    ur: i32,
    ll: i32,
    lr: i32,
    l_dy: i32,
    r_dy: i32,
    full_alpha: u8,
    use_mask: bool,
) {
    debug_assert!(l_dy >= 0 && r_dy >= 0);
    if ul > ur {
        return;
    }
    let (mut ll, mut lr) = (ll, lr);
    if ll > lr {
        // edge cross from precision loss — coarse intersection
        let (mut l1, mut r1) = (ul, ll);
        let (mut l2, mut r2) = (ur, lr);
        if l1 > r1 {
            std::mem::swap(&mut l1, &mut r1);
        }
        if l2 > r2 {
            std::mem::swap(&mut l2, &mut r2);
        }
        ll = (l1.max(l2) + r1.min(r2)) / 2;
        lr = ll;
    }
    if ul == ur && ll == lr {
        return; // empty trapezoid
    }
    // exclusion by the two lines; swapping within a line is harmless
    let (ul, ll) = if ul > ll { (ll, ul) } else { (ul, ll) };
    let (ur, lr) = if ur > lr { (lr, ur) } else { (ur, lr) };

    let join_left = fixed_ceil(ll);
    let join_rite = fixed_floor_fixed(ur);
    if join_left <= join_rite {
        if ul < join_left {
            let len = fixed_ceil_int(join_left - ul);
            if len == 1 {
                let alpha = trapezoid_to_alpha(join_left - ul, join_left - ll);
                blit_single_alpha(cov, y, ul >> 16, alpha, full_alpha, use_mask);
            } else if len == 2 {
                let first = join_left - SK_FIXED1 - ul;
                let second = ll - ul - first;
                let a1 = partial_triangle_to_alpha(first, l_dy);
                let a2 = full_alpha.wrapping_sub(partial_triangle_to_alpha(second, l_dy));
                blit_two_alphas(cov, y, ul >> 16, a1, a2, full_alpha, use_mask);
            } else {
                blit_aaa_trapezoid_row(cov, y, ul, join_left, ll, join_left, l_dy, SK_MAX_S32, full_alpha, use_mask);
            }
        }
        if join_left < join_rite {
            blit_full_alpha(cov, y, fixed_floor(join_left), fixed_floor(join_rite - join_left), full_alpha, use_mask);
        }
        if lr > join_rite {
            let len = fixed_ceil_int(lr - join_rite);
            if len == 1 {
                let alpha = trapezoid_to_alpha(ur - join_rite, lr - join_rite);
                blit_single_alpha(cov, y, join_rite >> 16, alpha, full_alpha, use_mask);
            } else if len == 2 {
                let first = join_rite + SK_FIXED1 - ur;
                let second = lr - ur - first;
                let a1 = full_alpha.wrapping_sub(partial_triangle_to_alpha(first, r_dy));
                let a2 = partial_triangle_to_alpha(second, r_dy);
                blit_two_alphas(cov, y, join_rite >> 16, a1, a2, full_alpha, use_mask);
            } else {
                blit_aaa_trapezoid_row(cov, y, join_rite, ur, join_rite, lr, SK_MAX_S32, r_dy, full_alpha, use_mask);
            }
        }
    } else {
        blit_aaa_trapezoid_row(cov, y, ul, ur, ll, lr, l_dy, r_dy, full_alpha, use_mask);
    }
}

// -------------------------------------------------------- the convex walk

/// aaa_walk_convex_edges — the 3-stage flow (partial top row, full middle
/// rows, partial bottom row) with X snapped to 1/16 px and smooth-jump
/// checks. Edges are the sorted list; the walk keeps a left/rite/curr
/// triple that mirrors Skia's dlink traversal (curr only moves forward).
#[allow(clippy::too_many_arguments)]
fn aaa_walk_convex_edges(
    edges: &mut [AEdge],
    cov: &mut Coverage,
    start_y: i32,
    stop_y: i32,
    left_bound: i32,
    rite_bound: i32,
    use_mask: bool,
) {
    let n = edges.len();
    if n < 2 {
        return;
    }
    let mut left_i = 0usize;
    let mut rite_i = 1usize;
    let mut curr_i = 2usize;

    let mut y = edges[left_i].upper_y.max(edges[rite_i].upper_y);
    let _ = start_y;

    'walk: loop {
        while edges[left_i].lower_y <= y {
            if !edges[left_i].update(y) {
                if curr_i >= n || fixed_floor(edges[curr_i].upper_y) >= stop_y {
                    break 'walk;
                }
                left_i = curr_i;
                curr_i += 1;
            }
        }
        while edges[rite_i].lower_y <= y {
            if !edges[rite_i].update(y) {
                if curr_i >= n || fixed_floor(edges[curr_i].upper_y) >= stop_y {
                    break 'walk;
                }
                rite_i = curr_i;
                curr_i += 1;
            }
        }

        if fixed_floor(y) >= stop_y {
            break;
        }

        edges[left_i].go_y(y);
        edges[rite_i].go_y(y);

        if edges[left_i].x > edges[rite_i].x
            || (edges[left_i].x == edges[rite_i].x && edges[left_i].dx > edges[rite_i].dx)
        {
            std::mem::swap(&mut left_i, &mut rite_i);
        }

        let mut local_bot_fixed = edges[left_i].lower_y.min(edges[rite_i].lower_y);
        if is_smooth_enough(edges, left_i, rite_i, curr_i, stop_y) {
            local_bot_fixed = fixed_ceil(local_bot_fixed);
        }
        local_bot_fixed = local_bot_fixed.min(stop_y << 16);

        let mut left = left_bound.max(edges[left_i].x);
        let d_left = edges[left_i].dx;
        let mut rite = rite_bound.min(edges[rite_i].x);
        let d_rite = edges[rite_i].dx;

        if d_left == 0 && d_rite == 0 {
            // both edges vertical — the rectangle fast path (blitAntiRect /
            // blitV semantics: SET)
            let full_left = fixed_ceil_int(left);
            let full_rite = fixed_floor(rite);
            let partial_left = (full_left << 16) - left;
            let partial_rite = rite - (full_rite << 16);
            let full_top = fixed_ceil_int(y);
            let full_bot = fixed_floor(local_bot_fixed);
            let mut partial_top = (full_top << 16) - y;
            let mut partial_bot = local_bot_fixed - (full_bot << 16);
            if full_top > full_bot {
                partial_top -= SK_FIXED1 - partial_bot;
                partial_bot = 0;
            }
            if full_rite >= full_left {
                if partial_top > 0 {
                    if partial_left > 0 {
                        cov.add(full_left - 1, full_top - 1, fixed_to_alpha(sk_fixed_mul(partial_top, partial_left)));
                    }
                    for i in 0..(full_rite - full_left) {
                        cov.add(full_left + i, full_top - 1, fixed_to_alpha(partial_top));
                    }
                    if partial_rite > 0 {
                        cov.add(full_rite, full_top - 1, fixed_to_alpha(sk_fixed_mul(partial_top, partial_rite)));
                    }
                }
                if full_bot > full_top
                    && (full_rite > full_left || fixed_to_alpha(partial_left) > 0 || fixed_to_alpha(partial_rite) > 0)
                {
                    let la = fixed_to_alpha(partial_left);
                    let ra = fixed_to_alpha(partial_rite);
                    for row in full_top..full_bot {
                        cov.set(full_left - 1, row, la);
                        for i in 0..(full_rite - full_left) {
                            cov.set(full_left + i, row, 0xFF);
                        }
                        cov.set(full_rite, row, ra);
                    }
                }
                if partial_bot > 0 {
                    if partial_left > 0 {
                        cov.add(full_left - 1, full_bot, fixed_to_alpha(sk_fixed_mul(partial_bot, partial_left)));
                    }
                    for i in 0..(full_rite - full_left) {
                        cov.add(full_left + i, full_bot, fixed_to_alpha(partial_bot));
                    }
                    if partial_rite > 0 {
                        cov.add(full_rite, full_bot, fixed_to_alpha(sk_fixed_mul(partial_bot, partial_rite)));
                    }
                }
            } else {
                // both edges within one pixel column
                let width = rite - left;
                if width > 0 {
                    if partial_top > 0 {
                        cov.add(full_left - 1, full_top - 1, fixed_to_alpha(sk_fixed_mul(partial_top, width)));
                    }
                    if full_bot > full_top {
                        let a = fixed_to_alpha(width);
                        for row in full_top..full_bot {
                            cov.set(full_left - 1, row, a);
                        }
                    }
                    if partial_bot > 0 {
                        cov.add(full_left - 1, full_bot, fixed_to_alpha(sk_fixed_mul(partial_bot, width)));
                    }
                }
            }
            y = local_bot_fixed;
        } else {
            const SNAP_DIGIT: i32 = SK_FIXED1 >> 4;
            const SNAP_HALF: i32 = SNAP_DIGIT >> 1;
            const SNAP_MASK: i32 = !(SNAP_DIGIT - 1);
            left += SNAP_HALF;
            rite += SNAP_HALF;

            let mut count_rows = fixed_ceil_int(local_bot_fixed) - fixed_floor(y);

            if count_rows > 1 {
                if y & 0xFFFF_0000u32 as i32 != y {
                    // partial row on the top
                    count_rows -= 1;
                    let next_y = fixed_ceil(y + 1);
                    let d_y = next_y - y;
                    let next_left = left + sk_fixed_mul(d_left, d_y);
                    let next_rite = rite + sk_fixed_mul(d_rite, d_y);
                    blit_trapezoid_row(
                        cov, y >> 16,
                        left & SNAP_MASK, rite & SNAP_MASK,
                        next_left & SNAP_MASK, next_rite & SNAP_MASK,
                        edges[left_i].dy, edges[rite_i].dy,
                        partial_alpha_height(0xFF, d_y),
                        use_mask,
                    );
                    left = next_left;
                    rite = next_rite;
                    y = next_y;
                }
                while count_rows > 1 {
                    // full rows in the middle
                    count_rows -= 1;
                    let next_y = y + SK_FIXED1;
                    let next_left = left + d_left;
                    let next_rite = rite + d_rite;
                    blit_trapezoid_row(
                        cov, y >> 16,
                        left & SNAP_MASK, rite & SNAP_MASK,
                        next_left & SNAP_MASK, next_rite & SNAP_MASK,
                        edges[left_i].dy, edges[rite_i].dy,
                        0xFF,
                        use_mask,
                    );
                    left = next_left;
                    rite = next_rite;
                    y = next_y;
                }
            }

            // partial row on the bottom
            let d_y = local_bot_fixed - y;
            let next_left = (left + sk_fixed_mul(d_left, d_y)).max(left_bound + SNAP_HALF);
            let next_rite = (rite + sk_fixed_mul(d_rite, d_y)).min(rite_bound + SNAP_HALF);
            blit_trapezoid_row(
                cov, y >> 16,
                left & SNAP_MASK, rite & SNAP_MASK,
                next_left & SNAP_MASK, next_rite & SNAP_MASK,
                edges[left_i].dy, edges[rite_i].dy,
                partial_alpha_height(0xFF, d_y),
                use_mask,
            );
            left = next_left;
            rite = next_rite;
            y = local_bot_fixed;
            left -= SNAP_HALF;
            rite -= SNAP_HALF;
        }

        edges[left_i].x = left;
        edges[rite_i].x = rite;
        edges[left_i].y = y;
        edges[rite_i].y = y;
    }
}


/// is_smooth_enough(leftE, riteE, currE, stop_y) — the recursive driver
fn is_smooth_enough(edges: &[AEdge], left_i: usize, rite_i: usize, curr_i: usize, stop_y: i32) -> bool {
    if curr_i >= edges.len() || edges[curr_i].upper_y >= (stop_y << 16) {
        return false;
    }
    if edges[left_i].lower_y + SK_FIXED1 < edges[rite_i].lower_y {
        // only leftE changing
        return smooth_pair(edges, left_i, curr_i, stop_y);
    } else if edges[left_i].lower_y > edges[rite_i].lower_y + SK_FIXED1 {
        // only riteE changing
        return smooth_pair(edges, rite_i, curr_i, stop_y);
    }
    // both changing: find the second next edge
    let next_curr_i = curr_i + 1;
    if next_curr_i >= edges.len() || edges[next_curr_i].upper_y >= (stop_y << 16) {
        return false;
    }
    // ensure currE is the next left edge and nextCurrE the next right edge
    let (curr, next_curr) = if edges[next_curr_i].upper_x < edges[curr_i].upper_x {
        (next_curr_i, curr_i)
    } else {
        (curr_i, next_curr_i)
    };
    smooth_pair(edges, left_i, curr, stop_y) && smooth_pair(edges, rite_i, next_curr, stop_y)
}

/// is_smooth_enough(thisEdge, nextEdge, stop_y) — the base pair check
fn smooth_pair(edges: &[AEdge], this_i: usize, next_i: usize, _stop_y: i32) -> bool {
    let e = &edges[this_i];
    if e.curve_count > 0 {
        // quad: first differences dominate the second
        e.qdx.wrapping_abs() >> 1 >= e.qddx.wrapping_abs()
            && e.qdy.wrapping_abs() >> 1 >= e.qddy.wrapping_abs()
            && (e.qdy - e.qddy) >> e.curve_shift >= SK_FIXED1
    } else {
        // line: DDx small and Dy large
        let nx = &edges[next_i];
        e.dx.wrapping_sub(nx.dx).wrapping_abs() <= SK_FIXED1 && nx.lower_y - nx.upper_y >= SK_FIXED1
    }
}

// ------------------------------------------------------------- public API

/// The AAA flow for a convex edge list: sort, compute ir from the PATH
/// bounds (f32 roundOut ∩ the canvas clip), pick the mask-vs-RLE mode by
/// Skia's CanHandleRect, run the convex walker.
fn aaa_run(mut edges: Vec<AEdge>, path_bounds: (f32, f32, f32, f32), cw: i32, ch: i32) -> Vec<u8> {
    if edges.len() < 2 {
        return Vec::new();
    }
    // sort_edges — compare (fUpperY, fX, fDX); stable to keep builder order
    // on exact ties (Skia's quicksort is insertion-sorted for tiny lists)
    edges.sort_by(|a, b| a.upper_y.cmp(&b.upper_y).then(a.x.cmp(&b.x)).then(a.dx.cmp(&b.dx)));

    // ir = roundOut(path bounds) ∩ canvas
    let pl = path_bounds.0.floor() as i32;
    let pt = path_bounds.1.floor() as i32;
    let pr = path_bounds.2.ceil() as i32;
    let pb = path_bounds.3.ceil() as i32;
    let ir_l = pl.max(0);
    let ir_t = pt.max(0);
    let ir_r = pr.min(cw);
    let ir_b = pb.min(ch);
    if ir_r <= ir_l || ir_b <= ir_t {
        return Vec::new();
    }
    // MaskAdditiveBlitter::CanHandleRect
    let ir_w = ir_r - ir_l;
    let ir_h = ir_b - ir_t;
    let use_mask = ir_w <= 32 && ((ir_w + 3) & !3) as i64 * ir_h as i64 <= 1024;

    let mut cov = Coverage::new(ir_w, ir_h, ir_l, ir_t);
    let mut left_bound = ir_l << 16;
    let mut rite_bound = ir_r << 16;
    if use_mask {
        // with the mask blitter, bounds clamp to the (already-roundOut) ir
        left_bound = left_bound.max(pl.max(0) << 16);
        rite_bound = rite_bound.min(pr.min(cw) << 16);
    }
    aaa_walk_convex_edges(&mut edges, &mut cov, ir_t, ir_b, left_bound, rite_bound, use_mask);
    cov.a
}

/// Coverage of a convex polygon (device-space f32 points, any winding) over
/// the canvas rect [0,w)×[0,h). Returns bytes in a (roundOut∩clip)-sized
/// row-major buffer together with its origin and width.
pub fn aaa_polygon_coverage(
    poly: &[(f32, f32)],
    w: i32,
    h: i32,
) -> (Vec<u8>, i32, i32, i32) {
    let mut min_x = f32::MAX;
    let mut min_y = f32::MAX;
    let mut max_x = f32::MIN;
    let mut max_y = f32::MIN;
    for &(x, y) in poly {
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
    }
    let mut edges = Vec::new();
    for i in 0..poly.len() {
        let a = poly[i];
        let b = poly[(i + 1) % poly.len()];
        if let Some(e) = AEdge::set_line(a, b) {
            edges.push(e);
        }
    }
    let buf = aaa_run(edges, (min_x, min_y, max_x, max_y), w, h);
    let l = (min_x.floor() as i32).max(0);
    let t = (min_y.floor() as i32).max(0);
    let bw = ((max_x.ceil() as i32).min(w)) - l;
    (buf, l, t, bw.max(0))
}

/// The oval path a full-circle ctx.ellipse (start 0, ccw=false) builds:
/// SkPathBuilder::arcTo routes it to addOval(oval, CW, startIndex 1) — four
/// 90° conics from (right, centre) with RECT-CORNER control points, weight
/// √2/2 (set_as_oval + SkPath_OvalPointIterator/RectPointIterator), centre
/// derived as (l+r)·0.5 in f32. Then conic→quads at tol 0.25, y-extrema
/// chops, and the AAA flow. Same return shape as aaa_polygon_coverage.
pub fn aaa_oval_coverage(cx: f32, cy: f32, rx: f32, ry: f32, w: i32, h: i32) -> (Vec<u8>, i32, i32, i32) {
    let w2 = std::f32::consts::SQRT_2 / 2.0; // SK_ScalarRoot2Over2
    let (l, t, r, b) = (cx - rx, cy - ry, cx + rx, cy + ry);
    let ccx = (l + r) * 0.5f32; // SkRect::centerX
    let ccy = (t + b) * 0.5f32;
    // oval pts: 0 (cx,top) 1 (right,cy) 2 (cx,bottom) 3 (left,cy);
    // rect corners: 0 (l,t) 1 (r,t) 2 (r,b) 3 (l,b); CW from oval[1]/rect[1]
    let conics = [
        Conic { pts: [(r, ccy), (r, b), (ccx, b)], w: w2 },
        Conic { pts: [(ccx, b), (l, b), (l, ccy)], w: w2 },
        Conic { pts: [(l, ccy), (l, t), (ccx, t)], w: w2 },
        Conic { pts: [(ccx, t), (r, t), (r, ccy)], w: w2 },
    ];
    let mut edges = Vec::new();
    for c in &conics {
        let pow2 = c.compute_quad_pow2(0.25);
        let pts = c.chop_into_quads(pow2);
        let quads = pts.len() / 2;
        for q in 0..quads {
            let quad = [pts[2 * q], pts[2 * q + 1], pts[2 * q + 2]];
            let (chopped, nchop) = chop_quad_at_y_extrema(quad);
            for k in 0..=nchop {
                let pts3 = [chopped[2 * k], chopped[2 * k + 1], chopped[2 * k + 2]];
                if let Some(e) = AEdge::set_quadratic(pts3) {
                    edges.push(e);
                }
            }
        }
    }
    let buf = aaa_run(edges, (l, t, r, b), w, h);
    let il = (l.floor() as i32).max(0);
    let it = (t.floor() as i32).max(0);
    let bw = ((r.ceil() as i32).min(w)) - il;
    (buf, il, it, bw.max(0))
}
