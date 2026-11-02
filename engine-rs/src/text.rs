// Op-side text rasterization (R4.5) — the port of src/text-raster.ts
// (rasterizeTextPng): a text layer's spec → PNG pixels, so agents can create
// live text layers through `apply` without node.
//
// The TS rides napi's fillText (Skia); the editor rides the DOM canvas —
// text has NEVER had a cross-surface bit-parity contract (each surface
// rasterizes its own), so this stack needs to be deterministic and good,
// not bit-identical. DirectWrite is what Skia-on-Windows resolves fonts
// through anyway: system font fallback (CJK!), shaping, and — via
// IDWriteGlyphRunAnalysis — anti-aliased coverage masks we composite through
// the same PM-store pipeline the synth canvases use.
//
// Layout mirrors the TS statement for statement: per-CHARACTER wrapping at
// boxW (CJK convention), lineHeight = round(size × 1.25 default), canvas =
// min(boxW, canvasW) × lines × lh + 4, textBaseline 'top' (DWrite's line
// baseline carries the ascent), textAlign left/center/right.

use crate::{encode_png, fail};
use std::cell::RefCell;
use std::path::Path;
use windows::core::{implement, BOOL, HSTRING};
use windows::Win32::Foundation::{E_NOTIMPL, RECT};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteGlyphRunAnalysis, IDWriteInlineObject,
    IDWritePixelSnapping_Impl, IDWriteTextFormat, IDWriteTextLayout, IDWriteTextRenderer,
    IDWriteTextRenderer_Impl, DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL,
    DWRITE_FONT_STYLE_ITALIC, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_BOLD,
    DWRITE_FONT_WEIGHT_NORMAL, DWRITE_GLYPH_RUN, DWRITE_GLYPH_RUN_DESCRIPTION,
    DWRITE_MATRIX, DWRITE_MEASURING_MODE, DWRITE_MEASURING_MODE_NATURAL,
    DWRITE_RENDERING_MODE_CLEARTYPE_NATURAL_SYMMETRIC, DWRITE_STRIKETHROUGH, DWRITE_TEXT_ALIGNMENT,
    DWRITE_TEXT_ALIGNMENT_CENTER, DWRITE_TEXT_ALIGNMENT_LEADING, DWRITE_TEXT_ALIGNMENT_TRAILING,
    DWRITE_TEXT_METRICS, DWRITE_TEXTURE_CLEARTYPE_3x1, DWRITE_UNDERLINE,
    DWRITE_WORD_WRAPPING_NO_WRAP,
};

fn f_of(v: Option<&serde_json::Value>, k: &str) -> Option<f64> {
    v.and_then(|o| o.get(k)).and_then(|x| x.as_f64())
}

/// The first family of a CSS family list, with the generic names mapped to
/// DirectWrite families (a missing family falls back to Segoe UI, Skia's
/// Windows default).
fn resolve_family(css: &str) -> String {
    let first = css.split(',').next().unwrap_or(css).trim();
    let first = first.trim_matches(|c| c == '"' || c == '\'');
    match first.to_ascii_lowercase().as_str() {
        "serif" => "Times New Roman".into(),
        "sans-serif" => "Segoe UI".into(),
        "monospace" => "Consolas".into(),
        "cursive" => "Comic Sans MS".into(),
        "fantasy" => "Impact".into(),
        "" => "Segoe UI".into(),
        other => other.to_string(),
    }
}

struct Font {
    format: IDWriteTextFormat,
}

fn make_font(factory: &IDWriteFactory, family: &str, size: f32, bold: bool, italic: bool) -> Option<Font> {
    unsafe {
        let create = |fam: &str| -> Option<IDWriteTextFormat> {
            factory
                .CreateTextFormat(
                    &HSTRING::from(fam),
                    None,
                    if bold { DWRITE_FONT_WEIGHT_BOLD } else { DWRITE_FONT_WEIGHT_NORMAL },
                    if italic { DWRITE_FONT_STYLE_ITALIC } else { DWRITE_FONT_STYLE_NORMAL },
                    DWRITE_FONT_STRETCH_NORMAL,
                    size,
                    &HSTRING::default(),
                )
                .ok()
        };
        Some(Font { format: create(family).or_else(|| create("Segoe UI"))? })
    }
}

/// measureText: the width of one line, no wrapping, trailing spaces counted.
fn measure_line(factory: &IDWriteFactory, font: &Font, text: &str) -> f32 {
    unsafe {
        let layout: IDWriteTextLayout = factory
            .CreateTextLayout(
                &text.encode_utf16().collect::<Vec<u16>>(),
                &font.format,
                f32::MAX / 4.0,
                f32::MAX / 4.0,
            )
            .unwrap_or_else(|e| fail(&format!("text measure: {e}")));
        layout.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP).ok();
        let mut m = DWRITE_TEXT_METRICS::default();
        layout.GetMetrics(&mut m).ok();
        m.widthIncludingTrailingWhitespace
    }
}

/// The Draw() callback target: captures each glyph run (the run's buffers
/// stay owned by the layout, alive through the whole draw).
#[implement(IDWriteTextRenderer)]
struct GlyphCatcher {
    runs: RefCell<Vec<(f32, f32, DWRITE_GLYPH_RUN)>>,
}

