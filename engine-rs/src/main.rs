// compo-rs — the native engine (R1 skeleton). Renders a compo project to
// PNG with the SAME pixel semantics as the TS engine (src/compose.ts);
// parity with that engine is the gate for every following phase.
//
// v0 scope: manifest load + validation, PNG decode, the flatten walk for
// plain image layers (opacity + mask luma + normal blend, bottom-up),
// PNG encode. Adjustments/effects/text/shape come in R2/R4 — v0 refuses
// them loudly rather than silently mis-rendering.
use png::ColorType;
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

#[derive(Deserialize)]
pub struct Manifest {
    #[allow(dead_code)]
    format: String,
    #[allow(dead_code)]
    version: u32,
    pub canvas: Canvas,
    pub layers: Vec<Layer>,
    pub spot_channels: Option<Vec<SpotChannel>>,
    // unknown manifest fields are ignored on purpose: the TS engine evolves
    // additively and the loader must read every older/newer file it can
}

#[derive(Deserialize)]
pub struct SpotChannel {
    pub file: String,
    pub color: Option<[u8; 3]>,
}

#[derive(Deserialize)]
struct Canvas {
    width: u32,
    height: u32,
    /// the document's samples are LINEAR (32-bit import) — adjustments
    /// evaluate in linear, unclipped
    #[serde(default)]
    linear: bool,
    /// GRAYSCALE working space (Dot Gain 20%)
    #[serde(default)]
    gray: bool,
}

#[derive(Deserialize, Clone)]
struct Layer {
    id: String,
    kind: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(rename = "imageFile")]
    image_file: Option<String>,
    #[serde(default = "default_opacity")]
    opacity: f64,
    #[serde(rename = "isGroup", default)]
    is_group: bool,
    #[serde(rename = "parentId", default)]
    parent_id: Option<String>,
    mask: Option<serde_json::Value>,
    #[serde(rename = "clipTo", default)]
    clip_to: Option<String>,
    /// PSD clips fold the child into the base's source color at the base's
    /// own alpha (see tree.rs); the child's opacity is consumed there
    #[serde(rename = "clipFold", default)]
    clip_fold: bool,
    /// PS "Fill Opacity": scales the layer's own pixels only (effects keep
    /// their strength) — applied after effects, before clipping
    #[serde(rename = "fillOpacity", default)]
    fill_opacity: Option<f64>,
    /// live mask (v4): the referenced layer's document-space premultiplied
    /// luma gates this layer's alpha
    #[serde(rename = "maskSourceId", default)]
    mask_source_id: Option<String>,
    /// PS Blend If (混合颜色带, additive): the per-pixel gray-range gates
    #[serde(rename = "blendIf", default)]
    blend_if: Option<serde_json::Value>,
    #[serde(default)]
    text: Option<serde_json::Value>,
    #[serde(default)]
    shape: Option<serde_json::Value>,
    #[serde(default)]
    adjustment: Option<serde_json::Value>,
    #[serde(default)]
    solid: Option<serde_json::Value>,
    #[serde(default)]
    effects: Option<serde_json::Value>,
    #[serde(default)]
    transform: Option<Transform>,
    #[serde(rename = "blendMode", default)]
    blend_mode: Option<String>,
    /// format: `visible` (default true); compose.ts skips `visible === false`
    #[serde(default)]
    visible: Option<bool>,
}

pub(crate) fn run_face_parse(rgba: &[u8], w: usize, h: usize, model_root: Option<&Path>) -> Vec<u8> {
    if w < 8 || h < 8 {
        fail("image too small to parse");
    }
    let root = model_root.map(|p| p.to_path_buf()).unwrap_or_else(models_root);
    let model = root.join("face-parse-r18.onnx");
    if !model.exists() {
        fail(&format!("faceParse: the parsing model is not installed ({})", model.display()));
    }
    let dylib = ort_dylib();
    let s = 512usize;
    let chw = ml::face_parse_preprocess(rgba, w, h, s);
    let env = ort::init_from(&dylib)
        .unwrap_or_else(|e| fail(&format!("onnxruntime at {}: {e}", dylib.display())))
        .build()
        .unwrap_or_else(|e| fail(&format!("onnxruntime environment: {e}")));
    let builder = ort::session::Session::builder(&env)
        .unwrap_or_else(|e| fail(&format!("onnxruntime session builder: {e}")));
    let mut session = builder
        .with_optimization_level(ort::session::builder::GraphOptimizationLevel::All)
        .unwrap_or_else(|e| fail(&format!("onnxruntime options: {e}")))
        .commit_from_file(&model)
        .unwrap_or_else(|e| fail(&format!("onnxruntime session: {e}")));
    let input_name = session
        .inputs()
        .first()
        .map(|i| i.name().to_string())
        .unwrap_or_else(|| fail("model has no inputs"));
    let output_name = session
        .outputs()
        .first()
        .map(|o| o.name().to_string())
        .unwrap_or_else(|| fail("model has no outputs"));
    let tensor = ort::value::Tensor::from_array(([1usize, 3, s, s], chw))
        .unwrap_or_else(|e| fail(&format!("input tensor: {e}")));
    let outputs = session
        .run(ort::inputs![input_name => tensor])
        .unwrap_or_else(|e| fail(&format!("inference: {e}")));
    let raw = outputs[output_name.as_str()]
        .try_extract_tensor::<f32>()
        .unwrap_or_else(|e| fail(&format!("output tensor: {e}")))
        .1
        .to_vec();
    let classes = raw.len() / (s * s);
    if classes == 0 || raw.len() % (s * s) != 0 {
        fail(&format!("face-parse: unexpected output size {} for {s}²", raw.len()));
    }
    ml::face_parse_labels(&raw, classes, s, w, h)
}

pub(crate) fn has_pixels(layer: &Layer) -> bool {
    layer.kind == "image" || layer.kind == "solid"
}

pub(crate) fn solid_rgb_f64(layer: &Layer) -> [f64; 3] {
    let arr = layer
        .solid
        .as_ref()
        .and_then(|s| s.get("color"))
        .and_then(|c| c.as_array());
    match arr {
        Some(a) if a.len() == 3 => [
            a[0].as_f64().unwrap_or(0.0),
            a[1].as_f64().unwrap_or(0.0),
            a[2].as_f64().unwrap_or(0.0),
        ],
        _ => [0.0, 0.0, 0.0],
    }
}

pub(crate) fn solid_rgb(layer: &Layer) -> [u8; 3] {
    let c = solid_rgb_f64(layer);
    let byte = |v: f64| ((v + 0.5).floor()).clamp(0.0, 255.0) as u8;
    [byte(c[0]), byte(c[1]), byte(c[2])]
}

#[derive(Deserialize, Clone)]
struct Transform {
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
    #[serde(default)]
    rotation: f64,
    #[serde(rename = "flipX", default)]
    flip_x: bool,
    #[serde(rename = "flipY", default)]
    flip_y: bool,
}


fn default_opacity() -> f64 {
    1.0
}

/// The layer's blend mode — every manifest mode is ported (R4.1).
pub(crate) fn blend_mode_of(layer: &Layer) -> blend::Mode {
    match layer.blend_mode.as_deref() {
        None | Some("normal") | Some("source-over") => blend::Mode::Normal,
        Some(other) => {
            blend::parse(other).unwrap_or_else(|| fail(&format!("layer {}: unknown blend mode {other:?}", layer.id)))
        }
    }
}

#[derive(Clone)]
struct Rgba {
    w: u32,
    h: u32,
    /// straight (un-premultiplied) RGBA8, rows top-down
    px: Vec<u8>,
}

pub fn fail(msg: &str) -> ! {
    eprintln!("compo-rs: {msg}");
    std::process::exit(1);
}

// ── cooperative cancellation (the ≤44 ms budget) ───────────────────────────
// Kernels call cancel_checkpoint() at scanline/block granularity — one 24 MP
// row costs tens of µs, so the overshoot stays far inside the budget. CLI
// runs exit 130; the MCP serve installs panic mode, where the checkpoint
// panics with a recognizable payload that serve's catch_unwind turns into a
// "cancelled" reply. TS mirror: src/cancel.ts — same call sites, same order.
pub static CANCELLED: AtomicBool = AtomicBool::new(false);
static CANCEL_PANIC_MODE: AtomicBool = AtomicBool::new(false);

pub fn set_cancelled(v: bool) {
    CANCELLED.store(v, std::sync::atomic::Ordering::Relaxed);
}

pub fn set_cancel_panic_mode(v: bool) {
    CANCEL_PANIC_MODE.store(v, std::sync::atomic::Ordering::Relaxed);
}

pub fn cancel_checkpoint() {
    if CANCELLED.load(std::sync::atomic::Ordering::Relaxed) {
        if CANCEL_PANIC_MODE.load(std::sync::atomic::Ordering::Relaxed) {
            panic!("compo-cancelled");
        }
        eprintln!("compo-rs: cancelled");
        std::process::exit(130);
    }
}

// ── the decode cache ────────────────────────────────────────────────────────
// (path, mtime, len) → decoded pixels, process-wide: one render decodes each
// unique file once (N layers sharing a file, clip-chain recursion re-flatten,
// per-layer masks/patterns), and watch re-renders reuse unchanged files
// across renders. The stamp invalidates edited files. MUTATION after decode
// must clone — the cached Rc is shared. Bounded: >256 entries → cleared (a
// re-decode storm is cheaper than unbounded memory on long watch sessions).
pub fn decode_image_cached(path: &Path, what: &str) -> std::sync::Arc<Rgba> {
    decode_cached(path, what, false)
}
pub fn decode_png_cached(path: &Path, what: &str) -> std::sync::Arc<Rgba> {
    decode_cached(path, what, true)
}

fn decode_cached(path: &Path, what: &str, png_only: bool) -> std::sync::Arc<Rgba> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<(PathBuf, u128, u64), std::sync::Arc<Rgba>>>> = std::sync::OnceLock::new();
    let stamp = file_stamp(path);
    let key = (path.to_path_buf(), stamp.0, stamp.1);
    let mut cache = CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new())).lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() > 256 {
        cache.clear();
    }
    if let Some(img) = cache.get(&key) {
        return std::sync::Arc::clone(img);
    }
    let bytes = fs::read(path).unwrap_or_else(|e| fail(&format!("{what}: {e}")));
    let img = if png_only { decode_png(&bytes, what) } else { decode_image(&bytes, what) };
    let arc = std::sync::Arc::new(img);
    cache.insert(key, std::sync::Arc::clone(&arc));
    arc
}

fn file_stamp(path: &Path) -> (u128, u64) {
    match fs::metadata(path) {
        Ok(m) => {
            let mt = m.modified().map(|t| {
                let d = t.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
                ((d.as_secs() as u128) << 32) | d.subsec_nanos() as u128
            }).unwrap_or(0);
            (mt, m.len())
        }
        Err(_) => (0, 0),
    }
}

/// Layer pixels by content sniff (decoders don't care about file names —
/// the TS stages the copyable set verbatim and replaceImage may leave a
/// stale extension): JPEG goes through the ported libjpeg-turbo decoder
/// (gate: byte-exact vs Skia, .probe/jpeg-cmp.cjs), everything else PNG.
pub fn decode_image(bytes: &[u8], what: &str) -> Rgba {
    if bytes.len() > 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let j = jpeg::decode_jpeg(bytes).unwrap_or_else(|e| fail(&format!("{what}: {e}")));
        let mut px = vec![0u8; j.rgb.len() / 3 * 4];
        for (i, p) in j.rgb.chunks_exact(3).enumerate() {
            px[i * 4..i * 4 + 3].copy_from_slice(p);
            px[i * 4 + 3] = 255;
        }
        return Rgba { w: j.width as u32, h: j.height as u32, px };
    }
    decode_png(bytes, what)
}

pub fn decode_png(bytes: &[u8], what: &str) -> Rgba {
    let decoder = png::Decoder::new(bytes);
    let mut reader = decoder.read_info().unwrap_or_else(|e| fail(&format!("{what}: {e}")));
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).unwrap_or_else(|e| fail(&format!("{what}: {e}")));
    match info.color_type {
        ColorType::Rgba => {}
        ColorType::Rgb => {
            // expand to RGBA with alpha 255 in place
            let (w, h) = (info.width, info.height);
            let mut rgba = Vec::with_capacity((w * h * 4) as usize);
            for px in buf[..(w * h * 3) as usize].chunks_exact(3) {
                rgba.extend_from_slice(px);
                rgba.push(255);
            }
            return Rgba { w, h, px: rgba };
        }
        ct => fail(&format!("{what}: unsupported colour type {ct:?} — convert to 8-bit RGBA first")),
    }
    Rgba { w: info.width, h: info.height, px: buf[..info.buffer_size()].to_vec() }
}

/// Straight-alpha src-over in f32, the compositor's core op. Kept in f32 and
/// rounded once at the end — u8 intermediate rounding is the classic source
/// of off-by-one parity drift against Skia.
fn src_over(dst: &mut [f32], src: &[f32]) {
    let sa = src[3];
    let da = dst[3];
    let oa = sa + da * (1.0 - sa);
    if oa <= 0.0 {
        dst.fill(0.0);
        return;
    }
    for c in 0..3 {
        dst[c] = (src[c] * sa + dst[c] * da * (1.0 - sa)) / oa;
    }
    dst[3] = oa;
}

/// Skia's MulDiv255Round — the exact integer the CPU blend pipeline uses.
pub fn muldiv255round(a: u32, b: u32) -> u32 {
    ((a * b + 128) * 257) >> 16
}


/// Normal blend through the Skia PM chain: the PNG decode premultiplies in
/// INTEGER (the swizzler rounds c·a/255), the paint alpha (opacity) is a
/// FLOAT multiply, the store rounds once, un-premultiply divides. This is
/// why texture-alpha layers need the chain while pure paint-alpha layers
/// (the float path) match the straight f32 form exactly.
fn over_pm(dst: &mut [f32], c255: [u32; 3], a_masked: u32, paint_alpha: f32) {
    // the paint alpha byte converts at F32 precision: 0.9f32*255 = 229.4999
    // -> 229, while f64 0.9*255 = 229.5 -> 230 (the captured 44-channel class)
    let paint_alpha = (paint_alpha * 255.0).round() as u32 as f32 / 255.0;
    let spm_i = [
        muldiv255round(c255[0], a_masked),
        muldiv255round(c255[1], a_masked),
        muldiv255round(c255[2], a_masked),
    ];
    let sa_f = a_masked as f32 / 255.0 * paint_alpha;
    let da = (dst[3] * 255.0).round() as u32;
    let dpm = [
        muldiv255round((dst[0] * 255.0).round() as u32, da),
        muldiv255round((dst[1] * 255.0).round() as u32, da),
        muldiv255round((dst[2] * 255.0).round() as u32, da),
    ];
    let opa_f = (sa_f * 255.0) + da as f32 * (1.0 - sa_f);
    let opa = ties_even_u8(opa_f) as u32;
    if opa == 0 {
        dst.fill(0.0);
        return;
    }
    for c in 0..3 {
        let v = spm_i[c] as f32 * paint_alpha + dpm[c] as f32 * (1.0 - sa_f);
        let opm = ties_even_u8(v) as u32;
        dst[c] = ((opm * 255 + opa / 2) / opa) as f32 / 255.0;
    }
    dst[3] = opa as f32 / 255.0;
}

