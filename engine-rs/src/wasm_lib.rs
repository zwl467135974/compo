//! The paint engine's wasm shell (T11) — a minimal no-bindgen ABI over the
//! `paint/` module family, compiled as a `cdylib` for `wasm32-unknown-unknown`
//! (serial paths only — the engine's own hard floor: CPU-complete, CPU
//! authoritative; the wasm build carries no rayon and no ORT/DirectWrite).
//!
//! ABI (hand-written, photocraft-plugin-style: the caller owns the linear
//! memory through wasm_alloc/wasm_free):
//! - `wasm_abi_version() -> i32`
//! - `wasm_alloc(len: i32) -> i32` / `wasm_free(ptr: i32, len: i32)`
//! - `wasm_stroke_safe(buf, w, h, op, op_len) -> i64` — `buf` is straight
//!   RGBA8 (w·h·4) painted in place; `op` is UTF-8 JSON `{ brush, points,
//!   seed? }` (the strokePath v2 shape); returns the damaged rect packed
//!   `(x0 << 48) | (y0 << 32) | (x1 << 16) | y1` (panics caught → -1).
//! - `wasm_stroke_safe_ctx(buf, w, h, op, op_len, sel, lock_alpha) -> i64` —
//!   the same, under a context: `sel` points at w·h bytes of the layer-local
//!   selection plane (0: not clipped), `lock_alpha` is 1 or 0 (ABI 2).
//! - `wasm_renderer_context(handle, sel, lock_alpha) -> i32` — the live
//!   renderer's context, the same two arguments (ABI 2).

pub mod blend;
pub mod paint;
pub mod paint_shared;

use paint::surface::Surface;
use paint::BrushSettings;
use std::alloc::{alloc, dealloc, Layout};

pub const WASM_ABI_VERSION: i32 = 2;

pub use paint_shared::{sk_d, sk_m, sk_ma, sk_p, sk_u, store255_rne, ties_even_u8, ties_even_u8_f64};

#[no_mangle]
pub extern "C" fn wasm_abi_version() -> i32 {
    WASM_ABI_VERSION
}

#[no_mangle]
pub extern "C" fn wasm_alloc(len: i32) -> i32 {
    if len <= 0 {
        return 0;
    }
    let layout = Layout::from_size_align(len as usize, 1).unwrap_or_else(|_| Layout::from_size_align(1, 1).unwrap());
    unsafe { alloc(layout) as i32 }
}

#[no_mangle]
pub extern "C" fn wasm_free(ptr: i32, len: i32) {
    if ptr == 0 || len <= 0 {
        return;
    }
    let layout = Layout::from_size_align(len as usize, 1).unwrap_or_else(|_| Layout::from_size_align(1, 1).unwrap());
    unsafe { dealloc(ptr as *mut u8, layout) };
}

unsafe fn read_json(ptr: i32, len: i32) -> String {
    let bytes = std::slice::from_raw_parts(ptr as *const u8, len as usize);
    String::from_utf8_lossy(bytes).into_owned()
}

#[no_mangle]
pub extern "C" fn wasm_stroke_safe(buf: i32, w: i32, h: i32, op: i32, op_len: i32) -> i64 {
    stroke_safe(buf, w, h, op, op_len, 0, -1)
}

/// [`wasm_stroke_safe`] under a context: `sel` points at w·h bytes of the
/// layer-local selection plane (0: the stroke is not clipped), `lock_alpha` is
/// 1 or 0. With `lock_alpha` negative the op's own `lockAlpha` is read, as
/// [`wasm_stroke_safe`] always did; a `selection` object on the op is read
/// whenever `sel` is 0, so a record replays through either entry.
#[no_mangle]
pub extern "C" fn wasm_stroke_safe_ctx(buf: i32, w: i32, h: i32, op: i32, op_len: i32, sel: i32, lock_alpha: i32) -> i64 {
    stroke_safe(buf, w, h, op, op_len, sel, lock_alpha)
}

