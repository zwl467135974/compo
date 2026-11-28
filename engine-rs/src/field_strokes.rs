//! field-strokes — the Rust mirror of the planner in src/paint/field-strokes.ts
//! and of the tone-bands kernel it measures its palette with
//! (src/paint/tone-bands.ts), for `compo-rs apply`'s `fieldStrokes`. The same
//! arithmetic in the same order: doubles where TS computes in doubles, f32
//! where a Float32Array stores, JS's `Math.round` and `Math.hypot`, and —
//! through `js_trig` — its `atan2`, `cos` and `sin`. The gate is
//! `scripts/rust-field-strokes-parity.mjs`: the same op through both engines
//! plans the same strokes and writes the same file, byte for byte.
//!
//! What the mirror does not carry, and refuses by name: a bake through the
//! shared TS brush engine (`bake: true` / `'ts'` — another rasterizer, kept
//! in TS for the recipes recorded before `'native'`), and a source or a mask
//! the compositor would alter before the op reads it (a transform, opacity,
//! a mask, effects …). Those go to the TS CLI.

use crate::fail;
use serde_json::{json, Map, Value};
use std::path::Path;

// ---- JS numbers ----------------------------------------------------------------

/// JS Math.round — half toward +∞
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// JS Math.min / Math.max: NaN propagates
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

/// a number as JS prints it in a message: `200`, never `200.0`
fn bound(v: f64) -> String {
    if v.fract() == 0.0 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

/// a JSON value as a JS expression reads it in `Number.isFinite` position: a
/// number is itself, anything else is NaN
fn number(v: &Value) -> f64 {
    v.as_f64().unwrap_or(f64::NAN)
}

/// ToNumber over what JSON carries: a numeric string is its number, an
/// empty one 0, `null` 0, a boolean 0 or 1, an array or an object NaN
fn to_number(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Value::Null => 0.0,
        _ => f64::NAN,
    }
}

/// a double as JSON.stringify prints it: an integer when it is one, null for
/// NaN (as the serializer would)
fn num(v: f64) -> Value {
    crate::hygiene::js_numbers(json!(v))
}

/// `clamp(v, max)` of the TS: 0 below, `max` above
fn clamp_idx(i: isize, len: usize) -> usize {
    i.max(0).min(len as isize - 1) as usize
}

fn clamp(v: f64, max: f64) -> f64 {
    if v < 0.0 {
        0.0
    } else if v > max {
        max
    } else {
        v
    }
}

/// JS truthiness of a Float32Array element: 0 and NaN are falsy
fn truthy(v: f32) -> bool {
    v != 0.0 && !v.is_nan()
}

// ---- tone bands (src/paint/tone-bands.ts) ---------------------------------------

const MIN_GAP: f64 = 6.0;

/// Rec. 709 luma of a straight-alpha pixel
fn luma(d: &[u8], i: usize) -> f64 {
    0.2126 * d[i] as f64 + 0.7152 * d[i + 1] as f64 + 0.0722 * d[i + 2] as f64
}

/// lumaField: each pixel's luma × its alpha / 255, through three box passes
/// of `blur` px when asked
pub fn luma_field(d: &[u8], w: usize, h: usize, blur: f64) -> Vec<f32> {
    let n = w * h;
    let mut f = vec![0f32; n];
    for p in 0..n {
        f[p] = ((luma(d, p * 4) * d[p * 4 + 3] as f64) / 255.0) as f32;
    }
    let r = js_max(0.0, js_round(blur)) as usize;
    if r > 0 {
        let den = (2 * r + 1) as f64;
        let ri = r as isize;
        // three box passes ≈ a Gaussian; each is separable and O(n)
        for _ in 0..3 {
            let mut tmp = vec![0f32; n];
            for y in 0..h {
                let row = y * w;
                let mut sum = 0f64;
                for x in -(ri)..=(ri) {
                    sum += f[row + clamp_idx(x, w)] as f64;
                }
                for x in 0..w {
                    tmp[row + x] = (sum / den) as f32;
                    let x = x as isize;
                    sum += f[row + clamp_idx(x + ri + 1, w)] as f64 - f[row + clamp_idx(x - ri, w)] as f64;
                }
            }
            let mut out = vec![0f32; n];
            for x in 0..w {
                let mut sum = 0f64;
                for y in -(ri)..=(ri) {
                    sum += tmp[clamp_idx(y, h) * w + x] as f64;
                }
                for y in 0..h {
                    out[y * w + x] = (sum / den) as f32;
                    let y = y as isize;
                    sum += tmp[clamp_idx(y + ri + 1, h) * w + x] as f64 - tmp[clamp_idx(y - ri, h) * w + x] as f64;
                }
            }
            f = out;
        }
    }
    f
}

/// autoLevels: `count` ascending luma stops spanning what the region holds —
/// equal-population quantiles cut at the 2nd and 98th percentile, a pair
/// closer than MIN_GAP giving up a stop and the widest gap split at the mass
/// inside it. `count` itself is had whole or not: the list has its whole
/// part (ToLength), the formulas use it as given (bands 4.7 is not bands 4).
pub fn auto_levels(field: &[f32], weight: Option<&[f32]>, count: f64) -> Vec<f64> {
    let len = count.max(0.0) as usize;
    let mut hist = [0f64; 257];
    let mut total = 0f64;
    for p in 0..field.len() {
        let wt = match weight {
            Some(w) => w[p] as f64,
            None => 1.0,
        };
        if wt <= 0.0 {
            continue;
        }
        let v = js_min(256.0, js_max(0.0, field[p] as f64));
        let lo = v.floor();
        let t = v - lo;
        hist[lo as usize] += wt * (1.0 - t);
        hist[(lo as usize + 1).min(256)] += wt * t;
        total += wt;
    }
    if total <= 0.0 {
        return (0..len).map(|k| (255.0 * k as f64) / js_max(1.0, count - 1.0)).collect();
    }
    let at = |q: f64| -> f64 {
        let want = q * total;
        let mut run = 0f64;
        for (b, h) in hist.iter().enumerate() {
            run += h;
            if run >= want {
                return b as f64;
            }
        }
        256.0
    };
    let mut levels: Vec<f64> = (0..len).map(|k| at(0.02 + (0.96 * k as f64) / js_max(1.0, count - 1.0))).collect();
    if levels.len() < 2 {
        return levels;
    }

    /// the mass of the pixels strictly between two stops
    let mass_between = |a: f64, b: f64| -> f64 {
        let mut m = 0f64;
        let mut i = a.floor() + 1.0;
        while i <= b.floor() {
            m += hist[i as usize];
            i += 1.0;
        }
        m
    };
    /// the bin holding half the mass between two stops
    let middle = |a: f64, b: f64| -> f64 {
        let mass = mass_between(a, b);
        if mass <= 0.0 {
            return (a + b) / 2.0;
        }
        let mut run = 0f64;
        let mut i = a.floor() + 1.0;
        while i <= b.floor() {
            run += hist[i as usize];
            if run >= mass / 2.0 {
                return i;
            }
            i += 1.0;
        }
        (a + b) / 2.0
    };
    /// the gaps between neighbouring stops, widest first
    let gaps = |levels: &[f64]| -> Vec<usize> {
        let mut idx: Vec<usize> = (0..levels.len() - 1).collect();
        idx.sort_by(|&x, &y| (levels[y + 1] - levels[y]).partial_cmp(&(levels[x + 1] - levels[x])).unwrap());
        idx
    };
    // a split earns its stop only when both sides hold pixels (1% of the
    // region each): two tones with nothing between them stay two stops
    let min_mass = total * 0.01;
    /// where the gap after stop `k` takes a stop, or None when it has no room
    let split = |levels: &[f64], k: usize| -> Option<f64> {
        let (a, b) = (levels[k], levels[k + 1]);
        if b - a < 2.0 * MIN_GAP {
            return None;
        }
        let mid = js_min(b - MIN_GAP, js_max(a + MIN_GAP, middle(a, b)));
        if mass_between(a, mid) >= min_mass && mass_between(mid, b) >= min_mass {
            Some(mid)
        } else {
            None
        }
    };
    let mut turn = 0;
    while (turn as f64) < 4.0 * count && levels.len() >= 2 {
        let order = gaps(&levels);
        let tight = order[order.len() - 1];
        if levels[tight + 1] - levels[tight] >= MIN_GAP {
            break;
        }
        levels.remove(tight + 1);
        if levels.len() < 2 {
            break;
        }
        // the stop goes where the tones have room: the widest gap that splits
        for k in gaps(&levels) {
            if let Some(mid) = split(&levels, k) {
                levels.insert(k + 1, mid);
                break;
            }
        }
        turn += 1;
    }
    levels
}

