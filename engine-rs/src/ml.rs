//! ML subject-matte core (src/ml-matte-core.ts + editor/src/smart.ts
//! guidedRefine, verbatim). The inference itself goes through the SAME
//! onnxruntime.dll the TS engine loads (ort crate, load-dynamic) —
//! bit-identical kernels by construction.

// ---- guided filter (editor/src/smart.ts) -----------------------------------

/// Box mean over a (2r+1)² square as two running-sum passes; every
/// intermediate lives in a Float32Array (f32 stores, f64 JS math between).
fn box_mean(src: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    let span = (r * 2 + 1) as f32;
    let mut pass = vec![0.0f32; w * h];
    for y in 0..h {
        crate::cancel_checkpoint();
        let row = y * w;
        let mut sum = 0.0f64;
        for x in -(r as i64)..=(r as i64) {
            sum += src[row + (x.max(0) as usize).min(w - 1)] as f64;
        }
        for x in 0..w {
            pass[row + x] = (sum / span as f64) as f32;
            let lo = (x as i64 - r as i64).clamp(0, w as i64 - 1) as usize;
            let hi = (x + r + 1).min(w - 1);
            sum -= src[row + lo] as f64;
            sum += src[row + hi] as f64;
        }
    }
    let mut out = vec![0.0f32; w * h];
    for x in 0..w {
        crate::cancel_checkpoint();
        let mut sum = 0.0f64;
        for y in -(r as i64)..=(r as i64) {
            sum += pass[(y.max(0) as usize).min(h - 1) * w + x] as f64;
        }
        for y in 0..h {
            out[y * w + x] = (sum / span as f64) as f32;
            let lo = (y as i64 - r as i64).clamp(0, h as i64 - 1) as usize;
            let hi = (y + r + 1).min(h - 1);
            sum -= pass[lo * w + x] as f64;
            sum += pass[hi * w + x] as f64;
        }
    }
    out
}

/// Guided filter (He, Sun & Tang): pulls the mask onto the guide's luma
/// edges. epsilon 1e-4, the ML matte's only caller defaults.
pub fn guided_refine(mask: &[u8], d: &[u8], w: usize, h: usize, radius: usize) -> Vec<u8> {
    let n = w * h;
    let epsilon = 1e-4f64;
    let mut guide = vec![0.0f32; n];
    let mut g = vec![0.0f32; n];
    for i in 0..n {
        let j = i * 4;
        guide[i] = ((0.2126 * d[j] as f64 + 0.7152 * d[j + 1] as f64 + 0.0722 * d[j + 2] as f64) / 255.0) as f32;
        g[i] = (mask[i] as f64 / 255.0) as f32;
    }
    let mean_guide = box_mean(&guide, w, h, radius);
    let mean_g = box_mean(&g, w, h, radius);
    let squares: Vec<f32> = (0..n).map(|i| (guide[i] as f64 * guide[i] as f64) as f32).collect();
    let products: Vec<f32> = (0..n).map(|i| (guide[i] as f64 * g[i] as f64) as f32).collect();
    let mean_squares = box_mean(&squares, w, h, radius);
    let mean_products = box_mean(&products, w, h, radius);
    let slope: Vec<f32> = (0..n).map(|i| {
        let variance = mean_squares[i] as f64 - mean_guide[i] as f64 * mean_guide[i] as f64;
        let covariance = mean_products[i] as f64 - mean_guide[i] as f64 * mean_g[i] as f64;
        (covariance / (variance + epsilon)) as f32
    }).collect();
    let offset: Vec<f32> = (0..n).map(|i| {
        (mean_g[i] as f64 - slope[i] as f64 * mean_guide[i] as f64) as f32
    }).collect();
    let mean_slope = box_mean(&slope, w, h, radius);
    let mean_offset = box_mean(&offset, w, h, radius);
    let mut out = vec![0u8; n];
    for i in 0..n {
        let v = mean_slope[i] as f64 * guide[i] as f64 + mean_offset[i] as f64;
        out[i] = (v.max(0.0).min(1.0) * 255.0) as u8; // Math.max/min then ×255 → Uint8Array truncates
    }
    out
}

// ---- pre/post (src/ml-matte-core.ts) ---------------------------------------

pub struct MlModelSpec {
    pub input: usize,
    pub norm_unit: bool, // true: 0..1; false: ImageNet mean/std
    pub post_minmax: bool,
}

pub fn spec_for(id: &str) -> MlModelSpec {
    match id {
        "birefnet_lite" => MlModelSpec { input: 1024, norm_unit: false, post_minmax: false },
        _ => MlModelSpec { input: 320, norm_unit: true, post_minmax: true }, // u2net / u2netp
    }
}

const IMAGENET_MEAN: [f64; 3] = [0.485, 0.456, 0.406];
const IMAGENET_STD: [f64; 3] = [0.229, 0.224, 0.225];

