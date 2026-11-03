//! psd/icc.rs — a minimal ICC profile reader, ported 1:1 from src/icc.ts:
//! header + tag table, lut16Type ('mft2') and lutAToBType ('mAB ') /
//! lutBToAType ('mBA ') pipelines with curve/parametric curves, matrix and
//! multilinear CLUT evaluation, and the legacy 16-bit Lab PCS encoding
//! (ICC v2). Windows ships SWOP (RSWOP.icm) in System32/spool/drivers/color
//! on every machine, so the CMYK corpus path needs no downloads.

/// One ICC curve: the identity, a power, a table, or a parametric
/// segment set (ICC v4 parametricCurveType types 0–4).
#[derive(Clone, Debug)]
pub enum IccCurve {
    Id,
    Gamma(f64),
    Table(Vec<f32>),
    Para { f: u16, p: Vec<f64> },
}

pub struct IccLut16 {
    pub input_channels: usize,
    pub output_channels: usize,
    pub grid: usize,
    /// s15.16 numbers, row-major 3×3 (applied to XYZ-style inputs only)
    pub matrix: [f64; 9],
    pub input_entries: usize,
    pub output_entries: usize,
    pub input_tables: Vec<u16>,
    pub clut: Vec<u16>,
    pub output_tables: Vec<u16>,
}

pub struct IccClut {
    pub grid: Vec<usize>,
    pub precision: u8,
    pub data: Vec<u8>,
}

pub struct IccLutAB {
    /// true = 'mAB ', false = 'mBA '
    pub mab: bool,
    pub input_channels: usize,
    pub output_channels: usize,
    /// processing elements, each optional
    pub a_curves: Option<Vec<IccCurve>>,
    pub clut: Option<IccClut>,
    pub m_curves: Option<Vec<IccCurve>>,
    /// row-major 3×4 (s15.16): three rows, constant column last
    pub matrix: Option<[f64; 12]>,
    pub b_curves: Option<Vec<IccCurve>>,
}

pub enum IccTransform {
    Lut16(IccLut16),
    LutAB(IccLutAB),
}

pub struct IccProfile {
    pub color_space: String,
    pub pcs: String,
    /// media white from wtpt (D50-adapted XYZ as stored)
    pub white: Option<[f64; 3]>,
    pub black: Option<[f64; 3]>,
    /// intent slot 0..2 → pipeline
    pub a2b: Vec<(u32, IccTransform)>,
    pub b2a: Vec<(u32, IccTransform)>,
}

/* ---- big-endian reads over the byte slice ---- */

fn u32b(b: &[u8], at: usize) -> u32 {
    (b[at] as u32) << 24 | (b[at + 1] as u32) << 16 | (b[at + 2] as u32) << 8 | b[at + 3] as u32
}
fn u16b(b: &[u8], at: usize) -> u16 {
    (b[at] as u16) << 8 | b[at + 1] as u16
}
fn s15_16(b: &[u8], at: usize) -> f64 {
    (u32b(b, at) as i32) as f64 / 65536.0
}
fn sig(b: &[u8], at: usize, n: usize) -> String {
    b[at..at + n].iter().map(|&c| c as char).collect()
}

/// Parses an ICC profile; Err on anything malformed/unsupported.
pub fn parse_icc(bytes: &[u8]) -> Result<IccProfile, String> {
    let b = bytes;
    if b.len() < 132 {
        return Err("too small".into());
    }
    if sig(b, 36, 4) != "acsp" {
        return Err("missing acsp signature".into());
    }
    let color_space = sig(b, 16, 4).trim().to_string();
    let pcs = sig(b, 20, 4).trim().to_string();

    let n = u32b(b, 128);
    if n > 1024 {
        return Err(format!("tag count {n}"));
    }
    let mut tags: Vec<(String, usize, usize)> = Vec::new();
    for i in 0..n as usize {
        let at = 132 + i * 12;
        tags.push((sig(b, at, 4), u32b(b, at + 4) as usize, u32b(b, at + 8) as usize));
    }
    let tag = |key: &str| tags.iter().find(|(k, _, _)| k == key).map(|(_, o, s)| (*o, *s));

    let xyz_tag = |off: usize| -> [f64; 3] { [s15_16(b, off + 8), s15_16(b, off + 12), s15_16(b, off + 16)] };
    let is_xyz = |at: usize| sig(b, at, 4) == "XYZ " || sig(b, at, 4) == "xyz ";

    let white = tag("wtpt").filter(|&(o, _)| is_xyz(o)).map(|(o, _)| xyz_tag(o));
    let black = tag("bkpt").filter(|&(o, _)| is_xyz(o)).map(|(o, _)| xyz_tag(o));

    let mut a2b = Vec::new();
    let mut b2a = Vec::new();
    for slot in 0u32..3 {
        if let Some((o, s)) = tag(&format!("A2B{slot}")) {
            a2b.push((slot, parse_transform(b, o, s)?));
        }
        if let Some((o, s)) = tag(&format!("B2A{slot}")) {
            b2a.push((slot, parse_transform(b, o, s)?));
        }
    }
    if a2b.is_empty() {
        return Err("no A2B/B2A pipeline tags found".into());
    }
    Ok(IccProfile { color_space, pcs, white, black, a2b, b2a })
}

