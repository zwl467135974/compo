// Camera Raw (R4.2) — a verbatim port of src/crt.ts + src/crt-shadows.ts:
// the 763 measured 17³ tables (embedded gz, inflated with miniz_oxide — the
// same crate png already rides), composed into per-settings 33³ LUTs,
// evaluated trilinearly; Shadows as its own region-adaptive pass between
// the stage halves. All arithmetic f64 (JS Number); LUT cells are u8
// (Math.round + clamp stores).

use crate::fail;
use crate::ties_even_u8_f64;
use std::sync::OnceLock;

pub const CRT_SIZE: usize = 17;
pub const CRT_COUNT: usize = 763;
const CELLS: usize = CRT_SIZE * CRT_SIZE * CRT_SIZE; // 4913
const ENTRIES: usize = CELLS * 3; // 14739 bytes per table
pub const CRT_GRID: usize = 33;
const GRID_CELLS: usize = CRT_GRID * CRT_GRID * CRT_GRID;

// index map (CameraRawTables.swift's constants)
const WB_START: usize = 0;
const EXPOSURE_START: usize = 81;
const WHITES_START: usize = 102;
const BLACKS_START: usize = 111;
const SATURATION_START: usize = 120;
const VIBRANCE_START: usize = 129;
const CONTRAST_START: usize = 138;
const HIGHLIGHTS_START: usize = 187;
const MIXER_START: usize = 285;
const CALIBRATION_START: usize = 405;
const PARAMETRIC_START: usize = 435;
const GRADING_START: usize = 455;
const GRADING_LUMA_START: usize = 743;
const BRIGHTNESSES: [f64; 7] = [53.0, 80.0, 104.0, 130.0, 160.0, 190.0, 224.0];
const ADAPTIVE_VALUES: [f64; 7] = [-100.0, -50.0, -25.0, 0.0, 25.0, 50.0, 100.0];

/// One blended lookup: up to 8 (table index, weight) parts.
#[derive(Clone)]
pub(crate) struct CrtStage {
    parts: Vec<(usize, f64)>,
}

fn between(value: f64, low: f64, step: f64, tables: usize) -> (usize, f64) {
    let position = ((value - low) / step).clamp(0.0, tables as f64 - 1.0);
    let index = ((tables - 2) as f64).min(position.floor()) as usize;
    (index, position - index as f64)
}

fn stage(start: usize, value: f64, low: f64, step: f64, count: usize) -> CrtStage {
    let (index, fraction) = between(value, low, step, count);
    CrtStage {
        parts: vec![(start + index, 1.0 - fraction), (start + index + 1, fraction)],
    }
}
fn fifty(start: usize, value: f64) -> CrtStage {
    stage(start, value, -100.0, 50.0, 5)
}

fn bilinear(t: (usize, f64), c: (usize, f64), width: usize, base: usize) -> CrtStage {
    let (row, down) = t;
    let (column, across) = c;
    CrtStage {
        parts: vec![
            (base + row * width + column, (1.0 - down) * (1.0 - across)),
            (base + row * width + column + 1, (1.0 - down) * across),
            (base + (row + 1) * width + column, down * (1.0 - across)),
            (base + (row + 1) * width + column + 1, down * across),
        ],
    }
}

fn between_points_safe(value: f64, points: &[f64]) -> (usize, f64) {
    let v = value.min(points[points.len() - 1]).max(points[0]);
    let mut index = 0usize;
    while index < points.len() - 2 && v > points[index + 1] {
        index += 1;
    }
    (index, (v - points[index]) / (points[index + 1] - points[index]))
}

fn adaptive(start: usize, value: f64, brightness: f64) -> CrtStage {
    bilinear(
        between_points_safe(brightness, &BRIGHTNESSES),
        between_points_safe(value, &ADAPTIVE_VALUES),
        ADAPTIVE_VALUES.len(),
        start,
    )
}

#[derive(Clone, Copy, Default)]
pub struct CrtStats {
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
}

/// The reconstructed tables, inflated + decoded once.
pub(crate) fn tables() -> &'static Vec<u8> {
    static T: OnceLock<Vec<u8>> = OnceLock::new();
    T.get_or_init(|| {
        const GZ: &[u8] = include_bytes!("../../assets/camera-raw-tables.gz");
        let planes = gunzip(GZ).unwrap_or_else(|e| fail(&format!("camera-raw tables: {e}")));
        if planes.len() != CRT_COUNT * ENTRIES {
            fail("camera-raw tables: unexpected size");
        }
        // reconstructCrtTables: per table/channel running differences (u8
        // wrap); cell = level[axis] + int8(running)·step off the diagonal
        let step: i32 = 3;
        let mut level = [0i32; CRT_SIZE];
        for (i, l) in level.iter_mut().enumerate() {
            *l = ((i as f64 * 255.0) / (CRT_SIZE - 1) as f64).round() as i32;
        }
        let mut out = vec![0u8; CRT_COUNT * ENTRIES];
        for table in 0..CRT_COUNT {
            for channel in 0..3 {
                let base = (table * 3 + channel) * CELLS;
                let mut running: u32 = 0;
                for cell in 0..CELLS {
                    running = (running + planes[base + cell] as u32) & 255;
                    let axis = match channel {
                        0 => cell / (CRT_SIZE * CRT_SIZE),
                        1 => (cell / CRT_SIZE) % CRT_SIZE,
                        _ => cell % CRT_SIZE,
                    };
                    let signed = if running < 128 {
                        running as i32
                    } else {
                        running as i32 - 256
                    };
                    let value = level[axis] + signed * step;
                    out[table * ENTRIES + cell * 3 + channel] = value.clamp(0, 255) as u8;
                }
            }
        }
        out
    })
}

