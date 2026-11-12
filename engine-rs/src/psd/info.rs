//! psd/info.rs — additional-layer-info handlers, ported from ag-psd's
//! additionalInfo.js + effectsHelpers.js + text.js decodeEngineData (the
//! subset src/psd.ts consumes). Each handler mirrors its JS original
//! including the version checks.

use super::descriptor::{read_descriptor, Desc, DescObj};
use super::model::*;
use super::reader::Reader;
use crate::fail;

fn units_value(d: Option<&Desc>) -> f64 {
    match d {
        Some(Desc::UnitFloat(_, v)) => *v,
        Some(Desc::Float(v)) => *v,
        Some(Desc::Int(v)) => *v as f64,
        _ => 0.0,
    }
}

fn parse_percent(d: &Desc) -> f64 {
    units_value(Some(d)) / 100.0
}

/// descriptor.js parseColor (the PsColor union; NaN-free defaults).
pub fn parse_color(d: &Desc) -> Option<PsColor> {
    let o = match d {
        Desc::Desc(o) => o,
        _ => return None,
    };
    if o.get("Rd  ").is_some() {
        Some(PsColor::Rgb { r: units_value(o.get("Rd  ")), g: units_value(o.get("Grn ")), b: units_value(o.get("Bl  ")) })
    } else if o.get("H   ").is_some() {
        Some(PsColor::Hsb { h: units_value(o.get("H   ")), s: units_value(o.get("Strt")), b: units_value(o.get("Brgh")) })
    } else if o.get("Cyn ").is_some() {
        Some(PsColor::Cmyk { c: units_value(o.get("Cyn ")), m: units_value(o.get("Mgnt")), y: units_value(o.get("Ylw ")), k: units_value(o.get("Blck")) })
    } else if o.get("Gry ").is_some() {
        Some(PsColor::Gray { k: units_value(o.get("Gry ")) })
    } else if o.get("Lmnc").is_some() {
        Some(PsColor::Lab { l: units_value(o.get("Lmnc")), a: units_value(o.get("A   ")), b: units_value(o.get("B   ")) })
    } else {
        None
    }
}

/// readVersionAndDescriptor.
fn read_vd(r: &mut Reader) -> DescObj {
    let version = r.u32();
    if version != 16 {
        fail(&format!("PSD: invalid descriptor version: {version}"));
    }
    read_descriptor(r)
}

pub fn read_version_and_descriptor(r: &mut Reader) -> DescObj {
    read_vd(r)
}

// ---------------------------------------------------------------- effects

const BEVEL_STYLES: [&str; 6] = ["", "outer bevel", "inner bevel", "emboss", "pillow emboss", "stroke emboss"];

fn read_blend_mode(r: &mut Reader) -> String {
    let sig = r.sig();
    if sig != "8BIM" {
        fail("PSD: invalid effects signature");
    }
    super::reader::to_blend_mode(&r.sig()).unwrap_or("normal").to_string()
}

/// effectsHelpers.readEffects — the legacy binary lrFX list.
pub fn read_effects(r: &mut Reader) -> Option<Effects> {
    let version = r.u16();
    if version != 0 {
        // ag-psd wraps every handler in try/catch and swallows — a legacy
        // block this reader can't parse leaves effects unset for lfx2
        return None;
    }
    let count = r.u16();
    let mut e = Effects::default();
    for _ in 0..count {
        let sig = r.sig();
        if sig != "8BIM" {
            return None; // swallowed like ag-psd's try/catch
        }
        let ty = r.sig();
        // every legacy record's size field counts itself — reads inside the
        // arms stop short of the next record, so normalize to the boundary
        // (ag-psd's skipBytes(left()); without it the next signature lands
        // mid-bytes: a real 消除星星 lrFX drifted here)
        let rec_start = r.p - 8;
        let rec_size = r.u32() as usize;
        let rec_end = rec_start + 12 + rec_size.max(8);
        match ty.as_str() {
            "cmnS" => {
                let _ver = r.u32();
                let _visible = r.u8();
                r.skip(2);
            }
            "cmnS" => {
                let _size = r.u32();
                let _ver = r.u32();
                let _visible = r.u8();
                r.skip(2);
            }
            "dsdw" | "isdw" => {
                let ver = r.u32();
                if rec_size != 41 && rec_size != 51 {
                    fail("PSD: invalid shadow size");
                }
                if ver != 0 && ver != 2 {
                    fail("PSD: invalid shadow version");
                }
                let size = r.i32() as f64 / 65536.0;
                let _intensity = r.i32() as f64 / 65536.0;
                let angle = r.i32() as f64 / 65536.0;
                let distance = r.i32() as f64 / 65536.0;
                let color = read_color(r);
                let blend = read_blend_mode(r);
                let enabled = r.u8() != 0;
                let uglg = r.u8() != 0;
                let opacity = r.u8() as f64 / 255.0;
                if rec_size >= 51 {
                    let _ = read_color(r);
                }
                let sh = ShadowEffect {
                    size, distance, angle, color, blend_mode: blend,
                    enabled, use_global_light: uglg, opacity,
                    noise: None, choke: None,
                };
                if ty == "dsdw" { e.drop_shadow = Some(vec![sh]); } else { e.inner_shadow = Some(vec![sh]); }
            }
            "oglw" | "iglw" => {
                let ver = r.u32();
                if ty == "oglw" && rec_size != 32 && rec_size != 42 {
                    fail("PSD: invalid outer glow size");
                }
                if ty == "iglw" && rec_size != 32 && rec_size != 43 {
                    fail("PSD: invalid inner glow size");
                }
                if ver != 0 && ver != 2 {
                    fail("PSD: invalid glow version");
                }
                let size = r.i32() as f64 / 65536.0;
                let _intensity = r.i32() as f64 / 65536.0;
                let color = read_color(r);
                let blend = read_blend_mode(r);
                let enabled = r.u8() != 0;
                let opacity = r.u8() as f64 / 255.0;
                if rec_size >= 42 {
                    if ty == "iglw" {
                        r.skip(1); // inverted
                    }
                    let _ = read_color(r);
                }
                let glow = GlowEffect {
                    size, color, blend_mode: blend, enabled, opacity,
                    choke: None, range: None, technique: None, noise: None,
                    contour: None, gradient: None, source: None,
                };
                if ty == "oglw" { e.outer_glow = Some(glow); } else { e.inner_glow = Some(glow); }
            }
            "bevl" => {
                let ver = r.u32();
                if rec_size != 58 && rec_size != 78 {
                    fail("PSD: invalid bevel size");
                }
                if ver != 0 && ver != 2 {
                    fail("PSD: invalid bevel version");
                }
                let angle = r.i32() as f64 / 65536.0;
                let strength = r.i32() as f64 / 65536.0;
                let size = r.i32() as f64 / 65536.0;
                let hblend = read_blend_mode(r);
                let sblend = read_blend_mode(r);
                let hcolor = read_color(r);
                let scolor = read_color(r);
                let style = BEVEL_STYLES.get(r.u8() as usize).copied().filter(|s| !s.is_empty()).unwrap_or("inner bevel").to_string();
                let hopacity = r.u8() as f64 / 255.0;
                let sopacity = r.u8() as f64 / 255.0;
                let enabled = r.u8() != 0;
                let uglg = r.u8() != 0;
                let direction = if r.u8() != 0 { "down" } else { "up" };
                if rec_size >= 78 {
                    let _ = read_color(r);
                    let _ = read_color(r);
                }
                e.bevel = Some(BevelEffect {
                    size, angle, strength,
                    highlight_blend_mode: hblend, shadow_blend_mode: sblend,
                    highlight_color: hcolor, shadow_color: scolor,
                    style, highlight_opacity: Some(hopacity), shadow_opacity: Some(sopacity),
                    enabled, use_global_light: uglg, direction: direction.to_string(),
                    altitude: None, technique: None, soften: None,
                    contour: None, contour_range: None, gloss_contour: None, use_shape: false,
                });
            }
            "sofi" => {
                let ver = r.u32();
                if rec_size != 34 {
                    fail("PSD: invalid effects solid fill size");
                }
                if ver != 2 {
                    fail("PSD: invalid effects solid fill version");
                }
                let blend = read_blend_mode(r);
                let color = read_color(r);
                let opacity = r.u8() as f64 / 255.0;
                let enabled = r.u8() != 0;
                let _ = read_color(r);
                e.solid_fill = Some(vec![SolidFillEffect { blend_mode: blend, color, opacity, enabled }]);
            }
            other => return None, // ag-psd throws; the caller swallows
        }
        if r.p < rec_end {
            r.skip(rec_end - r.p);
        }
    }
    Some(e)
}

