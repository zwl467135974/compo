// The render tree (R4.3) — compose.ts's renderSubtree + flattenWithDeps:
// parent-linked groups (pass-through, or isolated behind their own mask),
// clipping masks (clipTo), live masks (maskSourceId) and Fill Opacity, over
// bounded per-layer flatten units. Everything is the PM-store pipeline the
// parity tables measured; the walk mirrors the TS statement for statement.

use crate::{
    adjustments, affine_surface, blend, decode_image, decode_png, fail, mask_luma_of,
    paint_byte, resample_high, safe_join, sk_composite, sk_p, sk_u, ties_even_u8_f64, Layer,
};
use std::fs;

pub struct TreeCtx<'a> {
    pub layers: &'a [Layer],
    pub dir: &'a std::path::Path,
    pub w: i64,
    pub h: i64,
    pub linear: bool,
    pub gray: bool,
}

/// Whether this clip child's SHAPE folds into its base at render: a plain
/// visible image child (no effects, no masks, no blend) whose base is a
/// plain visible image — anything else keeps the alpha-multiply path
/// (compose.ts's clip semantics). psd-import flags every PSD clip child
/// `clipFold`, so the shape is also what a re-imported PSD folds.
pub fn clips_fold_shape(layer: &Layer, ctx: &TreeCtx) -> bool {
    if !crate::has_pixels(layer) || layer.visible == Some(false) {
        return false;
    }
    if layer.effects.is_some() || layer.mask.is_some() || layer.mask_source_id.is_some() {
        return false;
    }
    if !matches!(crate::blend_mode_of(layer), blend::Mode::Normal) {
        return false;
    }
    let Some(base) = layer.clip_to.as_deref().and_then(|id| ctx.by_id(id)) else { return false };
    crate::has_pixels(base) && base.visible != Some(false) && base.clip_to.is_none()
}

/// Whether this PSD clip child renders folded into its base instead of as a
/// layer of its own: the fold shape with the import flag set.
fn folds_into_base(layer: &Layer, ctx: &TreeCtx) -> bool {
    layer.clip_fold && clips_fold_shape(layer, ctx)
}

/// Folds every PSD clip child of `base` into its unit body, bottom-up —
/// psd-tools' _apply_clip_layers: each child composites over the base in
/// premultiplied space and only the fold's straight color is adopted, at the
/// base's own alpha (the child's ink replaces the base color inside it; its
/// own alpha and opacity are consumed by the fold). Called before the base
/// composites, so its under-effects (the stroke beside) stay beneath the
/// folded ink.
fn fold_clip_children(unit: &mut Unit, base: &Layer, ctx: &TreeCtx, chain: &mut Vec<String>) {
    for layer in ctx.layers {
        crate::cancel_checkpoint();
        if layer.clip_to.as_deref() != Some(base.id.as_str()) || !folds_into_base(layer, ctx) {
            continue;
        }
        let Some(cu) = flatten_unit(layer, ctx, chain) else { continue };
        let cop = (layer.opacity.clamp(0.0, 1.0)) * layer.fill_opacity.unwrap_or(1.0).clamp(0.0, 1.0);
        let ix0 = unit.x0.max(cu.x0);
        let iy0 = unit.y0.max(cu.y0);
        let ix1 = (unit.x0 + unit.bw as i64).min(cu.x0 + cu.bw as i64);
        let iy1 = (unit.y0 + unit.bh as i64).min(cu.y0 + cu.bh as i64);
        for yy in 0..(iy1 - iy0).max(0) {
            for xx in 0..(ix1 - ix0).max(0) {
                let bi = (((iy0 - unit.y0 + yy) as usize) * unit.bw + (ix0 - unit.x0 + xx) as usize) * 4;
                let ci = (((iy0 - cu.y0 + yy) as usize) * cu.bw + (ix0 - cu.x0 + xx) as usize) * 4;
                let ba_raw = unit.body[bi + 3] as f64 / 255.0;
                let ca = (cu.body[ci + 3] as f64 / 255.0) * cop;
                // fold = child over base in premultiplied space; adopt the
                // straight color at the base's own alpha
                let (cr, cg, cb) = (
                    sk_u(cu.body[ci + 3], cu.body[ci]) as f64,
                    sk_u(cu.body[ci + 3], cu.body[ci + 1]) as f64,
                    sk_u(cu.body[ci + 3], cu.body[ci + 2]) as f64,
                );
                let (br, bg, bb) = (
                    sk_u(unit.body[bi + 3], unit.body[bi]) as f64,
                    sk_u(unit.body[bi + 3], unit.body[bi + 1]) as f64,
                    sk_u(unit.body[bi + 3], unit.body[bi + 2]) as f64,
                );
                let fold = |c: f64, b: f64| ca * c + (1.0 - ca) * ba_raw * b;
                let fa = ca + (1.0 - ca) * ba_raw;
                let k = if fa > 0.0 { ba_raw / fa } else { 0.0 };
                unit.body[bi] = ties_even_u8_f64(fold(cr, br) * k);
                unit.body[bi + 1] = ties_even_u8_f64(fold(cg, bg) * k);
                unit.body[bi + 2] = ties_even_u8_f64(fold(cb, bb) * k);
                // the alpha itself is untouched — the child rides in the color
            }
        }
    }
}