/// Minimal gzip reader (header + trailer skip) over miniz_oxide's raw
/// DEFLATE inflate.
fn gunzip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() < 18 || bytes[0] != 0x1f || bytes[1] != 0x8b {
        return Err("not gzip".into());
    }
    if bytes[2] != 8 {
        return Err("unsupported compression method".into());
    }
    let flg = bytes[3];
    let mut p = 10usize;
    if flg & 0x04 != 0 {
        // FEXTRA
        if p + 2 > bytes.len() {
            return Err("truncated gzip".into());
        }
        let xlen = bytes[p] as usize | (bytes[p + 1] as usize) << 8;
        p += 2 + xlen;
    }
    if flg & 0x08 != 0 {
        while p < bytes.len() && bytes[p] != 0 {
            p += 1;
        }
        p += 1;
    }
    if flg & 0x10 != 0 {
        while p < bytes.len() && bytes[p] != 0 {
            p += 1;
        }
        p += 1;
    }
    if flg & 0x02 != 0 {
        p += 2;
    }
    if p >= bytes.len() {
        return Err("truncated gzip".into());
    }
    miniz_oxide::inflate::decompress_to_vec(&bytes[p..bytes.len() - 8])
        .map_err(|e| format!("inflate: {e:?}"))
}

fn f_of(v: &serde_json::Value, k: &str) -> Option<f64> {
    v.get(k).and_then(|x| x.as_f64()).filter(|x| *x != 0.0)
}

/// crtStages: every stage for the settings, in application order; Shadows
/// runs between the halves (part splits the list).
pub(crate) fn crt_stages(settings: &serde_json::Value, stats: &CrtStats, part: Option<bool>) -> Vec<CrtStage> {
    let mut stages: Vec<CrtStage> = Vec::new();
    if let Some(cal) = settings.get("calibration") {
        for (key, start) in [
            ("redHue", CALIBRATION_START),
            ("redSaturation", CALIBRATION_START + 5),
            ("greenHue", CALIBRATION_START + 10),
            ("greenSaturation", CALIBRATION_START + 15),
            ("blueHue", CALIBRATION_START + 20),
            ("blueSaturation", CALIBRATION_START + 25),
        ] {
            if let Some(v) = f_of(cal, key) {
                stages.push(fifty(start, v));
            }
        }
    }
    if let Some(v) = f_of(settings, "exposure") {
        stages.push(stage(EXPOSURE_START, v, -5.0, 0.5, 21));
    }
    let temp = settings.get("temperature").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let tint = settings.get("tint").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if temp != 0.0 || tint != 0.0 {
        stages.push(bilinear(between(temp, -100.0, 25.0, 9), between(tint, -100.0, 25.0, 9), 9, WB_START));
    }
    if let Some(v) = f_of(settings, "contrast") {
        stages.push(adaptive(CONTRAST_START, v, stats.contrast));
    }
    if let Some(v) = f_of(settings, "highlights") {
        stages.push(adaptive(HIGHLIGHTS_START, v, stats.highlights));
    }
    if let Some(v) = f_of(settings, "whites") {
        stages.push(stage(WHITES_START, v, -100.0, 25.0, 9));
    }
    if let Some(v) = f_of(settings, "blacks") {
        stages.push(stage(BLACKS_START, v, -100.0, 25.0, 9));
    }
    if let Some(v) = f_of(settings, "saturation") {
        stages.push(stage(SATURATION_START, v, -100.0, 25.0, 9));
    }
    if let Some(v) = f_of(settings, "vibrance") {
        stages.push(stage(VIBRANCE_START, v, -100.0, 25.0, 9));
    }
    if let Some(p) = settings.get("parametric") {
        for (key, offset) in [("shadows", 0), ("darks", 5), ("lights", 10), ("highlights", 15)] {
            if let Some(v) = f_of(p, key) {
                stages.push(fifty(PARAMETRIC_START + offset, v));
            }
        }
    }
    if let Some(m) = settings.get("mixer") {
        // luminance stages, then saturation, then hue (measured per kind)
        for kind in 0..3 {
            let list = match kind {
                0 => m.get("luminance"),
                1 => m.get("saturation"),
                _ => m.get("hue"),
            };
            let Some(list) = list.and_then(|v| v.as_array()) else { continue };
            for color in 0..8 {
                let Some(v) = list.get(color).and_then(|x| x.as_f64()) else { continue };
                if v != 0.0 {
                    stages.push(fifty(MIXER_START + (kind * 8 + color) * 5, v));
                }
            }
        }
    }
    if let Some(g) = settings.get("grading") {
        // luminance sliders first (shadows, midtones, highlights, global)
        for (key, index) in [("shadows", 0usize), ("midtones", 1), ("highlights", 2), ("global", 3)] {
            if let Some(w) = g.get(key) {
                if let Some(v) = f_of(w, "luminance") {
                    stages.push(fifty(GRADING_LUMA_START + index * 5, v));
                }
            }
        }
        let blending = g.get("blending").and_then(|v| v.as_f64()).unwrap_or(50.0);
        let t = (blending / 100.0).clamp(0.0, 1.0);
        let block_weights = [
            (1.0 - t * 2.0).max(0.0),
            1.0 - (t - 0.5).abs() * 2.0,
            (t * 2.0 - 1.0).max(0.0),
        ];
        let balance = g.get("balance").and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0;
        let highlight_share = (if balance < 0.0 { 1.0 + 1.4 * balance } else { 1.0 + 2.0 * balance }).max(0.0);
        let shadow_share = (if balance < 0.0 { 1.0 - 1.2 * balance } else { 1.0 - 1.4 * balance }).max(0.0);
        // composition order global → midtones → highlights → shadows
        let apply: [(&str, usize, f64, &[(usize, usize)]); 4] = [
            ("global", 3, 1.0, &[(72, 3)]),
            ("midtones", 2, 1.0, &[(72, 2)]),
            ("highlights", 1, highlight_share, &[(0, 1), (72, 1), (216, 1)]),
            ("shadows", 0, shadow_share, &[(0, 0), (72, 0), (216, 0)]),
        ];
        for (key, _wheel_number, share, places) in apply {
            let Some(wheel) = g.get(key) else { continue };
            let saturation = wheel.get("saturation").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if !(saturation > 0.0) {
                continue;
            }
            let v = (saturation * share).min(100.0);
            let stops = [0.0f64, 25.0, 50.0, 100.0];
            let mut i = 0usize;
            while i < stops.len() - 2 && v > stops[i + 1] {
                i += 1;
            }
            let fr = (v - stops[i]) / (stops[i + 1] - stops[i]);
            let mut columns: Vec<(usize, f64)> = Vec::new();
            if i > 0 {
                columns.push((i - 1, 1.0 - fr));
            }
            columns.push((i, fr));
            let hue = wheel.get("hue").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let hue_pos = (((hue % 360.0) + 360.0) % 360.0) / 30.0;
            let hue_index = (11.0f64).min(hue_pos.floor()) as usize;
            let hues: Vec<(usize, f64)> = vec![
                (hue_index, 1.0 - (hue_pos - hue_index as f64)),
                ((hue_index + 1) % 12, hue_pos - hue_index as f64),
            ];
            for block in 0..places.len() {
                let bw = if places.len() == 3 { block_weights[block] } else { block_weights[1] };
                if bw <= 0.0 {
                    continue;
                }
                for (hue_i, hue_w) in &hues {
                    if *hue_w <= 0.0 {
                        continue;
                    }
                    for (column, sat_w) in &columns {
                        if *sat_w <= 0.0 {
                            continue;
                        }
                        stages.push(CrtStage {
                            parts: vec![(
                                GRADING_START + places[block].0 + places[block].1 * 36 + hue_i * 3 + column,
                                bw * hue_w * sat_w,
                            )],
                        });
                    }
                }
            }
        }
    }
    if let Some(want_before) = part {
        let mut before = 0usize;
        if f_of(settings, "exposure").is_some() {
            before += 1;
        }
        if temp != 0.0 || tint != 0.0 {
            before += 1;
        }
        if f_of(settings, "contrast").is_some() {
            before += 1;
        }
        if f_of(settings, "highlights").is_some() {
            before += 1;
        }
        if let Some(cal) = settings.get("calibration") {
            for k in ["redHue", "redSaturation", "greenHue", "greenSaturation", "blueHue", "blueSaturation"] {
                if f_of(cal, k).is_some() {
                    before += 1;
                }
            }
        }
        return if want_before {
            stages[..before].to_vec()
        } else {
            stages[before..].to_vec()
        };
    }
    stages
}