/// ag-psd readColor.
pub fn read_color(r: &mut Reader) -> Option<PsColor> {
    let space = r.u16();
    let c = match space {
        0 => PsColor::Rgb { r: r.u16() as f64 / 257.0, g: r.u16() as f64 / 257.0, b: r.u16() as f64 / 257.0 },
        1 => PsColor::Hsb { h: r.u16() as f64 / 65535.0, s: r.u16() as f64 / 65535.0, b: r.u16() as f64 / 65535.0 },
        2 => PsColor::Cmyk { c: r.u16() as f64 / 257.0, m: r.u16() as f64 / 257.0, y: r.u16() as f64 / 257.0, k: r.u16() as f64 / 257.0 },
        7 => {
            let l = r.i16() as f64 / 10000.0;
            let ta = r.i16();
            let tb = r.i16();
            PsColor::Lab {
                l,
                a: if ta < 0 { ta as f64 / 12800.0 } else { ta as f64 / 12700.0 },
                b: if tb < 0 { tb as f64 / 12800.0 } else { tb as f64 / 12700.0 },
            }
        }
        8 => PsColor::Gray { k: r.u16() as f64 * 255.0 / 10000.0 },
        other => {
            // a real file carries a space outside ag-psd's own list — the
            // record is still exactly 10 bytes, so consume the 8 field bytes
            // and keep the import alive; the value is diagnostic for now
            if std::env::var("COMPO_PSD_DBG").is_ok() {
                let f = [r.u16(), r.u16(), r.u16(), r.u16()];
                eprintln!("read_color: unknown space {other} fields {f:?}");
            } else {
                r.skip(8);
            }
            PsColor::Rgb { r: 0.0, g: 0.0, b: 0.0 }
        }
    };
    // every color record is EXACTLY 10 bytes, but the internal skip differs
    // (ag-psd readColor): CMYK reads 8 field bytes and pads nothing, gray
    // pads 6, the rest pad 2
    match space {
        2 => {}
        8 => r.skip(6),
        _ => r.skip(2),
    }
    Some(c)
}

/* ---- descriptor enum tables (ag-psd descriptor.js parseEffects decode).
 * Enum values arrive as Desc::Enum("TYPE.code"); d.text misses them, so
 * every enum-keyed read goes through enum_or_text with its table. ---- */

fn enum_or_text(d: &DescObj, key: &str, table: fn(&str) -> Option<&'static str>) -> Option<String> {
    match d.get(key) {
        Some(Desc::Enum(s)) => {
            let code = s.split_once('.').map(|(_, v)| v).unwrap_or(s);
            Some(table(code).unwrap_or(code).to_string())
        }
        Some(Desc::Text(s)) => Some(s.clone()),
        _ => None,
    }
}

