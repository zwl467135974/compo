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
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct Manifest {
    #[allow(dead_code)]
    format: String,
    #[allow(dead_code)]
    version: u32,
    canvas: Canvas,
    layers: Vec<Layer>,
    // unknown manifest fields are ignored on purpose: the TS engine evolves
    // additively and the loader must read every older/newer file it can
}

#[derive(Deserialize)]
struct Canvas {
    width: u32,
    height: u32,
}

#[derive(Deserialize)]
struct Layer {
    id: String,
    kind: String,
    #[serde(rename = "imageFile")]
    image_file: Option<String>,
    #[serde(default = "default_opacity")]
    opacity: f64,
    #[serde(rename = "isGroup", default)]
    is_group: bool,
    mask: Option<serde_json::Value>,
    #[serde(rename = "clipTo", default)]
    clip_to: Option<String>,
    #[serde(default)]
    text: Option<serde_json::Value>,
    #[serde(default)]
    shape: Option<serde_json::Value>,
    #[serde(default)]
    adjustment: Option<serde_json::Value>,
    #[serde(default)]
    effects: Option<serde_json::Value>,
    #[serde(rename = "hidden", default)]
    hidden: bool,
}

fn default_opacity() -> f64 {
    1.0
}

struct Rgba {
    w: u32,
    h: u32,
    /// straight (un-premultiplied) RGBA8, rows top-down
    px: Vec<u8>,
}

fn fail(msg: &str) -> ! {
    eprintln!("compo-rs: {msg}");
    std::process::exit(1);
}

fn decode_png(bytes: &[u8], what: &str) -> Rgba {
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

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(String::as_str).unwrap_or_else(|| fail("usage: compo-rs render <dir> -o <out.png>"));
    if cmd != "render" {
        fail(&format!("unknown command {cmd:?} — v0 renders only"));
    }
    let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
    let oi = args.iter().position(|a| a == "-o").unwrap_or_else(|| fail("missing -o <out.png>"));
    let out = PathBuf::from(args.get(oi + 1).unwrap_or_else(|| fail("missing output path")));

    let mpath = dir.join("manifest.json");
    let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let m: Manifest = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let (w, h) = (m.canvas.width, m.canvas.height);

    // The flatten walk, bottom-up (manifest order = bottom first, PS panel
    // shows the reverse). v0 handles plain image layers only; anything the
    // walk cannot honour exactly is a hard error — mis-rendering silently
    // would poison the parity gate.
    let mut acc = vec![0.0f32; (w as usize) * (h as usize) * 4];
    for layer in &m.layers {
        if layer.hidden {
            continue;
        }
        if layer.is_group || layer.kind != "image" {
            fail(&format!("layer {}: kind {:?}/group — R1 v0 renders plain image layers only", layer.id, layer.kind));
        }
        if layer.clip_to.is_some() || layer.text.is_some()
            || layer.shape.is_some() || layer.adjustment.is_some() || layer.effects.is_some()
        {
            fail(&format!("layer {}: uses clip/text/shape/adjustment/effects — R1 v0 renders plain image layers only", layer.id));
        }
        let rel = layer.image_file.as_deref().unwrap_or_else(|| fail(&format!("layer {}: image layer without imageFile", layer.id)));
        let bytes = fs::read(safe_join(&dir, rel)).unwrap_or_else(|e| fail(&format!("{rel}: {e}")));
        let img = decode_png(&bytes, rel);
        if img.w != w || img.h != h {
            // 1:1 draws need no resampling; anything else hits the transform
            // path and waits for R1's next increment
            fail(&format!("layer {}: raster {}x{} ≠ canvas {w}x{h} — resample path lands with transforms", layer.id, img.w, img.h));
        }
        let op = layer.opacity;
        if !(0.0..=1.0).contains(&op) {
            fail(&format!("layer {}: opacity {op} out of range", layer.id));
        }
        // mask (v0: linked, canvas-size, 1:1) — luma plane rounds to u8 with
        // JS's ties-to-even (Uint8ClampedArray), then scales the alpha
        let mask_luma: Option<Vec<u8>> = match layer.mask.as_ref() {
            None => None,
            Some(m) => {
                if m.get("enabled") != Some(&serde_json::Value::Bool(true)) {
                    None
                } else if m.get("maskLinked") == Some(&serde_json::Value::Bool(false)) || m.get("maskPlacement").is_some() {
                    fail(&format!("layer {}: unlinked masks land with the transform path", layer.id));
                } else {
                    let mf = m.get("file").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("layer {}: mask without file", layer.id)));
                    let mbytes = fs::read(safe_join(&dir, mf)).unwrap_or_else(|e| fail(&format!("{mf}: {e}")));
                    let mimg = decode_png(&mbytes, mf);
                    if mimg.w != w || mimg.h != h {
                        fail(&format!("layer {}: mask {}x{} ≠ canvas {w}x{h} — mask resample lands with transforms", layer.id, mimg.w, mimg.h));
                    }
                    Some(mimg.px.chunks_exact(4)
                        .map(|p| ties_even_u8(0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32))
                        .collect())
                }
            }
        };
        let src: Vec<f32> = img.px.chunks_exact(4).enumerate()
            .flat_map(|(p, px)| {
                let mask = mask_luma.as_ref().map(|m| m[p] as f32 / 255.0).unwrap_or(1.0);
                [px[0] as f32 / 255.0, px[1] as f32 / 255.0, px[2] as f32 / 255.0,
                 px[3] as f32 / 255.0 * op as f32 * mask]
            })
            .collect();
        for (d, s) in acc.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
            src_over(d, s);
        }
    }

    // straight-alpha encode
    let mut out_px = vec![0u8; acc.len()];
    for (o, d) in out_px.chunks_exact_mut(4).zip(acc.chunks_exact(4)) {
        o[0] = round255(d[0]); o[1] = round255(d[1]); o[2] = round255(d[2]); o[3] = round255(d[3]);
    }
    encode_png(&out, w, h, &out_px);
    println!("{{\"rendered\":\"{}\",\"width\":{w},\"height\":{h}}}", out.display());
}

fn round255(v: f32) -> u8 {
    (v * 255.0 + 0.5).min(255.0) as u8
}

/// JS Uint8ClampedArray assignment: clamp 0..255, round ties to EVEN.
fn ties_even_u8(v: f32) -> u8 {
    if v <= 0.0 { return 0; }
    if v >= 255.0 { return 255; }
    v.round_ties_even() as u8
}

/// The loader's path jail: project-relative, no escapes.
fn safe_join(root: &Path, rel: &str) -> PathBuf {
    if rel.contains("..") || rel.starts_with('/') || rel.contains('\\') && rel.contains("..") {
        fail(&format!("path jail: {rel:?} escapes the project"));
    }
    let p = root.join(rel);
    if p.starts_with(root) { p } else { fail(&format!("path jail: {rel:?}")) }
}

fn encode_png(out: &Path, w: u32, h: u32, px: &[u8]) {
    let file = fs::File::create(out).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
    let mut enc = png::Encoder::new(file, w, h);
    enc.set_color(ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut writer = enc.write_header().unwrap_or_else(|e| fail(&format!("png header: {e}")));
    writer.write_image_data(px).unwrap_or_else(|e| fail(&format!("png write: {e}")));
}