/// Trilinear lookup of one 17³ table at sRGB-encoded 0..255 color.
fn table_lookup(tables: &[u8], table: usize, r: f64, g: f64, b: f64) -> [f64; 3] {
    let x = (r / 255.0).clamp(0.0, 1.0) * (CRT_SIZE - 1) as f64;
    let y = (g / 255.0).clamp(0.0, 1.0) * (CRT_SIZE - 1) as f64;
    let z = (b / 255.0).clamp(0.0, 1.0) * (CRT_SIZE - 1) as f64;
    let i = ((CRT_SIZE - 2) as f64).min(x.floor()) as usize;
    let j = ((CRT_SIZE - 2) as f64).min(y.floor()) as usize;
    let k = ((CRT_SIZE - 2) as f64).min(z.floor()) as usize;
    let (dx, dy, dz) = (x - i as f64, y - j as f64, z - k as f64);
    let at = |rr: usize, gg: usize, bb: usize, ch: usize| -> f64 {
        tables[table * ENTRIES + ((rr * CRT_SIZE + gg) * CRT_SIZE + bb) * 3 + ch] as f64
    };
    let mut out = [0.0f64; 3];
    for ch in 0..3 {
        let c00 = at(i, j, k, ch) * (1.0 - dz) + at(i, j, k + 1, ch) * dz;
        let c01 = at(i, j + 1, k, ch) * (1.0 - dz) + at(i, j + 1, k + 1, ch) * dz;
        let c10 = at(i + 1, j, k, ch) * (1.0 - dz) + at(i + 1, j, k + 1, ch) * dz;
        let c11 = at(i + 1, j + 1, k, ch) * (1.0 - dz) + at(i + 1, j + 1, k + 1, ch) * dz;
        let c0 = c00 * (1.0 - dy) + c01 * dy;
        let c1 = c10 * (1.0 - dy) + c11 * dy;
        out[ch] = c0 * (1.0 - dx) + c1 * dx;
    }
    out
}

fn stage_color(tables: &[u8], s: &CrtStage, c: &mut [f64; 3]) {
    let mut sum = [0.0f64; 3];
    let mut any = false;
    for (table, weight) in &s.parts {
        if *weight <= 0.0 {
            continue;
        }
        let v = table_lookup(tables, *table, c[0], c[1], c[2]);
        for ch in 0..3 {
            sum[ch] += v[ch] * weight;
        }
        any = true;
    }
    if !any {
        return;
    }
    for ch in 0..3 {
        c[ch] = sum[ch].clamp(0.0, 255.0);
    }
}

/// Composes every stage into one 33³ LUT (3 bytes/cell, red slowest).
pub(crate) fn compose_crt_lut(tables: &[u8], stages: &[CrtStage]) -> Vec<u8> {
    let mut lut = vec![0u8; GRID_CELLS * 3];
    let mut c = [0.0f64; 3];
    let mut n = 0usize;
    for r in 0..CRT_GRID {
        for g in 0..CRT_GRID {
            for b in 0..CRT_GRID {
                c[0] = (r as f64 * 255.0) / (CRT_GRID - 1) as f64;
                c[1] = (g as f64 * 255.0) / (CRT_GRID - 1) as f64;
                c[2] = (b as f64 * 255.0) / (CRT_GRID - 1) as f64;
                for s in stages {
                    stage_color(tables, s, &mut c);
                }
                lut[n] = c[0].round().clamp(0.0, 255.0) as u8;
                lut[n + 1] = c[1].round().clamp(0.0, 255.0) as u8;
                lut[n + 2] = c[2].round().clamp(0.0, 255.0) as u8;
                n += 3;
            }
        }
    }
    lut
}