pub(crate) fn blnm(v: &str) -> Option<&'static str> {
    Some(match v {
        "Nrml" => "normal", "Dslv" => "dissolve", "Drkn" => "darken", "Mltp" => "multiply",
        "CBrn" => "color burn", "linearBurn" => "linear burn", "darkerColor" => "darker color",
        "Lghn" => "lighten", "Scrn" => "screen", "CDdg" => "color dodge",
        "linearDodge" => "linear dodge", "lighterColor" => "lighter color", "Ovrl" => "overlay",
        "SftL" => "soft light", "HrdL" => "hard light", "vividLight" => "vivid light",
        "linearLight" => "linear light", "pinLight" => "pin light", "hardMix" => "hard mix",
        "Dfrn" => "difference", "Xclu" => "exclusion", "blendSubtraction" => "subtract",
        "blendDivide" => "divide", "H   " => "hue", "Strt" => "saturation",
        "Clr " => "color", "Lmns" => "luminosity",
        _ => return None,
    })
}

fn besl(v: &str) -> Option<&'static str> {
    Some(match v {
        "InrB" => "inner bevel", "OtrB" => "outer bevel", "Embs" => "emboss",
        "PlEb" => "pillow emboss", "strokeEmboss" => "stroke emboss",
        _ => return None,
    })
}

fn bess(v: &str) -> Option<&'static str> {
    Some(match v { "In  " => "up", "Out " => "down", _ => return None })
}

fn bvlt(v: &str) -> Option<&'static str> {
    Some(match v { "SfBL" => "smooth", "PrBL" => "chisel hard", "Slmt" => "chisel soft", _ => return None })
}

fn bete(v: &str) -> Option<&'static str> {
    Some(match v { "SfBL" => "softer", "PrBL" => "precise", _ => return None })
}

fn igsr(v: &str) -> Option<&'static str> {
    Some(match v { "SrcE" => "edge", "SrcC" => "center", _ => return None })
}

fn fstl(v: &str) -> Option<&'static str> {
    Some(match v { "OutF" => "outside", "CtrF" => "center", "InsF" => "inside", _ => return None })
}

fn frfl(v: &str) -> Option<&'static str> {
    Some(match v { "SClr" => "color", "GrFl" => "gradient", "Ptrn" => "pattern", _ => return None })
}

fn grdt(v: &str) -> Option<&'static str> {
    Some(match v {
        "Lnr " => "linear", "Rdl " => "radial", "Angl" => "angle",
        "Rflc" => "reflected", "Dmnd" => "diamond",
        _ => return None,
    })
}