impl<'a> TreeCtx<'a> {
    fn by_id(&self, id: &str) -> Option<&'a Layer> {
        // layers render bottom-up; find FIRST from the top so a clip target
        // above still resolves (ids are unique — plain find is fine)
        self.layers.iter().find(|l| l.id == id)
    }
}

/// A flattened layer: its document rect (clamped to the canvas) and the PM
/// store of its pixels (transform + raster mask + fill opacity + clip chain
/// applied). `under` planes (the under-effects) are empty until R4.4.
pub struct Unit {
    pub x0: i64,
    pub y0: i64,
    pub bw: usize,
    pub bh: usize,
    pub body: Vec<u8>,
    pub under: Vec<(Vec<u8>, Option<blend::Mode>)>,
}

/// flattenWithDeps — the layer's own pixels, then PS "Fill Opacity", then
/// the clip chain and live mask. `chain` guards clip cycles.
fn flatten_unit(layer: &Layer, ctx: &TreeCtx, chain: &mut Vec<String>) -> Option<Unit> {
    flatten_unit_inner(layer, ctx, chain)
}

/// The export-psd surface: the layer's flattened unit with the under-effects
/// pre-blended over the body (compose.ts flattenedUnit's `full`).
pub fn flatten_layer_full(layer: &Layer, ctx: &TreeCtx, chain: &mut Vec<String>) -> Option<Unit> {
    flatten_unit_inner(layer, ctx, chain).map(|u| Unit { x0: u.x0, y0: u.y0, bw: u.bw, bh: u.bh, body: unit_full(&u), under: Vec::new() })
}

fn flatten_unit_inner(layer: &Layer, ctx: &TreeCtx, chain: &mut Vec<String>) -> Option<Unit> {
    if chain.iter().any(|c| c == &layer.id) {
        fail(&format!("layer {}: clip chain cycle", layer.id));
    }
    chain.push(layer.id.clone());
    let margin = layer.effects.as_ref().map(crate::effects::effects_margin).unwrap_or(0.0);
    let unit = flatten_pixels(layer, ctx, chain, margin);
    chain.pop();
    let mut unit = unit?;

    // the effects stack (R4.4): base written back into the body, the
    // colorized under-planes ride the unit
    if let Some(efx) = layer.effects.as_ref() {
        let pattern = efx
            .get("patternOverlay")
            .filter(|p| p.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true))
            .and_then(|p| p.get("patternFile"))
            .and_then(|v| v.as_str())
            .map(|pf| {
                let img = crate::decode_png_cached(&safe_join(ctx.dir, pf), pf);
                // patternPixels: drawImage at native size (store P) then
                // getImageData (U) — the P/U roundtrip applies
                let mut px = vec![0u8; img.px.len()];
                for (d, s) in px.chunks_exact_mut(4).zip(img.px.chunks_exact(4)) {
                    let a = s[3];
                    d[0] = sk_u(a, sk_p(s[0], a));
                    d[1] = sk_u(a, sk_p(s[1], a));
                    d[2] = sk_u(a, sk_p(s[2], a));
                    d[3] = a;
                }
                crate::effects::PatternPx { data: px, w: img.w as usize, h: img.h as usize }
            });
        // applyEffectsSplit runs on the STRAIGHT pixels (getImageData of
        // the layer canvas); results go back through putImageData (P)
        let mut straight = vec![0u8; unit.body.len()];
        for (d, s) in straight.chunks_exact_mut(4).zip(unit.body.chunks_exact(4)) {
            let a = s[3];
            d[0] = sk_u(a, s[0]);
            d[1] = sk_u(a, s[1]);
            d[2] = sk_u(a, s[2]);
            d[3] = a;
        }
        let split = crate::effects::apply_effects_split(&straight, unit.bw, unit.bh, efx, pattern.as_ref());
        for (d, s) in unit.body.chunks_exact_mut(4).zip(split.base.chunks_exact(4)) {
            let a = s[3];
            d[0] = sk_p(s[0], a);
            d[1] = sk_p(s[1], a);
            d[2] = sk_p(s[2], a);
            d[3] = a;
        }
        unit.under = split
            .under
            .into_iter()
            .map(|(buf, mode)| {
                let mut pm = vec![0u8; buf.len()];
                for (d, s) in pm.chunks_exact_mut(4).zip(buf.chunks_exact(4)) {
                    let a = s[3];
                    d[0] = sk_p(s[0], a);
                    d[1] = sk_p(s[1], a);
                    d[2] = sk_p(s[2], a);
                    d[3] = a;
                }
                (pm, mode)
            })
            .collect();
    }

    // PS Fill Opacity: scales the layer's own pixels AFTER the effects have
    // been computed from the full-alpha shape (multiplyAlpha: U → a·v/255
    // ties-even → P)
    if let Some(fo) = layer.fill_opacity {
        if fo < 1.0 {
            let v = fo.max(0.0) * 255.0;
            multiply_alpha_plane(&mut unit.body, v);
        }
    }

    // clipping mask: the SOURCE's body coverage (its own opacity included)
    // scales this layer's alpha in document coordinates — PS clips to the
    // base's own pixels, under-effects do not extend the region. A clipFold
    // child never reaches this branch: it renders folded INTO its base
    // (fold_clip_children) — this multiply is the non-foldable fallback.
    // A source with no unit has no pixel on canvas, so it reveals nothing:
    // skipping the gate there painted the layer ungated (compose.ts `gated`).
    if let Some(clip_id) = &layer.clip_to {
        if let Some(src) = ctx.by_id(clip_id) {
            if crate::has_pixels(src) {
                match flatten_unit(src, ctx, chain) {
                    Some(su) => {
                        let plane = coverage_plane(&su, &unit, CoverageKind::Alpha, src.opacity);
                        multiply_alpha_coverage(&mut unit.body, &plane);
                    }
                    None => {
                        let n = unit.body.len() / 4;
                        multiply_alpha_coverage(&mut unit.body, &vec![0.0; n]);
                    }
                }
            }
        }
    }
    // live mask (v4): the source's document-space PREMULTIPLIED luma gates
    // this layer's alpha
    if let Some(ms) = &layer.mask_source_id {
        if let Some(src) = ctx.by_id(ms) {
            if crate::has_pixels(src) && src.id != layer.id {
                match flatten_unit(src, ctx, chain) {
                    Some(su) => {
                        let full = unit_full(&su);
                        let fu = Unit { x0: su.x0, y0: su.y0, bw: su.bw, bh: su.bh, body: full, under: Vec::new() };
                        let plane = coverage_plane(&fu, &unit, CoverageKind::Luma, 1.0);
                        multiply_alpha_coverage(&mut unit.body, &plane);
                    }
                    None => {
                        let n = unit.body.len() / 4;
                        multiply_alpha_coverage(&mut unit.body, &vec![0.0; n]);
                    }
                }
            }
        }
    }
    Some(unit)
}