/// Trilinear lookup in the composed 33³ LUT at an sRGB-encoded 0..255 color.
pub(crate) fn crt_lookup(lut: &[u8], r: f64, g: f64, b: f64) -> [f64; 3] {
    let x = r.clamp(0.0, 255.0) / 255.0 * (CRT_GRID - 1) as f64;
    let y = g.clamp(0.0, 255.0) / 255.0 * (CRT_GRID - 1) as f64;
    let z = b.clamp(0.0, 255.0) / 255.0 * (CRT_GRID - 1) as f64;
    let i = ((CRT_GRID - 2) as f64).min(x.floor()) as usize;
    let j = ((CRT_GRID - 2) as f64).min(y.floor()) as usize;
    let k = ((CRT_GRID - 2) as f64).min(z.floor()) as usize;
    let (dx, dy, dz) = (x - i as f64, y - j as f64, z - k as f64);
    let at = |rr: usize, gg: usize, bb: usize, ch: usize| -> f64 {
        lut[((rr * CRT_GRID + gg) * CRT_GRID + bb) * 3 + ch] as f64
    };
    let mut out = [0.0f64; 3];
    for ch in 0..3 {
        let c00 = at(i, j, k, ch) * (1.0 - dz) + at(i, j, k + 1, ch) * dz;
        let c01 = at(i, j + 1, k, ch) * (1.0 - dz) + at(i, j + 1, k + 1, ch) * dz;
        let c10 = at(i + 1, j, k, ch) * (1.0 - dz) + at(i + 1, j, k + 1, ch) * dz;
        let c11 = at(i + 1, j + 1, k, ch) * (1.0 - dz) + at(i + 1, j + 1, k + 1, ch) * dz;
        let c0 = c00 * (1.0 - dy) + c01 * dy;
        let c1 = c10 * (1.0 - dy) + c11 * dy;
        out[ch] = c0 * (1.0 - dx) + c1 * dx;
    }
    out
}

/// The image brightness statistics the adaptive stages index by.
pub fn crt_statistics(straight: &[u8]) -> CrtStats {
    let lin = |v: f64| -> f64 {
        let m = v.max(0.0) / 255.0;
        if m <= 0.04045 {
            m / 12.92
        } else {
            ((m + 0.055) / 1.055).powf(2.4)
        }
    };
    let enc = |v: f64| -> f64 {
        let e = if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        (e * 255.0).clamp(0.0, 255.0)
    };
    let (mut mean_top, mut mean_luma, mut log_sum, mut w) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    for p in straight.chunks_exact(4) {
        let a = p[3] as f64;
        if !(a > 0.0) {
            continue;
        }
        let aw = a / 255.0;
        let (r, g, b) = (lin(p[0] as f64), lin(p[1] as f64), lin(p[2] as f64));
        let top = r.max(g).max(b);
        mean_top += top * aw;
        mean_luma += (0.2126 * r + 0.7152 * g + 0.0722 * b) * aw;
        log_sum += (top + 3e-4).ln() * aw;
        w += aw;
    }
    if w <= 0.0 {
        return CrtStats { contrast: 128.0, highlights: 128.0, shadows: 128.0 };
    }
    CrtStats {
        contrast: enc(mean_top / w),
        shadows: enc(mean_luma / w),
        highlights: enc((log_sum / w).exp() - 3e-4),
    }
}

/// The camera-raw kernel over one adjustment (adjustments.ts's arm), full
/// pipeline: stats → before-LUT → shadows → after-LUT → strength mix.
pub fn apply_camera_raw(data: &mut [u8], w: usize, h: usize, adj: &serde_json::Value, strength: f64) {
    let tables = tables();
    let stats = crt_statistics(data);
    let amount = adj.get("shadows").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if amount != 0.0 && w * h * 4 != data.len() {
        fail("camera-raw shadows needs the raster dimensions (W, H)");
    }
    let original = if strength < 1.0 { Some(data.to_vec()) } else { None };
    let has_shadows = amount != 0.0;
    let before = compose_crt_lut(tables, &crt_stages(adj, &stats, if has_shadows { Some(true) } else { None }));
    for p in data.chunks_exact_mut(4) {
        if p[3] == 0 {
            continue;
        }
        let [r, g, b] = crt_lookup(&before, p[0] as f64, p[1] as f64, p[2] as f64);
        p[0] = ties_even_u8_f64(r);
        p[1] = ties_even_u8_f64(g);
        p[2] = ties_even_u8_f64(b);
    }
    if has_shadows {
        crt_shadows_apply8(amount, data, w, h);
        let after = compose_crt_lut(tables, &crt_stages(adj, &stats, Some(false)));
        for p in data.chunks_exact_mut(4) {
            if p[3] == 0 {
                continue;
            }
            let [r, g, b] = crt_lookup(&after, p[0] as f64, p[1] as f64, p[2] as f64);
            p[0] = ties_even_u8_f64(r);
            p[1] = ties_even_u8_f64(g);
            p[2] = ties_even_u8_f64(b);
        }
    }
    if let Some(orig) = original {
        for (p, o) in data.chunks_exact_mut(4).zip(orig.chunks_exact(4)) {
            for c in 0..3 {
                p[c] = ties_even_u8_f64(p[c] as f64 + (o[c] as f64 - p[c] as f64) * (1.0 - strength));
            }
        }
    }
}

// ── crt-shadows (the region-adaptive Shadows pass) ─────────────────────────

struct ShadowsTables {
    normal_from: f64,
    amounts: Vec<f64>,
    /// [set][amount][term*kCount*xCount + k*xCount + x]
    coefficients: Vec<Vec<Vec<f32>>>,
    x_count: usize,
    k_count: usize,
    x_low: f64,
    x_step: f64,
    k_low: f64,
    k_step: f64,
}