mod paint;
pub mod paint_shared;
pub mod paint_v2;
mod aaa;
mod adjustments;
mod cas;
mod dpx;
mod blend;
mod apply;
mod crt;
mod effects;
mod lensfx;
mod text;
mod tree;
mod pblur;
mod gif;
mod jpeg;
mod stroke;
mod ops2;
mod procedural;
mod timeline;
mod patchfill;
mod heal;
mod liquify;
mod ml;
mod faces;
mod psd;
mod mcp;
mod probe;
mod refine_mask;
mod hygiene;
mod js_trig;
mod field_strokes;
mod portrait;
mod tone_bands;
mod validate;
pub mod puppet_mesh;
pub mod puppet_solve;
mod pdf;
mod tiff;
mod jpegcmk;
mod watch;
mod deep;
mod halffloat;
mod png16;
mod exr;
mod hdr;
use apply::apply_command;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(String::as_str).unwrap_or_else(|| fail("usage: compo-rs render <dir> -o <out.png> | apply <dir> <ops.json> | facelandmarks <image.png> | paint-stroke <png> <op.json>"));
    // Ctrl+C stops the long walks at the next scanline checkpoint (exit 130)
    // instead of mid-write; serve installs its own cancellation via
    // notifications/cancelled, so the handler must not swallow it there
    if cmd != "mcp" {
        ctrlc::set_handler(|| crate::set_cancelled(true)).unwrap_or_else(|e| fail(&format!("ctrlc: {e}")));
    }
    if cmd == "apply" {
        apply_command(
            &PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir"))),
            &PathBuf::from(args.get(3).unwrap_or_else(|| fail("missing ops file"))),
        );
        return;
    }
    if cmd == "new" {
        // compo new <dir> --width W --height H
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned());
        let w: u32 = flag("--width").and_then(|v| v.parse().ok()).unwrap_or(512);
        let h: u32 = flag("--height").and_then(|v| v.parse().ok()).unwrap_or(512);
        fs::create_dir_all(dir.join("images")).unwrap_or_else(|e| fail(&format!("images/: {e}")));
        fs::write(dir.join("manifest.json"), format!(
            "{}
",
            serde_json::to_string_pretty(&serde_json::json!({
                "format": "compo-project", "version": 10,
                "canvas": { "width": w, "height": h }, "layers": [],
            })).unwrap()
        )).unwrap_or_else(|e| fail(&format!("write: {e}")));
        println!("created {} ({w}×{h})", dir.display());
        return;
    }
    if cmd == "validate" {
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let raw = fs::read(dir.join("manifest.json")).unwrap_or_else(|e| fail(&format!("manifest read: {e}")));
        let m: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest parse: {e}")));
        validate::validate_project(&dir, &m);
        let (w, h) = (m.pointer("/canvas/width").and_then(|v| v.as_i64()).unwrap_or(0), m.pointer("/canvas/height").and_then(|v| v.as_i64()).unwrap_or(0));
        let n = m.get("layers").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
        println!("OK {w}×{h}, {n} layers");
        return;
    }
    // project hygiene and recipes (the iteration list's 3.10) — the Rust
    // mirror of `compo prune` / `compo recipe` / `compo snapshots` (hygiene.rs)
    if cmd == "prune" {
        let dir_arg = args.iter().skip(2).find(|a| !a.starts_with('-')).cloned().unwrap_or_else(|| fail("missing project dir"));
        let dir = PathBuf::from(&dir_arg);
        let raw = fs::read(dir.join("manifest.json")).unwrap_or_else(|e| fail(&format!("manifest read: {e}")));
        let m: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest parse: {e}")));
        let files = crate::hygiene::unreferenced_files(&dir, &m);
        let delete = args.iter().any(|a| a == "--delete");
        if args.iter().any(|a| a == "--json") {
            let list: Vec<serde_json::Value> = files.iter().map(|f| serde_json::json!({ "rel": f.rel, "size": f.size, "mtimeMs": f.mtime_ms })).collect();
            let mut out = serde_json::Map::new();
            out.insert("dir".into(), serde_json::json!(dir_arg));
            out.insert("files".into(), serde_json::Value::Array(list));
            if delete {
                out.insert("deleted".into(), serde_json::Value::Array(files.iter().map(|f| serde_json::json!(f.rel)).collect()));
            }
            println!("{}", crate::hygiene::pretty(&serde_json::Value::Object(out)));
        } else {
            print!("{}", crate::hygiene::prune_text(&dir_arg, &files, delete));
        }
        // the listing is the command; deleting is a second, explicit step
        if delete && !files.is_empty() {
            crate::hygiene::delete_unreferenced(&dir, &files).unwrap_or_else(|e| fail(&e));
        }
        return;
    }
    if cmd == "recipe" {
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let id = args.get(3).unwrap_or_else(|| fail("missing layer id"));
        let raw = fs::read(dir.join("manifest.json")).unwrap_or_else(|e| fail(&format!("manifest read: {e}")));
        let m: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest parse: {e}")));
        let layer = m.get("layers").and_then(|v| v.as_array()).and_then(|a| a.iter().find(|l| l.get("id").and_then(|x| x.as_str()) == Some(id)));
        let Some(layer) = layer else {
            eprintln!("compo recipe: no layer \"{id}\" in {}", dir.display());
            std::process::exit(2);
        };
        let Some(recipe) = crate::hygiene::recipe_of(layer) else {
            eprintln!("compo recipe: layer \"{id}\" carries no recipe — made by hand, or by an operation that left no record");
            std::process::exit(3);
        };
        println!("{}", crate::hygiene::pretty(&recipe));
        return;
    }
    if cmd == "snapshots" {
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let list: Vec<serde_json::Value> = crate::hygiene::list_snapshots(&dir).iter().map(|s| {
            let mut o = serde_json::Map::new();
            o.insert("id".into(), serde_json::json!(s.id));
            o.insert("name".into(), serde_json::json!(s.name));
            o.insert("at".into(), serde_json::json!(s.at));
            if let Some(label) = &s.label {
                o.insert("label".into(), serde_json::json!(label));
            }
            serde_json::Value::Object(o)
        }).collect();
        println!("{}", crate::hygiene::pretty(&serde_json::Value::Array(list)));
        return;
    }
    if cmd == "paint-stroke" {
        // P0.2 (field-knight F2): the headless TS forwarder's rasterizer.
        // TS prepares the full op context (transform mapping, selection
        // mask — it owns that code) and this subcommand executes the ONE
        // shared v2 core (paint_v2::stroke_v2_execute) on the layer PNG in
        // place. Usage:
        //   paint-stroke <layer.png> <op.json> --sx S --sy S --tx T --ty T
        //     [--flip-x] [--flip-y] [--lock-alpha] [--sel mask.png] [--record] [--mask]
        // Prints {"record": …} on stdout when --record is set. `--mask`: the
        // PNG is a layer mask — read as an opaque gray plane, painted under
        // the lock with the colour's luma (the eraser black), written back gray.
        let png = PathBuf::from(args.get(2).unwrap_or_else(|| fail("paint-stroke: missing layer.png")));
        let op_path = PathBuf::from(args.get(3).unwrap_or_else(|| fail("paint-stroke: missing op.json")));
        let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned());
        let num = |name: &str, d: f64| flag(name).and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
        let sx = num("--sx", 1.0);
        let sy = num("--sy", 1.0);
        let tx = num("--tx", 0.0);
        let ty = num("--ty", 0.0);
        let flip_x = args.iter().any(|a| a == "--flip-x");
        let flip_y = args.iter().any(|a| a == "--flip-y");
        let lock_alpha = args.iter().any(|a| a == "--lock-alpha");
        let record = args.iter().any(|a| a == "--record");
        let mask = args.iter().any(|a| a == "--mask");
        let bytes = fs::read(&png).unwrap_or_else(|e| fail(&format!("{}: {e}", png.display())));
        let img = crate::decode_png(&bytes, &png.to_string_lossy());
        let (w, h) = (img.w as i32, img.h as i32);
        let op: serde_json::Value = serde_json::from_slice(&fs::read(&op_path).unwrap_or_else(|e| fail(&format!("op read: {e}")))).unwrap_or_else(|e| fail(&format!("op parse: {e}")));
        let to_local = |p: (f64, f64)| -> (f64, f64) {
            let mut lx = (p.0 - tx) / sx;
            let mut ly = (p.1 - ty) / sy;
            if flip_x { lx = w as f64 - lx; }
            if flip_y { ly = h as f64 - ly; }
            (lx, ly)
        };
        let sel = flag("--sel").map(|sp| {
            let sb = fs::read(&sp).unwrap_or_else(|e| fail(&format!("{sp}: {e}")));
            let simg = crate::decode_png(&sb, &sp);
            if simg.w as i32 != w || simg.h as i32 != h { fail("paint-stroke: --sel mask dims must match the layer"); }
            crate::paint::surface::GraySelection { w, h, buf: simg.px.iter().enumerate().filter(|(i, _)| i % 4 == 3).map(|(_, &v)| v as f32 / 255.0).collect() }
        });
        let mut px = img.px;
        let record_out = if mask {
            crate::paint_v2::stroke_v2_execute_mask(&mut px, w, h, &op, &to_local, sx, sel).unwrap_or_else(|e| fail(&e))
        } else {
            crate::paint_v2::stroke_v2_execute(&mut px, w, h, &op, &to_local, sx, sel, lock_alpha).unwrap_or_else(|e| fail(&e))
        };
        // The paint engine quantises through its own ties_even_u8; the SKIA
        // boundary tables are a TS-canvas emulation it does not pass through (D1).
        crate::encode_png(&png, w as u32, h as u32, &px);
        if record {
            println!("{}", serde_json::to_string(&serde_json::json!({ "record": record_out })).unwrap());
        }
        return;
    }
    if cmd == "paint-strokes" {
        // The same core over many records in ONE process: the layer PNG is
        // decoded and encoded once and the records replay in order. The
        // per-record command above spends a decode and an encode on every
        // stroke — in the thousands that is most of a replay's time, and a
        // plan from `fieldStrokes` runs to tens of thousands.
        //   paint-strokes <layer.png> <records.json> [--sx S --sy S] [--from N] [--mask]
        // `records.json` is the array a layer stores (or a strokePath op
        // object, for one). Prints {"strokes": N} when done. Records carry
        // layer-local points: the mapping is the scale and nothing else.
        // `--mask`: the PNG is a layer mask and every record must be a mask
        // stroke's (`target: "mask"`); without it none may be — a record is
        // never replayed onto the other raster by silence.
        let png = PathBuf::from(args.get(2).unwrap_or_else(|| fail("paint-strokes: missing layer.png")));
        let list_path = PathBuf::from(args.get(3).unwrap_or_else(|| fail("paint-strokes: missing records.json")));
        let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned());
        let num = |name: &str, d: f64| flag(name).and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
        let sx = num("--sx", 1.0);
        let sy = num("--sy", 1.0);
        if sx <= 0.0 || sy <= 0.0 { fail("paint-strokes: --sx and --sy must be above 0"); }
        let from = num("--from", 0.0).max(0.0) as usize;
        let mask = args.iter().any(|a| a == "--mask");
        let bytes = fs::read(&png).unwrap_or_else(|e| fail(&format!("{}: {e}", png.display())));
        let img = crate::decode_png(&bytes, &png.to_string_lossy());
        let (w, h) = (img.w as i32, img.h as i32);
        let list: serde_json::Value = serde_json::from_slice(&fs::read(&list_path).unwrap_or_else(|e| fail(&format!("records read: {e}")))).unwrap_or_else(|e| fail(&format!("records parse: {e}")));
        let records: Vec<serde_json::Value> = match list {
            serde_json::Value::Array(items) => items,
            one @ serde_json::Value::Object(_) => vec![one],
            _ => fail("paint-strokes: records must be a JSON array of stroke records"),
        };
        if from > records.len() { fail(&format!("paint-strokes: --from {} is past the {} records", from, records.len())); }
        let to_local = |p: (f64, f64)| -> (f64, f64) { (p.0 / sx, p.1 / sy) };
        let mut px = img.px;
        if mask { crate::paint_v2::mask_plane(&mut px); }
        for (i, rec) in records.iter().enumerate().skip(from) {
            let is_mask = crate::paint::stroke_context::is_mask_record(rec);
            if is_mask != mask {
                fail(&format!("paint-strokes: stroke {i} is {} — replay it {}", if is_mask { "a mask stroke's record (target \"mask\")" } else { "a pixel stroke's record" }, if is_mask { "with --mask on the layer's mask" } else { "without --mask, on the layer's pixels" }));
            }
            if mask {
                crate::paint_v2::stroke_v2_execute_mask_plane(&mut px, w, h, rec, &to_local, sx, None)
                    .unwrap_or_else(|e| fail(&format!("paint-strokes: stroke {i}: {e}")));
            } else {
                crate::paint_v2::stroke_v2_execute(&mut px, w, h, rec, &to_local, sx, None, false)
                    .unwrap_or_else(|e| fail(&format!("paint-strokes: stroke {i}: {e}")));
            }
        }
        if mask { crate::paint_v2::mask_plane(&mut px); }
        crate::encode_png(&png, w as u32, h as u32, &px);
        println!("{}", serde_json::to_string(&serde_json::json!({ "strokes": records.len() - from })).unwrap());
        return;
    }
    if cmd == "__puppet-warp" {
        // __puppet-warp <in.png> <density> <expansion> <sx> <sy> <dx> <dy> <mode> <out.png>
        let in_png = args.get(2).unwrap_or_else(|| fail("__puppet-warp: missing in.png"));
        let density = args.get(3).unwrap_or_else(|| fail("missing density")).to_string();
        let expansion = args.get(4).and_then(|v| v.parse::<f64>().ok()).unwrap_or(2.0);
        let sx = args.get(5).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let sy = args.get(6).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let dx = args.get(7).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let dy = args.get(8).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let mode = args.get(9).unwrap_or_else(|| fail("missing mode")).to_string();
        let out_png = args.get(10).unwrap_or_else(|| fail("missing out.png"));
        let bytes = fs::read(in_png).unwrap_or_else(|e| fail(&format!("{in_png}: {e}")));
        let img = crate::decode_png(&bytes, in_png);
        let (w, h) = (img.w as usize, img.h as usize);
        // coverage from the alpha channel
        let mut coverage = vec![0u8; w * h];
        for i in 0..w * h {
            if img.px[i * 4 + 3] > 12 { coverage[i] = 255; }
        }
        let mut px = crate::puppet_solve::render_deformed(
            &coverage, &img.px, w, h, &density, expansion,
            &[[sx, sy]], &[[dx, dy]], &mode,
        );
        crate::canvas_boundary(&mut px, crate::SKIA_WRITE);
        crate::encode_png(&PathBuf::from(out_png), w as u32, h as u32, &px);
        return;
    }
    if cmd == "__puppet-solve" {
        // __puppet-solve <cov.bin> <w> <h> <density> <expansion> <sx> <sy> <dx> <dy> <mode> <out.json>
        let cov_bin = args.get(2).unwrap_or_else(|| fail("__puppet-solve: missing cov.bin"));
        let w = args.get(3).unwrap_or_else(|| fail("missing w")).parse::<usize>().unwrap_or(0);
        let h = args.get(4).unwrap_or_else(|| fail("missing h")).parse::<usize>().unwrap_or(0);
        let density = args.get(5).unwrap_or_else(|| fail("missing density")).to_string();
        let expansion = args.get(6).and_then(|v| v.parse::<f64>().ok()).unwrap_or(2.0);
        let sx = args.get(7).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let sy = args.get(8).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let dx = args.get(9).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let dy = args.get(10).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let mode = args.get(11).unwrap_or_else(|| fail("missing mode")).to_string();
        let out = args.get(12).unwrap_or_else(|| fail("missing out.json"));
        let bytes = fs::read(cov_bin).unwrap_or_else(|e| fail(&format!("{cov_bin}: {e}")));
        let mesh = crate::puppet_mesh::build_puppet_mesh(&bytes, w, h, &density, expansion);
        let solver = crate::puppet_solve::PuppetSolver::new(mesh.clone(), &[[sx, sy]]);
        let v = solver.solve(&[[dx, dy]], &mode, 40);
        let verts: Vec<Vec<f64>> = v.iter().map(|p| vec![p[0], p[1]]).collect();
        fs::write(out, serde_json::to_string(&verts).unwrap_or_default()).unwrap_or_else(|e| fail(&format!("{out}: {e}")));
        return;
    }
    if cmd == "__puppet-mesh" {
        let cov_bin = args.get(2).unwrap_or_else(|| fail("__puppet-mesh <cov.bin> <w> <h> <density> <expansion> <out.json>"));
        let w = args.get(3).unwrap_or_else(|| fail("missing w")).parse::<usize>().unwrap_or(0);
        let h = args.get(4).unwrap_or_else(|| fail("missing h")).parse::<usize>().unwrap_or(0);
        let density = args.get(5).unwrap_or_else(|| fail("missing density")).to_string();
        let expansion = args.get(6).and_then(|v| v.parse::<f64>().ok()).unwrap_or(2.0);
        let out = args.get(7).unwrap_or_else(|| fail("missing out.json"));
        let bytes = fs::read(cov_bin).unwrap_or_else(|e| fail(&format!("{cov_bin}: {e}")));
        let mesh = crate::puppet_mesh::build_puppet_mesh(&bytes, w, h, &density, expansion);
        fs::write(out, serde_json::to_string(&mesh).unwrap_or_default()).unwrap_or_else(|e| fail(&format!("{out}: {e}")));
        return;
    }
    if cmd == "probe" {
        // compo probe <dir> --at x,y [--region x,y,w,h ...] [--subject]
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let rest = &args[3..];
        let mut points: Vec<(i64, i64)> = vec![];
        let mut regions: Vec<(i64, i64, i64, i64)> = vec![];
        let mut i = 0;
        while i < rest.len() {
            let parse4 = |s: &str| -> Vec<i64> { s.split(',').filter_map(|t| t.trim().parse().ok()).collect() };
            if rest[i] == "--at" {
                let v = parse4(rest.get(i + 1).unwrap_or_else(|| fail("--at needs x,y")));
                if v.len() < 2 { fail("--at needs x,y"); }
                points.push((v[0], v[1]));
                i += 2;
            } else if rest[i] == "--region" {
                let v = parse4(rest.get(i + 1).unwrap_or_else(|| fail("--region needs x,y,w,h")));
                if v.len() < 4 { fail("--region needs x,y,w,h"); }
                regions.push((v[0], v[1], v[2], v[3]));
                i += 2;
            } else {
                i += 1;
            }
        }
        let subject = rest.iter().any(|a| a == "--subject");
        // --deep: the float composite — straight color 0..1, HDR > 1
        if rest.iter().any(|a| a == "--deep") {
            let m = manifest_of(&dir);
            let (w, h, plane) = compose_deep_project(&m, &dir);
            let out = probe::probe_deep_json(w, h, &plane, &points, &regions);
            println!("{}", serde_json::to_string_pretty(&out).unwrap());
            return;
        }
        let (w, h, px) = render_project(&dir);
        let as_cmyk_probe = args.iter().any(|a| a == "--cmyk");
        let out = probe::probe_json(w as usize, h as usize, &px, &points, &regions, subject, if as_cmyk_probe { psd::cmyk::profile() } else { None });
        println!("{}", serde_json::to_string_pretty(&out).unwrap());
        return;
    }
    if cmd == "batch" {
        // compo batch <script.json>: [{new:{dir,width,height}},{apply:{dir,ops}},{render:{dir,out}}...]
        let path = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing batch script")));
        let raw = fs::read(&path).unwrap_or_else(|e| fail(&format!("{}: {e}", path.display())));
        let script: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("batch parse: {e}")));
        let steps = script.as_array().unwrap_or_else(|| fail("batch: script must be an array of steps"));
        for (i, step) in steps.iter().enumerate() {
            let obj = step.as_object().unwrap_or_else(|| fail(&format!("batch[{i}]: step must be an object")));
            let (kind, body) = match obj.iter().next() {
                Some((k, v)) => (k.clone(), v.clone()),
                None => fail(&format!("batch[{i}]: empty step")),
            };
            match kind.as_str() {
                "new" => {
                    let dir = PathBuf::from(body.get("dir").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("batch[{i}].new: dir required"))));
                    let w = body.get("width").and_then(|v| v.as_u64()).unwrap_or(512) as u32;
                    let h = body.get("height").and_then(|v| v.as_u64()).unwrap_or(512) as u32;
                    fs::create_dir_all(dir.join("images")).unwrap_or_else(|e| fail(&format!("images/: {e}")));
                    fs::write(dir.join("manifest.json"), format!(
                        "{}
",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "format": "compo-project", "version": 10,
                            "canvas": { "width": w, "height": h }, "layers": [],
                        })).unwrap()
                    )).unwrap_or_else(|e| fail(&format!("write: {e}")));
                }
                "apply" => {
                    let dir = PathBuf::from(body.get("dir").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("batch[{i}].apply: dir required"))));
                    let ops = body.get("ops").cloned().unwrap_or_else(|| fail(&format!("batch[{i}].apply: ops required")));
                    let tmp = std::env::temp_dir().join(format!("compo-batch-{i}-{}.json", std::process::id()));
                    fs::write(&tmp, serde_json::to_vec(&ops).unwrap()).unwrap_or_else(|e| fail(&format!("ops write: {e}")));
                    apply_command(&dir, &tmp);
                    let _ = fs::remove_file(&tmp);
                }
                "render" => {
                    let dir = PathBuf::from(body.get("dir").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("batch[{i}].render: dir required"))));
                    let out = PathBuf::from(body.get("out").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("batch[{i}].render: out required"))));
                    let quality = body.get("quality").and_then(|v| v.as_u64()).unwrap_or(90) as u8;
                    let (w, h, px) = render_project(&dir);
                    let s = out.to_string_lossy().to_lowercase();
                    if s.ends_with(".jpg") || s.ends_with(".jpeg") {
                        encode_jpg(&out, w, h, &px, quality);
                    } else {
                        encode_png(&out, w, h, &px);
                    }
                }
                other => fail(&format!("batch[{i}]: unknown step \"{other}\" (new | apply | render)")),
            }
        }
        println!("{{\"applied\":{}}}", steps.len());
        return;
    }
    if cmd == "facelandmarks" {
        let path = PathBuf::from(args.get(2).unwrap_or_else(|| fail("facelandmarks: missing image path")));
        let bytes = std::fs::read(&path).unwrap_or_else(|e| fail(&format!("facelandmarks: {{e}}")));
        let img = decode_png(&bytes, "facelandmarks");
        let px: Vec<[f32; 4]> = img.px.chunks_exact(4)
            .map(|c| [c[0] as f32 / 255.0, c[1] as f32 / 255.0, c[2] as f32 / 255.0, c[3] as f32 / 255.0])
            .collect();
        let faces = faces::detect(&px, img.w as usize, img.h as usize, 0.3);
        println!("{}", serde_json::to_string_pretty(&faces.unwrap_or_default()).unwrap_or_else(|e| fail(&format!("json: {e}"))));
        return;
    } else if cmd == "mcp" {
        // the agent surface (src/mcp.ts port) — stdio JSON-RPC
        mcp::serve();
        return;
    }
    if cmd == "cut-subject" {
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned());
        cut_subject(&dir, flag("--layer").as_deref(), flag("--model").as_deref());
        return;
    }
    if cmd == "psd-import" {
        // R5: <in.psd|psb> into <project-dir> — the import the editor drives
        let bytes = fs::read(args.get(2).unwrap_or_else(|| fail("psd-import <in> <dir>"))).unwrap_or_else(|e| fail(&format!("read: {e}")));
        let dir = PathBuf::from(args.get(3).unwrap_or_else(|| fail("psd-import <in> <dir>")));
        fs::create_dir_all(&dir).unwrap_or_else(|e| fail(&format!("mkdir: {e}")));
        let mut psd = psd::parse(&bytes, false);
        psd.linked_files = psd::take_linked();
        psd::apply_smart_filter_masks(&mut psd, &bytes);
        let converted = psd::convert::convert(&psd);
        psd::convert::write_project(&dir, &converted);
        return;
    }
        if cmd == "__adj" {
            // corpus-chase diagnostic: the first adjustment record's fields
            let path = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing file")));
            let bytes = fs::read(&path).unwrap_or_else(|e| fail(&format!("read: {e}")));
            let psd = psd::parse(&bytes, true);
            fn walk(children: &[psd::PsdLayer]) {
                for l in children {
                    if let Some(a) = &l.adjustment {
                        println!(
                            "kind={} master={:?} ph_color={:?} density={:?} preserve={:?} mix_gray={:?} selc={:?}",
                            a.kind, a.master, a.ph_color, a.density, a.preserve_luminosity, a.mix_gray, a.selc
                        );
                        return;
                    }
                    if let Some(kids) = &l.children {
                        walk(kids);
                    }
                }
            }
            walk(&psd.children);
            return;
        }
        if cmd == "__icc" {
            // corpus-chase diagnostic: the embedded ICC profile's size + description
            let path = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing file")));
            let bytes = fs::read(&path).unwrap_or_else(|e| fail(&format!("read: {e}")));
            let psd = psd::parse(&bytes, true);
            match &psd.icc_profile {
                Some(ic) => {
                    println!("embedded ICC: {} bytes, head {:02x?}, desc-ish {}", ic.len(), &ic[..16.min(ic.len())], String::from_utf8_lossy(&ic[80..140.min(ic.len())]));
                }
                None => println!("no embedded ICC profile"),
            }
            return;
        }
    if cmd == "__matte" {
        // the Tauri sidecar entry: <in.png> <out.png> [model] — native
        // inference for the editor's subject select (wasm stays the fallback)
        let dylib = ort_dylib();
        let root = models_root();
        let bytes = fs::read(args.get(2).unwrap_or_else(|| fail("__matte <in.png> <out.png> [model]"))).unwrap_or_else(|e| fail(&format!("read: {e}")));
        let mut img = decode_image(&bytes, "matte.png");
        canvas_boundary(&mut img.px, crate::SKIA_READ);
        let (w, h) = (img.w as usize, img.h as usize);
        if w < 8 || h < 8 {
            fail("image too small to matte");
        }
        let model_id = match args.get(4) {
            Some(id) => id.clone(),
            None => ["u2net", "u2netp"].iter()
                .find(|id| root.join(format!("{id}.onnx")).exists())
                .map(|s| s.to_string())
                .unwrap_or_else(|| fail(&format!("no bundled model at {}", root.display()))),
        };
        let spec = ml::spec_for(&model_id);
        let chw = ml::ml_preprocess(&img.px, w, h, &spec);
        let mask = ml_infer_mask(&chw, &spec, &img.px, w, h, &model_id, &dylib, &root);
        let mut px = vec![0u8; w * h * 4];
        for i in 0..w * h {
            px[i * 4] = mask[i];
            px[i * 4 + 1] = mask[i];
            px[i * 4 + 2] = mask[i];
            px[i * 4 + 3] = 255;
        }
        encode_png(&PathBuf::from(args.get(3).unwrap_or_else(|| fail("__matte: out path required"))), w as u32, h as u32, &px);
        return;
    }
    if cmd == "__face-parse" {
        // the Tauri sidecar entry: <in.png> <out.png> — native inference
        // for the editor's face parsing (format v20; wasm stays the
        // fallback). The labels ride R (classes 0..18), G=B=0.
        let bytes = fs::read(args.get(2).unwrap_or_else(|| fail("__face-parse <in.png> <out.png>"))).unwrap_or_else(|e| fail(&format!("read: {e}")));
        let mut img = decode_image(&bytes, "face-parse.png");
        canvas_boundary(&mut img.px, crate::SKIA_READ);
        let (w, h) = (img.w as usize, img.h as usize);
        let labels = run_face_parse(&img.px, w, h, None);
        let mut px = vec![0u8; w * h * 4];
        for i in 0..w * h {
            px[i * 4] = labels[i];
            px[i * 4 + 1] = 0;
            px[i * 4 + 2] = 0;
            px[i * 4 + 3] = 255;
        }
        encode_png(&PathBuf::from(args.get(3).unwrap_or_else(|| fail("__face-parse: out path required"))), w as u32, h as u32, &px);
        return;
    }
    if cmd == "watch" {
        // compo watch <dir> [--port 3987] — the live view (blocking)
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("watch <dir> [--port N]")));
        let port = args.iter().position(|a| a == "--port")
            .and_then(|i| args.get(i + 1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(3987);
        watch::start_watch(&dir, port);
        return;
    }
    if cmd == "cmyk" {
        // compo cmyk [list] — the installed CMYK output profiles (cmyk-node.ts)
        let mut out: Vec<(String, String)> = Vec::new();
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        let mut dirs: Vec<std::path::PathBuf> = vec![PathBuf::from(&root).join("System32").join("spool").join("drivers").join("color")];
        if let Ok(extra) = std::env::var("COMPO_CMYK_PROFILES") {
            for p in extra.split(';').filter(|s| !s.is_empty()) {
                dirs.push(PathBuf::from(p));
            }
        }
        for d in &dirs {
            let Ok(entries) = fs::read_dir(d) else { continue };
            let mut files: Vec<_> = entries.flatten().map(|e| e.path()).collect();
            files.sort();
            for f in files {
                let ext = f.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                if ext != "icc" && ext != "icm" {
                    continue;
                }
                let Ok(bytes) = fs::read(&f) else { continue };
                if bytes.len() < 132 || bytes[16..20] != *b"CMYK" {
                    continue;
                }
                let Some(p) = psd::icc::parse_icc(&bytes).ok() else { continue };
                let name = f.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                out.push((name, String::new()));
            }
        }
        if out.is_empty() {
            println!("no CMYK output profiles found (Windows ships them in System32/spool/drivers/color; add folders via COMPO_CMYK_PROFILES)");
        } else {
            for (name, desc) in out {
                println!("{name}{desc}");
            }
        }
        return;
    }
    if cmd == "export-psd" {
        // R6: <dir> [-o out.psd] — the native PSD writer (psd/write.rs); the
        // trust gate is round-trip, not byte parity with ag-psd's writer
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("export-psd <dir> [-o out.psd]")));
        let out: PathBuf = match args.iter().position(|a| a == "-o") {
            Some(i) => PathBuf::from(args.get(i + 1).unwrap_or_else(|| fail("missing -o"))),
            None => dir.parent().unwrap_or(&dir).join("out.psd"),
        };
        let mpath = dir.join("manifest.json");
        let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
        let m: Manifest = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
        let bytes_written = export_psd_to_file(&m, &dir, &out);
        println!("{} ({} bytes)", out.display(), bytes_written);
        return;
    }
    if cmd == "__psd" {
        // campaign probe: parse <in.psd> and dump the tree (R5)
        let bytes = fs::read(args.get(2).unwrap_or_else(|| fail("__psd <in>"))).unwrap_or_else(|e| fail(&format!("read: {e}")));
        let psd = psd::parse(&bytes, false);
        println!("{}x{} mode {} depth {} ch {}", psd.width, psd.height, psd.color_mode, psd.bits_per_channel, psd.channels);
        fn dump(layers: &[psd::model::PsdLayer], d: usize) {
            for l in layers {
                let kind = if l.divider_type == 3 { "bound" } else if l.children.is_some() { "group" } else { "layer" };
                let px = l.canvas.as_ref().map(|p| p.dims()).unwrap_or((0, 0));
                println!("{}{} '{}' blend={} op={:.2} hidden={} clip={} px={:?} mask={:?} adj={:?} text={:?} fx={:?} vfill={} vmask={} fillop={:?}",
                    "  ".repeat(d), kind, l.name, l.blend_mode, l.opacity, l.hidden, l.clipping, px,
                    l.mask.as_ref().map(|m| ((m.left, m.top, m.right, m.bottom), m.default_color, m.disabled)),
                    l.adjustment.as_ref().map(|a| &a.kind), l.text.as_ref().map(|t| &t.text),
                    l.effects.as_ref().map(|e| format!("{:?}", e)).unwrap_or_default().len() != 0,
                    l.vector_fill.is_some(), l.vector_mask.is_some(), l.fill_opacity);
                if let Some(kids) = &l.children { dump(kids, d + 1); }
            }
        }
        dump(&psd.children, 0);
        return;
    }
    if cmd == "__jpeg" {
        // campaign probe: decode <in.jpg> → <out.rgba> raw (R2 jpeg parity)
        let bytes = fs::read(args.get(2).unwrap_or_else(|| fail("__jpeg <in> <out.rgba>")))
            .unwrap_or_else(|e| fail(&format!("read: {e}")));
        let j = jpeg::decode_jpeg(&bytes).unwrap_or_else(|e| fail(&e));
        let mut rgba = vec![255u8; j.rgb.len() / 3 * 4];
        for (i, px) in j.rgb.chunks_exact(3).enumerate() {
            rgba[i * 4..i * 4 + 3].copy_from_slice(px);
        }
        fs::write(args.get(3).unwrap_or_else(|| fail("__jpeg <in> <out.rgba>")), &rgba)
            .unwrap_or_else(|e| fail(&format!("write: {e}")));
        println!("{}x{}", j.width, j.height);
        return;
    }
    if cmd == "__aaa" {
        // campaign probe: dump AAA coverage for a shape over a canvas rect.
        //   __aaa oval <w> <h> <cx> <cy> <rx> <ry> <out.cov>
        //   __aaa quad <w> <h> <x0> <y0> <x1> <y1> <x2> <y2> <x3> <y3> <out.cov>
        // output: "l t bw" then the coverage bytes
        let kind = args.get(2).unwrap_or_else(|| fail("__aaa oval|quad ...")).clone();
        let w: i32 = args.get(3).unwrap_or_else(|| fail("w")).parse().unwrap();
        let h: i32 = args.get(4).unwrap_or_else(|| fail("h")).parse().unwrap();
        let (buf, l, t, bw) = if kind == "oval" {
            let v: Vec<f32> = args[5..9].iter().map(|s| s.parse().unwrap()).collect();
            aaa::aaa_oval_coverage(v[0], v[1], v[2], v[3], w, h)
        } else {
            let v: Vec<f32> = args[5..13].iter().map(|s| s.parse().unwrap()).collect();
            aaa::aaa_polygon_coverage(&[(v[0], v[1]), (v[2], v[3]), (v[4], v[5]), (v[6], v[7])], w, h)
        };
        let out = args.last().unwrap();
        fs::write(out, format!("{l} {t} {bw}\n").as_bytes()).unwrap();
        let mut f = fs::OpenOptions::new().append(true).open(out).unwrap();
        use std::io::Write;
        f.write_all(&buf).unwrap();
        println!("{} bytes", buf.len());
        return;
    }
    if cmd == "__blend" {
        // campaign probe (R4.1): composite N records through one blend mode.
        //   __blend <mode> <records.bin> <out.bin> [alpha]
        // record: [src rgba straight ×4][dst rgba straight ×4] (putImageData
        // semantics — the engine premultiplies through P); output = the
        // composited store read back through U (getImageData), 4 bytes each.
        let mode = blend::parse(args.get(2).unwrap_or_else(|| fail("__blend <mode> <in> <out>")))
            .unwrap_or_else(|| fail("__blend: unknown mode"));
        let rec = fs::read(args.get(3).unwrap_or_else(|| fail("missing records"))).unwrap_or_else(|e| fail(&format!("records: {e}")));
        let alpha: f64 = args.get(5).and_then(|s| s.parse().ok()).unwrap_or(1.0);
        let k = paint_byte(alpha);
        if rec.len() % 8 != 0 {
            fail("records: every record is 8 bytes (src rgba + dst rgba)");
        }
        let mut out = Vec::with_capacity(rec.len() / 8 * 4);
        for r in rec.chunks_exact(8) {
            let mut px = [
                sk_p(r[4], r[7]), sk_p(r[5], r[7]), sk_p(r[6], r[7]), r[7],
            ];
            let src = [r[0], r[1], r[2], r[3]];
            if src[3] != 0 || blend::is_custom(mode) {
                let s = [sk_p(src[0], src[3]), sk_p(src[1], src[3]), sk_p(src[2], src[3]), src[3]];
                let px_i = out.len() / 4;
                let (cx, cy) = ((px_i % 4096) as i64, (px_i / 4096) as i64); // __blend records carry no position — a stable deterministic stand-in
                sk_composite(&mut px, s, k, alpha, mode, cx, cy, None);
            }
            out.extend_from_slice(&[sk_u(px[3], px[0]), sk_u(px[3], px[1]), sk_u(px[3], px[2]), px[3]]);
        }
        fs::write(args.get(4).unwrap_or_else(|| fail("missing out")), &out)
            .unwrap_or_else(|e| fail(&format!("write: {e}")));
        println!("{} records", rec.len() / 8);
        return;
    }
    if cmd == "timelapse" {
        // 延时摄影 (T21): replay a paint layer's stroke records progressively
        // into a GIF — frame k carries the first ceil(total*(k+1)/frames) points.
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let flag_of = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
        let layer_id = flag_of("--layer").unwrap_or_else(|| fail("missing --layer <id>"));
        let frames = flag_of("--frames").and_then(|s| s.parse::<usize>().ok()).unwrap_or(12).clamp(2, 600);
        let delay = flag_of("--delay").and_then(|s| s.parse::<u32>().ok()).unwrap_or(80);
        let out: PathBuf = match args.iter().position(|a| a == "-o") {
            Some(i) => PathBuf::from(args.get(i + 1).unwrap_or_else(|| fail("missing output path"))),
            None => dir.join("out-timelapse.gif"),
        };
        let mraw = fs::read(dir.join("manifest.json")).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
        let m: serde_json::Value = serde_json::from_slice(&mraw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
        let (w, h, frames_px) = ops2::timelapse_frames(&m, &dir, &layer_id, frames).unwrap_or_else(|e| fail(&e));
        let refs: Vec<(&[u8], u32)> = frames_px.iter().map(|f| (f.as_slice(), delay)).collect();
        let bytes = gif::encode_gif(w, h, &refs, &gif::GifEncodeOpts::default());
        fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
        println!("timelapse: {} frames ({}x{}, delay {}ms) - {}", frames_px.len(), w, h, delay, out.display());
        return;
    }
    if cmd != "render" {
        fail(&format!("unknown command {cmd:?}"));
    }
    let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
    let flag_of = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let has = |name: &str| args.iter().any(|a| a == name);
    let deep16 = has("--depth") && flag_of("--depth").as_deref() == Some("16");
    let (as_exr, as_hdr, as_dpx, as_cmyk, as_cmyk_jpeg, as_pdf_cmyk) =
        (has("--exr"), has("--hdr"), has("--dpx"), has("--cmyk"), has("--cmyk-jpeg"), has("--pdf-cmyk"));
    let quality = flag_of("--quality").and_then(|s| s.parse::<u32>().ok()).filter(|q| *q > 0).unwrap_or(90);
    // v12: --frame <k> poses the document timeline at frame k for stills
    let frame_flag = flag_of("--frame").and_then(|s| s.parse::<i64>().ok());
    if let Some(k) = frame_flag {
        let mpath = dir.join("manifest.json");
        let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
        let v: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
        if v.get("timeline").is_none() {
            fail("render --frame: the document has no timeline (setTimeline first)");
        }
        let n = v.pointer("/timeline/frameCount").and_then(|x| x.as_u64()).unwrap_or(1) as i64;
        if !(0..n).contains(&k) {
            fail(&format!("render --frame: frame must be in [0, {}]", n - 1));
        }
    }
    let default_name = if as_exr { "out.exr" } else if as_hdr { "out.hdr" } else if as_dpx { "out.dpx" }
        else if as_pdf_cmyk { "out-cmyk.pdf" } else if as_cmyk_jpeg { "out-cmyk.jpg" }
        else if as_cmyk { "out-cmyk.tif" } else if deep16 { "out-16.png" } else { "out.png" };
    let out: PathBuf = match args.iter().position(|a| a == "-o") {
        Some(i) => PathBuf::from(args.get(i + 1).unwrap_or_else(|| fail("missing output path"))),
        None => dir.parent().unwrap_or(&dir).join(default_name),
    };
    let ext = out.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if as_cmyk || as_cmyk_jpeg || as_pdf_cmyk {
        // the CMYK exports (render.ts separateCmykInks family): the 8-bit
        // composite flattens over paper white, the B2A pipeline separates
        // inks through the profile, the container is TIFF / Adobe JPEG / PDF
        let (w, h, px) = render_project(&dir);
        let (inks, profile) = separate_cmyk_inks(&px, w as usize, h as usize, flag_of("--cmyk").or(flag_of("--cmyk-jpeg")).or(flag_of("--pdf-cmyk")));
        let (bytes, note) = if as_pdf_cmyk {
            let jpeg = jpegcmk::encode_cmyk_jpeg(&inks, w as usize, h as usize, quality);
            (pdf::encode_pdf_dct(&jpeg, w as usize, h as usize, true), format!(", quality {quality}"))
        } else if as_cmyk_jpeg {
            (jpegcmk::encode_cmyk_jpeg(&inks, w as usize, h as usize, quality), format!(", quality {quality}"))
        } else {
            (tiff::write_tiff_cmyk(&inks, w as usize, h as usize), String::new())
        };
        fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
        println!("{} ({} bytes, profile: {profile}{note})", out.display(), bytes.len());
        return;
    }
    match ext.as_str() {
        "jpg" | "jpeg" => {
            let (w, h, px) = render_project_frame(&dir, frame_flag.map(|k| k as usize));
            encode_jpg(&out, w, h, &px, quality.clamp(1, 100) as u8);
            println!("{} ({}, quality {quality})", out.display(), std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0));
        }
        "gif" => {
            let bytes = render_project_gif(&dir);
            fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
            println!("{} ({} bytes)", out.display(), bytes.len());
        }
        "pdf" => {
            let (w, h, px) = render_project(&dir);
            let bytes = pdf::encode_pdf(&px, w as usize, h as usize);
            fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
            println!("{} ({} bytes)", out.display(), bytes.len());
        }
        _ if as_exr => {
            let m = manifest_of(&dir);
            let (w, h, plane) = compose_deep_project(&m, &dir);
            let bytes = exr::write_exr(&deep::plane_to_linear_float(&plane), w as u32, h as u32);
            fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
            println!("{} ({} bytes)", out.display(), bytes.len());
        }
        _ if as_hdr => {
            let m = manifest_of(&dir);
            let (w, h, plane) = compose_deep_project(&m, &dir);
            let bytes = hdr::write_hdr(&deep::plane_to_linear_float(&plane), w as u32, h as u32);
            fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
            println!("{} ({} bytes)", out.display(), bytes.len());
        }
        _ if as_dpx => {
            let m = manifest_of(&dir);
            let (w, h, plane) = compose_deep_project(&m, &dir);
            let bytes = dpx::write_dpx(&deep::plane_to_linear_float(&plane), w as usize, h as usize);
            fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
            println!("{} ({} bytes)", out.display(), bytes.len());
        }
        "png" if deep16 => {
            let m = manifest_of(&dir);
            let (w, h, plane) = compose_deep_project(&m, &dir);
            let bytes = png16::encode_png16(&deep::plane_to_uint16(&plane), w as u32, h as u32);
            fs::write(&out, &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
            println!("{} ({} bytes)", out.display(), bytes.len());
        }
        "apng" => {
            // the animation encoder is TS-side for now (render.ts renderProjectApng)
            fail("apng export rides the TS engine for now (tsx src/cli.ts render <dir> -o out.apng)");
        }
        _ => {
            let frame = frame_flag.map(|k| k as usize);
            let (w, h, px) = render_project_frame(&dir, frame);
            encode_png(&out, w, h, &px);
            println!("{{\"rendered\":\"{}\",\"width\":{w},\"height\":{h}}}", out.display());
        }
    }
}