/// descriptor.js parseEffects → Effects (the descriptor form used by lfx2/lmfx).
pub fn parse_effects(info: &DescObj) -> Effects {
    let mut e = Effects::default();
    if matches!(info.get("masterFXSwitch"), Some(Desc::Bool(false))) {
        e.disabled = true;
    }
    if let Some(v) = info.get("Scl ") {
        e.scale = Some(parse_percent(v));
    }
    let shadow = |d: &DescObj| ShadowEffect {
        size: d.num("blur").unwrap_or(0.0),
        distance: d.num("Dstn").unwrap_or(0.0),
        angle: d.num("lagl").or_else(|| d.num("Angl")).unwrap_or(0.0), // #Ang degrees, raw
        color: d.get("Clr ").and_then(parse_color),
        blend_mode: enum_or_text(d, "Md  ", blnm).unwrap_or_else(|| "normal".into()),
        enabled: d.boolean("enab"),
        use_global_light: d.boolean("uglg"),
        opacity: d.get("Opct").map(parse_percent).unwrap_or(1.0),
        noise: d.get("Nose").map(parse_percent),
        choke: d.num("Ckmt"),
    };
    let glow = |d: &DescObj| GlowEffect {
        size: d.num("blur").unwrap_or(0.0),
        color: d.get("Clr ").and_then(parse_color),
        blend_mode: enum_or_text(d, "Md  ", blnm).unwrap_or_else(|| "normal".into()),
        enabled: d.boolean("enab"),
        opacity: d.get("Opct").map(parse_percent).unwrap_or(1.0),
        choke: d.num("Ckmt"),
        range: d.get("Inpr").map(parse_percent),
        technique: enum_or_text(d, "GlwT", bete),
        noise: d.num("Nose"),
        contour: d.obj("TrnS").or_else(|| d.obj("MpgS")).map(contour_of),
        gradient: d.obj("Grad").map(gradient_of),
        source: enum_or_text(d, "glwS", igsr),
    };
    if let Some(Desc::Desc(d)) = info.get("DrSh") { e.drop_shadow = Some(vec![shadow(d)]); }
    if let Some(Desc::List(l)) = info.get("dropShadowMulti") {
        e.drop_shadow = Some(l.iter().filter_map(|v| match v { Desc::Desc(d) => Some(shadow(d)), _ => None }).collect());
    }
    if let Some(Desc::Desc(d)) = info.get("IrSh") { e.inner_shadow = Some(vec![shadow(d)]); }
    if let Some(Desc::List(l)) = info.get("innerShadowMulti") {
        e.inner_shadow = Some(l.iter().filter_map(|v| match v { Desc::Desc(d) => Some(shadow(d)), _ => None }).collect());
    }
    if let Some(Desc::Desc(d)) = info.get("OrGl") { e.outer_glow = Some(glow(d)); }
    if let Some(Desc::Desc(d)) = info.get("IrGl") { e.inner_glow = Some(glow(d)); }
    if let Some(Desc::Desc(d)) = info.get("ebbl") {
        e.bevel = Some(BevelEffect {
            size: d.num("blur").unwrap_or(0.0),
            angle: d.num("lagl").or_else(|| d.num("Angl")).unwrap_or(0.0),
            strength: d.get("srgR").map(parse_percent).unwrap_or(0.0),
            highlight_blend_mode: enum_or_text(d, "hglM", blnm).unwrap_or_else(|| "screen".into()),
            shadow_blend_mode: enum_or_text(d, "sdwM", blnm).unwrap_or_else(|| "multiply".into()),
            highlight_color: d.get("hglC").and_then(parse_color),
            shadow_color: d.get("sdwC").and_then(parse_color),
            style: enum_or_text(d, "bvlS", besl).unwrap_or_else(|| "inner bevel".into()),
            highlight_opacity: d.get("hglO").map(parse_percent),
            shadow_opacity: d.get("sdwO").map(parse_percent),
            enabled: d.boolean("enab"),
            use_global_light: d.boolean("uglg"),
            direction: enum_or_text(d, "bvlD", bess).unwrap_or_else(|| "up".into()),
            altitude: d.num("Lald"),
            technique: enum_or_text(d, "bvlT", bvlt),
            soften: d.num("Sftn"),
            // PS keys: MpgS = the Contour element (the height profile),
            // TrnS = the Gloss Contour (the shading remap) — reading TrnS
            // first handed the identity gloss line to the height (the
            // ramp-peak oracle landed as an unshaped tent, mean 19.4).
            contour: if d.boolean("useShape") { d.obj("MpgS").or_else(|| d.obj("TrnS")).map(contour_of) } else { None },
            contour_range: if d.boolean("useShape") { d.get("Inpr").map(parse_percent) } else { None },
            gloss_contour: d.obj("TrnS").map(contour_of),
            use_shape: d.boolean("useShape"),
        });
    }
    let solid = |d: &DescObj| SolidFillEffect {
        blend_mode: enum_or_text(d, "Md  ", blnm).unwrap_or_else(|| "normal".into()),
        color: d.get("Clr ").and_then(parse_color),
        opacity: d.get("Opct").map(parse_percent).unwrap_or(1.0),
        enabled: d.boolean("enab"),
    };
    if let Some(Desc::Desc(d)) = info.get("SoFi") { e.solid_fill = Some(vec![solid(d)]); }
    if let Some(Desc::List(l)) = info.get("solidFillMulti") {
        e.solid_fill = Some(l.iter().filter_map(|v| match v { Desc::Desc(d) => Some(solid(d)), _ => None }).collect());
    }
    if let Some(Desc::Desc(d)) = info.get("patternFill") {
        // align:true anchors the tile at the document origin; the stored phase
        // is the accumulated fractional offset (ag-psd reads the same keys)
        let phase = d.obj("phase").map(|p| {
            (
                units_value(p.get("Hrzn").as_deref()),
                units_value(p.get("Vrtc").as_deref()),
            )
        }).unwrap_or((0.0, 0.0));
        e.pattern_overlay = Some(PatternOverlayEffect {
            enabled: d.boolean("enab"),
            blend_mode: enum_or_text(d, "Md  ", blnm).unwrap_or_else(|| "normal".into()),
            opacity: d.get("Opct").map(parse_percent).unwrap_or(1.0),
            scale: d.get("Scl ").map(parse_percent).unwrap_or(1.0),
            pattern_id: d.obj("Ptrn").and_then(|p| p.text("Idnt").map(String::from)).unwrap_or_default(),
            pattern_name: d.obj("Ptrn").and_then(|p| p.text("Nm  ").map(String::from)).unwrap_or_default(),
            align: d.boolean("Algn"),
            phase,
        });
    }
    let grad = |d: &DescObj| {
        // stop locations sit on the INTR scale (0..4096, ag-psd's
        // parseGradient) — parse_percent's /100 landed at 40.96 for the
        // 100% stop and tripped the pos 0..1 schema rule
        let intr = d.obj("Grad")
            .and_then(|g| g.get("Intr").map(|v| units_value(Some(v)))
                .filter(|v| *v > 0.0))
            .unwrap_or(4096.0);
        let mut stops: Vec<(f64, Option<PsColor>, f64)> = d.obj("Grad")
            .and_then(|g| g.list("Clrs")).map(|l| l.iter().filter_map(|s| match s {
                Desc::Desc(s) => Some((
                    units_value(s.get("Lctn")) / intr,
                    s.get("Clr ").and_then(parse_color),
                    s.get("Mdt ").map(parse_percent).unwrap_or(50.0),
                )),
                _ => None,
            }).collect()).unwrap_or_default();
        if d.boolean("Rvrs") {
            stops.reverse();
        }
        GradientOverlayEffect {
            enabled: d.boolean("enab"),
            angle: d.get("Angl").map(|v| units_value(Some(v))).unwrap_or(0.0),
            opacity: d.get("Opct").map(parse_percent).unwrap_or(1.0),
            reverse: d.boolean("Rvrs"),
            stops,
            method: enum_or_text(d, "Type", grdt),
        }
    };
    if let Some(Desc::Desc(d)) = info.get("GrFl") { e.gradient_overlay = Some(vec![grad(d)]); }
    if let Some(Desc::List(l)) = info.get("gradientFillMulti") {
        e.gradient_overlay = Some(l.iter().filter_map(|v| match v { Desc::Desc(d) => Some(grad(d)), _ => None }).collect());
    }
    if let Some(Desc::Desc(d)) = info.get("ChFX") {
        e.satin = Some(SatinEffect {
            enabled: d.boolean("enab"),
            color: d.get("Clr ").and_then(parse_color),
            opacity: d.get("Opct").map(parse_percent).unwrap_or(1.0),
            angle: d.get("lagl").or_else(|| d.get("Angl")).map(|v| units_value(Some(v))).unwrap_or(0.0),
            distance: d.num("Dstn").unwrap_or(0.0),
            size: d.num("blur").unwrap_or(0.0),
            invert: d.boolean("Invr"),
            blend_mode: enum_or_text(d, "Md  ", blnm).unwrap_or_else(|| "multiply".into()),
            contour: d.obj("MpgS").or_else(|| d.obj("TrnS")).map(contour_of),
        });
    }
    let stroke = |d: &DescObj| {
        if std::env::var("COMPO_PSD_DBG").is_ok() && enum_or_text(d, "PntT", frfl).as_deref() != Some("color") {
            let keys: Vec<&String> = d.fields.iter().map(|(k, _)| k).collect();
            eprintln!("strokeFx paint keys: {:?}", keys);
            if let Some(Desc::Desc(g)) = d.get("GradFill") {
                let gkeys: Vec<&String> = g.fields.iter().map(|(k, _)| k).collect();
                eprintln!("  GradFill keys: {:?}", gkeys);
                if let Some(Desc::Desc(grad)) = g.get("Grad") {
                    eprintln!("  Grad keys: {:?}", grad.fields.iter().map(|(k, _)| k).collect::<Vec<_>>());
                }
            }
        }
        StrokeEffect {
        enabled: d.boolean("enab"),
        position: enum_or_text(d, "Styl", fstl).unwrap_or_else(|| "outside".into()),
        fill_type: enum_or_text(d, "PntT", frfl).unwrap_or_else(|| "color".into()),
        blend_mode: enum_or_text(d, "Md  ", blnm).unwrap_or_else(|| "normal".into()),
        opacity: d.get("Opct").map(parse_percent).unwrap_or(1.0),
        size: d.num("Sz  ").unwrap_or(0.0),
        color: d.get("Clr ").and_then(parse_color),
        gradient: d.obj("Grad").map(gradient_of),
        gradient_angle: units_value(d.get("Angl")),
        gradient_reverse: d.boolean("Rvrs"),
    }
    };
    if let Some(Desc::Desc(d)) = info.get("FrFX") { e.stroke = Some(vec![stroke(d)]); }
    if let Some(Desc::List(l)) = info.get("frameFXMulti") {
        e.stroke = Some(l.iter().filter_map(|v| match v { Desc::Desc(d) => Some(stroke(d)), _ => None }).collect());
    }
    e
}