fn shadows_tables() -> &'static ShadowsTables {
    static T: OnceLock<ShadowsTables> = OnceLock::new();
    T.get_or_init(|| {
        const CRS2: &[u8] = include_bytes!("../tables/crt-shadows.bin");
        let bytes = CRS2;
        if bytes.len() <= 34 || &bytes[0..4] != b"CRS2" {
            fail("crt-shadows: bad CRS2 blob");
        }
        let rd_i16 = |at: usize| i16::from_le_bytes([bytes[at], bytes[at + 1]]) as i32;
        let rd_f32 = |at: usize| f32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as f64;
        let sets = rd_i16(4);
        let amounts_n = rd_i16(6);
        let x_count = rd_i16(8) as usize;
        let k_count = rd_i16(10) as usize;
        let terms = rd_i16(12);
        let per = x_count * k_count * terms as usize;
        if sets != 2 || amounts_n <= 0 || terms != 3 || bytes.len() != 34 + amounts_n as usize * 4 + sets as usize * amounts_n as usize * per * 4 {
            fail("crt-shadows: unexpected layout");
        }
        let mut values = Vec::with_capacity(amounts_n as usize);
        for i in 0..amounts_n as usize {
            values.push(rd_f32(34 + i * 4));
        }
        let start = 34 + amounts_n as usize * 4;
        let mut coefficients = Vec::with_capacity(sets as usize);
        for s in 0..sets as usize {
            let mut by_amount = Vec::with_capacity(amounts_n as usize);
            for a in 0..amounts_n as usize {
                let mut arr = vec![0.0f32; per];
                for (i, v) in arr.iter_mut().enumerate() {
                    *v = rd_f32(start + ((s * amounts_n as usize + a) * per + i) * 4) as f32;
                }
                by_amount.push(arr);
            }
            coefficients.push(by_amount);
        }
        ShadowsTables {
            normal_from: rd_f32(14),
            amounts: values,
            coefficients,
            x_count,
            k_count,
            x_low: rd_f32(18),
            x_step: rd_f32(22),
            k_low: rd_f32(26),
            k_step: rd_f32(30),
        }
    })
}

/// The coefficients at `amount` (−100…100) for one set: the fitted amounts
/// either side blended, zero itself being no change.
fn shadows_coefficients(amount: f64, set: usize, t: &ShadowsTables) -> Vec<f32> {
    let mut points: Vec<(f64, Option<&Vec<f32>>)> = t
        .amounts
        .iter()
        .enumerate()
        .map(|(i, a)| (*a, Some(&t.coefficients[set][i])))
        .collect();
    points.push((0.0, None));
    points.sort_by(|a, b| a.0.total_cmp(&b.0));
    let value = points[points.len() - 1].0.min(points[0].0.max(amount));
    let mut index = 0usize;
    while index < points.len() - 2 && value > points[index + 1].0 {
        index += 1;
    }
    let (low, lower) = points[index];
    let (high, upper) = points[index + 1];
    let tt = (value - low) / (high - low);
    let count = t.coefficients[set][0].len();
    let mut out = vec![0.0f32; count];
    for (i, o) in out.iter_mut().enumerate() {
        let l = lower.map(|v| v[i]).unwrap_or(0.0);
        let u = upper.map(|v| v[i]).unwrap_or(0.0);
        *o = (l as f64 * (1.0 - tt) + u as f64 * tt) as f32;
    }
    out
}

const FLOOR_Y: f64 = 1.0 / 8192.0;

/// The mean of each pixel's square neighborhood over the part inside the
/// plane (window shrinks at the edges); separable running sums (f64).
fn box_mean_plane(src: &mut Vec<f64>, dst: &mut Vec<f64>, w: usize, h: usize, radius: usize) {
    let mut temp = vec![0.0f64; w * h];
    for y in 0..h {
        let row = y * w;
        let (mut sum, mut lo, mut hi) = (0.0f64, 0usize, 0usize);
        for x in 0..w {
            let want_lo = if x > radius { x - radius } else { 0 };
            let want_hi = if x + radius + 1 < w { x + radius + 1 } else { w };
            while hi < want_hi {
                sum += src[row + hi];
                hi += 1;
            }
            while lo < want_lo {
                sum -= src[row + lo];
                lo += 1;
            }
            temp[row + x] = sum / (hi - lo) as f64;
        }
    }
    for x in 0..w {
        let (mut sum, mut lo, mut hi) = (0.0f64, 0usize, 0usize);
        for y in 0..h {
            let want_lo = if y > radius { y - radius } else { 0 };
            let want_hi = if y + radius + 1 < h { y + radius + 1 } else { h };
            while hi < want_hi {
                sum += temp[hi * w + x];
                hi += 1;
            }
            while lo < want_lo {
                sum -= temp[lo * w + x];
                lo += 1;
            }
            dst[y * w + x] = sum / (hi - lo) as f64;
        }
    }
}

struct ShadowsModel {
    key: f64,
    lw: usize,
    lh: usize,
    scale: usize,
    sa: Vec<f32>,
    sb: Vec<f32>,
    coeff: Vec<f32>,
    x_count: usize,
    k_count: usize,
    x_low: f64,
    x_step: f64,
    k0: usize,
    k1: usize,
    kt: f64,
}