/// one stop of the luminance → colour curve
#[derive(Clone, Copy)]
pub struct ToneStop {
    pub level: f64,
    pub color: [f64; 3],
    pub votes: f64,
}

/// toneCurve: at each stop the mean colour of the pixels at that luminance —
/// a triangular window centred on the stop, half as wide as its widest gap to
/// a neighbour; a stop too few pixels voted for takes its neighbours'
/// interpolation
fn tone_curve(d: &[u8], field: &[f32], weight: Option<&[f32]>, levels: &[f64]) -> Vec<ToneStop> {
    let n = levels.len();
    let mut sum = vec![[0f64; 3]; n];
    let mut votes = vec![0f64; n];
    // half the widest gap to a neighbouring stop, per stop
    let reach: Vec<f64> = (0..n)
        .map(|k| {
            let left = if k > 0 { levels[k] - levels[k - 1] } else { 0.0 };
            let right = if k + 1 < n { levels[k + 1] - levels[k] } else { 0.0 };
            js_max(left, right) / 2.0
        })
        .collect();
    for p in 0..field.len() {
        let wt = match weight {
            Some(w) => w[p] as f64,
            None => 1.0,
        };
        if wt <= 0.0 {
            continue;
        }
        let a = d[p * 4 + 3] as f64 / 255.0;
        if a <= 0.0 {
            continue;
        }
        let v = field[p] as f64;
        let mut lo = 0usize;
        while lo + 2 < n && v > levels[lo + 1] {
            lo += 1;
        }
        // only the stop below and the stop above can be within reach (a single
        // stop takes every pixel: the mean colour of the whole region)
        for j in [lo, lo + 1] {
            if j >= n {
                continue;
            }
            let h = reach[j];
            let f = if h > 0.0 { 1.0 - (v - levels[j]).abs() / h } else { 1.0 };
            if f <= 0.0 {
                continue;
            }
            let w = wt * f * a;
            sum[j][0] += (d[p * 4] as f64 * w) / a;
            sum[j][1] += (d[p * 4 + 1] as f64 * w) / a;
            sum[j][2] += (d[p * 4 + 2] as f64 * w) / a;
            votes[j] += w;
        }
    }
    const MIN_VOTES: f64 = 40.0;
    let mut known: Vec<Option<[f64; 3]>> = (0..n)
        .map(|j| {
            if votes[j] >= MIN_VOTES {
                Some([sum[j][0] / votes[j], sum[j][1] / votes[j], sum[j][2] / votes[j]])
            } else {
                None
            }
        })
        .collect();
    for j in 0..n {
        if known[j].is_some() {
            continue;
        }
        let mut a = j as isize - 1;
        let mut b = j + 1;
        while a >= 0 && known[a as usize].is_none() {
            a -= 1;
        }
        while b < n && known[b].is_none() {
            b += 1;
        }
        known[j] = Some(if a < 0 && b >= n {
            [128.0; 3]
        } else if a < 0 {
            known[b].unwrap()
        } else if b >= n {
            known[a as usize].unwrap()
        } else {
            let ka = known[a as usize].unwrap();
            let kb = known[b].unwrap();
            let t = if levels[b] == levels[a as usize] {
                0.0
            } else {
                (levels[j] - levels[a as usize]) / (levels[b] - levels[a as usize])
            };
            [ka[0] + (kb[0] - ka[0]) * t, ka[1] + (kb[1] - ka[1]) * t, ka[2] + (kb[2] - ka[2]) * t]
        });
    }
    (0..n)
        .map(|j| ToneStop {
            level: levels[j],
            color: [js_min(255.0, js_max(0.0, known[j].unwrap()[0])), js_min(255.0, js_max(0.0, known[j].unwrap()[1])), js_min(255.0, js_max(0.0, known[j].unwrap()[2]))],
            votes: votes[j],
        })
        .collect()
}

/// pruneStops: a stop whose measured colour is the previous kept stop's
/// (every channel within `tolerance`) carries nothing a plate could show
fn prune_stops(stops: Vec<ToneStop>, tolerance: f64) -> Vec<ToneStop> {
    let mut kept: Vec<ToneStop> = Vec::new();
    for s in stops {
        if let Some(last) = kept.last() {
            if (0..3).all(|c| (last.color[c] - s.color[c]).abs() <= tolerance) {
                continue;
            }
        }
        kept.push(s);
    }
    kept
}

// ---- the palette ---------------------------------------------------------------

/// a palette stop: a colour at its luma
#[derive(Clone, Copy)]
pub struct PaletteStop {
    pub level: f64,
    pub color: [f64; 3],
}

/// how the palette was asked for
struct PaletteAsk {
    /// given as stops — the curve a tone layer recorded
    stops: Option<Vec<PaletteStop>>,
    /// measured off this picture instead of the direction source
    from: Option<Vec<u8>>,
    bands: Option<Value>,
    levels: Option<Value>,
    colors: Option<Value>,
    blur: Option<Value>,
}

fn sorted_stops(mut stops: Vec<PaletteStop>) -> Vec<PaletteStop> {
    stops.sort_by(|a, b| a.level.partial_cmp(&b.level).unwrap());
    stops
}

/// measurePalette: the tone-bands curve of a picture over a region, its
/// colours rounded to bytes. Answers the stops and the luma field the strokes
/// read their tone from.
fn measure_palette(d: &[u8], w: usize, h: usize, weight: Option<&[f32]>, ask: &PaletteAsk) -> (Vec<PaletteStop>, Vec<f32>) {
    let blur = ask.blur.as_ref().map_or(1.0, to_number);
    let field = luma_field(d, w, h, blur);
    let levels = match &ask.levels {
        Some(Value::Array(l)) if !l.is_empty() && l.iter().all(|v| v.as_f64().is_some_and(|f| f.is_finite())) => l.iter().map(number).collect::<Vec<f64>>(),
        Some(_) => fail("fieldStrokes: palette.levels is a non-empty list of luminances (0..255)"),
        // `ask.bands ?? 5`
        None => auto_levels(&field, weight, ask.bands.as_ref().map_or(5.0, to_number)),
    };
    if levels.is_empty() {
        fail("fieldStrokes: palette.bands is 1 or more (or palette.levels has an entry)");
    }
    let curve = prune_stops(tone_curve(d, &field, weight, &levels), 8.0);
    let stops = curve
        .iter()
        .map(|s| PaletteStop { level: s.level, color: [js_round(s.color[0]), js_round(s.color[1]), js_round(s.color[2])] })
        .collect();
    (stops, field)
}