pub fn render_project_pub(dir: &Path) -> (u32, u32, Vec<u8>) {
    render_project(dir)
}

/// Streaming export-psd walk (psd-write.ts buildTree): groups become divider
/// records, adjustment layers write the live records PSD itself has (the
/// rest bake), image layers flatten ONE AT A TIME, pack their 4 RLE channels
/// directly from the premultiplied unit into a sequential temp spill file
/// (dropping each layer's pixels immediately), stream headers + spill straight
/// into the output file, then render and stream the composite row-by-row.
fn export_psd_to_file(m: &Manifest, dir: &Path, out: &Path) -> u64 {
    let (w, h) = (m.canvas.width as usize, m.canvas.height as usize);
    let ctx = tree::TreeCtx {
        layers: &m.layers,
        dir,
        w: w as i64,
        h: h as i64,
        linear: m.canvas.linear,
        gray: m.canvas.gray,
    };
    let mut report = psd::write::ExportReport {
        layers_written: 0,
        baked_adjustments: vec![],
        skipped: vec![],
    };
    let mut spill = psd::write::ChannelSpill::create()
        .unwrap_or_else(|e| fail(&format!("psd channel spill: {e}")));
    let mut recs: Vec<psd::write::StagedRec> = Vec::new();
    let mut row_scratch: Vec<u8> = Vec::new();
    let mut chan_scratch: Vec<u8> = Vec::new();

    #[allow(clippy::too_many_arguments)]
    fn walk(
        layers: &[Layer],
        parent: Option<&str>,
        inherited_hidden: bool,
        ctx: &tree::TreeCtx,
        recs: &mut Vec<psd::write::StagedRec>,
        report: &mut psd::write::ExportReport,
        spill: &mut psd::write::ChannelSpill,
        row_scratch: &mut Vec<u8>,
        chan_scratch: &mut Vec<u8>,
    ) {
        let empty = [0u8, 0u8];
        let push_empty = |spill: &mut psd::write::ChannelSpill| -> [u32; 4] {
            let mut lens = [0u32; 4];
            for slot in &mut lens {
                *slot = spill.push(&empty).unwrap_or_else(|e| fail(&format!("psd spill write: {e}")));
            }
            lens
        };
        for layer in layers.iter().filter(|l| l.parent_id.as_deref() == parent) {
            let name = layer.name.clone().unwrap_or_else(|| layer.id.clone());
            let hidden = inherited_hidden || layer.visible == Some(false);
            let blend = psd::write::blend_sig(layer.blend_mode.as_deref().unwrap_or("normal"));
            let opacity = layer.opacity;
            let clipping = layer.clip_to.is_some();
            if layer.is_group {
                let chan_lens = push_empty(spill);
                recs.push(psd::write::StagedRec {
                    name: "</Layer group>".into(),
                    kind: psd::write::RecKind::Divider(3),
                    left: 0, top: 0, right: 0, bottom: 0,
                    has_pixels: false,
                    opacity: 1.0,
                    blend_sig: "norm",
                    hidden,
                    clipping: false,
                    chan_lens,
                    blocks: vec![],
                });
                walk(layers, Some(&layer.id), hidden, ctx, recs, report, spill, row_scratch, chan_scratch);
                let chan_lens = push_empty(spill);
                recs.push(psd::write::StagedRec {
                    name,
                    kind: psd::write::RecKind::Divider(1),
                    left: 0, top: 0, right: 0, bottom: 0,
                    has_pixels: false,
                    opacity,
                    blend_sig: blend,
                    hidden,
                    clipping,
                    chan_lens,
                    blocks: vec![],
                });
                continue;
            }
            if layer.kind == "adjustment" {
                let live = layer.adjustment.as_ref().filter(|a| psd::write::adjustment_live(a));
                match live.and_then(psd::write::adjustment_blocks) {
                    Some(blocks) => {
                        let chan_lens = push_empty(spill);
                        recs.push(psd::write::StagedRec {
                            name,
                            kind: psd::write::RecKind::Adjustment,
                            left: 0, top: 0, right: 0, bottom: 0,
                            has_pixels: false,
                            opacity,
                            blend_sig: blend,
                            hidden,
                            clipping,
                            chan_lens,
                            blocks,
                        });
                    }
                    None => {
                        report.baked_adjustments.push(name);
                    }
                }
                continue;
            }
            if !has_pixels(layer) {
                continue;
            }
            let flattened = if layer.clip_to.is_some() && tree::clips_fold_shape(layer, ctx) {
                let mut bare = layer.clone();
                bare.clip_to = None;
                tree::flatten_layer_full(&bare, ctx, &mut Vec::new())
            } else {
                tree::flatten_layer_full(layer, ctx, &mut Vec::new())
            };
            let Some(unit) = flattened else {
                report.skipped.push(name);
                continue;
            };
            let (bw, bh) = (unit.bw, unit.bh);
            let (mut bl, mut bt, mut br, mut bb) = (bw as i64, bh as i64, -1i64, -1i64);
            for (i, p) in unit.body.chunks_exact(4).enumerate() {
                if p[3] > 0 {
                    let x = (i % bw) as i64;
                    let y = (i / bw) as i64;
                    if x < bl { bl = x; }
                    if x > br { br = x; }
                    if y < bt { bt = y; }
                    if y > bb { bb = y; }
                }
            }
            if br < 0 {
                report.skipped.push(name);
                continue;
            }
            let cw = (br - bl + 1) as usize;
            let ch = (bb - bt + 1) as usize;
            let mut chan_lens = [0u32; 4];
            for (slot, off) in [3usize, 0, 1, 2].into_iter().enumerate() {
                psd::write::pack_channel_from_pm(
                    &unit.body,
                    bw,
                    bl as usize,
                    bt as usize,
                    cw,
                    ch,
                    off,
                    sk_uenc,
                    row_scratch,
                    chan_scratch,
                );
                chan_lens[slot] = spill.push(chan_scratch)
                    .unwrap_or_else(|e| fail(&format!("psd spill write: {e}")));
            }
            let left = (unit.x0 + bl) as i32;
            let top = (unit.y0 + bt) as i32;
            drop(unit);
            report.layers_written += 1;
            recs.push(psd::write::StagedRec {
                name,
                kind: psd::write::RecKind::Pixel,
                left,
                top,
                right: left + cw as i32,
                bottom: top + ch as i32,
                has_pixels: true,
                opacity,
                blend_sig: blend,
                hidden,
                clipping,
                chan_lens,
                blocks: vec![],
            });
        }
    }
    walk(&m.layers, None, false, &ctx, &mut recs, &mut report, &mut spill, &mut row_scratch, &mut chan_scratch);
    row_scratch.clear();
    row_scratch.shrink_to_fit();
    chan_scratch.clear();
    chan_scratch.shrink_to_fit();

    let file = fs::File::create(out).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
    let mut dst = std::io::BufWriter::with_capacity(256 * 1024, file);
    let layer_count_off = psd::write::write_psd_header_and_layers(&mut dst, w, h, &recs, &mut spill)
        .unwrap_or_else(|e| fail(&format!("write psd layers: {e}")));
    drop(spill);
    let layer_count = recs.len();
    drop(recs);

    let (_, _, composite) = render_project_manifest(m, dir);
    psd::write::write_psd_composite_stream(&mut dst, w, h, layer_count, layer_count_off, &composite)
        .unwrap_or_else(|e| fail(&format!("write psd composite: {e}")))
}