fn contour_of(d: &DescObj) -> ContourCurve {
    d.list("Crv ").map(|l| l.iter().filter_map(|p| match p {
        Desc::Desc(p) => Some((units_value(p.get("Hrzn")), units_value(p.get("Vrtc")))),
        _ => None,
    }).collect()).unwrap_or_default()
}

fn gradient_of(g: &DescObj) -> GradientStops {
    // ag-psd parseGradient: stop locations scale by Intr (default 4096) —
    // parse_percent's /100 lands at 20.48 for the halfway stop and trips the
    // pos 0..1 schema rule
    let intr = units_value(g.get("Intr"));
    let intr = if intr > 0.0 { intr } else { 4096.0 };
    let stops = g.list("Clrs").map(|l| l.iter().filter_map(|s| match s {
        Desc::Desc(s) => Some((
            units_value(s.get("Lctn")) / intr,
            s.get("Clr ").and_then(parse_color),
        )),
        _ => None,
    }).collect()).unwrap_or_default();
    GradientStops {
        stops,
        method: enum_or_text(g, "Type", grdt),
    }
}

// -------------------------------------------------------------- adjustments

fn levels_channel(r: &mut Reader) -> LevelsChannel {
    let shadow_input = r.i16() as i32;
    let highlight_input = r.i16() as i32;
    let shadow_output = r.i16() as i32;
    let highlight_output = r.i16() as i32;
    let midtone_input = r.i16() as f64 / 100.0;
    LevelsChannel { shadow_input, highlight_input, shadow_output, highlight_output, midtone_input }
}

fn curve_channel(r: &mut Reader) -> Vec<(i32, i32)> {
    let nodes = r.u16();
    let mut ch = Vec::new();
    for _ in 0..nodes {
        let output = r.i16() as i32;
        let input = r.i16() as i32;
        ch.push((input, output));
    }
    ch
}

fn hue_channel(r: &mut Reader) -> HueChannel {
    [r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16()]
}

fn mixr_channel(r: &mut Reader) -> MixrChannel {
    let red = r.i16();
    let green = r.i16();
    let blue = r.i16();
    r.skip(2);
    let constant = r.i16();
    MixrChannel { red, green, blue, constant }
}

fn selc_range(r: &mut Reader) -> [f64; 4] {
    // ag-psd keeps the raw i16s (the conversion maps them verbatim)
    [r.i16() as f64, r.i16() as f64, r.i16() as f64, r.i16() as f64]
}