enum CoverageKind {
    Alpha,
    Luma,
}

/// The source unit's coverage sampled into the target unit's own rect
/// (compose.ts coveragePlane): only the overlap is read; alpha = srcA·opacity,
/// luma = straightLuma·srcA/255 — f64, ties-even stores.
fn coverage_plane(su: &Unit, own: &Unit, kind: CoverageKind, opacity: f64) -> Vec<f64> {
    let mut plane = vec![0.0f64; own.bw * own.bh];
    let ix0 = own.x0.max(su.x0);
    let iy0 = own.y0.max(su.y0);
    let ix1 = (own.x0 + own.bw as i64).min(su.x0 + su.bw as i64);
    let iy1 = (own.y0 + own.bh as i64).min(su.y0 + su.bh as i64);
    if ix1 <= ix0 || iy1 <= iy0 {
        return plane;
    }
    for yy in 0..(iy1 - iy0) {
        for xx in 0..(ix1 - ix0) {
            let si = ((iy0 - su.y0 + yy) as usize * su.bw + (ix0 - su.x0 + xx) as usize) * 4;
            let a = su.body[si + 3] as f64;
            let v = match kind {
                CoverageKind::Alpha => a * opacity,
                CoverageKind::Luma => {
                    let (r, g, b) = (
                        sk_u(a as u8, su.body[si]) as f64,
                        sk_u(a as u8, su.body[si + 1]) as f64,
                        sk_u(a as u8, su.body[si + 2]) as f64,
                    );
                    (0.2126 * r + 0.7152 * g + 0.0722 * b) * a / 255.0
                }
            };
            let row = ((iy0 - own.y0 + yy) as usize) * own.bw + (ix0 - own.x0 + xx) as usize;
            plane[row] = ties_even_u8_f64(v) as f64;
        }
    }
    plane
}

/// multiplyAlpha over a PM surface by a CONSTANT plane value (fillOpacity).
fn multiply_alpha_plane(body: &mut [u8], v: f64) {
    if v >= 255.0 {
        return;
    }
    for p in body.chunks_exact_mut(4) {
        let a = p[3];
        if a == 0 {
            continue;
        }
        let c = [sk_u(a, p[0]), sk_u(a, p[1]), sk_u(a, p[2])];
        let a2 = ties_even_u8_f64(a as f64 * v / 255.0);
        p[0] = sk_p(c[0], a2);
        p[1] = sk_p(c[1], a2);
        p[2] = sk_p(c[2], a2);
        p[3] = a2;
    }
}