/// Renders the document's animation to a GIF (render.ts renderProjectGif):
/// the timeline is the topmost animated visible layer; every frame re-renders
/// the tree with the timeline layer's pixels switched to frames[k].file
/// (other animated layers stay at pick 0 — their imageFile IS f0).
fn render_project_gif(dir: &Path) -> Vec<u8> {
    let mpath = dir.join("manifest.json");
    let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let v: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    // v12 document timeline first: keyframe layers pose per frame, v7
    // frame-swap layers ride along at t (render.ts renderProjectGif branch 1)
    if v.get("timeline").is_some() {
        let n = v.pointer("/timeline/frameCount").and_then(|x| x.as_u64()).unwrap_or(1) as usize;
        let fps = v.pointer("/timeline/fps").and_then(|x| x.as_u64()).unwrap_or(10) as u32;
        let loop_count = v.pointer("/timeline/loopCount").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
        let w = v.pointer("/canvas/width").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
        let h = v.pointer("/canvas/height").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
        let delay = ((1000.0 / fps as f64).round() as i64).clamp(20, 655350) as u32;
        let mut frames: Vec<(Vec<u8>, u32)> = Vec::with_capacity(n);
        for k in 0..n {
            let mut v2 = v.clone();
            crate::timeline::apply_timeline_frame(&mut v2, k);
            // v7 frame-swap layers ride the timeline linearly (the TS
            // animationFrame callback's timelineFramePick)
            let t = crate::timeline::frame_t(&v2, k);
            if let Some(arr) = v2.get_mut("layers").and_then(|x| x.as_array_mut()) {
                for l in arr.iter_mut() {
                    let nf = l.pointer("/animation/frames").and_then(|f| f.as_array()).map(|a| a.len()).unwrap_or(0);
                    if nf > 0 {
                        let pick = crate::timeline::timeline_frame_pick(l, t);
                        let file = l.pointer(&format!("/animation/frames/{pick}/file")).and_then(|x| x.as_str()).map(|s| s.to_string());
                        if let Some(file) = file {
                            l.as_object_mut().unwrap().insert("imageFile".into(), serde_json::Value::String(file));
                        }
                    }
                }
            }
            let m2: Manifest = serde_json::from_value(v2).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
            let (_, _, px) = render_project_manifest(&m2, dir);
            frames.push((px, delay));
        }
        let opts = gif::GifEncodeOpts { loop_count, ..Default::default() };
        let refs: Vec<(&[u8], u32)> = frames.iter().map(|(px, d)| (px.as_slice(), *d)).collect();
        return gif::encode_gif(w, h, &refs, &opts);
    }
    {
        let m: Manifest = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
        if project_is_deep(&m, dir) {
            fail("GIF 导出暂不支持深色文档（请先转为 8 位）");
        }
    }
    let layers = v.get("layers").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    let ti = layers.iter().rposition(|l| {
        l.get("animation").map(|a| !a.is_null()).unwrap_or(false)
            && l.get("visible").map(|b| b.as_bool() != Some(false)).unwrap_or(true)
    }).unwrap_or_else(|| fail("GIF 导出需要动画图层（先导入一个 GIF）"));
    let frames_arr = layers[ti].pointer("/animation/frames").and_then(|f| f.as_array()).cloned()
        .unwrap_or_else(|| fail("timeline layer without animation.frames"));
    let loop_count = layers[ti].pointer("/animation/loopCount").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    let w = v.pointer("/canvas/width").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
    let h = v.pointer("/canvas/height").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
    let mut frames: Vec<(Vec<u8>, u32)> = Vec::with_capacity(frames_arr.len());
    for kf in &frames_arr {
        let file = kf.get("file").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let delay = kf.get("delayMs").and_then(|x| x.as_u64()).unwrap_or(100) as u32;
        let mut v2 = v.clone();
        if let Some(l) = v2.get_mut("layers").and_then(|x| x.as_array_mut()).and_then(|a| a.get_mut(ti)) {
            l.as_object_mut().unwrap().insert("imageFile".into(), serde_json::Value::String(file));
        }
        let m2: Manifest = serde_json::from_value(v2).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
        let (_, _, px) = render_project_manifest(&m2, dir);
        frames.push((px, delay));
    }
    let opts = gif::GifEncodeOpts { loop_count, ..Default::default() };
    let refs: Vec<(&[u8], u32)> = frames.iter().map(|(px, d)| (px.as_slice(), *d)).collect();
    gif::encode_gif(w, h, &refs, &opts)
}

