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

pub mod blend;
pub mod paint;
pub mod paint_shared;

use paint::BrushSettings;
use std::alloc::{alloc, dealloc, Layout};

pub const WASM_ABI_VERSION: i32 = 1;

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
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let op_str = unsafe { read_json(op, op_len) };
        let op_json: serde_json::Value = serde_json::from_str(&op_str).unwrap_or(serde_json::Value::Null);
        // A bad brush spec must FAIL loudly — silently painting a default
        // brush would put unintended ink on the layer.
        let brush: BrushSettings = match serde_json::from_value(op_json.get("brush").cloned().unwrap_or(serde_json::Value::Null)) {
            Ok(b) => b,
            Err(_) => return -1,
        };
        let Ok(points) = paint::op_core::parse_points(&op_json.get("points").cloned().unwrap_or(serde_json::Value::Null)) else { return -1i64 };
        let uw = w as u32 as usize;
        let uh = h as u32 as usize;
        let px = unsafe { std::slice::from_raw_parts_mut(buf as *mut u8, uw * uh * 4) };
        let dmg = paint::op_core::stroke_core(px, w, h, &brush, &points, None);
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