/// multiplyAlpha by a per-pixel coverage plane (clip / live mask).
fn multiply_alpha_coverage(body: &mut [u8], plane: &[f64]) {
    for (p, l) in body.chunks_exact_mut(4).zip(plane.iter()) {
        let a = p[3];
        let l8 = *l;
        if l8 >= 255.0 || a == 0 {
            continue;
        }
        let c = [sk_u(a, p[0]), sk_u(a, p[1]), sk_u(a, p[2])];
        let a2 = ties_even_u8_f64(a as f64 * l8 / 255.0);
        p[0] = sk_p(c[0], a2);
        p[1] = sk_p(c[1], a2);
        p[2] = sk_p(c[2], a2);
        p[3] = a2;
    }
}

/// The layer's own pixels: transform + raster mask, no clip/fill yet.
fn flatten_pixels(layer: &Layer, ctx: &TreeCtx, chain: &mut Vec<String>, margin: f64) -> Option<Unit> {
    let is_solid = layer.kind == "solid";
    if !is_solid && (layer.kind != "image" || layer.image_file.is_none()) {
        return None;
    }
    let solid_px = if is_solid {
        let [r, g, b] = crate::solid_rgb(layer);
        Some(crate::Rgba { w: 1, h: 1, px: vec![r, g, b, 255] })
    } else {
        None
    };
    let loaded_img = if !is_solid {
        let rel = layer.image_file.as_deref().unwrap();
        Some(crate::decode_image_cached(&safe_join(ctx.dir, rel), rel))
    } else {
        None
    };
    if let Some(t) = &layer.transform {
        if t.rotation != 0.0 || t.flip_x || t.flip_y {
            let eff_t = if is_solid {
                crate::Transform {
                    x: t.x,
                    y: t.y,
                    width: Some(t.width.unwrap_or(ctx.w as f64)),
                    height: Some(t.height.unwrap_or(ctx.h as f64)),
                    rotation: t.rotation,
                    flip_x: t.flip_x,
                    flip_y: t.flip_y,
                }
            } else {
                t.clone()
            };
            let src_ref: &crate::Rgba = match (&solid_px, &loaded_img) {
                (Some(s), _) => s,
                (_, Some(arc)) => arc.as_ref(),
                _ => return None,
            };
            // the general affine draw: layer and its mask through one CTM
            let (rx0, ry0, rw, rh, mut surf) = affine_surface(src_ref, &eff_t, ctx.w as u32, ctx.h as u32)?;
            if let Some(mk) = layer.mask.as_ref() {
                if mk.get("enabled") == Some(&serde_json::Value::Bool(true)) {
                    let unlinked = mk.get("maskLinked") == Some(&serde_json::Value::Bool(false)) && mk.get("maskPlacement").is_some();
                    if unlinked {
                        // the mask keeps its own document placement — it does
                        // not ride the layer's CTM (compose.ts drawImage(mp))
                        let mp = mk.get("maskPlacement").unwrap();
                        let get = |k: &str| mp.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let luma = crate::placement_luma_of(mk, ctx.dir, get("x"), get("y"), get("width"), get("height"), rx0, ry0, rw, rh, &layer.id);
                        for (si, l) in luma.iter().enumerate() {
                            let p = si * 4;
                            let a = surf[p + 3];
                            if *l == 255 || a == 0 {
                                continue;
                            }
                            let cc = [sk_u(a, surf[p]), sk_u(a, surf[p + 1]), sk_u(a, surf[p + 2])];
                            let a2 = ties_even_u8_f64(a as f64 * (*l as f64) / 255.0);
                            surf[p] = sk_p(cc[0], a2);
                            surf[p + 1] = sk_p(cc[1], a2);
                            surf[p + 2] = sk_p(cc[2], a2);
                            surf[p + 3] = a2;
                        }
                    } else {
                        let mf = mk.get("file").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("layer {}: mask without file", layer.id)));
                        let msrc = crate::decode_png_cached(&safe_join(ctx.dir, mf), mf);
                        if let Some((mx0, my0, mw, mh, mstore)) = affine_surface(&msrc, &eff_t, ctx.w as u32, ctx.h as u32) {
                        for y in 0..rh {
                            for x in 0..rw {
                                let (gx, gy) = (rx0 + x as i64 - mx0, ry0 + y as i64 - my0);
                                let l = if gx >= 0 && gy >= 0 && (gx as usize) < mw && (gy as usize) < mh {
                                    let mi = ((gy as usize) * mw + gx as usize) * 4;
                                    let ma = mstore[mi + 3];
                                    let (r, g2, b2) = (sk_u(ma, mstore[mi]) as f64, sk_u(ma, mstore[mi + 1]) as f64, sk_u(ma, mstore[mi + 2]) as f64);
                                    ties_even_u8_f64(0.2126 * r + 0.7152 * g2 + 0.0722 * b2)
                                } else {
                                    0
                                };
                                let si = (y * rw + x) * 4;
                                let a = surf[si + 3];
                                if l == 255 || a == 0 {
                                    continue;
                                }
                                let c = [sk_u(a, surf[si]), sk_u(a, surf[si + 1]), sk_u(a, surf[si + 2])];
                                let a2 = ties_even_u8_f64(a as f64 * (l as f64) / 255.0);
                                surf[si] = sk_p(c[0], a2);
                                surf[si + 1] = sk_p(c[1], a2);
                                surf[si + 2] = sk_p(c[2], a2);
                                surf[si + 3] = a2;
                            }
                        }
                    }
                    }
                }
            }
            if margin > 0.0 {
                // grow the rect by the effect reach; the surface keeps its
                // position inside the bigger canvas
                let m = margin.floor() as i64;
                let gx0 = (rx0 - m).max(0);
                let gy0 = (ry0 - m).max(0);
                let gx1 = (rx0 + rw as i64 + m).min(ctx.w);
                let gy1 = (ry0 + rh as i64 + m).min(ctx.h);
                if gx1 <= gx0 || gy1 <= gy0 {
                    return None;
                }
                let (gw, gh) = ((gx1 - gx0) as usize, (gy1 - gy0) as usize);
                let mut grown = vec![0u8; gw * gh * 4];
                for y in 0..rh {
                    let ty = ry0 + y as i64 - gy0;
                    if ty < 0 || ty as usize >= gh {
                        continue;
                    }
                    for x in 0..rw {
                        let tx = rx0 + x as i64 - gx0;
                        if tx < 0 || tx as usize >= gw {
                            continue;
                        }
                        let di = (ty as usize * gw + tx as usize) * 4;
                        let si = (y * rw + x) * 4;
                        grown[di..di + 4].copy_from_slice(&surf[si..si + 4]);
                    }
                }
                return Some(Unit { x0: gx0, y0: gy0, bw: gw, bh: gh, body: grown, under: Vec::new() });
            }
            return Some(Unit { x0: rx0, y0: ry0, bw: rw, bh: rh, body: surf, under: Vec::new() });
        }
    }
    // integer placement: translation + whole-number resample only
    let (dx, dy) = match &layer.transform {
        None => (0i64, 0i64),
        Some(t) => {
            if t.rotation != 0.0 {
                fail(&format!("layer {}: rotation — resample increment", layer.id));
            }
            if t.x.fract() != 0.0 || t.y.fract() != 0.0 {
                fail(&format!("layer {}: non-integer offset — subpixel placement lands with resampling", layer.id));
            }
            (t.x as i64, t.y as i64)
        }
    };
    // mutated below (the store pass / resample) — clone out of the shared cache
    let mut img = if is_solid {
        let [r, g, b] = crate::solid_rgb(layer);
        let dw = layer.transform.as_ref().and_then(|t| t.width).unwrap_or(ctx.w as f64).round().max(1.0) as u32;
        let dh = layer.transform.as_ref().and_then(|t| t.height).unwrap_or(ctx.h as f64).round().max(1.0) as u32;
        let n_px = (dw as usize) * (dh as usize);
        let mut px = vec![0u8; n_px * 4];
        for p in px.chunks_exact_mut(4) {
            p[0] = r;
            p[1] = g;
            p[2] = b;
            p[3] = 255;
        }
        crate::Rgba { w: dw, h: dh, px }
    } else {
        let mut img = (*loaded_img.unwrap()).clone();
        match &layer.transform {
            Some(t) if t.width.is_some() || t.height.is_some() => {
                let dw = t.width.unwrap_or(img.w as f64);
                let dh = t.height.unwrap_or(img.h as f64);
                if dw != img.w as f64 || dh != img.h as f64 {
                    img = resample_high(&img, dw.round() as u32, dh.round() as u32);
                } else {
                    premultiply_store(&mut img.px);
                }
            }
            _ => premultiply_store(&mut img.px),
        }
        img
    };
    // raster mask: the luma plane scales alpha over the image extent. An
    // UNLINKED mask keeps its own document placement (compose.ts draws it at
    // maskPlacement into the layer's rect canvas — it does not follow the
    // transform), so its luma maps through the layer's document origin.
    let unlinked_placement = layer.mask.as_ref().map(|mk| {
        mk.get("enabled") == Some(&serde_json::Value::Bool(true))
            && mk.get("maskLinked") == Some(&serde_json::Value::Bool(false))
            && mk.get("maskPlacement").is_some()
    }).unwrap_or(false);
    let mask_luma = if unlinked_placement {
        let mk = layer.mask.as_ref().unwrap();
        let mp = mk.get("maskPlacement").unwrap();
        let get = |k: &str| mp.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
        Some(crate::placement_luma_of(mk, ctx.dir, get("x"), get("y"), get("width"), get("height"), dx, dy, img.w as usize, img.h as usize, &layer.id))
    } else {
        mask_luma_of(layer.mask.as_ref(), ctx.dir, img.w, img.h, &layer.id)
    };
    if let Some(m) = &mask_luma {
        for (s, l) in img.px.chunks_exact_mut(4).zip(m.iter()) {
            let a = s[3];
            if *l == 255 || a == 0 {
                continue;
            }
            let c = [sk_u(a, s[0]), sk_u(a, s[1]), sk_u(a, s[2])];
            let a2 = ties_even_u8_f64(a as f64 * (*l as f64) / 255.0);
            s[0] = sk_p(c[0], a2);
            s[1] = sk_p(c[1], a2);
            s[2] = sk_p(c[2], a2);
            s[3] = a2;
        }
    }
    // the unit rect: layerRect(margin) — the placement grown by the effect
    // reach and clamped to the canvas; body = the clipped pixel block over
    // transparent padding
    let m = margin.floor() as i64;
    let rx0 = (dx - m).max(0);
    let ry0 = (dy - m).max(0);
    let rx1 = (dx + img.w as i64 + m).min(ctx.w);
    let ry1 = (dy + img.h as i64 + m).min(ctx.h);
    if rx1 <= rx0 || ry1 <= ry0 {
        return None;
    }
    let (bw, bh) = ((rx1 - rx0) as usize, (ry1 - ry0) as usize);
    let mut body = vec![0u8; bw * bh * 4];
    let ix0 = dx.max(rx0);
    let iy0 = dy.max(ry0);
    let ix1 = (dx + img.w as i64).min(rx1);
    let iy1 = (dy + img.h as i64).min(ry1);
    if ix1 > ix0 && iy1 > iy0 {
        for y in 0..(iy1 - iy0) {
            let sy = (iy0 - dy + y) as usize;
            let src_row = sy * img.w as usize * 4;
            let dst_row = ((iy0 - ry0 + y) as usize) * bw * 4 + (ix0 - rx0) as usize * 4;
            let span = (ix1 - ix0) as usize * 4;
            body[dst_row..dst_row + span]
                .copy_from_slice(&img.px[src_row + (ix0 - dx) as usize * 4..src_row + (ix0 - dx) as usize * 4 + span]);
        }
    }
    let _ = chain;
    Some(Unit { x0: rx0, y0: ry0, bw, bh, body, under: Vec::new() })
}