pub fn read_adjustment(key: &str, r: &mut Reader, end: usize) -> Adjustment {
    let mut a = Adjustment::default();
    match key {
        "brit" => {
            a.kind = "brightness/contrast".into();
            a.brightness = r.i16() as i32;
            a.contrast = r.i16() as i32;
            let _mean = r.i16();
            let _lab = r.u8();
            a.use_legacy = true;
        }
        "levl" => {
            a.kind = "levels".into();
            if r.u16() != 2 {
                fail("PSD: invalid levl version");
            }
            let mut levels = Vec::new();
            for _ in 0..29 {
                if r.left_in(end) == 0 {
                    break;
                }
                levels.push(levels_channel(r));
            }
            if levels.len() >= 4 {
                a.rgb = Some(levels[0]);
                a.red = Some(levels[1]);
                a.green = Some(levels[2]);
                a.blue = Some(levels[3]);
            }
        }
        "curv" => {
            a.kind = "curves".into();
            r.u8();
            if r.u16() != 1 {
                fail("PSD: invalid curv version");
            }
            r.u16();
            let channels = r.u16();
            if channels & 1 != 0 { a.curve_rgb = Some(curve_channel(r)); }
            if channels & 2 != 0 { a.curve_red = Some(curve_channel(r)); }
            if channels & 4 != 0 { a.curve_green = Some(curve_channel(r)); }
            if channels & 8 != 0 { a.curve_blue = Some(curve_channel(r)); }
        }
        "expA" => {
            a.kind = "exposure".into();
            if r.u16() != 1 {
                fail("PSD: invalid expA version");
            }
            a.exposure = Some(r.f32() as f64);
            a.offset = Some(r.f32() as f64);
            a.gamma = Some(r.f32() as f64);
        }
        "vibA" => {
            a.kind = "vibrance".into();
            let desc = read_vd(r);
            a.vibrance = desc.num("vibrance");
            a.saturation = desc.num("Strt");
        }
        "hue2" => {
            a.kind = "hue/saturation".into();
            if r.u16() != 2 {
                fail("PSD: invalid hue2 version");
            }
            a.master = Some(hue_channel(r));
            a.reds = Some(hue_channel(r));
            a.yellows = Some(hue_channel(r));
            a.greens = Some(hue_channel(r));
            a.cyans = Some(hue_channel(r));
            a.blues = Some(hue_channel(r));
            a.magentas = Some(hue_channel(r));
        }
        "blnc" => {
            a.kind = "color balance".into();
            let band = |r: &mut Reader| [r.i16(), r.i16(), r.i16()];
            a.shadows = Some(band(r));
            a.midtones = Some(band(r));
            a.highlights = Some(band(r));
            a.preserve_luminosity = r.u8() != 0;
        }
        "blwh" => {
            a.kind = "black & white".into();
            let desc = read_vd(r);
            a.bw_reds = desc.num("Rd  ");
            a.bw_yellows = desc.num("Yllw");
            a.bw_greens = desc.num("Grn ");
            a.bw_cyans = desc.num("Cyn ");
            a.bw_blues = desc.num("Bl  ");
            a.bw_magentas = desc.num("Mgnt");
            a.use_tint = desc.boolean("useTint");
            a.tint_color = desc.obj("tintColor").and_then(|t| {
                if t.get("Rd  ").is_some() {
                    Some([units_value(t.get("Rd  ")), units_value(t.get("Grn ")), units_value(t.get("Bl  "))])
                } else {
                    None
                }
            });
        }
        "phfl" => {
            a.kind = "photo filter".into();
            let version = r.u16();
            if version != 2 && version != 3 {
                fail("PSD: invalid phfl version");
            }
            a.ph_color = if version == 2 {
                read_color(r)
            } else {
                Some(PsColor::Lab { l: r.i32() as f64 / 100.0, a: r.i32() as f64 / 100.0, b: r.i32() as f64 / 100.0 })
            };
            a.density = r.u32() as f64 / 100.0;
            a.preserve_luminosity = r.u8() != 0;
        }
        "mixr" => {
            a.kind = "channel mixer".into();
            if r.u16() != 1 {
                fail("PSD: invalid mixr version");
            }
            a.monochrome = r.u16() != 0;
            if !a.monochrome {
                a.mix_red = Some(mixr_channel(r));
                a.mix_green = Some(mixr_channel(r));
                a.mix_blue = Some(mixr_channel(r));
            }
            a.mix_gray = Some(mixr_channel(r));
        }
        "nvrt" => a.kind = "invert".into(),
        "post" => {
            a.kind = "posterize".into();
            a.levels = r.u16();
        }
        "thrs" => {
            a.kind = "threshold".into();
            a.level = r.u16();
        }
        "grdm" => {
            a.kind = "gradient map".into();
            a.gradient_type = "solid".into();
            let version = r.u16();
            if version != 1 && version != 3 {
                fail("PSD: invalid grdm version");
            }
            a.reverse = r.u8() != 0;
            let _dither = r.u8() != 0;
            let has_method = r.u8() != 0;
            r.p -= 1; // ag-psd rewinds and re-reads as a signature when set
            if has_method {
                // gradientInterpolationMethodType.decode with ag-psd's enum
                // bug patched (psd.ts): the historical 4-char codes
                a.method = Some(match r.sig().as_str() {
                    "Gcls" => "classic",
                    "Perc" => "perceptual",
                    "Lnr " => "linear",
                    "Smoo" => "smooth",
                    _ => "perceptual",
                }.to_string());
            }
            let _name = r.unicode();
            let stops_count = r.u16();
            for _ in 0..stops_count {
                let location = r.u32() as f64;
                let midpoint = r.u32() as f64 / 100.0;
                let color = read_color(r);
                r.skip(2);
                a.color_stops.push(GradientStop { location, midpoint, color });
            }
            let opacity_count = r.u16();
            for _ in 0..opacity_count {
                let _location = r.u32();
                let _mid = r.u32();
                let _opacity = r.u16();
                // no pad here — ag-psd's opacityStops loop has no skipBytes(2)
            }
            if r.u16() != 2 {
                fail("PSD: invalid grdm expansion count");
            }
            let interpolation = r.u16() as f64;
            a.smoothness = interpolation / 4096.0;
            if r.u16() != 32 {
                fail("PSD: invalid grdm length");
            }
            a.gradient_type = if r.u16() != 0 { "noise".into() } else { "solid".into() };
            let _seed = r.u32();
            r.skip(2); // addTransparency
            r.skip(2); // restrictColors
            let _roughness = r.u32();
            let _color_model = r.u16();
            r.skip(8); // min
            r.skip(8); // max
            for s in a.color_stops.iter_mut() {
                s.location /= interpolation;
            }
        }
        "selc" => {
            a.kind = "selective color".into();
            if r.u16() != 1 {
                fail("PSD: invalid selc version");
            }
            a.selc_absolute = r.u16() != 0;
            r.skip(8);
            let mut ranges = Vec::with_capacity(9);
            for _ in 0..9 {
                ranges.push(selc_range(r));
            }
            a.selc = Some(ranges);
        }
        other => fail(&format!("PSD: unknown adjustment block '{other}'")),
    }
    a
}

// ---------------------------------------------------------------- text

// ---------------------------------------------------------------- text