/// The full flatten walk (compose.ts renderSubtree + flattenWithDeps) —
/// shared by the render command, probe and the MCP surface. Returns the
/// straight-RGBA store (U_enc applied).
/// render.ts separateCmykInks: flatten over paper white (ink has no
/// transparency), then the profile's B2A pipeline → ink bytes 0..255.
fn separate_cmyk_inks(px: &[u8], w: usize, h: usize, profile_name: Option<String>) -> (Vec<u8>, String) {
    let profile = psd::cmyk::profile().unwrap_or_else(|| fail("no CMYK profiles found (Windows ships RSWOP in System32/spool/drivers/color; add folders via COMPO_CMYK_PROFILES)"));
    let _ = profile_name; // the machine default serves; named lookup rides with the cmyk list command
    let mut inks = vec![0u8; w * h * 4];
    for (i, p) in px.chunks_exact(4).enumerate() {
        let a = p[3] as f64 / 255.0;
        let r = p[0] as f64 * a + 255.0 * (1.0 - a);
        let g = p[1] as f64 * a + 255.0 * (1.0 - a);
        let b = p[2] as f64 * a + 255.0 * (1.0 - a);
        let (c, m, y, k) = psd::cmyk::rgb_to_inks(profile, r, g, b);
        inks[i * 4] = (c * 2.55).round() as u8;
        inks[i * 4 + 1] = (m * 2.55).round() as u8;
        inks[i * 4 + 2] = (y * 2.55).round() as u8;
        inks[i * 4 + 3] = (k * 2.55).round() as u8;
    }
    (inks, "RSWOP".to_string())
}

// ── deep (R6.5) — the float compositor's project surface (render.ts) ──────────

/// The document's referenced image files (image layers, enabled masks,
/// pattern overlays) in first-seen order.
fn wanted_files(m: &Manifest) -> Vec<String> {
    let mut wanted: Vec<String> = Vec::new();
    {
        let mut push = |file: &str, wanted: &mut Vec<String>| {
            if !wanted.iter().any(|f| f == file) {
                wanted.push(file.to_string());
            }
        };
        for l in &m.layers {
            if l.kind == "image" {
                if let Some(f) = &l.image_file {
                    push(f, &mut wanted);
                }
            }
            if let Some(mk) = &l.mask {
                if mk.get("enabled") == Some(&serde_json::Value::Bool(true)) {
                    if let Some(f) = mk.get("file").and_then(|v| v.as_str()) {
                        push(f, &mut wanted);
                    }
                }
            }
            if let Some(pf) = l
                .effects
                .as_ref()
                .and_then(|e| e.get("patternOverlay"))
                .and_then(|p| p.get("patternFile"))
                .and_then(|v| v.as_str())
            {
                push(pf, &mut wanted);
            }
        }
    }
    wanted
}

fn manifest_of(dir: &Path) -> Manifest {
    let mpath = dir.join("manifest.json");
    let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")))
}

/// Does this document carry deep pixels (16-bit PNG / EXR / HDR layer
/// images)? The walk lives in deep.rs — this only routes the render.
fn project_is_deep(m: &Manifest, dir: &Path) -> bool {
    for file in wanted_files(m) {
        let lower = file.to_lowercase();
        if lower.ends_with(".exr") || lower.ends_with(".hdr") {
            return true;
        }
        let Ok(bytes) = fs::read(safe_join(dir, &file)) else { continue };
        if let Some(info) = png16::png_info(&bytes) {
            if info.bit_depth == 16 {
                return true;
            }
        }
    }
    false
}

/// PNG-16 / EXR / HDR bytes → deep asset (straight sRGB float). EXR/HDR
/// arrive LINEAR — every channel rides srgbEncoded, alpha included (the TS
/// staging maps the whole buffer).
fn deep_asset_from_bytes(bytes: &[u8], file: &str) -> Option<deep::DeepAsset> {
    if let Some(info) = png16::png_info(bytes) {
        if info.bit_depth == 16 {
            let r = png16::decode_png16(bytes).unwrap_or_else(|e| fail(&format!("{file}: {e}")));
            let rgba = r.rgba16.iter().map(|&v| v as f32 / 65535.0).collect();
            return Some(deep::DeepAsset { w: r.width as usize, h: r.height as usize, rgba });
        }
    }
    let lower = file.to_lowercase();
    if lower.ends_with(".exr") {
        let r = exr::read_exr(bytes).unwrap_or_else(|e| fail(&format!("{file}: {e}")));
        let rgba = r.rgba.iter().map(|&v| deep::srgb_encoded(v as f64) as f32).collect();
        return Some(deep::DeepAsset { w: r.width as usize, h: r.height as usize, rgba });
    }
    if lower.ends_with(".hdr") {
        let r = hdr::read_hdr(bytes).unwrap_or_else(|e| fail(&format!("{file}: {e}")));
        let rgba = r.rgba.iter().map(|&v| deep::srgb_encoded(v as f64) as f32).collect();
        return Some(deep::DeepAsset { w: r.width as usize, h: r.height as usize, rgba });
    }
    if lower.ends_with(".dpx") {
        let r = dpx::read_dpx(bytes).unwrap_or_else(|e| fail(&format!("{file}: {e}")));
        let rgba = r.rgba.iter().map(|&v| deep::srgb_encoded(f64::from(v)) as f32).collect();
        return Some(deep::DeepAsset { w: r.width as usize, h: r.height as usize, rgba });
    }
    None
}

/// preloadAssetsDeep: 8-bit drawables + the deep planes + the promoted
/// float copies of the 8-bit ones (the promoteDrawable cache, eager).
fn preload_deep(
    m: &Manifest,
    dir: &Path,
) -> (
    HashMap<String, Rgba>,
    HashMap<String, deep::DeepAsset>,
    HashMap<String, deep::DeepAsset>,
) {
    let mut assets: HashMap<String, Rgba> = HashMap::new();
    let mut deep_assets: HashMap<String, deep::DeepAsset> = HashMap::new();
    let mut promoted: HashMap<String, deep::DeepAsset> = HashMap::new();
    for file in wanted_files(m) {
        if deep_assets.contains_key(&file) || assets.contains_key(&file) {
            continue;
        }
        let bytes = fs::read(safe_join(dir, &file)).unwrap_or_else(|e| fail(&format!("{file}: {e}")));
        if let Some(a) = deep_asset_from_bytes(&bytes, &file) {
            deep_assets.insert(file, a);
            continue;
        }
        let img = decode_image(&bytes, &file);
        promoted.insert(
            file.clone(),
            deep::DeepAsset { w: img.w as usize, h: img.h as usize, rgba: deep::promote_rgba(&img.px) },
        );
        assets.insert(file, img);
    }
    (assets, deep_assets, promoted)
}