impl IDWritePixelSnapping_Impl for GlyphCatcher_Impl {
    fn IsPixelSnappingDisabled(&self, _ctx: *const core::ffi::c_void) -> windows::core::Result<BOOL> {
        Ok(BOOL::from(false)) // pixel snapping ON (canvas draws snapped)
    }
    fn GetCurrentTransform(&self, _ctx: *const core::ffi::c_void, transform: *mut DWRITE_MATRIX) -> windows::core::Result<()> {
        unsafe {
            *transform = DWRITE_MATRIX { m11: 1.0, m12: 0.0, m21: 0.0, m22: 1.0, dx: 0.0, dy: 0.0 };
        }
        Ok(())
    }
    fn GetPixelsPerDip(&self, _ctx: *const core::ffi::c_void) -> windows::core::Result<f32> {
        Ok(1.0)
    }
}

impl IDWriteTextRenderer_Impl for GlyphCatcher_Impl {
    fn DrawGlyphRun(
        &self,
        _ctx: *const core::ffi::c_void,
        baselinex: f32,
        baseliney: f32,
        _measuringmode: DWRITE_MEASURING_MODE,
        glyphrun: *const DWRITE_GLYPH_RUN,
        _desc: *const DWRITE_GLYPH_RUN_DESCRIPTION,
        _effect: windows::core::Ref<'_, windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        unsafe {
            if !glyphrun.is_null() && (*glyphrun).glyphCount > 0 {
                let run = std::ptr::read(glyphrun);
                self.runs.borrow_mut().push((baselinex, baseliney, run));
            }
        }
        Ok(())
    }
    fn DrawUnderline(
        &self,
        _ctx: *const core::ffi::c_void,
        _x: f32,
        _y: f32,
        _u: *const DWRITE_UNDERLINE,
        _e: windows::core::Ref<'_, windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        Err(E_NOTIMPL.into()) // canvas font strings never underline
    }
    fn DrawStrikethrough(
        &self,
        _ctx: *const core::ffi::c_void,
        _x: f32,
        _y: f32,
        _s: *const DWRITE_STRIKETHROUGH,
        _e: windows::core::Ref<'_, windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        Err(E_NOTIMPL.into())
    }
    fn DrawInlineObject(
        &self,
        _ctx: *const core::ffi::c_void,
        _x: f32,
        _y: f32,
        _o: windows::core::Ref<'_, IDWriteInlineObject>,
        _s: BOOL,
        _r: BOOL,
        _e: windows::core::Ref<'_, windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        Err(E_NOTIMPL.into())
    }
}