fn premultiply_store(px: &mut [u8]) {
    for p in px.chunks_exact_mut(4) {
        let a = p[3];
        p[0] = sk_p(p[0], a);
        p[1] = sk_p(p[1], a);
        p[2] = sk_p(p[2], a);
    }
}

/// The unit's FULL pixels (compose.ts `full`): the under planes
/// pre-blended over the body — what a live mask measures.
fn unit_full(u: &Unit) -> Vec<u8> {
    let mut full = vec![0u8; u.body.len()];
    for (plane, mode) in &u.under {
        let m = mode.unwrap_or(blend::Mode::Normal);
        for di in (0..full.len()).step_by(4) {
            if plane[di + 3] == 0 && !blend::is_custom(m) {
                continue;
            }
            let px = di / 4;
            sk_composite(&mut full[di..di + 4], [plane[di], plane[di + 1], plane[di + 2], plane[di + 3]], 255, 1.0, m, (px % u.bw) as i64, (px / u.bw) as i64, None);
        }
    }
    for di in (0..full.len()).step_by(4) {
        if u.body[di + 3] == 0 {
            continue;
        }
        sk_composite(&mut full[di..di + 4], [u.body[di], u.body[di + 1], u.body[di + 2], u.body[di + 3]], 255, 1.0, blend::Mode::Normal, 0, 0, None);
    }
    full
}