fn parse_transform(b: &[u8], off: usize, size: usize) -> Result<IccTransform, String> {
    let t = sig(b, off, 4);
    match t.as_str() {
        "mft2" => Ok(IccTransform::Lut16(parse_lut16(b, off, size)?)),
        "mAB " | "mBA " => Ok(IccTransform::LutAB(parse_lut_ab(b, off, size, t == "mAB ")?)),
        other => Err(format!("tag type {other} not supported (lut16 'mft2', 'mAB ', 'mBA ' only)")),
    }
}

fn parse_lut16(b: &[u8], off: usize, size: usize) -> Result<IccLut16, String> {
    let input_channels = b[off + 8] as usize;
    let output_channels = b[off + 9] as usize;
    let grid = b[off + 10] as usize;
    if !(1..=4).contains(&input_channels) || !(1..=4).contains(&output_channels) || grid < 2 {
        return Err(format!("lut16 shape {input_channels}→{output_channels} grid {grid}"));
    }
    let matrix = [
        s15_16(b, off + 12), s15_16(b, off + 16), s15_16(b, off + 20),
        s15_16(b, off + 24), s15_16(b, off + 28), s15_16(b, off + 32),
        s15_16(b, off + 36), s15_16(b, off + 40), s15_16(b, off + 44),
    ];
    let at = off + 48;
    let input_entries = (u16b(b, at) as usize).max(2);
    let output_entries = (u16b(b, at + 2) as usize).max(2);
    let mut p = at + 4;
    let cells = grid.pow(input_channels as u32);
    let want = input_channels * input_entries + cells * output_channels + output_channels * output_entries;
    if p + want * 2 > off + size + 2 {
        return Err("lut16 tables overflow the tag".into());
    }
    let mut input_tables = vec![0u16; input_channels * input_entries];
    for (i, v) in input_tables.iter_mut().enumerate() {
        *v = u16b(b, p + i * 2);
    }
    p += input_tables.len() * 2;
    let mut clut = vec![0u16; cells * output_channels];
    for (i, v) in clut.iter_mut().enumerate() {
        *v = u16b(b, p + i * 2);
    }
    p += clut.len() * 2;
    let mut output_tables = vec![0u16; output_channels * output_entries];
    for (i, v) in output_tables.iter_mut().enumerate() {
        *v = u16b(b, p + i * 2);
    }
    Ok(IccLut16 { input_channels, output_channels, grid, matrix, input_entries, output_entries, input_tables, clut, output_tables })
}

/* ---- curves (curveType / parametricCurveType) ---- */

fn para_count(f: u16) -> Option<usize> {
    Some(match f { 0 => 1, 1 => 3, 2 => 4, 3 => 5, 4 => 7, _ => return None })
}