/// renderProjectDeep: the full-precision float composite (premultiplied,
/// sRGB-encoded, HDR > 1) — probe's deep readout and deep export read here.
pub(crate) fn compose_deep_project(m: &Manifest, dir: &Path) -> (usize, usize, Vec<f32>) {
    let (assets, deep_assets, promoted) = preload_deep(m, dir);
    let plane = deep::compose_deep(m, &assets, &deep_assets, &promoted, dir);
    (m.canvas.width as usize, m.canvas.height as usize, plane)
}

fn render_project(dir: &Path) -> (u32, u32, Vec<u8>) {
    render_project_frame(dir, None)
}

/// The still render with the v12 timeline posed at frame k (None = frame 0,
/// the v7 determinism convention).
fn render_project_frame(dir: &Path, frame: Option<usize>) -> (u32, u32, Vec<u8>) {
    let mpath = dir.join("manifest.json");
    let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let mut v: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    if v.get("timeline").is_some() {
        crate::timeline::apply_timeline_frame(&mut v, frame.unwrap_or(0));
    }
    let m: Manifest = serde_json::from_value(v).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    render_project_manifest(&m, dir)
}

pub fn render_project_manifest_pub(m: &Manifest, dir: &Path) -> (u32, u32, Vec<u8>) {
    render_project_manifest(m, dir)
}

fn render_project_manifest(m: &Manifest, dir: &Path) -> (u32, u32, Vec<u8>) {
    let (w, h) = (m.canvas.width, m.canvas.height);

    // Deep documents (16-bit PNG / EXR / HDR layers) composite in float
    // (deepcompose.ts) and land on the 8-bit view through the dithered
    // quantizer — the canvas path below is never touched by them.
    if project_is_deep(m, dir) {
        let (dw, dh, plane) = compose_deep_project(m, dir);
        let dithered = deep::dither_quantize(&plane, dw, dh);
        // putImageData → canvas → PNG encode: Skia premultiplies on write,
        // unpremultiplies (U_enc) on encode
        let mut out_px = vec![0u8; dithered.len()];
        for (o, d) in out_px.chunks_exact_mut(4).zip(dithered.chunks_exact(4)) {
            let a = d[3];
            o[3] = a;
            o[0] = sk_uenc(a, sk_p(d[0], a));
            o[1] = sk_uenc(a, sk_p(d[1], a));
            o[2] = sk_uenc(a, sk_p(d[2], a));
        }
        return (dw as u32, dh as u32, out_px);
    }

    // The tree walk (compose.ts renderSubtree + flattenWithDeps): groups,
    // clipping, live masks and fill opacity, bottom-up. The accumulator IS
    // the Skia premul store; every step is a measured u8 stage (see the
    // SKIA_P/U/... tables). Anything outside the ported surface refuses
    // LOUDLY — mis-rendering silently would poison the parity gate.
    let mut acc = vec![0u8; (w as usize) * (h as usize) * 4];
    {
        let ctx = tree::TreeCtx {
            layers: &m.layers,
            dir: &dir,
            w: w as i64,
            h: h as i64,
            linear: m.canvas.linear,
            gray: m.canvas.gray,
        };
        tree::render_subtree(&mut acc, &ctx, None, 1.0, 0, &mut Vec::new());
    }

    // the spot-channel overprint (compose.ts, verbatim): each inked spot
    // paints its display color at the ink's density over the composite —
    // the acc store is PREMULTIPLIED, so the ink mixes against a
    // premultiplied backdrop and re-multiplies by the untouched alpha
    for spot in m.spot_channels.iter().flatten() {
        let Some(color) = spot.color else { continue };
        let bytes = fs::read(dir.join(&spot.file)).unwrap_or_else(|e| fail(&format!("{}: {e}", spot.file)));
        let img = crate::decode_png(&bytes, &spot.file);
        let (sw, sh) = (img.w as usize, img.h as usize);
        for y in 0..h as usize {
            let sy = sh.saturating_sub(1).min(y);
            for x in 0..w as usize {
                let sx = sw.saturating_sub(1).min(x);
                let dens = img.px[(sy * sw + sx) * 4] as f64 / 255.0;
                if dens <= 0.0 {
                    continue;
                }
                let o = (y * w as usize + x) * 4;
                for ch in 0..3 {
                    // the acc store is PREMULTIPLIED: the ink mixes in
                    // premultiplied space (ink × the untouched alpha) — the
                    // un-premultiply at encode returns the same straight value
                    // the TS straight-space mix produced
                    let ink = color[ch] as f64 / 255.0 * acc[o + 3] as f64;
                    let back = acc[o + ch] as f64;
                    acc[o + ch] = crate::ties_even_u8_f64(back * (1.0 - dens) + ink * dens);
                }
            }
        }
    }

    // the PNG encoder un-premultiplies the store: U_enc
    let mut out_px = vec![0u8; acc.len()];
    for (o, d) in out_px.chunks_exact_mut(4).zip(acc.chunks_exact(4)) {
        let a = d[3];
        o[3] = a;
        o[0] = sk_uenc(a, d[0]);
        o[1] = sk_uenc(a, d[1]);
        o[2] = sk_uenc(a, d[2]);
    }
    (w, h, out_px)
}

/// R3 — ML subject matte over the SAME onnxruntime.dll the TS engine loads
/// (onnxruntime-node 1.30, found next to the exe / COMPO_ORT / the dev
/// node_modules), the ml-matte-core pre/post port, and the mask lands
/// through the same setMask op the TS CLI runs (atomic + validated).
fn ort_dylib() -> PathBuf {
    if let Ok(env) = std::env::var("COMPO_ORT") {
        return PathBuf::from(env);
    }
    if let Ok(exe) = std::env::current_exe() {
        let p = exe.parent().unwrap().join("onnxruntime.dll");
        if p.exists() {
            return p;
        }
    }
    PathBuf::from("node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll")
}

fn models_root() -> PathBuf {
    if let Ok(env) = std::env::var("COMPO_MODELS") {
        return PathBuf::from(env);
    }
    if PathBuf::from("models").exists() {
        return PathBuf::from("models");
    }
    // the packaged sidecar / portable CLI keep models beside the exe
    if let Ok(exe) = std::env::current_exe() {
        let p = exe.parent().unwrap().join("models");
        if p.exists() {
            return p;
        }
    }
    PathBuf::from("models")
}

/// The inference core of cut_subject — also the Tauri sidecar's __matte path:
/// preprocess → session (ORT_ENABLE_ALL, see the note) → postprocess.
fn ml_infer_mask(
    chw: &[f32],
    spec: &ml::MlModelSpec,
    guide: &[u8],
    w: usize,
    h: usize,
    model_id: &str,
    dylib: &Path,
    models_root: &Path,
) -> Vec<u8> {
    use ort::session::builder::GraphOptimizationLevel;
    let env = ort::init_from(dylib)
        .unwrap_or_else(|e| fail(&format!("onnxruntime at {}: {e}", dylib.display())))
        .build()
        .unwrap_or_else(|e| fail(&format!("onnxruntime environment: {e}")));
    let builder = ort::session::Session::builder(&env)
        .unwrap_or_else(|e| fail(&format!("onnxruntime session builder: {e}")));
    // onnxruntime-node's default graph optimization is ORT_ENABLE_ALL — note
    // ort's Level3 is ORT_ENABLE_LAYOUT (the 1.21+ level), a DIFFERENT thing:
    // only ALL runs the CPU NCHWc layout transform that reorders the fp16
    // models' conv sums (the raw tensors diverge at 1e-7 without it)
    let mut builder = builder.with_optimization_level(GraphOptimizationLevel::All)
        .unwrap_or_else(|e| fail(&format!("onnxruntime options: {e}")));
    let mut session = builder.commit_from_file(models_root.join(format!("{model_id}.onnx")))
        .unwrap_or_else(|e| fail(&format!("onnxruntime session: {e}")));
    let input_name = session.inputs().first()
        .map(|i| i.name().to_string())
        .unwrap_or_else(|| fail("model has no inputs"));
    let output_name = session.outputs().first()
        .map(|o| o.name().to_string())
        .unwrap_or_else(|| fail("model has no outputs"));
    let tensor = ort::value::Tensor::from_array(([1usize, 3, spec.input, spec.input], chw.to_vec()))
        .unwrap_or_else(|e| fail(&format!("input tensor: {e}")));
    let outputs = session.run(ort::inputs![input_name => tensor])
        .unwrap_or_else(|e| fail(&format!("inference: {e}")));
    let raw = outputs[output_name.as_str()]
        .try_extract_tensor::<f32>()
        .unwrap_or_else(|e| fail(&format!("output tensor: {e}")))
        .1
        .to_vec();
    ml::ml_postprocess(&raw, guide, w, h, spec)
}