/// One unit composited into the accumulator (under-planes first, each with
/// their own mode, then the body — paint byte + raw f64 alpha for the
/// custom modes).
fn composite_unit(acc: &mut [u8], ctx: &TreeCtx, unit: &Unit, alpha: f64, mode: blend::Mode,
                  blend_if: Option<&serde_json::Value>, text_gamma: bool) {
    let k = paint_byte(alpha);
    let _ = ctx;
    for (plane, umode) in &unit.under {
        let um = umode.unwrap_or(blend::Mode::Normal);
        let uk = paint_byte(alpha);
        for y in 0..unit.bh {
            for x in 0..unit.bw {
                let si = (y * unit.bw + x) * 4;
                if plane[si + 3] == 0 && !blend::is_custom(um) {
                    continue;
                }
                let di = (((unit.y0 + y as i64) * ctx.w + unit.x0 + x as i64) * 4) as usize;
                sk_composite(&mut acc[di..di + 4], [plane[si], plane[si + 1], plane[si + 2], plane[si + 3]], uk, alpha, um, unit.x0 + x as i64, unit.y0 + y as i64, None);
            }
        }
    }
    for y in 0..unit.bh {
        for x in 0..unit.bw {
            let si = (y * unit.bw + x) * 4;
            if unit.body[si + 3] == 0 && !blend::is_custom(mode) {
                continue;
            }
            let di = (((unit.y0 + y as i64) * ctx.w + unit.x0 + x as i64) * 4) as usize;
            let px = [unit.body[si], unit.body[si + 1], unit.body[si + 2], unit.body[si + 3]];
            if text_gamma {
                blend::composite_text_gamma(&mut acc[di..di + 4], px, alpha, mode);
            } else {
                sk_composite(
                    &mut acc[di..di + 4],
                    px,
                    k,
                    alpha,
                    mode,
                    unit.x0 + x as i64,
                    unit.y0 + y as i64,
                    blend_if,
                );
            }
        }
    }
}