fn stroke_safe(buf: i32, w: i32, h: i32, op: i32, op_len: i32, sel: i32, lock_alpha: i32) -> i64 {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let op_str = unsafe { read_json(op, op_len) };
        let op_json: serde_json::Value = serde_json::from_str(&op_str).unwrap_or(serde_json::Value::Null);
        // A bad brush spec must FAIL loudly — silently painting a default
        // brush would put unintended ink on the layer.
        let mut brush: BrushSettings = match serde_json::from_value(op_json.get("brush").cloned().unwrap_or(serde_json::Value::Null)) {
            Ok(b) => b,
            Err(_) => return -1,
        };
        let Ok(points) = paint::op_core::parse_points(&op_json.get("points").cloned().unwrap_or(serde_json::Value::Null)) else { return -1i64 };
        // paint symmetry (T13): the editor's commit path runs the SAME op
        // shape the native CLI does — a bad symmetry config fails the stroke
        let Ok(symmetry) = paint::op_core::parse_symmetry(op_json.get("symmetry")) else { return -1i64 };
        // the native entry's seed protocol, so the two entries agree: the
        // op's `seed`, else a hash of the points
        brush.seed = paint::op_core::resolve_seed(&op_json, &points);
        let Ok(grain) = paint::op_core::parse_grain(op_json.get("grain")) else { return -1i64 };
        let uw = w as u32 as usize;
        let uh = h as u32 as usize;
        let lock = if lock_alpha >= 0 {
            lock_alpha != 0
        } else {
            match op_json.get("lockAlpha") {
                None | Some(serde_json::Value::Null) => false,
                Some(v) => match v.as_bool() {
                    Some(b) => b,
                    None => return -1,
                },
            }
        };
        let selection = if sel != 0 {
            Some(paint::stroke_context::from_plane(unsafe { std::slice::from_raw_parts(sel as *const u8, uw * uh) }, w, h))
        } else {
            match op_json.get("selection") {
                None | Some(serde_json::Value::Null) => None,
                Some(q) => match paint::stroke_context::selection_from_json(q, w, h) {
                    Ok(s) => Some(s),
                    Err(_) => return -1,
                },
            }
        };
        // the alloc'd buffer is allocator-owned with len == cap, so a Vec
        // reconstruction is sound; stroke_core_sym hands it back before we
        // wasm_free (the mem::take protocol keeps the pointer identity)
        let mut px_vec = unsafe { Vec::from_raw_parts(buf as *mut u8, uw * uh * 4, uw * uh * 4) };
        let dmg = paint::op_core::stroke_core_sym(&mut px_vec, w, h, &brush, &points, selection.as_ref(), symmetry.as_ref(), lock, grain.as_ref());
        std::mem::forget(px_vec);
        ((dmg.0.max(0) as i64) << 48) | ((dmg.1.max(0) as i64) << 32) | ((dmg.2.max(0) as i64) << 16) | (dmg.3.max(0) as i64)
    }))
    .unwrap_or(-1)
}

/// Debug (T11 slice 1): returns a bit-packed diagnosis of the v2 op parse:
/// bit0 = JSON parse ok, bit1 = brush deserialize ok, bit2 = points ok,
/// bits 8.. = point count.
#[no_mangle]
pub extern "C" fn wasm_debug_parse(op: i32, op_len: i32) -> i64 {
    let Ok(op_str) = std::panic::catch_unwind(|| unsafe { read_json(op, op_len) }) else { return -1 };
    let mut bits: i64 = 0;
    let parsed: Result<serde_json::Value, _> = serde_json::from_str(&op_str);
    let Ok(op_json) = parsed else { return bits };
    bits |= 1;
    let brush: Result<BrushSettings, _> = serde_json::from_value(op_json.get("brush").cloned().unwrap_or(serde_json::Value::Null));
    if brush.is_ok() {
        bits |= 1 << 1;
    }
    match paint::op_core::parse_points(&op_json.get("points").cloned().unwrap_or(serde_json::Value::Null)) {
        Ok(pts) => {
            bits |= 1 << 2;
            bits |= (pts.len() as i64) << 8;
        }
        Err(e) => {
            // encode the message's length in bits 16.. for a quick tell
            bits |= ((e.len() as i64) & 0xffff) << 16;
        }
    }
    bits
}

/// Debug (T11 slice 1): leaks a copy of the op JSON back to the host (read
/// as a NUL-terminated string) — verifies the memory round-trip.
#[no_mangle]
pub extern "C" fn wasm_debug_echo(op: i32, op_len: i32) -> i32 {
    let Ok(op_str) = std::panic::catch_unwind(|| unsafe { read_json(op, op_len) }) else { return 0 };
    let mut bytes = op_str.into_bytes();
    bytes.push(0);
    let layout = Layout::from_size_align(bytes.len(), 1).unwrap_or_else(|_| Layout::from_size_align(1, 1).unwrap());
    unsafe {
        let ptr = alloc(layout);
        (ptr as *mut u8).copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
        ptr as i32
    }
}