fn parse_one_curve(b: &[u8], off: usize, _end: usize) -> Result<IccCurve, String> {
    let t = sig(b, off, 4);
    if t == "curv" {
        let count = u32b(b, off + 8) as usize;
        return match count {
            0 => Ok(IccCurve::Id),
            1 => Ok(IccCurve::Gamma(f64::from(u16b(b, off + 12)) / 256.0)),
            _ => Ok(IccCurve::Table((0..count).map(|i| (f64::from(u16b(b, off + 12 + i * 2)) / 65535.0) as f32).collect())),
        };
    }
    if t == "para" {
        let f = u16b(b, off + 8);
        let param_count = para_count(f).ok_or_else(|| format!("parametric curve type {f}"))?;
        let p: Vec<f64> = (0..param_count).map(|i| s15_16(b, off + 12 + i * 4)).collect();
        return Ok(IccCurve::Para { f, p });
    }
    Err(format!("curve type {t} at {off} (curv/para only, ends {_end})"))
}

/// `n` consecutive curves starting at `off` (element sets in mAB tags).
fn parse_curve_set(b: &[u8], off: usize, n: usize, end: usize) -> Result<Vec<IccCurve>, String> {
    let mut out = Vec::new();
    let mut at = off;
    for i in 0..n {
        if at + 12 > end {
            return Err(format!("curve set truncated at channel {i}"));
        }
        out.push(parse_one_curve(b, at, end)?);
        let step = if sig(b, at, 4) == "para" {
            12 + para_count(u16b(b, at + 8)).unwrap_or(0) * 4
        } else {
            12 + u32b(b, at + 8) as usize * 2
        };
        at += step;
    }
    Ok(out)
}

fn parse_lut_ab(b: &[u8], off: usize, size: usize, mab: bool) -> Result<IccLutAB, String> {
    let input_channels = b[off + 8] as usize;
    let output_channels = b[off + 9] as usize;
    if !(1..=4).contains(&input_channels) || !(1..=4).contains(&output_channels) {
        return Err(format!("{} shape {input_channels}→{output_channels}", if mab { "mAB" } else { "mBA" }));
    }
    let end = off + size;
    // element offsets are relative to the tag start; 0 = element absent. mBA
    // (BtoA) keeps the same slots but the pipeline runs in reverse.
    let curve_count = if mab { output_channels } else { input_channels };
    let b_at = u32b(b, off + 10) as usize;
    let matrix_at = u32b(b, off + 14) as usize;
    let m_at = u32b(b, off + 18) as usize;
    let clut_at = u32b(b, off + 22) as usize;
    let a_at = u32b(b, off + 26) as usize;

    let mut clut = None;
    if clut_at != 0 {
        let at = off + clut_at;
        let mut grid = Vec::new();
        for c in 0..input_channels {
            let g = b[at + c] as usize;
            if g < 2 {
                return Err(format!("mAB clut grid {g}"));
            }
            grid.push(g);
        }
        // grid points pad to a 4-byte boundary of the clut element itself, then
        // precision + 3 reserved, then the samples
        let data_at = at + input_channels + (4 - (input_channels % 4)) % 4;
        let precision = b[data_at];
        if precision != 1 && precision != 2 && precision != 4 {
            return Err(format!("mAB clut precision {precision}"));
        }
        let mut cells = output_channels;
        for g in &grid {
            cells *= g;
        }
        let bytes = match precision { 1 => 1, 2 => 2, _ => 4 };
        clut = Some(IccClut { grid, precision, data: b[data_at + 4..(data_at + 4 + cells * bytes).min(b.len())].to_vec() });
    }
    let mut matrix = None;
    if matrix_at != 0 {
        let mut m = [0.0f64; 12];
        for (i, v) in m.iter_mut().enumerate() {
            *v = s15_16(b, off + matrix_at + i * 4);
        }
        matrix = Some(m);
    }
    Ok(IccLutAB {
        mab, input_channels, output_channels,
        a_curves: if a_at != 0 { Some(parse_curve_set(b, off + a_at, if mab { input_channels } else { output_channels }, end)?) } else { None },
        clut,
        m_curves: if m_at != 0 { Some(parse_curve_set(b, off + m_at, curve_count, end)?) } else { None },
        matrix,
        b_curves: if b_at != 0 { Some(parse_curve_set(b, off + b_at, curve_count, end)?) } else { None },
    })
}

fn sample_curve(table: &[u16], entries: usize, t: f64) -> f64 {
    let x = t.clamp(0.0, 1.0) * (entries - 1) as f64;
    let i = ((entries - 2) as f64).min(x.floor()) as usize;
    (f64::from(table[i]) + (f64::from(table[i + 1]) - f64::from(table[i])) * (x - i as f64)) / 65535.0
}