/// paletteOf: an explicit palette, each colour sitting at its own luma
fn palette_of(colors: &Value) -> Vec<PaletteStop> {
    let missing = "fieldStrokes: palette.colors needs at least one [r, g, b]";
    let arr = match colors {
        Value::Array(a) if !a.is_empty() => a,
        _ => fail(missing),
    };
    let bad = "fieldStrokes: palette.colors must be [r, g, b] triplets in 0..255";
    let stops: Vec<PaletteStop> = arr
        .iter()
        .map(|c| {
            let cs = match c {
                Value::Array(cs) if cs.len() == 3 => cs,
                _ => fail(bad),
            };
            let v: Vec<f64> = cs.iter().map(number).collect();
            if !v.iter().all(|x| x.is_finite() && *x >= 0.0 && *x <= 255.0) {
                fail(bad);
            }
            PaletteStop {
                level: 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2],
                color: [js_round(v[0]), js_round(v[1]), js_round(v[2])],
            }
        })
        .collect();
    sorted_stops(stops)
}

// ---- parameters ----------------------------------------------------------------

/// the parameters of a run: the given ones over the defaults, every range
/// normalized to an ascending pair, every value checked
#[derive(Clone, Copy)]
pub struct Params {
    radius: f64,
    spacing: f64,
    length: [f64; 2],
    width: [f64; 2],
    opacity: [f64; 2],
    hardness: f64,
    step: f64,
    min_coherence: f64,
    tone_below: f64,
    erode: f64,
    taper: f64,
    jitter: f64,
    shift: f64,
    seed: u32,
}

/// fieldStrokeParams. `get` answers a parameter as given (None: not given).
fn params(get: &dyn Fn(&str) -> Option<Value>) -> Params {
    let single = |key: &str, fallback: f64, what: &str, lo: f64, hi: f64| -> f64 {
        let x = match get(key) {
            None => fallback,
            Some(v) => number(&v),
        };
        if !x.is_finite() || x < lo || x > hi {
            fail(&format!("fieldStrokes: {what} must be {}..{}", bound(lo), bound(hi)));
        }
        x
    };
    let pair = |key: &str, fallback: [f64; 2], what: &str, lo: f64, hi: f64| -> [f64; 2] {
        let v = get(key);
        if let Some(Value::Array(a)) = &v {
            if a.len() != 2 {
                fail(&format!("fieldStrokes: {what} is a number or [min, max]"));
            }
        }
        let mut p = match &v {
            None => fallback,
            Some(Value::Array(a)) => [number(&a[0]), number(&a[1])],
            Some(v) => {
                let x = number(v);
                [x, x]
            }
        };
        if !(p[0].is_finite() && p[1].is_finite()) || js_min(p[0], p[1]) < lo || js_max(p[0], p[1]) > hi {
            fail(&format!("fieldStrokes: {what} must be {}..{} (a number or [min, max])", bound(lo), bound(hi)));
        }
        if p[1] < p[0] {
            p.reverse();
        }
        p
    };
    let radius = single("radius", 6.0, "radius", 0.0, 200.0);
    let spacing = single("spacing", 4.0, "spacing", 0.5, 400.0);
    let length = pair("length", [12.0, 30.0], "length", 1.0, 4000.0);
    let width = pair("width", [1.0, 2.0], "width", 0.5, 200.0);
    let opacity = pair("opacity", [0.35, 0.65], "opacity", 0.01, 1.0);
    let hardness = single("hardness", 0.85, "hardness", 0.0, 1.0);
    let step = single("step", 2.0, "step", 0.5, 50.0);
    let min_coherence = single("minCoherence", 0.1, "minCoherence", 0.0, 1.0);
    let mut erode = single("erode", 0.0, "erode", 0.0, 200.0);
    let taper = single("taper", 0.6, "taper", 0.0, 1.0);
    let jitter = single("jitter", 6.0, "jitter", 0.0, 128.0);
    let shift = single("shift", 0.2, "shift", 0.0, 1.0);
    let seed = single("seed", 7.0, "seed", 0.0, 2147483647.0).trunc() as u32;
    let tone_below = single("toneBelow", 0.0, "toneBelow", 0.0, 255.0);
    if erode == 0.0 {
        erode = js_max(1.0, js_round(width[1] / 2.0) + 1.0);
    }
    Params { radius, spacing, length, width, opacity, hardness, step, min_coherence, tone_below, erode, taper, jitter, shift, seed }
}

/// the resolved parameters as a recipe records them (the seed aside)
fn params_json(p: &Params) -> Value {
    let arr = |r: [f64; 2]| Value::Array(vec![num(r[0]), num(r[1])]);
    json!({
        "radius": num(p.radius), "spacing": num(p.spacing), "length": arr(p.length), "width": arr(p.width),
        "opacity": arr(p.opacity), "hardness": num(p.hardness), "step": num(p.step), "minCoherence": num(p.min_coherence),
        "erode": num(p.erode), "taper": num(p.taper), "jitter": num(p.jitter), "shift": num(p.shift), "toneBelow": num(p.tone_below),
    })
}

// ---- the direction field -------------------------------------------------------

pub struct FlowField {
    /// cos 2ψ of the direction ALONG the structures; ψ in radians from +x towards +y
    pub cx: Vec<f32>,
    /// sin 2ψ
    pub sy: Vec<f32>,
    /// 0..1: the tensor's own anisotropy times how far the neighbourhood agrees
    pub rel: Vec<f32>,
}

/// a running-sum box sum over a (2r+1)² box, the picture's edges clamped.
/// The sums are doubles, the stores f32 — as the TS's `let sum` and Float32Array.
fn box_sum(src: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    if r == 0 {
        return src.to_vec();
    }
    let ri = r as isize;
    let mut tmp = vec![0f32; w * h];
    for y in 0..h {
        let row = y * w;
        let mut sum = 0f64;
        for x in -(ri)..=(ri) {
            sum += src[row + clamp_idx(x, w)] as f64;
        }
        for x in 0..w {
            tmp[row + x] = sum as f32;
            let x = x as isize;
            sum += src[row + clamp_idx(x + ri + 1, w)] as f64 - src[row + clamp_idx(x - ri, w)] as f64;
        }
    }
    let mut out = vec![0f32; w * h];
    for x in 0..w {
        let mut sum = 0f64;
        for y in -(ri)..=(ri) {
            sum += tmp[clamp_idx(y, h) * w + x] as f64;
        }
        for y in 0..h {
            out[y * w + x] = sum as f32;
            let y = y as isize;
            sum += tmp[clamp_idx(y + ri + 1, h) * w + x] as f64 - tmp[clamp_idx(y - ri, h) * w + x] as f64;
        }
    }
    out
}