/// Shadows at `amount` over straight-alpha 8-bit RGBA.
pub fn crt_shadows_apply8(amount: f64, data: &mut [u8], w: usize, h: usize) {
    let t = shadows_tables();
    if amount == 0.0 {
        return;
    }
    let long_side = w.max(h);
    let set = if long_side as f64 >= t.normal_from { 1 } else { 0 };
    let coeff = shadows_coefficients(amount, set, t);

    // sRGB decode table (f64, per the TS's Float64Array SRGB_DECODE)
    let mut decode = [0.0f64; 256];
    for (i, d) in decode.iter_mut().enumerate() {
        let v = i as f64 / 255.0;
        *d = if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
    }
    let rec709 = |r: f64, g: f64, b: f64| 0.2126 * r + 0.7152 * g + 0.0722 * b;

    // the key: mean linear luminance of textured pixels
    let textured_at = |x: usize, y: usize| -> bool {
        let i = (y * w + x) * 4;
        let v = data[i + 1];
        (x > 0 && data[i - 3] != v)
            || (x + 1 < w && data[i + 3] != v)
            || (y > 0 && data[i - w * 4 + 1] != v)
            || (y + 1 < h && data[i + w * 4 + 1] != v)
    };
    let (mut total, mut count, mut all, mut all_count) = (0.0f64, 0usize, 0.0f64, 0usize);
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            if data[i + 3] == 0 {
                continue;
            }
            let lum = rec709(decode[data[i] as usize], decode[data[i + 1] as usize], decode[data[i + 2] as usize]);
            all += lum;
            all_count += 1;
            if textured_at(x, y) {
                total += lum;
                count += 1;
            }
        }
    }
    let key = (if count > 0 {
        total / count as f64
    } else if all_count > 0 {
        all / all_count as f64
    } else {
        0.18
    })
    .max(FLOOR_Y)
    .log2();

    // the low plane: log2 luminance averaged onto a ~384px short-side grid
    let short_side = w.min(h);
    let scale = if short_side as f64 / 384.0 > 1.0 {
        (short_side as f64 / 384.0).floor() as usize
    } else {
        1
    };
    let lw = ((w as f64) / scale as f64).ceil() as usize;
    let lh = ((h as f64) / scale as f64).ceil() as usize;
    let mut model = ShadowsModel {
        key,
        lw,
        lh,
        scale,
        sa: vec![0.0; lw * lh],
        sb: vec![0.0; lw * lh],
        coeff,
        x_count: t.x_count,
        k_count: t.k_count,
        x_low: t.x_low,
        x_step: t.x_step,
        k0: 0,
        k1: 0,
        kt: 0.0,
    };
    let kp = ((key - t.k_low) / t.k_step).clamp(0.0, t.k_count as f64 - 1.0);
    let k0 = (kp.floor() as usize).min(t.k_count - 1);
    model.k0 = k0;
    model.k1 = if k0 + 1 < t.k_count { k0 + 1 } else { k0 };
    model.kt = kp - k0 as f64;

    let mut low = vec![0.0f64; lw * lh];
    let mut weight = vec![0.0f64; lw * lh];
    for y in 0..h {
        let low_row = (y / scale) * lw;
        for x in 0..w {
            let i = (y * w + x) * 4;
            if data[i + 3] == 0 {
                continue;
            }
            let lum = rec709(decode[data[i] as usize], decode[data[i + 1] as usize], decode[data[i + 2] as usize]);
            if lum <= FLOOR_Y {
                continue;
            }
            let cell = low_row + x / scale;
            low[cell] += lum.log2();
            weight[cell] += 1.0;
        }
    }
    // fillCrtShadowsPlane: guided-filter the low plane
    let cells = lw * lh;
    for i in 0..cells {
        low[i] = if weight[i] > 0.0 { low[i] / weight[i] } else { key };
    }
    let low_short = lw.min(lh);
    let mut radius = (0.25 * low_short as f64).round() as usize;
    if radius < 1 {
        radius = 1;
    }
    let epsilon = 1.5;
    let mut mean = vec![0.0f64; cells];
    let mut square = vec![0.0f64; cells];
    let mut a = vec![0.0f64; cells];
    let mut b = vec![0.0f64; cells];
    box_mean_plane(&mut low, &mut mean, lw, lh, radius);
    for i in 0..cells {
        a[i] = low[i] * low[i];
    }
    box_mean_plane(&mut a, &mut square, lw, lh, radius);
    for i in 0..cells {
        let variance = (square[i] - mean[i] * mean[i]).max(0.0);
        a[i] = variance / (variance + epsilon);
        b[i] = mean[i] - a[i] * mean[i];
    }
    // sa/sb are Float32Array stores
    let mut sa_f = vec![0.0f64; cells];
    let mut sb_f = vec![0.0f64; cells];
    box_mean_plane(&mut a, &mut sa_f, lw, lh, radius);
    box_mean_plane(&mut b, &mut sb_f, lw, lh, radius);
    for i in 0..cells {
        model.sa[i] = sa_f[i] as f32;
        model.sb[i] = sb_f[i] as f32;
    }

    let srgb_encode = |v: f64| -> f64 {
        if v <= 0.0031308 {
            v * 12.92
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        }
    };
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            if data[i + 3] == 0 {
                continue;
            }
            let (r, g, b) = (
                decode[data[i] as usize],
                decode[data[i + 1] as usize],
                decode[data[i + 2] as usize],
            );
            let lum = rec709(r, g, b);
            if lum <= FLOOR_Y {
                continue;
            }
            // crtShadowsGainAt
            let fx = ((x as f64 + 0.5) / model.scale as f64 - 0.5).clamp(0.0, model.lw as f64 - 1.0);
            let fy = ((y as f64 + 0.5) / model.scale as f64 - 0.5).clamp(0.0, model.lh as f64 - 1.0);
            let (x0, y0) = (fx as usize, fy as usize);
            let (x1, y1) = (if x0 + 1 < lw { x0 + 1 } else { x0 }, if y0 + 1 < lh { y0 + 1 } else { y0 });
            let (tx, ty) = (fx - x0 as f64, fy - y0 as f64);
            let lerp2 = |p: &[f32]| -> f64 {
                ((p[y0 * lw + x0] as f64 * (1.0 - tx) + p[y0 * lw + x1] as f64 * tx) * (1.0 - ty)
                    + (p[y1 * lw + x0] as f64 * (1.0 - tx) + p[y1 * lw + x1] as f64 * tx) * ty)
            };
            let va = lerp2(&model.sa);
            let vb = lerp2(&model.sb);
            let level = lum.log2();
            let region = va * level + vb;
            let detail = level - region;
            let xp = ((region - key - model.x_low) / model.x_step).clamp(0.0, model.x_count as f64 - 1.0);
            let x0c = (xp as usize).min(model.x_count - 2);
            let xt = xp - x0c as f64;
            let plane = model.x_count * model.k_count;
            let mut lift = 0.0f64;
            for term in 0..3 {
                let c = term * plane;
                let row0 = model.coeff[c + model.k0 * model.x_count + x0c] as f64 * (1.0 - xt)
                    + model.coeff[c + model.k0 * model.x_count + x0c + 1] as f64 * xt;
                let row1 = model.coeff[c + model.k1 * model.x_count + x0c] as f64 * (1.0 - xt)
                    + model.coeff[c + model.k1 * model.x_count + x0c + 1] as f64 * xt;
                let t = row0 * (1.0 - model.kt) + row1 * model.kt;
                lift += if term == 1 {
                    t * detail.max(0.0)
                } else if term == 2 {
                    t * detail.min(0.0)
                } else {
                    t
                };
            }
            let gain = 2.0f64.powf(lift);
            data[i] = (srgb_encode((r * gain).min(4.0)) * 255.0).round().min(255.0) as u8;
            data[i + 1] = (srgb_encode((g * gain).min(4.0)) * 255.0).round().min(255.0) as u8;
            data[i + 2] = (srgb_encode((b * gain).min(4.0)) * 255.0).round().min(255.0) as u8;
        }
    }
}