// ---------------------------------------------------------------------------
// Persistent-renderer ABI (T11 slice 3): incremental live strokes — the
// editor creates a renderer at pointer-down, seeds the session buffer with
// the layer's raster (adopt), pushes points as they come, composites the
// changed tiles into the buffer, and finishes on pointer-up.
// ---------------------------------------------------------------------------

use std::sync::{Arc as StdArc, Mutex as StdMutex, OnceLock as StdOnceLock};

struct RendererSlot {
    renderer: paint::StrokeRenderer,
    w: i32,
    h: i32,
    ctx: paint::stroke_context::StrokeContext,
    /// Persistent accumulating output surface seeded once in `wasm_renderer_adopt`
    /// so every `wasm_renderer_composite` updates only dirty tiles in place and
    /// copies only the damaged rect back to the host buffer (no full-canvas clone).
    target: Option<Surface>,
    /// Points fed so far: one without a time takes the time of its place in
    /// the stroke (`paint::op_core::stamp_times`).
    fed: usize,
}

static RENDERERS: StdOnceLock<StdMutex<std::collections::HashMap<i64, RendererSlot>>> = StdOnceLock::new();

fn renderers() -> std::sync::MutexGuard<'static, std::collections::HashMap<i64, RendererSlot>> {
    let mutex = RENDERERS.get_or_init(|| StdMutex::new(std::collections::HashMap::new()));
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// Create a persistent renderer: `brush_json` (the brush spec), `w`, `h`
/// (session buffer size), `color_channels` (3 = per-dab colour). Returns the
/// handle, or 0 on failure.
#[no_mangle]
pub extern "C" fn wasm_renderer_new(brush_json: i32, brush_len: i32, w: i32, h: i32, color_channels: i32) -> i64 {
    let Ok(brush_str) = std::panic::catch_unwind(|| unsafe { read_json(brush_json, brush_len) }) else { return 0 };
    let brush: BrushSettings = match serde_json::from_str(&brush_str) {
        Ok(b) => b,
        Err(_) => return 0,
    };
    let renderer = paint::StrokeRenderer::new(&brush, if color_channels > 0 { Some(color_channels as usize) } else { None }, 1.0);
    let id = RENDERER_NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    renderers().insert(id, RendererSlot { renderer, w, h, ctx: paint::stroke_context::StrokeContext::default(), target: None, fed: 0 });
    id
}

static RENDERER_NEXT_ID: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(1);

/// Feed points (JSON array of {x, y, pressure?, ...}); the new dabs
/// rasterize into the renderer's coverage tiles. Returns 1 (ok) or 0.
#[no_mangle]
pub extern "C" fn wasm_renderer_push(handle: i64, points_json: i32, points_len: i32) -> i32 {
    let mut slots = renderers();
    let Some(slot) = slots.get_mut(&handle) else { return 0 };
    let Ok(points_str) = std::panic::catch_unwind(|| unsafe { read_json(points_json, points_len) }) else { return 0 };
    let Ok(mut points) = serde_json::from_str::<Vec<crate::paint::StrokePoint>>(&points_str) else { return 0 };
    // a point without a time reads as it does through the op entry
    slot.fed = paint::op_core::stamp_times(&mut points, slot.fed);
    slot.renderer.push(&points);
    1
}

/// Finish the stroke (smoothing catch-up tail, lone first dab). Returns 1.
#[no_mangle]
pub extern "C" fn wasm_renderer_finish(handle: i64) -> i32 {
    let mut slots = renderers();
    let Some(slot) = slots.get_mut(&handle) else { return 0 };
    slot.renderer.finish();
    1
}

/// Adopt the session buffer (call once after seeding it with the layer's
/// raster). Returns 1.
#[no_mangle]
pub extern "C" fn wasm_renderer_adopt(handle: i64, buf: i32) -> i32 {
    let mut slots = renderers();
    let Some(slot) = slots.get_mut(&handle) else { return 0 };
    let (w, h) = (slot.w, slot.h);
    let px = unsafe { std::slice::from_raw_parts(buf as *const u8, (w as usize) * (h as usize) * 4) };
    let surf = Surface { w, h, buf: px.to_vec() };
    slot.renderer.adopt_pre(&surf);
    slot.target = Some(surf);
    1
}