fn box_mean(src: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    let mut out = box_sum(src, w, h, r);
    let inv = 1.0 / (((2 * r + 1) * (2 * r + 1)) as f64);
    for v in out.iter_mut() {
        *v = (*v as f64 * inv) as f32;
    }
    out
}

/// flowField: the structure tensor of a luma plane at every pixel, averaged
/// over a box of `radius`, then the orientations averaged once more over the
/// same box — the flow along the picture's structures (the tensor's minor
/// axis) and how much it can be trusted. Only the region's own pixels are
/// measured; `region` None measures the whole plane.
pub fn flow_field(plane: &[f32], w: usize, h: usize, radius: f64, region: Option<&[f32]>) -> FlowField {
    let n = w * h;
    let mut cx = vec![0f32; n];
    let mut sy = vec![0f32; n];
    let mut rel = vec![0f32; n];
    if n == 0 || w < 3 || h < 3 {
        return FlowField { cx, sy, rel };
    }
    let r = js_max(0.0, js_round(radius)) as usize;
    let in_region = |i: usize| region.map_or(true, |g| g[i] as f64 >= 0.5);

    let mut l = vec![0f32; n];
    match region {
        Some(g) => {
            let mut mean = 0f64;
            let mut count = 0usize;
            for i in 0..n {
                if g[i] as f64 >= 0.5 {
                    mean += plane[i] as f64;
                    count += 1;
                }
            }
            let mean = if count > 0 { mean / count as f64 } else { 0.0 };
            for i in 0..n {
                l[i] = if in_region(i) { plane[i] } else { mean as f32 };
            }
        }
        None => l.copy_from_slice(&plane[..n]),
    }
    // noise in the luma is noise in the tensor: a light smoothing first (two
    // box passes ≈ a Gaussian of σ 1.3)
    l = box_mean(&l, w, h, 1);
    l = box_mean(&l, w, h, 1);

    let (mut jxx, mut jxy, mut jyy, mut cnt) = (vec![0f32; n], vec![0f32; n], vec![0f32; n], vec![0f32; n]);
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            if !in_region(i) {
                continue;
            }
            let gx = (l[i + 1] as f64 - l[i - 1] as f64) * 0.5;
            let gy = (l[i + w] as f64 - l[i - w] as f64) * 0.5;
            jxx[i] = (gx * gx) as f32;
            jxy[i] = (gx * gy) as f32;
            jyy[i] = (gy * gy) as f32;
            cnt[i] = 1.0;
        }
    }
    jxx = box_sum(&jxx, w, h, r);
    jxy = box_sum(&jxy, w, h, r);
    jyy = box_sum(&jyy, w, h, r);
    cnt = box_sum(&cnt, w, h, r);

    // a sample needs a fair share of its box inside the region to mean anything
    let need = js_max(4.0, 0.2 * ((2 * r + 1) * (2 * r + 1)) as f64);
    let (mut ux, mut uy, mut anisotropy) = (vec![0f32; n], vec![0f32; n], vec![0f32; n]);
    for i in 0..n {
        if (cnt[i] as f64) < need {
            continue;
        }
        let tr = jxx[i] as f64 + jyy[i] as f64;
        if tr < 1e-3 {
            continue; // flat
        }
        // the minor axis: the major one's doubled-angle vector, negated
        let vx = -(jxx[i] as f64 - jyy[i] as f64);
        let vy = -2.0 * jxy[i] as f64;
        let m = crate::js_hypot(vx, vy);
        ux[i] = (vx / m) as f32;
        uy[i] = (vy / m) as f32;
        anisotropy[i] = (m / tr) as f32;
    }
    if r > 0 {
        // orientations are mod π and their signs are noise: average the
        // doubled-angle unit vectors
        let mut ones = vec![0f32; n];
        for i in 0..n {
            if truthy(ux[i]) || truthy(uy[i]) {
                ones[i] = 1.0;
            }
        }
        let ax = box_sum(&ux, w, h, r);
        let ay = box_sum(&uy, w, h, r);
        let ac = box_sum(&ones, w, h, r);
        for i in 0..n {
            let k = if ac[i] as f64 > 0.0 { 1.0 / ac[i] as f64 } else { 0.0 };
            ux[i] = (ax[i] as f64 * k) as f32;
            uy[i] = (ay[i] as f64 * k) as f32;
        }
    }
    for i in 0..n {
        // the field exists on the region only: just outside it the box still
        // holds inside samples, but no stroke may start there
        if !in_region(i) || (cnt[i] as f64) < need || anisotropy[i] == 0.0 {
            continue;
        }
        let m = crate::js_hypot(ux[i] as f64, uy[i] as f64);
        if m < 1e-6 {
            continue;
        }
        cx[i] = (ux[i] as f64 / m) as f32;
        sy[i] = (uy[i] as f64 / m) as f32;
        rel[i] = js_min(1.0, anisotropy[i] as f64 * m) as f32;
    }
    FlowField { cx, sy, rel }
}

/// ψ (radians, −π/2..π/2] at a pixel — the direction a stroke follows
fn flow_angle_at(flow: &FlowField, i: usize) -> f64 {
    0.5 * crate::js_trig::js_atan2(flow.sy[i] as f64, flow.cx[i] as f64)
}

// ---- the plan ------------------------------------------------------------------

/// one planned stroke: x0, y0, x1, y1, … in document pixels, tail to head
pub struct Planned {
    pub pts: Vec<f32>,
    pub press: Vec<f32>,
    pub color: [f64; 3],
    pub width: f64,
    pub opacity: f64,
    pub hardness: f64,
}

pub struct Plan {
    pub strokes: Vec<Planned>,
    pub stops: Vec<PaletteStop>,
    /// how many seeds fell inside the region (before any was dropped)
    pub seeds: usize,
}

/// mulberry32 (stroke-planner.ts): each call advances the state first
struct Rng(u32);

impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6D2B_79F5);
        let a = self.0;
        let t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        let t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        let t = t ^ (t >> 14);
        (t as f64) / 4294967296.0
    }
}

fn ok(x: f64, y: f64, w: usize, h: usize, inside: Option<&[u8]>) -> bool {
    if !(x >= 1.0 && y >= 1.0 && x < (w - 1) as f64 && y < (h - 1) as f64) {
        return false;
    }
    inside.map_or(true, |ins| ins[(js_round(y) as usize) * w + js_round(x) as usize] == 1)
}

/// one half of a stroke from its seed: `steps` steps each way along the flow
fn half(flow: &FlowField, w: usize, h: usize, inside: Option<&[u8]>, x: f64, y: f64, sgn: f64, steps: usize, p: &Params) -> Vec<f64> {
    let mut out = Vec::new();
    let (mut px, mut py) = (x, y);
    let psi0 = flow_angle_at(flow, (js_round(y) as usize) * w + js_round(x) as usize);
    let mut hx = crate::js_trig::js_cos(psi0) * sgn;
    let mut hy = crate::js_trig::js_sin(psi0) * sgn;
    for _ in 0..steps {
        let i = (js_round(py) as usize) * w + js_round(px) as usize;
        if (flow.rel[i] as f64) < p.min_coherence {
            break;
        }
        let psi = flow_angle_at(flow, i);
        let mut dx = crate::js_trig::js_cos(psi);
        let mut dy = crate::js_trig::js_sin(psi);
        // an orientation has no front: keep going the way we came
        if dx * hx + dy * hy < 0.0 {
            dx = -dx;
            dy = -dy;
        }
        hx = hx * 0.55 + dx * 0.45;
        hy = hy * 0.55 + dy * 0.45;
        let m = match crate::js_hypot(hx, hy) {
            m if m == 0.0 => 1.0,
            m => m, // NaN is truthy too
        };
        px += (hx / m) * p.step;
        py += (hy / m) * p.step;
        if !ok(px, py, w, h, inside) {
            break;
        }
        out.push(px);
        out.push(py);
    }
    out
}