/// Stretch RGBA into CHW f32 at input², normalized per the spec.
pub fn ml_preprocess(rgba: &[u8], w: usize, h: usize, spec: &MlModelSpec) -> Vec<f32> {
    let n = spec.input;
    let px = n * n;
    let mut chw = vec![0.0f32; 3 * px];
    for y in 0..n {
        let sy = ((y as f64 + 0.5) * h as f64) / n as f64 - 0.5;
        let y0 = (sy.floor() as i64).clamp(0, h as i64 - 1) as usize;
        let y1 = (y0 + 1).min(h - 1);
        let fy = sy - y0 as f64;
        for x in 0..n {
            let sx = ((x as f64 + 0.5) * w as f64) / n as f64 - 0.5;
            let x0 = (sx.floor() as i64).clamp(0, w as i64 - 1) as usize;
            let x1 = (x0 + 1).min(w - 1);
            let fx = sx - x0 as f64;
            let i = y * n + x;
            for c in 0..3 {
                let a = rgba[(y0 * w + x0) * 4 + c] as f64;
                let b = rgba[(y0 * w + x1) * 4 + c] as f64;
                let d = rgba[(y1 * w + x0) * 4 + c] as f64;
                let e = rgba[(y1 * w + x1) * 4 + c] as f64;
                let v = ((a * (1.0 - fx) + b * fx) * (1.0 - fy) + (d * (1.0 - fx) + e * fx) * fy) / 255.0;
                chw[c * px + i] = if spec.norm_unit { v } else { (v - IMAGENET_MEAN[c]) / IMAGENET_STD[c] } as f32;
            }
        }
    }
    chw
}

/// Raw model map → matte at the guide's resolution.
pub fn ml_postprocess(raw: &[f32], guide: &[u8], w: usize, h: usize, spec: &MlModelSpec) -> Vec<u8> {
    let n = spec.input;
    let (mut ma, mut mi) = (-f64::INFINITY, f64::INFINITY);
    if spec.post_minmax {
        for &v in raw {
            if (v as f64) > ma { ma = v as f64; }
            if (v as f64) < mi { mi = v as f64; }
        }
    } else {
        mi = 0.0;
        ma = 1.0;
    }
    let span = (ma - mi).max(1e-6);
    let mut coarse = vec![0u8; w * h];
    for y in 0..h {
        let sy = ((y as f64 + 0.5) * n as f64) / h as f64 - 0.5;
        let y0 = (sy.floor() as i64).clamp(0, n as i64 - 1) as usize;
        let y1 = (y0 + 1).min(n - 1);
        let fy = sy - y0 as f64;
        for x in 0..w {
            let sx = ((x as f64 + 0.5) * n as f64) / w as f64 - 0.5;
            let x0 = (sx.floor() as i64).clamp(0, n as i64 - 1) as usize;
            let x1 = (x0 + 1).min(n - 1);
            let fx = sx - x0 as f64;
            let v00 = (raw[y0 * n + x0] as f64 - mi) / span;
            let v10 = (raw[y0 * n + x1] as f64 - mi) / span;
            let v01 = (raw[y1 * n + x0] as f64 - mi) / span;
            let v11 = (raw[y1 * n + x1] as f64 - mi) / span;
            let v = (v00 * (1.0 - fx) + v10 * fx) * (1.0 - fy) + (v01 * (1.0 - fx) + v11 * fx) * fy;
            coarse[y * w + x] = (v * 255.0).round().clamp(0.0, 255.0) as u8; // Math.round
        }
    }
    let radius = ((w.min(h) as f64 / 128.0).round() as usize).clamp(2, 8);
    guided_refine(&coarse, guide, w, h, radius)
}

// ---- face parsing (format v20) ---------------------------------------------
// the 19-class BiSeNet-R18 (models/face-parse-r18.onnx): 512² input,
// ImageNet normalization, argmax over the class logits, nearest-resampled
// to the input resolution. The label ids match FACE_PARSE_CLASSES
// (src/paint/face-parse-core.ts) — verified empirically on the genesis
// photo (the export's label ORDER differs from the dataset doc).

/// Preprocess RGBA8 into [1, 3, s, s] unit-scaled CHW matching `src/ml-parse.ts`.
pub fn face_parse_preprocess(rgba: &[u8], w: usize, h: usize, s: usize) -> Vec<f32> {
    let px = s * s;
    let mut tex = vec![0.0f32; 3 * px];
    for y in 0..s {
        let sy = ((((y as f64 / s as f64) * h as f64) + 0.5).floor() as usize).min(h - 1);
        for x in 0..s {
            let sx = ((((x as f64 / s as f64) * w as f64) + 0.5).floor() as usize).min(w - 1);
            let p = (sy * w + sx) * 4;
            let i = y * s + x;
            tex[i] = (rgba[p] as f64 / 255.0) as f32;
            tex[px + i] = (rgba[p + 1] as f64 / 255.0) as f32;
            tex[2 * px + i] = (rgba[p + 2] as f64 / 255.0) as f32;
        }
    }
    tex
}

/// Raw class logits [1, classes, n, n] → argmax labels, nearest-resampled
/// to the input resolution matching `src/ml-parse.ts`.
pub fn face_parse_labels(raw: &[f32], classes: usize, n: usize, w: usize, h: usize) -> Vec<u8> {
    let px = n * n;
    let mut grid = vec![0u8; px];
    for i in 0..px {
        let mut best = 0u8;
        let mut bv = -f32::INFINITY;
        for c in 0..classes {
            let v = raw[c * px + i];
            if v > bv {
                bv = v;
                best = c as u8;
            }
        }
        grid[i] = best;
    }
    let mut out = vec![0u8; w * h];
    for y in 0..h {
        let gy = ((((y as f64 / h as f64) * n as f64) + 0.5).floor() as usize).min(n - 1);
        for x in 0..w {
            let gx = ((((x as f64 / w as f64) * n as f64) + 0.5).floor() as usize).min(n - 1);
            out[y * w + x] = grid[gy * n + gx];
        }
    }
    out
}