pub fn cut_subject(dir: &Path, wanted: Option<&str>, requested: Option<&str>) {
    let dylib = ort_dylib();
    let models_root = models_root();
    let model_id = match requested {
        Some(id) => {
            if !["u2net", "u2netp", "birefnet_lite"].contains(&id) || !models_root.join(format!("{id}.onnx")).exists() {
                fail(&format!("no usable model \"{}\" at {}", id, models_root.display()));
            }
            id.to_string()
        }
        None => ["u2net", "u2netp"].iter()
            .find(|id| models_root.join(format!("{id}.onnx")).exists())
            .map(|s| s.to_string())
            .unwrap_or_else(|| fail(&format!("no bundled model at {} — expected models/u2net.onnx or models/u2netp.onnx", models_root.display()))),
    };
    // the layer: explicit id, else the LAST image layer (the TS walk)
    let mpath = dir.join("manifest.json");
    let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let m: Manifest = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let layer = match wanted {
        Some(id) => m.layers.iter().find(|l| &l.id == id)
            .unwrap_or_else(|| fail(&format!("no layer \"{id}\""))),
        None => m.layers.iter().rev()
            .find(|l| l.kind == "image" && !l.is_group && l.image_file.is_some())
            .unwrap_or_else(|| fail("no pixel layer to matte")),
    };
    if layer.kind != "image" || layer.image_file.is_none() {
        fail(&format!("layer \"{}\" is not a pixel layer", layer.id));
    }
    let image_file = layer.image_file.clone().unwrap_or_default();
    let layer_id = layer.id.clone();

    let bytes = fs::read(safe_join(dir, &image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = decode_image(&bytes, &image_file);
    canvas_boundary(&mut img.px, crate::SKIA_READ); // the TS reads via getImageData
    let (w, h) = (img.w as usize, img.h as usize);
    if w < 8 || h < 8 { fail("image too small to matte"); }

    let spec = ml::spec_for(&model_id);
    let chw = ml::ml_preprocess(&img.px, w, h, &spec);
    let refined = ml_infer_mask(&chw, &spec, &img.px, w, h, &model_id, &dylib, &models_root);

    // white × matte, alpha 255 — the mask PNG (alpha-255 rides the T_write boundary unchanged)
    let mut px = vec![0u8; w * h * 4];
    for i in 0..w * h {
        px[i * 4] = refined[i];
        px[i * 4 + 1] = refined[i];
        px[i * 4 + 2] = refined[i];
        px[i * 4 + 3] = 255;
    }
    let tmp = std::env::temp_dir().join(format!("compo-rs-matte-{}.png", std::process::id()));
    encode_png(&tmp, w as u32, h as u32, &px);
    let ops_file = std::env::temp_dir().join(format!("compo-rs-matte-{}.json", std::process::id()));
    fs::write(&ops_file, serde_json::to_string(&serde_json::json!([
        { "op": "setMask", "id": layer_id, "source": tmp.to_string_lossy() }
    ])).unwrap_or_else(|e| fail(&format!("ops json: {e}")))).unwrap_or_else(|e| fail(&format!("ops write: {e}")));
    apply_command(dir, &ops_file);
    let _ = fs::remove_file(&tmp);
    let _ = fs::remove_file(&ops_file);
    // report the mask path the way the TS does: read it back from the manifest
    let raw2 = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let m2: Manifest = serde_json::from_slice(&raw2).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let mask = m2.layers.iter().find(|l| l.id == layer_id)
        .and_then(|l| l.mask.as_ref())
        .and_then(|mk| mk.get("file"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    println!("{{\"layer\":\"{layer_id}\",\"mask\":\"{mask}\",\"model\":\"{model_id}\"}}");
}


/// Skia 'high' quality = Mitchell cubic (B=C=1/3) in PREMULTIPLIED space;
/// the result un-premultiplies to the straight raster the composite chain
/// consumes (the layer canvas store semantics).
/// Skia's bicubic sampler, for a scale-at-origin draw (drawImage(img, 0, 0,
/// dw, dh) — the layer flatten translates in integer pixels around it).
/// Every piece below was pinned by brute force against the real canvas
/// (scripts/.bicubic-brute.mjs, the banded 256→128 draw — knife-edge ties
/// that random content never produces):
///   coords   r = mad(x + 0.5, 1/(dw/sw), 0)     (SkMatrix::invert of RectToRect)
///   t        = fract(r + 0.5)
///   weights  CubicResamplerMatrix(B=C=1/3) rows, Horner with fma:
///              w = mad(t, mad(t, mad(t, D, C), B), A)
///   taps     floor(r + k·0.5), k ∈ {−3,−1,+1,+3}, clamped to the image
///   texels   the premul store (P) × 1/255 in f32
///   accum    dr = fma(wx·wy, texel, dr) over 16 taps, y outer, x inner
///   gamut    alpha→[0,1], colour→[0,alpha] (the negative lobes overshoot)
///   store    v·255 rounded to the nearest integer, ties to EVEN — the
///            cvtps2dq conversion, same as the getImageData store; the
///            "+0.5 then truncate" form is wrong at every exact .5 (4330
///            channels on the banded fixture, all ties, all one direction)
/// Output: the premul STORE of the resampled surface.
pub(crate) fn resample_high(img: &Rgba, dw: u32, dh: u32) -> Rgba {
    let (sw, sh) = (img.w as usize, img.h as usize);
    let (dw, dh) = (dw as usize, dh as usize);
    let (b, c) = (1.0f32 / 3.0, 1.0f32 / 3.0);
    let rows: [[f32; 4]; 4] = [
        [(1.0f32 / 6.0) * b, -(3.0f32 / 6.0) * b - c, (3.0f32 / 6.0) * b + 2.0 * c, -(1.0f32 / 6.0) * b - c],
        [1.0 - (2.0f32 / 6.0) * b, 0.0, -3.0 + (12.0f32 / 6.0) * b + c, 2.0 - (9.0f32 / 6.0) * b - c],
        [(1.0f32 / 6.0) * b, (3.0f32 / 6.0) * b + c, 3.0 - (15.0f32 / 6.0) * b - 2.0 * c, -2.0 + (9.0f32 / 6.0) * b + c],
        [0.0, 0.0, -c, (1.0f32 / 6.0) * b + c],
    ];
    let inv255 = 1.0f32 / 255.0;
    let tex: Vec<[f32; 4]> = img.px.chunks_exact(4).map(|p| {
        let a = p[3];
        [sk_p(p[0], a) as f32 * inv255, sk_p(p[1], a) as f32 * inv255, sk_p(p[2], a) as f32 * inv255, a as f32 * inv255]
    }).collect();
    let inv_x = 1.0f32 / (dw as f32 / sw as f32);
    let inv_y = 1.0f32 / (dh as f32 / sh as f32);
    #[inline] fn wts(t: f32, row: &[f32; 4]) -> f32 { t.mul_add(t.mul_add(t.mul_add(row[3], row[2]), row[1]), row[0]) }
    #[inline] fn fract(v: f32) -> f32 { v - v.floor() }
    let tap = |coord: f32, k: f32, n: usize| -> usize { ((coord + k * 0.5).floor().max(0.0) as usize).min(n - 1) };
    let mut out = vec![0u8; dw * dh * 4];
    for dy in 0..dh {
        let g = (dy as f32 + 0.5).mul_add(inv_y, 0.0);
        let fy = fract(g + 0.5);
        let wy = [wts(fy, &rows[0]), wts(fy, &rows[1]), wts(fy, &rows[2]), wts(fy, &rows[3])];
        let ys = [tap(g, -3.0, sh), tap(g, -1.0, sh), tap(g, 1.0, sh), tap(g, 3.0, sh)];
        for dx in 0..dw {
            let r = (dx as f32 + 0.5).mul_add(inv_x, 0.0);
            let fx = fract(r + 0.5);
            let wx = [wts(fx, &rows[0]), wts(fx, &rows[1]), wts(fx, &rows[2]), wts(fx, &rows[3])];
            let xs = [tap(r, -3.0, sw), tap(r, -1.0, sw), tap(r, 1.0, sw), tap(r, 3.0, sw)];
            let mut acc = [0.0f32; 4];
            for j in 0..4 {
                for i in 0..4 {
                    let w = wx[i] * wy[j];
                    let t = &tex[ys[j] * sw + xs[i]];
                    for ch in 0..4 { acc[ch] = w.mul_add(t[ch], acc[ch]); }
                }
            }
            let o = (dy * dw + dx) * 4;
            let a = acc[3].clamp(0.0, 1.0);
            for ch in 0..4 {
                let v = if ch < 3 { acc[ch].clamp(0.0, a) } else { a };
                out[o + ch] = store255_rne(v);
            }
        }
    }
    Rgba { w: dw as u32, h: dh as u32, px: out }
}

/// A layer (or its mask) drawn through a general affine — rotation and/or
/// flips: the canvas CTM composed in f32 the way the canvas composes it
/// (translate(-rect) · translate(centre) · rotate · scale(flips) ·
/// [drawImage: translate(-w/2,-h/2) · scale(w/sw, h/sh)]), inverted per
/// SkMatrix::invert, every device pixel centre mapped back through it and
/// bicubic-sampled; the image quad's partial edge pixels carry the exact
/// polygon coverage (Skia's analytic AA on straight edges), applied in f32
/// before the store like the pipeline's coverage stage. Returns the
/// surface rect (canvas coords) and its premul STORE.
pub(crate) fn affine_surface(src: &Rgba, t: &Transform, cw: u32, ch: u32) -> Option<(i64, i64, usize, usize, Vec<u8>)> {
    let (sw, sh) = (src.w as f64, src.h as f64);
    let w = t.width.unwrap_or(sw);
    let h = t.height.unwrap_or(sh);
    let (cx, cy) = (t.x + w / 2.0, t.y + h / 2.0);
    let rad = t.rotation * std::f64::consts::PI / 180.0;
    let (cs, sn) = (rad.cos(), rad.sin());
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (px, py) in [(t.x, t.y), (t.x + w, t.y), (t.x, t.y + h), (t.x + w, t.y + h)] {
        let (dx, dy) = (px - cx, py - cy);
        let rx = cx + dx * cs - dy * sn;
        let ry = cy + dx * sn + dy * cs;
        x0 = x0.min(rx); y0 = y0.min(ry); x1 = x1.max(rx); y1 = y1.max(ry);
    }
    let rx0 = x0.floor().max(0.0) as i64;
    let ry0 = y0.floor().max(0.0) as i64;
    let rx1 = (x1.ceil()).min(cw as f64) as i64;
    let ry1 = (y1.ceil()).min(ch as f64) as i64;
    if rx1 <= rx0 || ry1 <= ry0 { return None; }
    let (rw, rh) = ((rx1 - rx0) as usize, (ry1 - ry0) as usize);

    // the CTM: [a b c d e f] with x' = a·x + c·y + e, y' = b·x + d·y + f
    fn translate(m: &mut [f32; 6], tx: f32, ty: f32) { m[4] = m[0] * tx + m[2] * ty + m[4]; m[5] = m[1] * tx + m[3] * ty + m[5]; }
    fn rotate(m: &mut [f32; 6], cs: f32, sn: f32) {
        let (a, b, c, d) = (m[0], m[1], m[2], m[3]);
        m[0] = a * cs + c * sn; m[1] = b * cs + d * sn;
        m[2] = -a * sn + c * cs; m[3] = -b * sn + d * cs;
    }
    fn scale(m: &mut [f32; 6], sx: f32, sy: f32) { m[0] *= sx; m[1] *= sx; m[2] *= sy; m[3] *= sy; }
    // SkMatrix::setRotate snaps near-zero sin/cos to exact zero
    fn snap(v: f32) -> f32 { if v.abs() <= 1.0 / 4096.0 { 0.0 } else { v } }
    let mut m = [1.0f32, 0.0, 0.0, 1.0, 0.0, 0.0];
    translate(&mut m, -(rx0 as f32), -(ry0 as f32));
    translate(&mut m, cx as f32, cy as f32);
    if t.rotation != 0.0 {
        let r32 = rad as f32;
        rotate(&mut m, snap(r32.cos()), snap(r32.sin()));
    }
    scale(&mut m, if t.flip_x { -1.0 } else { 1.0 }, if t.flip_y { -1.0 } else { 1.0 });
    translate(&mut m, -(w as f32) / 2.0, -(h as f32) / 2.0);
    scale(&mut m, w as f32 / sw as f32, h as f32 / sh as f32);
    let det = m[0] * m[3] - m[1] * m[2];
    if det == 0.0 || !det.is_finite() { return None; }
    let idet = 1.0f32 / det;
    let inv = [m[3] * idet, -m[1] * idet, -m[2] * idet, m[0] * idet,
               (m[2] * m[5] - m[3] * m[4]) * idet, (m[1] * m[4] - m[0] * m[5]) * idet];
    // the image quad in surface space — f32 exactly as Skia's path transform
    // maps the source rect (the draw becomes a path fill through the CTM)
    let quad: Vec<(f32, f32)> = [(0.0f32, 0.0), (sw as f32, 0.0), (sw as f32, sh as f32), (0.0, sh as f32)]
        .iter()
        .map(|&(x, y)| (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]))
        .collect();
    // Skia's analytic AA on the quad (the ported SkScan_AAAPath convex walk);
    // the interior is exact, vertex strips carry the fixed-point coverage
    let (aaa_cov, aaa_l, aaa_t, aaa_bw) = aaa::aaa_polygon_coverage(&quad, rw as i32, rh as i32);
    let aaa_h = if aaa_bw > 0 { aaa_cov.len() / aaa_bw as usize } else { 0 };
    // the bicubic sampler (same stages as resample_high, per-pixel weights)
    let (swi, shi) = (src.w as usize, src.h as usize);
    let (b, c) = (1.0f32 / 3.0, 1.0f32 / 3.0);
    let rows: [[f32; 4]; 4] = [
        [(1.0f32 / 6.0) * b, -(3.0f32 / 6.0) * b - c, (3.0f32 / 6.0) * b + 2.0 * c, -(1.0f32 / 6.0) * b - c],
        [1.0 - (2.0f32 / 6.0) * b, 0.0, -3.0 + (12.0f32 / 6.0) * b + c, 2.0 - (9.0f32 / 6.0) * b - c],
        [(1.0f32 / 6.0) * b, (3.0f32 / 6.0) * b + c, 3.0 - (15.0f32 / 6.0) * b - 2.0 * c, -2.0 + (9.0f32 / 6.0) * b + c],
        [0.0, 0.0, -c, (1.0f32 / 6.0) * b + c],
    ];
    let inv255 = 1.0f32 / 255.0;
    let tex: Vec<[f32; 4]> = src.px.chunks_exact(4).map(|p| {
        let a = p[3];
        [sk_p(p[0], a) as f32 * inv255, sk_p(p[1], a) as f32 * inv255, sk_p(p[2], a) as f32 * inv255, a as f32 * inv255]
    }).collect();
    #[inline] fn wts(t: f32, row: &[f32; 4]) -> f32 { t.mul_add(t.mul_add(t.mul_add(row[3], row[2]), row[1]), row[0]) }
    #[inline] fn fract(v: f32) -> f32 { v - v.floor() }
    let tap = |coord: f32, k: f32, n: usize| -> usize { ((coord + k * 0.5).floor().max(0.0) as usize).min(n - 1) };
    let mut out = vec![0u8; rw * rh * 4];
    // flips without scale/rotation keep smoothing OFF in the TS (nearest
    // copy); any resampling turns 'high' on
    let nearest = t.rotation == 0.0 && w == sw && h == sh;
    for dy in 0..rh {
        for dx in 0..rw {
            let (gx, gy) = (dx as i32 - aaa_l, dy as i32 - aaa_t);
            if gx < 0 || gy < 0 || gx >= aaa_bw || (gy as usize) >= aaa_h { continue; }
            let cov_byte = aaa_cov[gy as usize * aaa_bw as usize + gx as usize];
            if cov_byte == 0 { continue; }
            let (xx, yy) = (dx as f32 + 0.5, dy as f32 + 0.5);
            let r = xx.mul_add(inv[0], yy.mul_add(inv[2], inv[4]));
            let g = yy.mul_add(inv[3], xx.mul_add(inv[1], inv[5]));
            let covf = cov_byte as f32 * inv255; // the pipeline's coverage stage: from_byte
            let o = (dy * rw + dx) * 4;
            let mut acc = [0.0f32; 4];
            if nearest {
                let tx = (r.floor().max(0.0) as usize).min(swi - 1);
                let ty = (g.floor().max(0.0) as usize).min(shi - 1);
                acc = tex[ty * swi + tx];
            } else {
                let (fx, fy) = (fract(r + 0.5), fract(g + 0.5));
                let wx = [wts(fx, &rows[0]), wts(fx, &rows[1]), wts(fx, &rows[2]), wts(fx, &rows[3])];
                let wy = [wts(fy, &rows[0]), wts(fy, &rows[1]), wts(fy, &rows[2]), wts(fy, &rows[3])];
                let xs = [tap(r, -3.0, swi), tap(r, -1.0, swi), tap(r, 1.0, swi), tap(r, 3.0, swi)];
                let ys = [tap(g, -3.0, shi), tap(g, -1.0, shi), tap(g, 1.0, shi), tap(g, 3.0, shi)];
                for j in 0..4 {
                    for i in 0..4 {
                        let wgt = wx[i] * wy[j];
                        let tx = &tex[ys[j] * swi + xs[i]];
                        for ch in 0..4 { acc[ch] = wgt.mul_add(tx[ch], acc[ch]); }
                    }
                }
            }
            let a = acc[3].clamp(0.0, 1.0);
            for ch in 0..4 {
                let v = if ch < 3 { acc[ch].clamp(0.0, a) } else { a };
                out[o + ch] = store255_rne(v * covf);
            }
        }
    }
    Some((rx0, ry0, rw, rh, out))
}

/// The raster pipeline's u8 store: v·255 in f32, then cvtps2dq —
pub use paint_shared::store255_rne;

#[allow(dead_code)]
fn resample_high_legacy(img: &Rgba, dw: u32, dh: u32) -> Rgba {
    // Skia's SkCubicResampler::Mitchell runs the whole filter in F32 — the
    // weights, the products and the accumulator; f64 drifts 1-3/255 on the
    // downscale path (f32 keeps the upscale bit-exact too)
    #[inline] fn mitchell(x: f32) -> f32 {
        let (b, c) = (1.0f32 / 3.0, 1.0f32 / 3.0);
        let x = x.abs();
        if x < 1.0 {
            ((12.0 - 9.0 * b - 6.0 * c) * x * x * x + (-18.0 + 12.0 * b + 6.0 * c) * x * x + (6.0 - 2.0 * b)) / 6.0
        } else if x < 2.0 {
            ((-b - 6.0 * c) * x * x * x + (6.0 * b + 30.0 * c) * x * x + (-12.0 * b - 48.0 * c) * x + (8.0 * b + 24.0 * c)) / 6.0
        } else { 0.0 }
    }
    let (sw, sh) = (img.w as usize, img.h as usize);
    let (dw, dh) = (dw as usize, dh as usize);
    let mut pm = vec![0.0f32; sw * sh * 4];
    for (d, s) in pm.chunks_exact_mut(4).zip(img.px.chunks_exact(4)) {
        let a = s[3] as f32 / 255.0;
        d[0] = s[0] as f32 * a; d[1] = s[1] as f32 * a; d[2] = s[2] as f32 * a; d[3] = s[3] as f32;
    }
    let mut out = vec![0u8; dw * dh * 4];
    let xr = sw as f32 / dw as f32;
    let yr = sh as f32 / dh as f32;
    for dy in 0..dh {
        let sy = (dy as f32 + 0.5) * yr - 0.5;
        let y0 = sy.floor() as i64 - 1;
        let fy = sy - sy.floor();
        let mut wy = [0.0f32; 4];
        for (k, w) in wy.iter_mut().enumerate() { *w = mitchell(fy - k as f32 + 1.0); }
        for dx in 0..dw {
            let sx = (dx as f32 + 0.5) * xr - 0.5;
            let x0 = sx.floor() as i64 - 1;
            let fx = sx - sx.floor();
            let mut wx = [0.0f32; 4];
            for (k, w) in wx.iter_mut().enumerate() { *w = mitchell(fx - k as f32 + 1.0); }
            let mut acc = [0.0f32; 4];
            for j in 0..4 {
                let yy = (y0 + j as i64).clamp(0, sh as i64 - 1) as usize;
                for i in 0..4 {
                    let xx = (x0 + i as i64).clamp(0, sw as i64 - 1) as usize;
                    let wgt = wy[j] * wx[i];
                    for c in 0..4 { acc[c] += pm[(yy * sw + xx) * 4 + c] * wgt; }
                }
            }
            let o = (dy * dw + dx) * 4;
            // the raster pipeline stores half-up on the f32 accumulator
            for c in 0..4 {
                out[o + c] = (acc[c] + 0.5).min(255.0) as u8;
            }
        }
    }
    Rgba { w: dw as u32, h: dh as u32, px: out }
}

fn round255(v: f32) -> u8 {
    (v * 255.0 + 0.5).min(255.0) as u8
}

/// JS Uint8ClampedArray assignment: clamp 0..255, round ties to EVEN.
pub use paint_shared::ties_even_u8;

/// JS arithmetic is f64; the strength mix must be too — f32 perturbs exact
/// .5 ties (44-channel class of drift on the vignette).
pub use paint_shared::ties_even_u8_f64;

/// V8's Math.hypot (builtins/math.tq MathHypot), two-argument form:
/// normalize by the larger magnitude, Kahan-sum the squares, scale back.
/// Not sqrt(a²+b²) — the last bits differ, and the ported kernels feed the
/// result into tie-sensitive stores.
pub fn js_hypot(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        if a.is_infinite() || b.is_infinite() { return f64::INFINITY; }
        return f64::NAN;
    }
    let (aa, ab) = (a.abs(), b.abs());
    let max = aa.max(ab);
    if max == f64::INFINITY { return f64::INFINITY; }
    if max == 0.0 { return 0.0; }
    let mut sum = 0.0f64;
    let mut compensation = 0.0f64;
    for v in [aa, ab] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// A linked, canvas-size mask's luma plane (white = reveal). Unlinked
/// placements and non-1:1 masks need the transform path — refuse loudly.
/// An unlinked mask's luma plane over a document-aligned pixel rect: the
/// mask draws at its own document placement (compose.ts drawImage(mp) into
/// the layer's rect canvas) — it does NOT follow the layer's transform —
/// and outside the placement the luma is 0. Bilinear when the placement
/// size differs from the mask's own; exact at 1:1.
pub(crate) fn placement_luma_of(
    mask: &serde_json::Value, dir: &Path,
    mx: f64, my: f64, mw: f64, mh: f64,
    rx: i64, ry: i64, rw: usize, rh: usize, id: &str,
) -> Vec<u8> {
    let mf = mask.get("file").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("layer {id}: mask without file")));
    let img = decode_image_cached(&safe_join(dir, mf), mf);
    let (iw, ih) = (img.w as usize, img.h as usize);
    let (mw, mh) = (mw.max(1.0), mh.max(1.0));
    let mut out = vec![0u8; rw * rh];
    for y in 0..rh {
        let dy = ry + y as i64;
        for x in 0..rw {
            let dx = rx + x as i64;
            let u = (dx as f64 - mx) * img.w as f64 / mw;
            let v = (dy as f64 - my) * img.h as f64 / mh;
            if !(0.0..iw as f64).contains(&u) || !(0.0..ih as f64).contains(&v) {
                continue;
            }
            let x0 = u.floor() as usize;
            let y0 = v.floor() as usize;
            let x1 = (x0 + 1).min(iw - 1);
            let y1 = (y0 + 1).min(ih - 1);
            let fx = u - x0 as f64;
            let fy = v - y0 as f64;
            let px = |xx: usize, yy: usize| -> [f64; 3] {
                let i = (yy * iw + xx) * 4;
                [img.px[i] as f64, img.px[i + 1] as f64, img.px[i + 2] as f64]
            };
            let (p00, p10, p01, p11) = (px(x0, y0), px(x1, y0), px(x0, y1), px(x1, y1));
            let mut luma = [0.0f64; 3];
            for k in 0..3 {
                let top = p00[k] * (1.0 - fx) + p10[k] * fx;
                let bot = p01[k] * (1.0 - fx) + p11[k] * fx;
                luma[k] = top * (1.0 - fy) + bot * fy;
            }
            out[y * rw + x] = (0.2126 * luma[0] + 0.7152 * luma[1] + 0.0722 * luma[2]).round() as u8;
        }
    }
    out
}