/// planFieldStrokes: seeds on a jittered, half-offset grid inside the eroded
/// region, each followed along `flow` both ways for its length; a stroke
/// ends where it leaves the region or the field's trust drops below
/// `minCoherence`, and is dropped under four points. Its colour is the
/// palette stop nearest the mean of `tone` (a luma field) along its own path.
pub fn plan_field_strokes(flow: &FlowField, w: usize, h: usize, tone: &[f32], region: Option<&[f32]>, stops: &[PaletteStop], p: &Params) -> Plan {
    let n = w * h;
    let mut rnd = Rng(p.seed);
    let pick = |r: [f64; 2], rnd: &mut Rng| r[0] + (r[1] - r[0]) * rnd.next();
    let at = |f: &[f32], x: f64, y: f64| -> f64 {
        let i = clamp(js_round(y), (h - 1) as f64) as usize * w + clamp(js_round(x), (w - 1) as f64) as usize;
        f[i] as f64
    };

    // seeds keep clear of the region's edge: a stroke starting on it fringes it
    let mut inside: Option<Vec<u8>> = None;
    let e = js_round(p.erode);
    if region.is_some() && n > 0 {
        let bin: Vec<f32> = (0..n).map(|i| if region.unwrap()[i] as f64 >= 0.5 { 1.0 } else { 0.0 }).collect();
        let s = box_sum(&bin, w, h, e as usize);
        let full = (2.0 * e + 1.0) * (2.0 * e + 1.0);
        inside = Some(s.iter().map(|v| if (*v as f64) >= full - 1e-3 { 1 } else { 0 }).collect());
    }
    let inside = inside.as_deref();

    let mut strokes: Vec<Planned> = Vec::new();
    let mut seeds = 0usize;
    let big_s = p.spacing;
    let mut y0 = e;
    let mut row = 0usize;
    while y0 < h as f64 - e {
        let mut x0 = e + if row % 2 == 1 { big_s * 0.5 } else { 0.0 };
        while x0 < w as f64 - e {
            let x = x0 + (rnd.next() - 0.5) * big_s * 0.9;
            let y = y0 + (rnd.next() - 0.5) * big_s * 0.9;
            let total = pick(p.length, &mut rnd);
            let colour_jitter = (rnd.next() - 0.5) * p.jitter;
            let width = pick(p.width, &mut rnd);
            let opacity = pick(p.opacity, &mut rnd);
            // the draws come before the region test: where the grid falls
            // does not change what a seed draws
            let mut shifted: isize = 0;
            if rnd.next() < p.shift && stops.len() > 1 {
                shifted = if rnd.next() < 0.5 { -1 } else { 1 };
            }
            if ok(x, y, w, h, inside) {
                seeds += 1;
                let i0 = (js_round(y) as usize) * w + js_round(x) as usize;
                // checked after the draws, like the region test
                if !((tone[i0] as f64) < p.tone_below) && !((flow.rel[i0] as f64) < p.min_coherence) {
                    let steps = js_max(2.0, js_round(total / 2.0 / p.step)) as usize;
                    let a = half(flow, w, h, inside, x, y, -1.0, steps, p);
                    let b = half(flow, w, h, inside, x, y, 1.0, steps, p);
                    let count = 1 + (a.len() + b.len()) / 2;
                    if count >= 4 {
                        let al = a.len();
                        let mut pts = vec![0f32; count * 2];
                        let mut k = 0;
                        while k < al {
                            pts[al - 2 - k] = a[k] as f32;
                            pts[al - 1 - k] = a[k + 1] as f32;
                            k += 2;
                        }
                        pts[al] = x as f32;
                        pts[al + 1] = y as f32;
                        for (dst, src) in pts[al + 2..].iter_mut().zip(b.iter()) {
                            *dst = *src as f32;
                        }

                        // the tone along the stroke's own path
                        let mut mean = 0f64;
                        let mut k = 0;
                        while k < pts.len() {
                            mean += at(tone, pts[k] as f64, pts[k + 1] as f64);
                            k += 2;
                        }
                        mean /= count as f64;
                        let mut k0 = 0usize;
                        for k in 1..stops.len() {
                            if (mean - stops[k].level).abs() < (mean - stops[k0].level).abs() {
                                k0 = k;
                            }
                        }
                        let stop = &stops[(k0 as isize + shifted).clamp(0, stops.len() as isize - 1) as usize];
                        // one luma offset: the channels move together, a little
                        // less in g and b
                        let color = [
                            js_round(clamp(stop.color[0] + colour_jitter, 255.0)),
                            js_round(clamp(stop.color[1] + colour_jitter * 0.7, 255.0)),
                            js_round(clamp(stop.color[2] + colour_jitter * 0.6, 255.0)),
                        ];
                        let mut press = vec![0f32; count];
                        for k in 0..count {
                            press[k] = ((1.0 - p.taper) + p.taper * crate::js_trig::js_sin((std::f64::consts::PI * k as f64) / (count as f64 - 1.0))) as f32;
                        }
                        strokes.push(Planned { pts, press, color, width, opacity, hardness: p.hardness });
                    }
                }
            }
            x0 += big_s;
        }
        y0 += big_s;
        row += 1;
    }
    Plan { strokes, stops: stops.to_vec(), seeds }
}

// ---- the plan as records -------------------------------------------------------

/// `+(c / 255).toFixed(4)` for a byte channel: the exact value has no
/// rounding tie at the fourth decimal (c·20000/255 is a half-integer for no
/// c), so the integer form is V8's answer
fn fixed4_unit(c: f64) -> f64 {
    let q = (20_000.0 * c + 255.0) / 510.0;
    (q as u64) as f64 / 10_000.0
}

/// fieldStrokeRecords: the plan as v2 brush records — the form `setStrokes`
/// stores and the paint engine replays
pub fn records(plan: &Plan) -> Vec<Value> {
    plan.strokes
        .iter()
        .map(|s| {
            let points: Vec<Value> = (0..s.press.len())
                .map(|k| {
                    json!({
                        "x": num(s.pts[2 * k] as f64), "y": num(s.pts[2 * k + 1] as f64),
                        "pressure": num(js_round(s.press[k] as f64 * 1000.0) / 1000.0),
                    })
                })
                .collect();
            let seed = ((js_round(s.pts[0] as f64 * 1000.0) as i64 as i32).wrapping_mul(73856093)
                ^ (js_round(s.pts[1] as f64 * 1000.0) as i64 as i32).wrapping_mul(19349663)) as u32;
            json!({
                "brush": {
                    "size": num(js_round(s.width * 100.0) / 100.0),
                    "hardness": num(s.hardness),
                    // engine-native straight RGBA in 0..1 floats
                    "color": [num(fixed4_unit(s.color[0])), num(fixed4_unit(s.color[1])), num(fixed4_unit(s.color[2])), json!(1)],
                    "opacity": num(js_round(s.opacity * 1000.0) / 1000.0),
                    "flow": json!(1),
                    "spacing": json!(0.04),
                    "pressure_size": json!(true),
                },
                "points": points,
                // from where the stroke starts: the plan's own stream is not spent on it
                "seed": json!(seed),
            })
        })
        .collect()
}