fn curve_apply(c: &IccCurve, t: f64) -> f64 {
    let x = t.clamp(0.0, 1.0);
    match c {
        IccCurve::Id => x,
        IccCurve::Gamma(g) => x.powf(*g),
        IccCurve::Table(table) => {
            let n = table.len();
            let fx = x * (n - 1) as f64;
            let i = (((n - 2) as f64).min(fx.floor())) as usize;
            f64::from(table[i]) + (f64::from(table[i + 1]) - f64::from(table[i])) * (fx - i as f64)
        }
        IccCurve::Para { f, p } => {
            let g = p[0];
            let a = p.get(1).copied().unwrap_or(0.0);
            let bb = p.get(2).copied().unwrap_or(0.0);
            let cc = p.get(3).copied().unwrap_or(0.0);
            let d = p.get(4).copied().unwrap_or(0.0);
            let e = p.get(5).copied().unwrap_or(0.0);
            let f2 = p.get(6).copied().unwrap_or(0.0);
            match f {
                0 => x.powf(g),
                1 => if x >= -bb / a { (a * x + bb).powf(g) } else { 0.0 },
                2 => if x >= -bb / a { (a * x + bb).powf(g) + cc } else { cc },
                3 => if x >= d { (a * x + bb).powf(g) } else { cc * x },
                _ => if x >= d { (a * x + bb).powf(g) + e } else { cc * x + f2 },
            }
        }
    }
}

/// One CLUT sample, precision-aware (mft2 data is already u16).
fn clut_sample(clut: &IccClut, cell: usize, ch: usize) -> f64 {
    let i = cell + ch;
    match clut.precision {
        1 => f64::from(clut.data.get(i).copied().unwrap_or(0)) / 255.0,
        2 => {
            let j = i * 2;
            f64::from((u16::from(clut.data.get(j).copied().unwrap_or(0)) << 8)
                | clut.data.get(j + 1).copied().unwrap_or(0) as u16) / 65535.0
        }
        _ => {
            let j = i * 4;
            f64::from(u32::from_be_bytes([
                clut.data.get(j).copied().unwrap_or(0),
                clut.data.get(j + 1).copied().unwrap_or(0),
                clut.data.get(j + 2).copied().unwrap_or(0),
                clut.data.get(j + 3).copied().unwrap_or(0),
            ])) / 4294967295.0
        }
    }
}

/// Multilinear interpolation over an ic-dimensional lattice whose grid may
/// differ per axis; `lookup(cell, channel)` gives a lattice sample.
fn multilinear(ic: usize, grid: &[usize], coords: &[f64], base: &[usize], oc: usize,
               lookup: impl Fn(usize, usize) -> f64) -> Vec<f64> {
    let mut out = vec![0.0; oc];
    let mut strides = vec![0usize; ic];
    strides[ic - 1] = oc;
    for c in (0..ic.saturating_sub(1)).rev() {
        strides[c] = strides[c + 1] * grid[c + 1];
    }
    let corners = 1usize << ic;
    for corner in 0..corners {
        let mut w = 1.0f64;
        let mut cell = 0usize;
        for c in 0..ic {
            let bit = (corner >> c) & 1;
            w *= if bit != 0 { coords[c] } else { 1.0 - coords[c] };
            cell += (base[c] + bit) * strides[c];
        }
        if w == 0.0 {
            continue;
        }
        for (o, v) in out.iter_mut().enumerate() {
            *v += w * lookup(cell, o);
        }
    }
    out
}