pub(crate) fn mask_luma_of(mask: Option<&serde_json::Value>, dir: &Path, w: u32, h: u32, id: &str) -> Option<Vec<u8>> {
    let m = mask?;
    if m.get("enabled") != Some(&serde_json::Value::Bool(true)) {
        return None;
    }
    if m.get("maskLinked") == Some(&serde_json::Value::Bool(false)) || m.get("maskPlacement").is_some() {
        fail(&format!("layer {id}: unlinked mask placement — transform path"));
    }
    let mf = m.get("file").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("layer {id}: mask without file")));
    // mutated below (the store pass / resample) — clone out of the shared cache
    let mut img = (*decode_image_cached(&safe_join(dir, mf), mf)).clone();
    // the mask canvas: drawImage (store = P, or the Mitchell store when a
    // canvas-size mask on a transformed layer resamples to the layer frame),
    // then getImageData (U) and the f64 luma, ties-even into the plane
    if img.w != w || img.h != h {
        img = resample_high(&img, w, h);
    } else {
        for p in img.px.chunks_exact_mut(4) {
            let a = p[3];
            p[0] = sk_p(p[0], a); p[1] = sk_p(p[1], a); p[2] = sk_p(p[2], a);
        }
    }
    Some(img.px.chunks_exact(4)
        .map(|p| {
            let a = p[3];
            let (r, g, b) = (sk_u(a, p[0]) as f64, sk_u(a, p[1]) as f64, sk_u(a, p[2]) as f64);
            ties_even_u8_f64(0.2126 * r + 0.7152 * g + 0.0722 * b)
        })
        .collect())
}

/// The loader's path jail: project-relative, no escapes.
pub(crate) fn safe_join(root: &Path, rel: &str) -> PathBuf {
    if rel.contains("..") || rel.starts_with('/') || rel.contains('\\') && rel.contains("..") {
        fail(&format!("path jail: {rel:?} escapes the project"));
    }
    let p = root.join(rel);
    if p.starts_with(root) { p } else { fail(&format!("path jail: {rel:?}")) }
}

pub fn encode_jpg(out: &Path, w: u32, h: u32, px: &[u8], quality: u8) {
    // straight RGBA → RGB; the encoder maps quality to its q-tables
    if w > 65535 || h > 65535 {
        fail(&format!("jpg output is limited to 65535×65535 (got {w}×{h})"));
    }
    let mut rgb = Vec::with_capacity((w as usize) * (h as usize) * 3);
    for p in px.chunks_exact(4) {
        rgb.extend_from_slice(&[p[0], p[1], p[2]]);
    }
    let file = std::fs::File::create(out).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
    let encoder = jpeg_encoder::Encoder::new(std::io::BufWriter::new(file), quality.clamp(1, 100));
    encoder.encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb)
        .unwrap_or_else(|e| fail(&format!("jpg encode: {e}")));
}

pub fn encode_png(out: &Path, w: u32, h: u32, px: &[u8]) {
    let file = fs::File::create(out).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
    let mut enc = png::Encoder::new(file, w, h);
    enc.set_color(ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut writer = enc.write_header().unwrap_or_else(|e| fail(&format!("png header: {e}")));
    writer.write_image_data(px).unwrap_or_else(|e| fail(&format!("png write: {e}")));
}

// The measured Skia canvas boundary transforms (scripts/skia-tables.mjs).
// The TS engine's pixel ops read their layer file through
// loadImage -> drawImage -> getImageData and write it back through
// putImageData -> encodeSync — premul/unpremul roundtrips that cost low
// alpha its RGB (32640/65536 entries non-identity each). Embedding the
// measured tables makes the Rust op path bit-identical BY CONSTRUCTION —
// Skia's f32 pipeline defies closed-form fits (best fround model: 191
// residual mismatches). Regenerate on any @napi-rs/canvas bump.
pub static SKIA_READ: &[u8] = include_bytes!("../tables/skia-read.bin");
pub static SKIA_WRITE: &[u8] = include_bytes!("../tables/skia-write.bin");

// The compose path's stage functions, measured through canvas.data() (the
// raw premultiplied store) — scripts/skia-compose-tables.mjs. The Rust
// accumulator IS the Skia store (premul u8); every canvas operation
// compose.ts performs maps to one of these:
//   P(c,a)      drawImage / putImageData premultiply (identical, measured)
//   U(a,pm)     getImageData un-premultiply
//   U_enc(a,pm) the PNG encoder's un-premultiply
//   M(k,pm)     globalAlpha modulation of a colour channel (k = paint byte)
//   M_a(k,a)    the same for alpha
//   D(x,y)      div255(x·y) — the srcover dst term and the screen cross term
// source-over: c' = M(k,s_c) + D(255−M_a(k,s_a), d_c); a' likewise
// screen:      c' = s'_c + d_c − D(s'_c, d_c)           (verified 0/4096)
static SKIA_P: &[u8] = include_bytes!("../tables/skia-pdraw.bin");
static SKIA_U: &[u8] = include_bytes!("../tables/skia-u.bin");
static SKIA_UENC: &[u8] = include_bytes!("../tables/skia-uenc.bin");
static SKIA_MOD: &[u8] = include_bytes!("../tables/skia-mod.bin");
static SKIA_MODA: &[u8] = include_bytes!("../tables/skia-moda.bin");
static SKIA_DIV: &[u8] = include_bytes!("../tables/skia-div.bin");
#[inline] pub(crate) fn sk_p(c: u8, a: u8) -> u8 { SKIA_P[((a as usize) << 8) | c as usize] }
#[inline] pub(crate) fn sk_u(a: u8, pm: u8) -> u8 { if a == 0 { 0 } else { SKIA_U[((a as usize) << 8) | (pm.min(a)) as usize] } }
#[inline] fn sk_uenc(a: u8, pm: u8) -> u8 { if a == 0 { 0 } else { SKIA_UENC[((a as usize) << 8) | (pm.min(a)) as usize] } }
#[inline] pub(crate) fn sk_m(k: u8, pm: u8) -> u8 { SKIA_MOD[((k as usize) << 8) | pm as usize] }
#[inline] pub(crate) fn sk_ma(k: u8, a: u8) -> u8 { SKIA_MODA[((k as usize) << 8) | a as usize] }
#[inline] pub(crate) fn sk_d(x: u8, y: u8) -> u8 { SKIA_DIV[((x as usize) << 8) | y as usize] }

/// the paint alpha byte: Skia converts the f64 globalAlpha at F32 precision
/// (0.9f32·255 = 229.4999 → 229 where f64 gives 230)
#[inline] pub(crate) fn paint_byte(opacity: f64) -> u8 { ((opacity as f32) * 255.0).round() as u8 }

// the same stages for the op surface (apply.rs synthesizes canvases too)
pub fn sk_p_pub(c: u8, a: u8) -> u8 { sk_p(c, a) }
pub fn sk_d_pub(x: u8, y: u8) -> u8 { sk_d(x, y) }
pub fn sk_uenc_pub(a: u8, pm: u8) -> u8 { sk_uenc(a, pm) }
/// source-over of a premul src at paint alpha 1 (normal blend)
pub fn sk_composite_pub(acc: &mut [u8], s: [u8; 4]) { sk_composite(acc, s, 255, 1.0, blend::Mode::Normal, 0, 0, None) }

/// One layer surface pixel (premul store) composited into the accumulator.
/// `op` is the raw f64 alpha (group × layer opacity) — the custom modes take
/// it un-quantized, the pipeline modes take its paint byte.
#[inline]
pub(crate) fn sk_composite(acc: &mut [u8], s: [u8; 4], k: u8, op: f64, mode: blend::Mode, x: i64, y: i64,
                           blend_if: Option<&serde_json::Value>) {
    // blend-if layers composite per-pixel regardless of mode (the gates read
    // the backdrop; the pipeline path cannot)
    if blend::is_custom(mode) || blend_if.is_some() {
        blend::custom(acc, s, op, mode, x, y, blend_if);
    } else {
        blend::composite(acc, s, k, op, mode);
    }
}

/// One canvas boundary pass over straight RGBA (RGB only; alpha rides).
pub fn canvas_boundary(px: &mut [u8], table: &[u8]) {
    for p in px.chunks_exact_mut(4) {
        let a = p[3] as usize;
        if a >= 255 { continue; } // identity at full alpha
        p[0] = table[(a << 8) | p[0] as usize];
        p[1] = table[(a << 8) | p[1] as usize];
        p[2] = table[(a << 8) | p[2] as usize];
    }
}




#[cfg(test)]
mod timelapse_tests {
    use super::*;
    use std::fs;

    fn write_project(dir: &Path) -> PathBuf {
        fs::create_dir_all(dir.join("images")).unwrap();
        // the layer raster: 64×64 transparent
        crate::encode_png(&dir.join("images/l.png"), 64, 64, &vec![0u8; 64 * 64 * 4]);
        let strokes = serde_json::json!([
            { "brush": { "size": 20.0, "hardness": 1.0, "spacing": 0.05, "color": [0.0, 0.0, 0.0, 1.0] },
              "points": [
                { "x": 10.0, "y": 32.0 }, { "x": 22.0, "y": 32.0 }, { "x": 34.0, "y": 32.0 }
              ], "seed": 7 },
            { "brush": { "size": 12.0, "hardness": 1.0, "spacing": 0.05, "color": [1.0, 0.0, 0.0, 1.0] },
              "points": [
                { "x": 40.0, "y": 32.0 }, { "x": 52.0, "y": 32.0 }
              ], "seed": 9 }
        ]);
        let m = serde_json::json!({
            "format": "compo-project", "version": 13,
            "canvas": { "width": 64, "height": 64 },
            "layers": [
                { "id": "l", "kind": "image", "name": "paint", "imageFile": "images/l.png",
                  "strokes": strokes }
            ]
        });
        fs::write(dir.join("manifest.json"), serde_json::to_vec(&m).unwrap()).unwrap();
        dir.to_path_buf()
    }

    fn ink_count(px: &[u8]) -> usize {
        px.chunks(4).filter(|c| c[3] > 0).count()
    }

    #[test]
    fn timelapse_frames_grow_monotonically_and_end_full() {
        let dir = write_project(&std::env::temp_dir().join("compo-tl-test"));
        let mraw = fs::read(dir.join("manifest.json")).unwrap();
        let m: serde_json::Value = serde_json::from_slice(&mraw).unwrap();
        let (w, h, frames) = crate::ops2::timelapse_frames(&m, &dir, "l", 4).unwrap();
        assert_eq!((w, h), (64, 64));
        assert_eq!(frames.len(), 4);
        let counts: Vec<usize> = frames.iter().map(|f| ink_count(f)).collect();
        assert!(counts[0] > 0, "frame 0 has started painting");
        for i in 1..counts.len() {
            assert!(counts[i] >= counts[i - 1], "ink grows monotonically: {:?}", counts);
        }
        // the last frame equals a FULL replay (strokes-as-data: frame N is the
        // layer raster)
        let mut full = vec![0u8; 64 * 64 * 4];
        let brush0: crate::paint::BrushSettings = serde_json::from_value(m["layers"][0]["strokes"][0]["brush"].clone()).unwrap();
        let pts0 = crate::paint_v2::parse_points(&m["layers"][0]["strokes"][0]["points"]).unwrap();
        crate::paint_v2::stroke_v2_core(&mut full, 64, 64, &brush0, &pts0, None);
        let brush1: crate::paint::BrushSettings = serde_json::from_value(m["layers"][0]["strokes"][1]["brush"].clone()).unwrap();
        let pts1 = crate::paint_v2::parse_points(&m["layers"][0]["strokes"][1]["points"]).unwrap();
        crate::paint_v2::stroke_v2_core(&mut full, 64, 64, &brush1, &pts1, None);
        assert_eq!(ink_count(&frames[3]), ink_count(&full), "the last frame is the full replay");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn timelapse_refuses_missing_layer_and_strokeless_layers() {
        let dir = write_project(&std::env::temp_dir().join("compo-tl-test2"));
        let mraw = fs::read(dir.join("manifest.json")).unwrap();
        let m: serde_json::Value = serde_json::from_slice(&mraw).unwrap();
        let e = crate::ops2::timelapse_frames(&m, &dir, "ghost", 4).unwrap_err();
        assert!(e.contains("no layer"), "unknown layer refused: {e}");
        // a strokeless layer
        let m2 = serde_json::json!({
            "format": "compo-project", "version": 13, "canvas": { "width": 8, "height": 8 },
            "layers": [{ "id": "x", "kind": "image", "imageFile": "images/l.png" }]
        });
        let e2 = crate::ops2::timelapse_frames(&m2, &dir, "x", 4).unwrap_err();
        assert!(e2.contains("no strokes"), "strokeless refused: {e2}");
        fs::remove_dir_all(&dir).ok();
    }
}