// ---- a run, end to end ---------------------------------------------------------

/// runFieldStrokes: the parameters, the region (the source's own opaque
/// pixels when it has transparent ones), the field, the palette, the plan.
/// `get` answers a parameter as the op was given it.
fn run_field_strokes(source: &[u8], w: usize, h: usize, region: Option<&[f32]>, palette: Option<PaletteAsk>, get: &dyn Fn(&str) -> Option<Value>) -> (Plan, Params) {
    let n = w * h;
    if source.len() < n * 4 {
        fail("fieldStrokes: the source did not render at document size");
    }
    let params = params(get);
    let mut owned: Option<Vec<f32>> = None;
    let region: Option<&[f32]> = match region {
        Some(r) => Some(r),
        None => {
            // a cut-out measures on its own pixels: anything transparent is outside
            let mut transparent = 0usize;
            let mut i = 3;
            while i < n * 4 {
                if source[i] < 128 {
                    transparent += 1;
                }
                i += 4;
            }
            if transparent > 0 {
                owned = Some((0..n).map(|p| if source[p * 4 + 3] >= 128 { 1.0 } else { 0.0 }).collect());
            }
            owned.as_deref()
        }
    };
    let flow = flow_field(&luma_field(source, w, h, 0.0), w, h, params.radius, region);
    let default_ask = PaletteAsk { stops: None, from: None, bands: None, levels: None, colors: None, blur: None };
    let ask = palette.as_ref().unwrap_or(&default_ask);
    if ask.colors.is_some() && (ask.bands.is_some() || ask.levels.is_some() || ask.from.is_some()) {
        fail("fieldStrokes: the palette is either measured (bands / levels / from) or given (colors)");
    }
    let picture = ask.from.as_deref().unwrap_or(source);
    let (stops, field) = if let Some(stops) = &ask.stops {
        (sorted_stops(stops.clone()), luma_field(picture, w, h, ask.blur.as_ref().map_or(1.0, to_number)))
    } else if let Some(colors) = &ask.colors {
        (palette_of(colors), luma_field(picture, w, h, ask.blur.as_ref().map_or(1.0, to_number)))
    } else {
        measure_palette(picture, w, h, region, ask)
    };
    if stops.len() > 1 {
        let mut min_gap = f64::INFINITY;
        for k in 1..stops.len() {
            min_gap = js_min(min_gap, stops[k].level - stops[k - 1].level);
        }
        if min_gap < 1.0 {
            fail("fieldStrokes: two palette stops share a luminance — merge them");
        }
    }
    let plan = plan_field_strokes(&flow, w, h, &field, region, &stops, &params);
    (plan, params)
}

// ---- the op --------------------------------------------------------------------

fn layer<'a>(m: &'a Value, id: &str) -> Option<&'a Value> {
    m.get("layers").and_then(|l| l.as_array()).and_then(|l| l.iter().find(|l| l.get("id").and_then(|v| v.as_str()) == Some(id)))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

/// the layer as the TS engine names it when an op names none
fn find_layer<'a>(m: &'a Value, id: &str) -> &'a Value {
    layer(m, id).unwrap_or_else(|| fail(&format!("op failed: no layer with id \"{id}\"")))
}

/// the fields of a layer that make the compositor draw something other than
/// its own file at 1:1 (an unstyled layer may still carry the defaults an
/// editor writes — opacity 1, blend mode normal — those do not count)
const ALTERING: [&str; 13] = [
    "transform", "opacity", "fillOpacity", "mask", "maskSourceId", "blendMode", "blendIf", "effects", "clipTo",
    "adjustment", "animation", "smartSource", "text",
];

/// is the field present with a value that changes the layer's look
fn altering(layer: &Value, key: &str) -> bool {
    match layer.get(key) {
        None | Some(Value::Null) => false,
        Some(Value::Number(n)) => n.as_f64() != Some(1.0),
        Some(Value::String(s)) => !s.is_empty() && s != "normal",
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
        Some(_) => true,
    }
}

/// a layer at document size, `getImageData`: its own file 1:1 through the
/// canvas's premultiply/unpremultiply tables (a named layer is shown whatever
/// its eye icon, as the TS renders it). A layer the compositor would alter
/// first is refused by name: the mirror reads a file, it does not compose.
fn plain_pixels(m: &Value, root: &Path, layer: &Value, what: &str) -> Vec<u8> {
    let id = text(layer, "id");
    let (w, h) = canvas(m);
    if layer.get("kind").and_then(|v| v.as_str()) != Some("image") || layer.get("isGroup").and_then(|v| v.as_bool()) == Some(true) {
        fail(&format!("fieldStrokes: {what} \"{id}\" is not an image layer with its own pixels"));
    }
    for key in ALTERING {
        if altering(layer, key) {
            fail(&format!(
                "fieldStrokes: {what} \"{id}\" carries \"{key}\" — the Rust apply reads a layer as its own file at 1:1 and does not compose; take this op to the TS CLI (compo apply)"
            ));
        }
    }
    let file = layer.get("imageFile").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("fieldStrokes: {what} \"{id}\" has no file")));
    let img = crate::decode_image_cached(&root.join(file), file);
    if img.w as usize != w || img.h as usize != h {
        fail(&format!("fieldStrokes: layer \"{id}\" is {}×{} and the canvas {w}×{h} — the Rust apply reads it 1:1 and does not place it; take this op to the TS CLI (compo apply)", img.w, img.h));
    }
    let mut px = img.px.clone();
    crate::canvas_boundary(&mut px, crate::SKIA_READ); // the TS reads getImageData bytes
    px
}

fn canvas(m: &Value) -> (usize, usize) {
    let c = m.get("canvas").unwrap_or(&Value::Null);
    let side = |key: &str| -> usize {
        c.get(key).and_then(|v| v.as_f64()).filter(|v| v.is_finite() && *v >= 1.0).unwrap_or_else(|| fail(&format!("fieldStrokes: the canvas has no {key}"))) as usize
    };
    (side("width"), side("height"))
}