/// rasterizeTextPng: the text spec → a PNG at `abs`.
pub fn rasterize_text_png(abs: &Path, text: &serde_json::Value, canvas_w: u32) {
    let content = text.get("content").and_then(|v| v.as_str()).unwrap_or("");
    let family_css = text.get("font").and_then(|v| v.as_str()).unwrap_or("sans-serif");
    let size = f_of(Some(text), "size").unwrap_or(16.0) as f32;
    let color = text
        .get("color")
        .and_then(|c| c.as_array())
        .map(|a| {
            [
                a.first().and_then(|x| x.as_f64()).unwrap_or(0.0) as u8,
                a.get(1).and_then(|x| x.as_f64()).unwrap_or(0.0) as u8,
                a.get(2).and_then(|x| x.as_f64()).unwrap_or(0.0) as u8,
            ]
        })
        .unwrap_or([0, 0, 0]);
    let align = text.get("align").and_then(|v| v.as_str()).unwrap_or("left");
    let box_w = f_of(Some(text), "boxW");
    let line_height = f_of(Some(text), "lineHeight").unwrap_or(1.25);
    let bold = text.get("bold").and_then(|v| v.as_bool()).unwrap_or(false);
    let italic = text.get("italic").and_then(|v| v.as_bool()).unwrap_or(false);

    unsafe {
        let factory: IDWriteFactory =
            DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED).unwrap_or_else(|e| fail(&format!("DirectWrite: {e}")));
        let font = make_font(&factory, &resolve_family(family_css), size, bold, italic)
            .unwrap_or_else(|| fail("text: no usable font"));
        let lh = (size as f64 * line_height).round() as u32;

        // wrap: per character at boxW (the TS's wrapLine)
        let mut lines: Vec<String> = Vec::new();
        for raw in content.split('\n') {
            if let Some(bw) = box_w {
                let mut cur = String::new();
                for ch in raw.chars() {
                    let cand: String = cur.chars().chain([ch]).collect();
                    if measure_line(&factory, &font, &cand) > bw as f32 && !cur.is_empty() {
                        lines.push(std::mem::take(&mut cur));
                        cur = ch.to_string();
                    } else {
                        cur = cand;
                    }
                }
                if !cur.is_empty() {
                    lines.push(cur);
                }
            } else {
                lines.push(raw.to_string());
            }
        }

        let width = (box_w.unwrap_or(canvas_w as f64) as u32).min(canvas_w).max(1);
        let height = (lines.len() as u32 * lh + 4).max(1);
        // the layer canvas IS the PM store; glyph coverage composites through
        // the measured pipeline
        let mut store = vec![0u8; width as usize * height as usize * 4];

        let dalign: DWRITE_TEXT_ALIGNMENT = match align {
            "center" => DWRITE_TEXT_ALIGNMENT_CENTER,
            "right" => DWRITE_TEXT_ALIGNMENT_TRAILING,
            _ => DWRITE_TEXT_ALIGNMENT_LEADING,
        };
        font.format.SetTextAlignment(dalign).ok();

        for (li, line) in lines.iter().enumerate() {
            if line.is_empty() {
                continue;
            }
            let layout: IDWriteTextLayout = factory
                .CreateTextLayout(&line.encode_utf16().collect::<Vec<u16>>(), &font.format, width as f32, height as f32)
                .unwrap_or_else(|e| fail(&format!("text layout: {e}")));
            // textBaseline 'top': the layout itself puts line 0's baseline at
            // its line-metrics ascent — the Draw origin only carries the line
            // offset (adding the ascent here would shift ink down twice).
            let origin_y = li as f32 * lh as f32 + 2.0;
            let catcher = GlyphCatcher { runs: RefCell::new(Vec::new()) };
            let renderer: IDWriteTextRenderer = catcher.into();
            layout
                .Draw(None, &renderer, 0.0, origin_y)
                .unwrap_or_else(|e| fail(&format!("text draw: {e}")));
            // the renderer keeps the catcher alive; read the captured runs
            // back through the interface (the layout's buffers stay valid)
            let caught: &GlyphCatcher = unsafe {
                use windows::core::AsImpl;
                renderer.as_impl()
            };
            for (bx, by, run) in caught.runs.borrow().iter() {
                composite_glyph_run(&factory, run, *bx, *by, color, &mut store, width as usize, height as usize);
            }
        }

        // straight RGBA out (the PNG encoder's un-premultiply)
        let mut out = vec![0u8; store.len()];
        for (o, d) in out.chunks_exact_mut(4).zip(store.chunks_exact(4)) {
            let a = d[3];
            o[3] = a;
            o[0] = crate::sk_uenc_pub(a, d[0]);
            o[1] = crate::sk_uenc_pub(a, d[1]);
            o[2] = crate::sk_uenc_pub(a, d[2]);
        }
        // the TS's rasterizeTextPng mkdirs the target's parent first; a fresh
        // project may have no images/ yet
        if let Some(dir) = abs.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        encode_png(abs, width, height, &out);
    }
}

/// One glyph run's coverage mask, composited through the PM pipeline. The
/// ClearType 3×1 texture carries per-channel coverage; the average is the
/// grayscale coverage (the standard conversion when compositing gray).
unsafe fn composite_glyph_run(
    factory: &IDWriteFactory,
    run: &DWRITE_GLYPH_RUN,
    bx: f32,
    by: f32,
    color: [u8; 3],
    store: &mut [u8],
    w: usize,
    h: usize,
) {
    let analysis: IDWriteGlyphRunAnalysis = factory
        .CreateGlyphRunAnalysis(
            run,
            1.0,
            None,
            DWRITE_RENDERING_MODE_CLEARTYPE_NATURAL_SYMMETRIC,
            DWRITE_MEASURING_MODE_NATURAL,
            bx,
            by,
        )
        .unwrap_or_else(|e| fail(&format!("glyph analysis: {e}")));
    let bounds: RECT = analysis.GetAlphaTextureBounds(DWRITE_TEXTURE_CLEARTYPE_3x1).unwrap_or_default();
    let (gw, gh) = (bounds.right - bounds.left, bounds.bottom - bounds.top);
    if gw <= 0 || gh <= 0 {
        return;
    }
    // the ClearType 3x1 texture is INTERLEAVED RGB per pixel (subpixel AA:
    // edges carry per-channel coverage like (43,128,213); solid = 255³);
    // grayscale coverage = the channel average
    let mut buf = vec![0u8; (gw * gh * 3) as usize];
    analysis
        .CreateAlphaTexture(DWRITE_TEXTURE_CLEARTYPE_3x1, &bounds, &mut buf)
        .unwrap_or_else(|e| fail(&format!("glyph texture: {e}")));
    for gy in 0..gh {
        for gx in 0..gw {
            let i = ((gy * gw + gx) * 3) as usize;
            let cov = ((buf[i] as u32 + buf[i + 1] as u32 + buf[i + 2] as u32) / 3) as u8;
            if cov == 0 {
                continue;
            }
            let px = bounds.left + gx;
            let py = bounds.top + gy;
            if px < 0 || py < 0 || px as usize >= w || py as usize >= h {
                continue;
            }
            let di = (py as usize * w + px as usize) * 4;
            let src = [
                crate::sk_p_pub(color[0], cov),
                crate::sk_p_pub(color[1], cov),
                crate::sk_p_pub(color[2], cov),
                cov,
            ];
            crate::sk_composite_pub(&mut store[di..di + 4], src);
        }
    }
}