// ── the deep (float) variants — deepcompose.ts's camera-raw arm ────────────

fn srgb_decode(v: f64) -> f64 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

/// crtStatistics over a float straight buffer (values 0..255, the deep
/// path's snapshot layout) — same math as the u8 arm, float samples.
pub fn crt_statistics_f64(straight: &[f64]) -> CrtStats {
    let enc = |v: f64| -> f64 {
        let e = if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        (e * 255.0).clamp(0.0, 255.0)
    };
    let (mut mean_top, mut mean_luma, mut log_sum, mut w) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    for p in straight.chunks_exact(4) {
        let a = p[3];
        if !(a > 0.0) {
            continue;
        }
        let aw = a / 255.0;
        let (r, g, b) = (
            srgb_decode(p[0].max(0.0) / 255.0),
            srgb_decode(p[1].max(0.0) / 255.0),
            srgb_decode(p[2].max(0.0) / 255.0),
        );
        let top = r.max(g).max(b);
        mean_top += top * aw;
        mean_luma += (0.2126 * r + 0.7152 * g + 0.0722 * b) * aw;
        log_sum += (top + 3e-4).ln() * aw;
        w += aw;
    }
    if w <= 0.0 {
        return CrtStats { contrast: 128.0, highlights: 128.0, shadows: 128.0 };
    }
    CrtStats {
        contrast: enc(mean_top / w),
        shadows: enc(mean_luma / w),
        highlights: enc((log_sum / w).exp() - 3e-4),
    }
}

/// boxMeanPlane over f32 planes (Float32Array stores; f64 running sums).
fn box_mean_f32(src: &mut [f32], dst: &mut [f32], w: usize, h: usize, radius: usize) {
    let mut temp = vec![0f32; w * h];
    for y in 0..h {
        let row = y * w;
        let (mut sum, mut lo, mut hi) = (0.0f64, 0usize, 0usize);
        for x in 0..w {
            let want_lo = if x > radius { x - radius } else { 0 };
            let want_hi = if x + radius + 1 < w { x + radius + 1 } else { w };
            while hi < want_hi {
                sum += src[row + hi] as f64;
                hi += 1;
            }
            while lo < want_lo {
                sum -= src[row + lo] as f64;
                lo += 1;
            }
            temp[row + x] = (sum / (hi - lo) as f64) as f32;
        }
    }
    for x in 0..w {
        let (mut sum, mut lo, mut hi) = (0.0f64, 0usize, 0usize);
        for y in 0..h {
            let want_lo = if y > radius { y - radius } else { 0 };
            let want_hi = if y + radius + 1 < h { y + radius + 1 } else { h };
            while hi < want_hi {
                sum += temp[hi * w + x] as f64;
                hi += 1;
            }
            while lo < want_lo {
                sum -= temp[lo * w + x] as f64;
                lo += 1;
            }
            dst[y * w + x] = (sum / (hi - lo) as f64) as f32;
        }
    }
}

/// crtShadowsGainAt over the model (shared with the 8-bit arm).
fn shadows_gain_at(model: &ShadowsModel, x: usize, y: usize, level: f64) -> f64 {
    let lw = model.lw;
    let lh = model.lh;
    let fx = ((x as f64 + 0.5) / model.scale as f64 - 0.5).clamp(0.0, lw as f64 - 1.0);
    let fy = ((y as f64 + 0.5) / model.scale as f64 - 0.5).clamp(0.0, lh as f64 - 1.0);
    let (x0, y0) = (fx as usize, fy as usize);
    let (x1, y1) = (if x0 + 1 < lw { x0 + 1 } else { x0 }, if y0 + 1 < lh { y0 + 1 } else { y0 });
    let (tx, ty) = (fx - x0 as f64, fy - y0 as f64);
    let lerp2 = |p: &[f32]| -> f64 {
        ((p[y0 * lw + x0] as f64 * (1.0 - tx) + p[y0 * lw + x1] as f64 * tx) * (1.0 - ty)
            + (p[y1 * lw + x0] as f64 * (1.0 - tx) + p[y1 * lw + x1] as f64 * tx) * ty)
    };
    let va = lerp2(&model.sa);
    let vb = lerp2(&model.sb);
    let region = va * level + vb;
    let detail = level - region;
    let xp = ((region - model.key - model.x_low) / model.x_step).clamp(0.0, model.x_count as f64 - 1.0);
    let x0c = (xp as usize).min(model.x_count - 2);
    let xt = xp - x0c as f64;
    let plane = model.x_count * model.k_count;
    let mut lift = 0.0f64;
    for term in 0..3 {
        let c = term * plane;
        let row0 = model.coeff[c + model.k0 * model.x_count + x0c] as f64 * (1.0 - xt)
            + model.coeff[c + model.k0 * model.x_count + x0c + 1] as f64 * xt;
        let row1 = model.coeff[c + model.k1 * model.x_count + x0c] as f64 * (1.0 - xt)
            + model.coeff[c + model.k1 * model.x_count + x0c + 1] as f64 * xt;
        let t = row0 * (1.0 - model.kt) + row1 * model.kt;
        lift += if term == 1 {
            t * detail.max(0.0)
        } else if term == 2 {
            t * detail.min(0.0)
        } else {
            t
        };
    }
    2.0f64.powf(lift)
}