/// The region the op's `mask` names: the mask of a layer (or its own alpha
/// for `channel: 'alpha'`) as a document-sized plane, 0..1 — the red of the
/// channel view the TS renders. The plane lies on an unlinked mask's
/// placement, else the layer's transform, else the file's own size at the
/// origin; the mirror reads it 1:1 at whole pixels or not at all.
fn mask_region(m: &Value, root: &Path, spec: &Value) -> Vec<f32> {
    let id = text(spec, "layer");
    let layer = find_layer(m, id);
    let channel = spec.get("channel").and_then(|v| v.as_str()).unwrap_or("mask");
    let is_mask = channel == "mask";
    let (w, h) = canvas(m);
    if layer.get("transform").and_then(|t| t.get("rotation")).is_some_and(|r| truthy_js(r)) {
        fail(&format!("render view: the channel view of \"{id}\" refuses a rotated layer (rotation must be 0)"));
    }
    let mask = layer.get("mask").filter(|mk| mk.is_object());
    let file = if is_mask {
        mask.and_then(|mk| mk.get("file")).and_then(|v| v.as_str())
    } else {
        layer.get("imageFile").and_then(|v| v.as_str())
    };
    let file = file.unwrap_or_else(|| {
        if is_mask {
            fail(&format!("render view: layer \"{id}\" has no mask"))
        } else {
            fail(&format!("render view: layer \"{id}\" has no pixels — \"alpha\" needs an image layer"))
        }
    });
    let img = crate::decode_image_cached(&root.join(file), file);
    let unlinked = is_mask && mask.and_then(|mk| mk.get("maskLinked")) == Some(&Value::Bool(false));
    let (rx, ry, rw, rh) = if unlinked {
        let p = mask.and_then(|mk| mk.get("maskPlacement")).filter(|p| p.is_object());
        match p {
            Some(p) => {
                let g = |k: &str| p.get(k).map(to_number);
                (g("x"), g("y"), g("width"), g("height"))
            }
            None => (None, None, None, None),
        }
    } else {
        let t = layer.get("transform").filter(|t| t.is_object());
        let g = |k: &str| t.and_then(|t| t.get(k)).map(to_number);
        (g("x"), g("y"), g("width"), g("height"))
    };
    let ts_cli = "take this op to the TS CLI (compo apply)";
    let rw = rw.unwrap_or(img.w as f64);
    let rh = rh.unwrap_or(img.h as f64);
    if rw != img.w as f64 || rh != img.h as f64 {
        fail(&format!("fieldStrokes: the mask plane of \"{id}\" is drawn at {rw}×{rh} and its file is {}×{} — the Rust apply reads it 1:1; {ts_cli}", img.w, img.h));
    }
    let rx = rx.unwrap_or(0.0);
    let ry = ry.unwrap_or(0.0);
    if !rx.is_finite() || !ry.is_finite() || rx.fract() != 0.0 || ry.fract() != 0.0 {
        fail(&format!("fieldStrokes: the mask plane of \"{id}\" lies at {rx}, {ry} — not whole pixels; the Rust apply reads it 1:1; {ts_cli}"));
    }
    let mut px = img.px.clone();
    crate::canvas_boundary(&mut px, crate::SKIA_READ); // the TS reads getImageData bytes
    let mut region = vec![0f32; w * h];
    let (ox, oy) = (rx as i64, ry as i64);
    for y in 0..img.h as i64 {
        let dy = y + oy;
        if dy < 0 || dy >= h as i64 {
            continue;
        }
        for x in 0..img.w as i64 {
            let dx = x + ox;
            if dx < 0 || dx >= w as i64 {
                continue;
            }
            let i = (y as usize * img.w as usize + x as usize) * 4;
            // 'alpha' paints the plane from the pixel's own alpha
            let v = if is_mask { px[i] } else { px[i + 3] };
            region[dy as usize * w + dx as usize] = (v as f64 / 255.0) as f32;
        }
    }
    region
}