/// A group mask stretched over the whole canvas (or its own placement when
/// unlinked) — white = reveal luma plane, document-sized.
fn group_mask_luma(mask: &serde_json::Value, ctx: &TreeCtx, id: &str) -> Option<Vec<u8>> {
    if mask.get("enabled") != Some(&serde_json::Value::Bool(true)) {
        return None;
    }
    let mf = mask.get("file").and_then(|v| v.as_str())?;
    // mutated below — clone out of the shared cache
    let mut img = (*crate::decode_png_cached(&safe_join(ctx.dir, mf), mf)).clone();
    let (px, py, pw, ph) = if mask.get("maskLinked") == Some(&serde_json::Value::Bool(false)) {
        let mp = mask.get("maskPlacement").cloned().unwrap_or_else(|| fail(&format!("layer {id}: unlinked mask without placement")));
        let g = |k: &str| mp.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
        (g("x") as i64, g("y") as i64, g("width") as i64, g("height") as i64)
    } else {
        (0, 0, ctx.w, ctx.h)
    };
    // the mask canvas: drawImage stretched (resample when the size differs)
    if img.w as i64 != pw || img.h as i64 != ph {
        img = resample_high(&img, pw as u32, ph as u32);
    } else {
        premultiply_store(&mut img.px);
    }
    // luma plane over the full canvas: placement clipped, outside = 0
    let mut plane = vec![0u8; (ctx.w * ctx.h) as usize];
    let x0 = px.max(0);
    let y0 = py.max(0);
    let x1 = (px + pw).min(ctx.w);
    let y1 = (py + ph).min(ctx.h);
    if x1 > x0 && y1 > y0 {
        for y in 0..(y1 - y0) {
            for x in 0..(x1 - x0) {
                let si = ((y as usize) * img.w as usize + x as usize) * 4;
                let a = img.px[si + 3];
                let (r, g, b) = (
                    sk_u(a, img.px[si]) as f64,
                    sk_u(a, img.px[si + 1]) as f64,
                    sk_u(a, img.px[si + 2]) as f64,
                );
                plane[((y0 + y) as usize) * ctx.w as usize + (x0 + x) as usize] =
                    ties_even_u8_f64(0.2126 * r + 0.7152 * g + 0.0722 * b);
            }
        }
    }
    Some(plane)
}