/// The live renderer's context, for every composite after it: `sel` points at
/// w·h bytes of the layer-local selection plane (0: not clipped), `lock_alpha`
/// is 1 or 0. Returns 1, or 0 when there is no such renderer.
#[no_mangle]
pub extern "C" fn wasm_renderer_context(handle: i64, sel: i32, lock_alpha: i32) -> i32 {
    let mut slots = renderers();
    let Some(slot) = slots.get_mut(&handle) else { return 0 };
    let (w, h) = (slot.w, slot.h);
    slot.ctx = paint::stroke_context::StrokeContext {
        lock_alpha: lock_alpha != 0,
        selection: if sel != 0 {
            Some(paint::stroke_context::from_plane(unsafe { std::slice::from_raw_parts(sel as *const u8, (w as usize) * (h as usize)) }, w, h))
        } else {
            None
        },
    };
    1
}

/// Composite the changed tiles of the stroke into `buf` (straight RGBA8
/// w·h·4), under the renderer's context. Returns the damaged rect packed like
/// wasm_stroke_safe's, or -1.
#[no_mangle]
pub extern "C" fn wasm_renderer_composite(handle: i64, buf: i32) -> i64 {
    let mut slots = renderers();
    let Some(slot) = slots.get_mut(&handle) else { return -1 };
    let RendererSlot { renderer, w, h, ctx, target, .. } = slot;
    let Some(surf) = target.as_mut() else { return -1 };
    let dmg = renderer.composite_incremental(surf, ctx.selection.as_ref(), ctx.lock_alpha);
    let x0 = dmg.x0.clamp(0, *w) as usize;
    let y0 = dmg.y0.clamp(0, *h) as usize;
    let x1 = dmg.x1.clamp(0, *w) as usize;
    let y1 = dmg.y1.clamp(0, *h) as usize;
    if x1 > x0 && y1 > y0 {
        let stride = (*w as usize) * 4;
        let row_bytes = (x1 - x0) * 4;
        let px = unsafe { std::slice::from_raw_parts_mut(buf as *mut u8, (*h as usize) * stride) };
        for y in y0..y1 {
            let off = y * stride + x0 * 4;
            px[off..off + row_bytes].copy_from_slice(&surf.buf[off..off + row_bytes]);
        }
    }
    ((dmg.x0.max(0) as i64) << 48) | ((dmg.y0.max(0) as i64) << 32) | ((dmg.x1.max(0) as i64) << 16) | (dmg.y1.max(0) as i64)
}

/// Drop a renderer handle.
#[no_mangle]
pub extern "C" fn wasm_renderer_free(handle: i64) {
    renderers().remove(&handle);
}

// ---------------------------------------------------------------------------
// Preset surface (T12 slice 2): the 38 built-in brushes, listable by
// name/group and fetchable as full brush JSON (sampled tips ride the tile
// base64) for the editor's preset picker.
// ---------------------------------------------------------------------------

/// One-shot JSON string handed to the host: the pointer is packed
/// `(ptr << 32) | len` and the storage is intentionally leaked (small,
/// one-shot reads - the host cannot free through this ABI).
fn leak_json(v: &serde_json::Value) -> i64 {
    let s = serde_json::to_string(v).unwrap_or_else(|_| String::from("[]"));
    let mut bytes = s.into_bytes();
    bytes.push(0);
    let len = bytes.len();
    let layout = Layout::from_size_align(len, 1).unwrap_or_else(|_| Layout::from_size_align(1, 1).unwrap());
    let ptr = unsafe { alloc(layout) };
    unsafe {
        (ptr as *mut u8).copy_from_nonoverlapping(bytes.as_ptr(), len);
    }
    // the packed length excludes the trailing NUL byte
    ((ptr as i64) << 32) | ((len - 1) as i64)
}

/// Preset names + groups: `[ {name, group}, ... ]` packed (ptr << 32 | len).
#[no_mangle]
pub extern "C" fn wasm_presets() -> i64 {
    let list: Vec<serde_json::Value> = paint::presets::builtin()
        .iter()
        .map(|p| serde_json::json!({ "name": p.name, "group": p.group }))
        .collect();
    leak_json(&serde_json::Value::Array(list))
}

/// One preset's full brush JSON (sampled tips base64'd) by name
/// (case-insensitive), packed (ptr << 32 | len); 0 when not found.
#[no_mangle]
pub extern "C" fn wasm_preset_brush(name_ptr: i32, name_len: i32) -> i64 {
    let Ok(name) = std::panic::catch_unwind(|| unsafe { read_json(name_ptr, name_len) }) else { return 0 };
    let builtins = paint::presets::builtin();
    let found = builtins.iter().find(|p| p.name.eq_ignore_ascii_case(&name));
    match found {
        Some(p) => leak_json(&serde_json::to_value(p).unwrap_or(serde_json::Value::Null)),
        None => 0,
    }
}