/// JS truthiness of a JSON value, for the tests the TS writes as `if (x)`
fn truthy_js(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// The curve a tone layer's recipe recorded: its stops as the palette of a
/// `fieldStrokes`. `toneBands` keeps one curve; `portraitTone` one per region,
/// and the layer's `part` says which.
fn recorded_curve(m: &Value, layer_id: &str) -> Vec<PaletteStop> {
    let Some(found) = layer(m, layer_id) else {
        fail(&format!("fieldStrokes: palette.curve names no layer — there is no \"{layer_id}\""));
    };
    let recipe = found.get("recipe").filter(|r| !r.is_null());
    let op = recipe.and_then(|r| r.get("op")).and_then(|v| v.as_str()).unwrap_or("undefined");
    if op != "toneBands" && op != "portraitTone" {
        // `recipe ? `"${recipe.op}"` : 'none'`
        let whose = match recipe {
            Some(_) => format!("\"{op}\""),
            None => "none".to_string(),
        };
        fail(&format!(
            "fieldStrokes: palette.curve \"{layer_id}\" carries no tone curve (its recipe is {whose}) — name a layer toneBands or portraitTone made"
        ));
    }
    let params = recipe.and_then(|r| r.get("params"));
    let part = recipe.and_then(|r| r.get("part")).map(js_string).unwrap_or_default();
    let mut curve = params.and_then(|p| p.get("curve"));
    if op == "portraitTone" {
        // the first word of the part names the region
        let region = part.split(' ').next().unwrap_or("");
        curve = curve.and_then(|c| c.get(region));
        if curve.and_then(|c| c.as_array()).is_none() {
            fail(&format!("fieldStrokes: palette.curve \"{layer_id}\" ({part}) keeps no curve of its own — name one of its colour layers"));
        }
    }
    let bad = format!("fieldStrokes: the curve recorded on \"{layer_id}\" does not read as one");
    let items = curve.and_then(|c| c.as_array()).filter(|c| !c.is_empty()).unwrap_or_else(|| fail(&bad));
    items
        .iter()
        .map(|c| {
            let level = c.get("level").and_then(|v| v.as_f64()).filter(|v| v.is_finite()).unwrap_or_else(|| fail(&bad));
            let color = c.get("color").and_then(|v| v.as_array()).filter(|c| c.len() == 3).unwrap_or_else(|| fail(&bad));
            let rgb = |k: usize| color[k].as_f64().unwrap_or(f64::NAN);
            PaletteStop { level, color: [rgb(0), rgb(1), rgb(2)] }
        })
        .collect()
}

/// String(x) where the TS prints a value in a message
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// compo-rs apply's `fieldStrokes`: strokes planned along the direction
/// field measured on a source layer (the iteration list's 3.9), written as
/// the layer's records, or — `bake: 'native'` — as the records' own
/// rasterization with the recipe kept.
pub fn op_field_strokes(m: &mut Value, root: &Path, op: &Value) {
    let op_id = text(op, "id").to_string();
    if op_id.is_empty() {
        fail("fieldStrokes without id");
    }
    let source_id = text(op, "source").to_string();
    let src = find_layer(m, &source_id).clone();
    if src.get("kind").and_then(|v| v.as_str()) != Some("image") || src.get("imageFile").and_then(|v| v.as_str()).is_none() {
        fail(&format!("fieldStrokes: source \"{source_id}\" must be an image layer"));
    }
    let layers = m.get("layers").and_then(|l| l.as_array()).cloned().unwrap_or_default();
    if layers.iter().any(|l| text(l, "id") == op_id) {
        fail(&format!("fieldStrokes: duplicate id \"{op_id}\""));
    }
    let rel = format!("images/{op_id}.png");
    if layers.iter().any(|l| l.get("imageFile").and_then(|v| v.as_str()) == Some(rel.as_str())) {
        fail(&format!("fieldStrokes: \"{rel}\" already belongs to a layer"));
    }
    let (w, h) = canvas(m);
    let source = plain_pixels(m, root, &src, "source");

    let region: Option<Vec<f32>> = match op.get("mask").filter(|v| truthy_js(v)) {
        None => None,
        Some(spec) => {
            // a missing layer is a named error, not an empty region
            find_layer(m, text(spec, "layer"));
            Some(mask_region(m, root, spec))
        }
    };

    // how the palette was asked for, as the op was given it
    let asked = op.get("palette").filter(|p| p.is_object()).cloned().unwrap_or_default();
    let ask_of = |key: &str| asked.get(key).filter(|v| !v.is_null()).cloned();
    if ask_of("curve").is_some() && ["from", "bands", "levels", "colors"].iter().any(|k| ask_of(k).is_some()) {
        fail("fieldStrokes: the palette is either a tone layer's recorded curve (curve) or measured (from / bands / levels) or given (colors)");
    }
    let stops = ask_of("curve").map(|c| recorded_curve(m, &js_string(&c)));
    // a falsy `from` is no picture; a truthy one is a layer, rendered
    let from = match asked.get("from").filter(|v| truthy_js(v)) {
        None => None,
        Some(v) => {
            let id = js_string(v);
            let fl = layer(m, &id).unwrap_or_else(|| fail(&format!("render view: no layer with id \"{id}\""))).clone();
            Some(plain_pixels(m, root, &fl, "palette.from"))
        }
    };
    // the parameters as the op was given them (a null is given, and refused)
    let given = |key: &str| op.get(key).cloned();
    let ask = PaletteAsk {
        stops,
        from,
        bands: ask_of("bands"),
        levels: ask_of("levels"),
        colors: ask_of("colors"),
        blur: ask_of("blur"),
    };
    let (plan, params) = run_field_strokes(&source, w, h, region.as_deref(), Some(ask), &given);

    if plan.strokes.is_empty() {
        fail(&format!(
            "fieldStrokes: no stroke was planned — {} seed{} fell inside the region and none found a direction to follow (lower minCoherence, or a larger radius)",
            plan.seeds,
            if plan.seeds == 1 { "" } else { "s" }
        ));
    }
    // `bake: 'native'` rasterizes through the paint engine itself: the plan's
    // own records replayed in one pass, so a bake and the records of one plan
    // are the same pixels. `true` / `'ts'` is the shared TS brush engine —
    // another rasterizer, which this engine does not carry.
    let bake = match op.get("bake").filter(|v| truthy_js(v)) {
        None | Some(Value::Bool(false)) => false,
        Some(Value::Bool(true)) => fail(
            "fieldStrokes: bake true / 'ts' rasterizes through the shared TS brush engine, which the Rust engine does not carry — pass bake: 'native' for the records' own pixels, or take this op to the TS CLI (compo apply)",
        ),
        Some(Value::String(s)) if s == "ts" => fail(
            "fieldStrokes: bake true / 'ts' rasterizes through the shared TS brush engine, which the Rust engine does not carry — pass bake: 'native' for the records' own pixels, or take this op to the TS CLI (compo apply)",
        ),
        Some(Value::String(s)) if s == "native" => true,
        Some(_) => false,
    };
    if !bake && plan.strokes.len() > 10_000 {
        fail(&format!(
            "fieldStrokes: {} strokes exceed the 10,000 cap of strokes-as-data — pass bake: 'native' to have the paint engine rasterize the plan in one pass and keep the recipe (bake: true rasterizes through the shared TS brush engine instead)",
            plan.strokes.len()
        ));
    }

    let mut layer_obj = Map::new();
    layer_obj.insert("id".into(), json!(op_id));
    let name = match op.get("name").filter(|v| !v.is_null()).and_then(|v| v.as_str()) {
        Some(n) => n.to_string(),
        None => {
            let src_name = src.get("name").filter(|v| !v.is_null()).and_then(|v| v.as_str()).map(String::from).unwrap_or_else(|| source_id.clone());
            format!("{src_name}·笔触")
        }
    };
    layer_obj.insert("name".into(), json!(name));
    layer_obj.insert("kind".into(), json!("image"));
    layer_obj.insert("imageFile".into(), json!(rel));
    layer_obj.insert("madeBy".into(), json!("agent"));

    let records = records(&plan);
    // the records path stores its list stamped, and replays that very list
    let mut stamped = Vec::new();
    if bake {
        // what a re-run needs: every parameter as it was resolved, how the
        // palette was asked for and what it measured, and the seed
        let mut palette_spec = Map::new();
        for key in ["from", "bands", "levels", "colors", "curve", "blur"] {
            if let Some(v) = ask_of(key) {
                palette_spec.insert(key.into(), v);
            }
        }
        palette_spec.insert(
            "stops".into(),
            Value::Array(plan.stops.iter().map(|s| json!({ "level": num(s.level), "color": [num(s.color[0]), num(s.color[1]), num(s.color[2])] })).collect()),
        );
        let mut p = params_json(&params).as_object().cloned().unwrap_or_default();
        p.insert("source".into(), json!(source_id));
        p.insert("bake".into(), json!("native"));
        if let Some(mask) = op.get("mask").filter(|v| truthy_js(v)) {
            p.insert("mask".into(), mask.clone());
        }
        p.insert("palette".into(), Value::Object(palette_spec));
        layer_obj.insert("recipe".into(), json!({ "op": "fieldStrokes", "by": "agent", "at": now_ms(), "seed": params.seed, "params": Value::Object(p) }));
    } else {
        stamped = records.clone();
        crate::hygiene::stamp_records(&mut stamped);
        layer_obj.insert("strokes".into(), Value::Array(stamped.clone()));
        if m.get("version").and_then(|v| v.as_u64()).unwrap_or(0) < 13 {
            m.as_object_mut().unwrap().insert("version".into(), json!(13));
        }
    }

    // the pixels: a blank layer with the records painted into it — what the
    // engine's replay of this very list writes
    let abs = root.join(&rel);
    std::fs::create_dir_all(abs.parent().unwrap()).unwrap_or_else(|e| fail(&format!("images/: {e}")));
    let mut px = vec![0u8; w * h * 4];
    let ident = |p: (f64, f64)| p;
    let replay: &[Value] = if bake { &records } else { &stamped };
    for (i, rec) in replay.iter().enumerate() {
        crate::paint_v2::stroke_v2_execute(&mut px, w as i32, h as i32, rec, &ident, 1.0, None, false)
            .unwrap_or_else(|e| fail(&format!("fieldStrokes {op_id}: stroke {i}: {e}")));
    }
    crate::hygiene::encode_png_kept(root, &abs, w as u32, h as u32, &px);

    // above the named layer, else above the source
    let anchor = match op.get("above").filter(|v| !v.is_null()) {
        Some(a) => js_string(a),
        None => source_id.clone(),
    };
    let at = m
        .get("layers")
        .and_then(|l| l.as_array())
        .unwrap()
        .iter()
        .position(|l| text(l, "id") == anchor)
        .unwrap_or_else(|| fail(&format!("op failed: no layer with id \"{anchor}\"")))
        + 1;
    m.get_mut("layers").and_then(|l| l.as_array_mut()).unwrap().insert(at, Value::Object(layer_obj));

    let colours = plan
        .stops
        .iter()
        .map(|s| s.color.iter().map(|c| bound(*c)).collect::<Vec<_>>().join(","))
        .collect::<Vec<_>>()
        .join(" | ");
    eprintln!(
        "fieldStrokes {op_id}: {} strokes {} from {} seeds, {} palette stops {colours}",
        plan.strokes.len(),
        if bake { "baked (native)" } else { "as records" },
        plan.seeds,
        plan.stops.len()
    );
}
