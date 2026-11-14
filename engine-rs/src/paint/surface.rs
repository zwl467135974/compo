//! The paint engine's target surfaces: straight RGBA8 layer rasters (the
//! engine-rs `Buf` model) and grayscale selection masks.
//!
//! T6 scope decision (docs/paint-port-checklist.zh-CN.md): compo's layer
//! rasters are RGBA8 (`Buf = Vec<u8>`, w·h·4), so the paint composite
//! targets RGBA8 only — the spec's multi-format `Surface` collapses here.
//! Pixels quantise through the house `ties_even_u8`; regions convert
//! u8 ↔ f32 (0..1) at the boundary so the stroke buffer stays f32.

/// Straight RGBA8 raster (`buf.len() == (w·h)·4`).
#[derive(Clone, Debug)]
pub struct Surface {
    pub w: i32,
    pub h: i32,
    pub buf: Vec<u8>,
}

impl Surface {
    pub fn new(w: i32, h: i32) -> Self {
        Self { w, h, buf: vec![0; (w as usize) * (h as usize) * 4] }
    }

    #[inline]
    fn idx(&self, x: i32, y: i32) -> usize {
        ((y as usize) * self.w as usize + x as usize) * 4
    }

    /// The pixel as straight RGBA f32 in 0..1.
    pub fn pixel(&self, x: i32, y: i32) -> [f32; 4] {
        let i = self.idx(x, y);
        [f32::from(self.buf[i]) / 255.0, f32::from(self.buf[i + 1]) / 255.0, f32::from(self.buf[i + 2]) / 255.0, f32::from(self.buf[i + 3]) / 255.0]
    }

    /// Alias of [`pixel`](Self::pixel) (the spec's rgba()).
    pub fn rgba(&self, x: i32, y: i32) -> [f32; 4] {
        self.pixel(x, y)
    }

    /// Fill `rect` with a straight RGBA colour (f32 0..1), quantised through
    /// the house `ties_even_u8`.
    pub fn fill_rect(&mut self, rect: crate::paint::Rect, color: &[f32; 4]) {
        let q = crate::ties_even_u8;
        for y in rect.y0.max(0)..rect.y1.min(self.h) {
            for x in rect.x0.max(0)..rect.x1.min(self.w) {
                let i = self.idx(x, y);
                self.buf[i] = q(color[0] * 255.0);
                self.buf[i + 1] = q(color[1] * 255.0);
                self.buf[i + 2] = q(color[2] * 255.0);
                self.buf[i + 3] = q(color[3] * 255.0);
            }
        }
    }

    /// Read `rect` into `out` as rows of straight RGBA f32 (0..1), for the
    /// composite to work in. Pixels past the surface's bounds read as
    /// transparent (the paint plane extends beyond the document; dabs may
    /// paint there but a read has nothing to return).
    pub fn read_region_into(&self, rect: crate::paint::Rect, out: &mut Vec<f32>) {
        let n = rect.width() as usize * rect.height() as usize * 4;
        out.clear();
        out.resize(n, 0.0);
        let (x0, y0) = (rect.x0.max(0), rect.y0.max(0));
        let (x1, y1) = (rect.x1.min(self.w), rect.y1.min(self.h));
        for y in y0..y1 {
            for x in x0..x1 {
                let i = self.idx(x, y);
                let o = ((y - rect.y0) as usize * rect.width() as usize + (x - rect.x0) as usize) * 4;
                out[o] = f32::from(self.buf[i]) / 255.0;
                out[o + 1] = f32::from(self.buf[i + 1]) / 255.0;
                out[o + 2] = f32::from(self.buf[i + 2]) / 255.0;
                out[o + 3] = f32::from(self.buf[i + 3]) / 255.0;
            }
        }
    }