/// renderSubtree: the document's layers under `parent` (None = root), in
/// array order (bottom first), at `inherited` group opacity.
pub fn render_subtree(
    acc: &mut [u8],
    ctx: &TreeCtx,
    parent: Option<&str>,
    inherited: f64,
    depth: usize,
    chain: &mut Vec<String>,
) {
    if depth > 64 {
        return;
    }
    let n = (ctx.w * ctx.h) as usize;
    for layer in ctx.layers {
        crate::cancel_checkpoint();
        if layer.visible == Some(false) {
            continue;
        }
        if layer.parent_id.as_deref() != parent {
            continue;
        }
        if layer.is_group {
            let group_opacity = inherited * layer.opacity;
            let masked = layer
                .mask
                .as_ref()
                .filter(|m| m.get("enabled") == Some(&serde_json::Value::Bool(true)))
                .and_then(|m| group_mask_luma(m, ctx, &layer.id));
            match masked {
                None => {
                    // pass-through: no isolation scratch — a 100% group is
                    // bit-identical to the same layers ungrouped
                    render_subtree(acc, ctx, Some(&layer.id), group_opacity, depth + 1, chain);
                }
                Some(plane) => {
                    // masked group (v3): isolate onto a scratch, scale by
                    // the mask luma, draw at the group's opacity
                    let mut scratch = vec![0u8; n * 4];
                    render_subtree(&mut scratch, ctx, Some(&layer.id), 1.0, depth + 1, chain);
                    multiply_alpha_coverage(&mut scratch, &plane.iter().map(|&v| v as f64).collect::<Vec<_>>());
                    let k = paint_byte(group_opacity);
                    for di in (0..scratch.len()).step_by(4) {
                        if scratch[di + 3] == 0 {
                            continue;
                        }
                        let px = di / 4;
                        sk_composite(&mut acc[di..di + 4], [scratch[di], scratch[di + 1], scratch[di + 2], scratch[di + 3]], k, group_opacity, blend::Mode::Normal, (px % ctx.w as usize) as i64, (px / ctx.w as usize) as i64, None);
                    }
                }
            }
            continue;
        }
        match layer.kind.as_str() {
            "image" | "solid" => {
                // a folded clip child already rides in its base's source
                if folds_into_base(layer, ctx) {
                    continue;
                }
                let Some(mut unit) = flatten_unit(layer, ctx, chain) else { continue; };
                fold_clip_children(&mut unit, layer, ctx, chain);
                let alpha = inherited * layer.opacity;
                if !(0.0..=1.0).contains(&alpha) {
                    fail(&format!("layer {}: opacity {alpha} out of range", layer.id));
                }
                let mode = crate::blend_mode_of(layer);
                let text_gamma = layer.text.is_some()
                    && layer.effects.is_none()
                    && layer.blend_if.is_none()
                    && (mode != blend::Mode::Normal || alpha < 1.0)
                    && blend::is_text_gamma_mode(mode);
                composite_unit(acc, ctx, &unit, alpha, mode, layer.blend_if.as_ref(), text_gamma);
            }
            "adjustment" => {
                let adj = layer.adjustment.as_ref().unwrap_or_else(|| fail(&format!("layer {}: adjustment layer without adjustment", layer.id)));
                let eff = inherited * layer.opacity;
                if eff <= 0.0 {
                    continue;
                }
                // clip coverage: the base's own alpha (× its opacity),
                // scattered into a document-space plane
                let mut clip: Option<Vec<u8>> = None;
                if let Some(clip_id) = &layer.clip_to {
                    if let Some(src) = ctx.by_id(clip_id) {
                        if crate::has_pixels(src) {
                            if let Some(su) = flatten_unit(src, ctx, chain) {
                                let mut plane = vec![0u8; n];
                                for yy in 0..su.bh {
                                    let row = ((su.y0 + yy as i64) * ctx.w + su.x0) as usize;
                                    for xx in 0..su.bw {
                                        plane[row + xx] = ties_even_u8_f64(su.body[(yy * su.bw + xx) * 4 + 3] as f64 * src.opacity);
                                    }
                                }
                                clip = Some(plane);
                            }
                        }
                    }
                }
                let mask_luma = if layer.mask.as_ref().map(|mk| {
        mk.get("enabled") == Some(&serde_json::Value::Bool(true))
            && mk.get("maskLinked") == Some(&serde_json::Value::Bool(false))
            && mk.get("maskPlacement").is_some()
    }).unwrap_or(false) {
        // a folder's unlinked mask draws at its own document placement over
        // the canvas (compose.ts: stretching it would move every edge)
        let mk = layer.mask.as_ref().unwrap();
        let mp = mk.get("maskPlacement").unwrap();
        let get = |k: &str| mp.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
        Some(crate::placement_luma_of(mk, ctx.dir, get("x"), get("y"), get("width"), get("height"), 0, 0, ctx.w as usize, ctx.h as usize, &layer.id))
    } else {
        mask_luma_of(layer.mask.as_ref(), ctx.dir, ctx.w as u32, ctx.h as u32, &layer.id)
    };
                let adj_mode = crate::blend_mode_of(layer);
                let adjust_into = |buf: &mut [u8], strength: f64| {
                    let mut snap = vec![0u8; n * 4];
                    for (d, s) in snap.chunks_exact_mut(4).zip(buf.chunks_exact(4)) {
                        let a = s[3];
                        d[3] = a;
                        d[0] = sk_u(a, s[0]);
                        d[1] = sk_u(a, s[1]);
                        d[2] = sk_u(a, s[2]);
                    }
                    let orig = snap.clone();
                    adjustments::apply_adjustment(&mut snap, adj, 1.0, ctx.w as usize, ctx.h as usize, ctx.linear, ctx.gray);
                    for p in 0..n {
                        let s = strength
                            * mask_luma.as_ref().map(|m| m[p] as f64 / 255.0).unwrap_or(1.0)
                            * clip.as_ref().map(|c| c[p] as f64 / 255.0).unwrap_or(1.0);
                        if s >= 1.0 {
                            continue;
                        }
                        for c in 0..3 {
                            let o = orig[p * 4 + c] as f64;
                            let a2 = snap[p * 4 + c] as f64;
                            snap[p * 4 + c] = ties_even_u8_f64(o + (a2 - o) * s);
                        }
                    }
                    for (d, s) in buf.chunks_exact_mut(4).zip(snap.chunks_exact(4)) {
                        let a = s[3];
                        d[3] = a;
                        d[0] = sk_p(s[0], a);
                        d[1] = sk_p(s[1], a);
                        d[2] = sk_p(s[2], a);
                    }
                };
                if adj_mode == blend::Mode::Normal {
                    // group opacity scales the adjustment strength
                    adjust_into(acc, eff);
                } else {
                    // blended adjustment: the SNAPSHOT adjusts at the
                    // layer's own opacity, the composite applies eff
                    let mut adjusted: Vec<u8> = acc.to_vec();
                    adjust_into(&mut adjusted, layer.opacity);
                    let k = paint_byte(eff);
                    for di in (0..acc.len()).step_by(4) {
                        let px = di / 4;
                        sk_composite(&mut acc[di..di + 4], [adjusted[di], adjusted[di + 1], adjusted[di + 2], adjusted[di + 3]], k, eff, adj_mode, (px % ctx.w as usize) as i64, (px / ctx.w as usize) as i64, None);
                    }
                }
            }
            other => fail(&format!("layer {}: kind {other:?} — not ported yet", layer.id)),
        }
    }
}