/// crtShadowsApplyFloat (src/crt-shadows.ts): Shadows over a premultiplied
/// sRGB float plane — straight color decoded for the model, results written
/// back premultiplied, HDR ratios survive (min(4, ·) caps the gain).
pub fn crt_shadows_apply_float(amount: f64, plane: &mut [f32], w: usize, h: usize) {
    let t = shadows_tables();
    if amount == 0.0 {
        return;
    }
    let rec709 = |r: f64, g: f64, b: f64| 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let lum_at = |p: usize| -> f64 {
        let a = plane[p + 3] as f64;
        let inv = if a > 0.0 { 1.0 / a } else { 0.0 };
        rec709(
            srgb_decode((plane[p] as f64 * inv).min(1.0)),
            srgb_decode((plane[p + 1] as f64 * inv).min(1.0)),
            srgb_decode((plane[p + 2] as f64 * inv).min(1.0)),
        )
    };

    // the key: mean linear luminance of textured pixels (decoded green ±1e-4)
    let g_at = |xx: usize, yy: usize| -> f64 {
        let q = (yy * w + xx) * 4;
        let qa = plane[q + 3] as f64;
        if qa > 0.0 {
            plane[q + 1] as f64 / qa
        } else {
            -1.0
        }
    };
    let textured_at = |x: usize, y: usize| -> bool {
        let p = (y * w + x) * 4;
        let g0 = g_at(x, y);
        (x > 0 && g_at(x - 1, y) >= 0.0 && (g_at(x - 1, y) - g0).abs() > 1e-4)
            || (x + 1 < w && g_at(x + 1, y) >= 0.0 && (g_at(x + 1, y) - g0).abs() > 1e-4)
            || (y > 0 && g_at(x, y - 1) >= 0.0 && (g_at(x, y - 1) - g0).abs() > 1e-4)
            || (y + 1 < h && g_at(x, y + 1) >= 0.0 && (g_at(x, y + 1) - g0).abs() > 1e-4)
    };
    let (mut total, mut count, mut all, mut all_count) = (0.0f64, 0usize, 0.0f64, 0usize);
    for y in 0..h {
        for x in 0..w {
            let p = (y * w + x) * 4;
            if !(plane[p + 3] > 0.0) {
                continue;
            }
            let lum = lum_at(p);
            all += lum;
            all_count += 1;
            if textured_at(x, y) {
                total += lum;
                count += 1;
            }
        }
    }
    let key = (if count > 0 {
        total / count as f64
    } else if all_count > 0 {
        all / all_count as f64
    } else {
        0.18
    })
    .max(FLOOR_Y)
    .log2();

    let short_side = w.min(h);
    let scale = if short_side as f64 / 384.0 > 1.0 {
        (short_side as f64 / 384.0).floor() as usize
    } else {
        1
    };
    let lw = ((w as f64) / scale as f64).ceil() as usize;
    let lh = ((h as f64) / scale as f64).ceil() as usize;
    let coeff = shadows_coefficients(amount, if w.max(h) as f64 >= t.normal_from { 1 } else { 0 }, t);
    let mut model = ShadowsModel {
        key,
        lw,
        lh,
        scale,
        sa: vec![0.0; lw * lh],
        sb: vec![0.0; lw * lh],
        coeff,
        x_count: t.x_count,
        k_count: t.k_count,
        x_low: t.x_low,
        x_step: t.x_step,
        k0: 0,
        k1: 0,
        kt: 0.0,
    };
    let kp = ((key - t.k_low) / t.k_step).clamp(0.0, t.k_count as f64 - 1.0);
    let k0 = (kp.floor() as usize).min(t.k_count - 1);
    model.k0 = k0;
    model.k1 = if k0 + 1 < t.k_count { k0 + 1 } else { k0 };
    model.kt = kp - k0 as f64;

    // the low plane: log2 luminance accumulated onto the grid (f32 stores)
    let mut low = vec![0f32; lw * lh];
    let mut weight = vec![0f32; lw * lh];
    for y in 0..h {
        let low_row = (y / scale) * lw;
        for x in 0..w {
            let p = (y * w + x) * 4;
            if !(plane[p + 3] > 0.0) {
                continue;
            }
            let lum = lum_at(p);
            if lum <= FLOOR_Y {
                continue;
            }
            let cell = low_row + x / scale;
            low[cell] += (lum.log2()) as f32;
            weight[cell] += 1.0;
        }
    }
    // fillCrtShadowsPlane: guided-filter the low plane (f32 stores)
    let cells = lw * lh;
    for i in 0..cells {
        low[i] = if weight[i] > 0.0 { low[i] / weight[i] } else { key as f32 };
    }
    let low_short = lw.min(lh);
    let mut radius = ((0.25 * low_short as f64 + 0.5).floor()) as usize;
    if radius < 1 {
        radius = 1;
    }
    let epsilon = 1.5f64;
    let mut mean = vec![0f32; cells];
    let mut square = vec![0f32; cells];
    let mut a = vec![0f32; cells];
    let mut b = vec![0f32; cells];
    box_mean_f32(&mut low, &mut mean, lw, lh, radius);
    for i in 0..cells {
        a[i] = low[i] * low[i];
    }
    box_mean_f32(&mut a, &mut square, lw, lh, radius);
    for i in 0..cells {
        let variance = (square[i] as f64 - mean[i] as f64 * mean[i] as f64).max(0.0);
        a[i] = (variance / (variance + epsilon)) as f32;
        b[i] = (mean[i] as f64 - a[i] as f64 * mean[i] as f64) as f32;
    }
    box_mean_f32(&mut a, &mut model.sa, lw, lh, radius);
    box_mean_f32(&mut b, &mut model.sb, lw, lh, radius);

    let srgb_encode = |v: f64| -> f64 {
        if v <= 0.0031308 {
            v * 12.92
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        }
    };
    for y in 0..h {
        for x in 0..w {
            let p = (y * w + x) * 4;
            let alpha = plane[p + 3] as f64;
            if !(alpha > 0.0) {
                continue;
            }
            let inv = 1.0 / alpha;
            let (r, g, b) = (
                srgb_decode((plane[p] as f64 * inv).min(1.0)),
                srgb_decode((plane[p + 1] as f64 * inv).min(1.0)),
                srgb_decode((plane[p + 2] as f64 * inv).min(1.0)),
            );
            let lum = rec709(r, g, b);
            if lum <= FLOOR_Y {
                continue;
            }
            let gain = shadows_gain_at(&model, x, y, lum.log2());
            plane[p] = (srgb_encode((r * gain).min(4.0)).min(1.0) * alpha) as f32;
            plane[p + 1] = (srgb_encode((g * gain).min(4.0)).min(1.0) * alpha) as f32;
            plane[p + 2] = (srgb_encode((b * gain).min(4.0)).min(1.0) * alpha) as f32;
        }
    }
}