    /// Write `vals` (rows of straight RGBA f32, as
    /// [`read_region_into`](Self::read_region_into) produces) over `rect`,
    /// quantised through the house `ties_even_u8`.
    pub fn write_region(&mut self, rect: crate::paint::Rect, vals: &[f32]) {
        let q = crate::ties_even_u8;
        // Pixels past the bounds are skipped (the paint plane extends beyond
        // the document; coverage there is real but there is no pixel to
        // write).
        for y in rect.y0.max(0)..rect.y1.min(self.h) {
            for x in rect.x0.max(0)..rect.x1.min(self.w) {
                let o = ((y - rect.y0) as usize * rect.width() as usize + (x - rect.x0) as usize) * 4;
                let i = self.idx(x, y);
                self.buf[i] = q(vals[o] * 255.0);
                self.buf[i + 1] = q(vals[o + 1] * 255.0);
                self.buf[i + 2] = q(vals[o + 2] * 255.0);
                self.buf[i + 3] = q(vals[o + 3] * 255.0);
            }
        }
    }
}

/// Grayscale selection/coverage mask (one f32 0..1 per pixel).
#[derive(Clone, Debug)]
pub struct GraySelection {
    pub w: i32,
    pub h: i32,
    pub buf: Vec<f32>,
}

impl GraySelection {
    pub fn new(w: i32, h: i32) -> Self {
        Self { w, h, buf: vec![0.0; (w as usize) * (h as usize)] }
    }

    pub fn fill_rect(&mut self, rect: crate::paint::Rect, value: &[f32]) {
        for y in rect.y0.max(0)..rect.y1.min(self.h) {
            for x in rect.x0.max(0)..rect.x1.min(self.w) {
                self.buf[(y as usize) * self.w as usize + x as usize] = value[0];
            }
        }
    }

    /// Read one row segment `[x0, x1)` at `y` into `out` (bounds-clamped,
    /// out-of-range = 1.0 — paint everywhere a selection says nothing about).
    pub fn read_row(&self, y: i32, x0: i32, x1: i32, out: &mut [f32]) {
        for (i, x) in (x0..x1).enumerate() {
            let inside = y >= 0 && y < self.h && x >= 0 && x < self.w;
            out[i] = if inside { self.buf[(y as usize) * self.w as usize + x as usize] } else { 1.0 };
        }
    }

    /// The selection value at a pixel (outside = 1.0).
    pub fn sample(&self, x: i32, y: i32) -> f32 {
        if x < 0 || y < 0 || x >= self.w || y >= self.h { 1.0 } else { self.buf[(y as usize) * self.w as usize + x as usize] }
    }

    /// Read `rect` as rows (one value per pixel).
    pub fn read_region(&self, rect: crate::paint::Rect) -> Vec<f32> {
        let mut out = vec![0.0f32; rect.width() as usize * rect.height() as usize];
        let (x0, y0) = (rect.x0.max(0), rect.y0.max(0));
        let (x1, y1) = (rect.x1.min(self.w), rect.y1.min(self.h));
        for y in y0..y1 {
            for x in x0..x1 {
                out[((y - rect.y0) as usize * rect.width() as usize + (x - rect.x0) as usize)] =
                    self.buf[(y as usize) * self.w as usize + x as usize];
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint::Rect;

    #[test]
    fn region_round_trip_quantises_through_the_house_convention() {
        let mut s = Surface::new(8, 4);
        s.fill_rect(Rect::new(0, 0, 8, 4), &[1.0, 0.0, 0.5, 1.0]);
        assert_eq!(s.pixel(3, 1), [1.0, 0.0, 128.0 / 255.0, 1.0], "0.5*255 = 127.5 rounds ties-even to 128");
        let mut out = Vec::new();
        s.read_region_into(Rect::new(2, 1, 6, 3), &mut out);
        assert_eq!(out.len(), 4 * 2 * 4);
        let mut t = Surface::new(8, 4);
        t.write_region(Rect::new(2, 1, 6, 3), &out);
        for y in 1..3 {
            for x in 2..6 {
                assert_eq!(t.pixel(x, y), s.pixel(x, y));
            }
        }
        // A pixel the regions did not cover stays zero.
        assert_eq!(t.pixel(0, 0), [0.0; 4]);
    }
}