/// The engineData value tree.
#[derive(Debug, Clone)]
pub enum EngineValue {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Dict(EngineDict),
    List(Vec<EngineValue>),
}

pub type EngineDict = Vec<(String, EngineValue)>;

impl EngineValue {
    pub fn dict(&self) -> Option<&EngineDict> {
        match self {
            EngineValue::Dict(d) => Some(d),
            _ => None,
        }
    }
    pub fn get(&self, key: &str) -> Option<&EngineValue> {
        self.dict()?.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            EngineValue::Num(v) => Some(*v),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            EngineValue::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_list(&self) -> Option<&Vec<EngineValue>> {
        match self {
            EngineValue::List(l) => Some(l),
            _ => None,
        }
    }
}

/// engineData parser container frames (module level: the helpers close/put
/// take them by reference).
enum Frame {
    Dict(EngineDict, Option<String>), // container + the key it will be stored under
    List(Vec<EngineValue>, Option<String>),
}

/// The engineData parser (engineData.js parseEngineData, iterative with an
/// explicit container stack).
pub fn parse_ed(data: &[u8]) -> EngineValue {
    let mut index = 0usize;
    let mut stack: Vec<Frame> = Vec::new();
    let mut root: Option<EngineValue> = None;

    fn close(stack: &mut Vec<Frame>, root: &mut Option<EngineValue>, key: Option<String>) -> bool {
        let Some(frame) = stack.pop() else { return false };
        let (v, k) = match frame {
            Frame::Dict(d, k) => (EngineValue::Dict(d), k.or(key)),
            Frame::List(l, k) => (EngineValue::List(l), k.or(key)),
        };
        match stack.last_mut() {
            None => {
                *root = Some(v);
            }
            Some(Frame::Dict(d, _)) => {
                if let Some(k) = k {
                    d.push((k, v));
                }
            }
            Some(Frame::List(l, _)) => l.push(v),
        }
        true
    }

    fn put(stack: &mut Vec<Frame>, root: &mut Option<EngineValue>, v: EngineValue) {
        match stack.last_mut() {
            None => {
                if root.is_none() {
                    *root = Some(v);
                }
            }
            Some(Frame::Dict(d, _)) => {
                // a bare value with no key: skip (malformed input)
                let _ = d;
            }
            Some(Frame::List(l, _)) => l.push(v),
        }
    }

    let mut len = data.len();
    while len > 0 && data[len - 1] == 0 {
        len -= 1;
    }
    let mut any = false;
    while index < len {
        let c = data[index];
        if c == b'<' && index + 1 < len && data[index + 1] == b'<' {
            index += 2;
            stack.push(Frame::Dict(Vec::new(), None));
            any = true;
        } else if c == b'>' && index + 1 < len && data[index + 1] == b'>' {
            index += 2;
            let key = take_pending(&mut stack);
            if !close(&mut stack, &mut root, key) {
                break;
            }
        } else if c == b'/' {
            index += 1;
            let start = index;
            while index < len && !is_ws(data[index]) {
                index += 1;
            }
            let name = String::from_utf8_lossy(&data[start..index]).to_string();
            set_pending(&mut stack, name);
        } else if c == b'(' {
            index += 1;
            let v = EngineValue::Str(read_ed_text(data, &mut index));
            match stack.last_mut() {
                None => {
                    if root.is_none() {
                        root = Some(v);
                    }
                }
                Some(Frame::Dict(d, pending)) => {
                    if let Some(k) = pending.take() {
                        d.push((k, v));
                    }
                }
                Some(Frame::List(l, _)) => l.push(v),
            }
            any = true;
        } else if c == b'[' {
            index += 1;
            let key = take_pending(&mut stack);
            stack.push(Frame::List(Vec::new(), key));
            any = true;
        } else if c == b']' {
            index += 1;
            let key = take_pending(&mut stack);
            if !close(&mut stack, &mut root, key) {
                break;
            }
        } else if data[index..].starts_with(b"null") {
            index += 4;
            match stack.last_mut() {
                Some(Frame::Dict(d, pending)) => {
                    if let Some(k) = pending.take() {
                        d.push((k, EngineValue::Null));
                    }
                }
                _ => {}
            }
        } else if data[index..].starts_with(b"true") {
            index += 4;
            put(&mut stack, &mut root, EngineValue::Bool(true));
        } else if data[index..].starts_with(b"false") {
            index += 5;
            put(&mut stack, &mut root, EngineValue::Bool(false));
        } else if is_num(c) {
            let start = index;
            while index < len && is_num(data[index]) {
                index += 1;
            }
            let v = String::from_utf8_lossy(&data[start..index]).parse::<f64>().unwrap_or(0.0);
            let v = EngineValue::Num(v);
            match stack.last_mut() {
                None => {
                    if root.is_none() {
                        root = Some(v);
                    }
                }
                Some(Frame::Dict(d, pending)) => {
                    if let Some(k) = pending.take() {
                        d.push((k, v));
                    }
                }
                Some(Frame::List(l, _)) => l.push(v),
            }
            any = true;
        } else {
            index += 1;
        }
        while index < len && is_ws(data[index]) {
            index += 1;
        }
    }
    // drain remaining containers (malformed input keeps what it read)
    while !stack.is_empty() {
        let key = take_pending(&mut stack);
        if !close(&mut stack, &mut root, key) {
            break;
        }
    }
    if any || root.is_some() {
        root.unwrap_or(EngineValue::Null)
    } else {
        EngineValue::Null
    }
}

fn is_ws(c: u8) -> bool {
    c == 32 || c == 10 || c == 13 || c == 9
}
fn is_num(c: u8) -> bool {
    c.is_ascii_digit() || c == 46 || c == 45
}

fn take_pending(stack: &mut [Frame]) -> Option<String> {
    match stack.last_mut() {
        Some(Frame::Dict(_, k)) | Some(Frame::List(_, k)) => k.take(),
        _ => None,
    }
}
fn set_pending(stack: &mut [Frame], name: String) {
    match stack.last_mut() {
        Some(Frame::Dict(_, k)) | Some(Frame::List(_, k)) => *k = Some(name),
        _ => {}
    }
}

/// engineData getText: escaped bytes, or a UTF-16BE BOM string.
fn read_ed_text(data: &[u8], index: &mut usize) -> String {
    let mut result = String::new();
    if data.get(*index) == Some(&b')') {
        *index += 1;
        return result;
    }
    let get_byte = |index: &mut usize| -> u8 {
        let mut b = *data.get(*index).unwrap_or(&0);
        *index += 1;
        if b == 92 {
            b = *data.get(*index).unwrap_or(&0);
            *index += 1;
        }
        b
    };
    if data.get(*index) != Some(&0xFE) || data.get(*index + 1) != Some(&0xFF) {
        while *index < data.len() && data[*index] != b')' {
            result.push(get_byte(index) as char);
        }
        *index += 1;
        return result;
    }
    *index += 2;
    while *index < data.len() && data[*index] != b')' {
        let high = get_byte(index);
        let low = get_byte(index);
        let ch = ((high as u32) << 8) | low as u32;
        result.push(char::from_u32(ch).unwrap_or('\u{fffd}'));
    }
    *index += 1;
    result
}

/// text.js decodeStyle subset — the conversion reads font/fontSize/fillColor.
pub fn decode_text_fields(ed: &EngineValue, layer: &mut TextLayer) {
    // decodeStyle runs on StyleRun[0].StyleSheet.StyleSheetData with the
    // engineData capitalizations: /Font (an INDEX into FontSet), /FontSize,
    // /FillColor { Type, Values } — decodeColor maps them per type.
    let fonts = ed.get("ResourceDict").and_then(|r| r.get("FontSet")).and_then(|f| f.as_list());
    let style0 = ed.get("EngineDict")
        .and_then(|e| e.get("StyleRun"))
        .and_then(|s| s.get("RunArray"))
        .and_then(|r| r.as_list())
        .and_then(|l| l.first())
        .and_then(|run| run.get("StyleSheet"))
        .and_then(|s| s.get("StyleSheetData"));
    if let Some(sd) = style0 {
        if let (Some(idx), Some(fonts)) = (sd.get("Font").and_then(|v| v.as_f64()), fonts) {
            if let Some(name) = fonts.get(idx as usize).and_then(|f| f.get("Name")).and_then(|n| n.as_str()) {
                layer.font_name = Some(name.to_string());
            }
        }
        if layer.font_size.is_none() {
            layer.font_size = sd.get("FontSize").and_then(|v| v.as_f64());
        }
        if layer.fill_color.is_none() {
            layer.fill_color = sd.get("FillColor").and_then(|c| {
                let ty = c.get("Type").and_then(|t| t.as_f64()).unwrap_or(1.0) as usize;
                let vals = c.get("Values").and_then(|v| v.as_list())?;
                let g = |i: usize| vals.get(i).and_then(|v| v.as_f64()).unwrap_or(0.0) * 255.0;
                match ty {
                    // decodeColor: gray reads Values[1]; rgb reads 1..3 (0 = alpha)
                    0 => Some([g(1), g(1), g(1)]),
                    1 => Some([g(1), g(2), g(3)]),
                    _ => None,
                }
            });
        }
    } else if let Some(fonts) = fonts {
        // ag-psd: a run without style data falls back to fonts[0]
        if let Some(name) = fonts.first().and_then(|f| f.get("Name")).and_then(|n| n.as_str()) {
            layer.font_name = Some(name.to_string());
        }
    }
    // the text content: Editor.Text (cr → lf, trailing newlines trimmed)
    if let Some(t) = ed.get("EngineDict").and_then(|e| e.get("Editor")).and_then(|e| e.get("Text")).and_then(|t| t.as_str()) {
        layer.text = t.replace('\r', "\n");
        while layer.text.ends_with('\n') {
            layer.text.pop();
        }
    }
}

// ------------------------------------------------------------ vector mask

pub fn read_vector_mask(r: &mut Reader, w: usize, h: usize, end: usize) -> VectorMask {
    let mut vm = VectorMask::default();
    while end.saturating_sub(r.p) >= 26 {
        let selector = r.u16();
        match selector {
            0 | 3 => {
                r.u16(); // count
                let bool_op = r.i16();
                let flags = r.u16();
                r.skip(18);
                vm.paths.push(BezierPath {
                    open: selector == 3,
                    operation: if bool_op >= 0 { boolean_operation(bool_op) } else { None },
                    fill_rule: if flags == 2 { "non-zero" } else { "even-odd" },
                    knots: vec![],
                });
            }
            1 | 2 | 4 | 5 => {
                let linked = selector == 1 || selector == 4;
                let mut points = [(0.0f64, 0.0f64); 3];
                for i in 0..3 {
                    let y = r.i32() as f64 / (1 << 24) as f64 * h as f64;
                    let x = r.i32() as f64 / (1 << 24) as f64 * w as f64;
                    points[i] = (x, y);
                }
                if let Some(path) = vm.paths.last_mut() {
                    path.knots.push(BezierKnot { linked, points });
                }
            }
            6 => {
                r.skip(24);
            }
            7 => {
                let _top = r.i32();
                let _left = r.i32();
                let _bottom = r.i32();
                let _right = r.i32();
                let _res = r.i32();
                r.skip(4);
            }
            8 => {
                let _fill = r.u16();
                r.skip(22);
            }
            _ => fail("PSD: invalid vmsk section"),
        }
    }
    vm
}

fn boolean_operation(i: i16) -> Option<&'static str> {
    Some(match i {
        0 => "subtract",
        1 => "intersect",
        2 => "exclude",
        3 => "combine",
        _ => return None,
    })
}