/// Runs one lut16 pipeline: normalized 0..1 in → out. Order per the spec:
/// input curves → matrix (3×3, XYZ-PCS inputs only) → CLUT → output curves.
pub fn lut16_apply(lut: &IccLut16, input: &[f64]) -> Vec<f64> {
    let (ic, oc, grid) = (lut.input_channels, lut.output_channels, lut.grid);
    let mut curved = Vec::with_capacity(ic);
    for c in 0..ic {
        curved.push(sample_curve(&lut.input_tables[c * lut.input_entries..(c + 1) * lut.input_entries], lut.input_entries, input[c]));
    }
    let clut_in: Vec<f64> = if ic == 3 {
        (0..3).map(|r| lut.matrix[r * 3] * curved[0] + lut.matrix[r * 3 + 1] * curved[1] + lut.matrix[r * 3 + 2] * curved[2]).collect()
    } else {
        curved.clone()
    };
    let mut coords = Vec::with_capacity(ic);
    let mut base = Vec::with_capacity(ic);
    for c in 0..ic {
        let x = clut_in[c].clamp(0.0, 1.0) * (grid - 1) as f64;
        let b = (((grid - 2) as f64).min(x.floor())) as usize;
        base.push(b);
        coords.push(x - b as f64);
    }
    let grid_full = vec![grid; ic];
    let out = multilinear(ic, &grid_full, &coords, &base, oc, |cell, ch| f64::from(lut.clut[cell + ch]) / 65535.0);
    out.iter().enumerate().map(|(o, t)| {
        sample_curve(&lut.output_tables[o * lut.output_entries..(o + 1) * lut.output_entries], lut.output_entries, *t)
    }).collect()
}

/// Runs one mAB/mBA pipeline: normalized 0..1 in → out. mAB processes
/// A curves → CLUT → M curves → matrix → B curves; mBA runs the same
/// elements in reverse (B → matrix → M → CLUT → A).
pub fn lut_ab_apply(t: &IccLutAB, input: &[f64]) -> Vec<f64> {
    let (ic, oc) = (t.input_channels, t.output_channels);
    let first = if t.mab { t.a_curves.as_ref() } else { t.b_curves.as_ref() };
    let last = if t.mab { t.b_curves.as_ref() } else { t.a_curves.as_ref() };
    let mut v: Vec<f64> = input.iter().take(ic).copied().collect();
    if let Some(f) = first {
        for (c, x) in v.iter_mut().enumerate() {
            *x = curve_apply(&f[c], *x);
        }
    }
    if let Some(cl) = &t.clut {
        let mut coords = Vec::with_capacity(ic);
        let mut base = Vec::with_capacity(ic);
        for c in 0..ic {
            let x = v[c].clamp(0.0, 1.0) * (cl.grid[c] - 1) as f64;
            let b = (((cl.grid[c] - 2) as f64).min(x.floor())) as usize;
            base.push(b);
            coords.push(x - b as f64);
        }
        v = multilinear(ic, &cl.grid, &coords, &base, oc, |cell, ch| clut_sample(cl, cell, ch));
    }
    if let Some(m) = &t.m_curves {
        for (c, x) in v.iter_mut().enumerate() {
            *x = curve_apply(&m[c], *x);
        }
    }
    if let Some(m) = &t.matrix {
        if v.len() == 3 {
            v = vec![
                m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + m[3],
                m[4] * v[0] + m[5] * v[1] + m[6] * v[2] + m[7],
                m[8] * v[0] + m[9] * v[1] + m[10] * v[2] + m[11],
            ];
        }
    }
    if let Some(l) = last {
        for (c, x) in v.iter_mut().enumerate() {
            *x = curve_apply(&l[c], *x);
        }
    }
    v
}

/// Runs whichever pipeline a profile tag parsed to.
pub fn icc_apply(t: &IccTransform, input: &[f64]) -> Vec<f64> {
    match t {
        IccTransform::Lut16(l) => lut16_apply(l, input),
        IccTransform::LutAB(l) => lut_ab_apply(l, input),
    }
}

/* ---- PCS Lab, legacy ICC v2 16-bit encoding ---- */

/// Lab (L 0..100, ab ±128) → the v2 u16 encoding, as 0..1 lut input.
pub fn lab_to_lut16(l: f64, a: f64, b: f64) -> [f64; 3] {
    // L spans 0..0xff00 of the 0xffff range
    let l = l.clamp(0.0, 100.0) / 100.0 * (0xff00 as f64 / 0xffff as f64);
    let a = (a.clamp(-128.0, 127.5) + 128.0) / 255.0;
    let b = (b.clamp(-128.0, 127.5) + 128.0) / 255.0;
    [l, a, b]
}

/// The v2 u16 lut output (0..1) → Lab.
pub fn lut16_to_lab(l: f64, a: f64, b: f64) -> [f64; 3] {
    [l * (0xffff as f64 / 0xff00 as f64) * 100.0, a * 255.0 - 128.0, b * 255.0 - 128.0]
}
