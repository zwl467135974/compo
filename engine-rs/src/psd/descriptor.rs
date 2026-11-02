//! psd/descriptor.rs — Photoshop's descriptor (OSType) structure reader,
//! ported from ag-psd's descriptor.js read side. Values arrive as a dynamic
//! tree; consumers pull typed fields the same way psd.ts does off ag-psd's
//! JS objects.

use super::reader::Reader;
use crate::fail;

#[derive(Debug, Clone)]
pub enum Desc {
    Bool(bool),
    Int(i32),
    Float(f64),
    Text(String),
    /// "enumType.value"
    Enum(String),
    /// unit float: (units, value)
    UnitFloat(&'static str, f64),
    Desc(DescObj),
    List(Vec<Desc>),
    Raw(Vec<u8>),
    /// class structure: (name, classID)
    Class(String, String),
    /// file path: (sig, path)
    Path(String, String),
    /// reference (unused by the conversion; parsed and skipped)
    Ref,
}

#[derive(Debug, Clone)]
pub struct DescObj {
    pub name: String,
    pub class_id: String,
    pub fields: Vec<(String, Desc)>,
}

impl DescObj {
    pub fn get(&self, key: &str) -> Option<&Desc> {
        self.fields.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
    /// Numeric read mirroring psd.ts's `uv()` (unit-float value or plain number).
    pub fn num(&self, key: &str) -> Option<f64> {
        match self.get(key) {
            Some(Desc::Float(v)) => Some(*v),
            Some(Desc::Int(v)) => Some(*v as f64),
            Some(Desc::UnitFloat(_, v)) => Some(*v),
            _ => None,
        }
    }
    pub fn obj(&self, key: &str) -> Option<&DescObj> {
        match self.get(key) {
            Some(Desc::Desc(o)) => Some(o),
            _ => None,
        }
    }
    pub fn list(&self, key: &str) -> Option<&Vec<Desc>> {
        match self.get(key) {
            Some(Desc::List(l)) => Some(l),
            _ => None,
        }
    }
    pub fn text(&self, key: &str) -> Option<&str> {
        match self.get(key) {
            Some(Desc::Text(s)) => Some(s),
            _ => None,
        }
    }
    pub fn boolean(&self, key: &str) -> bool {
        matches!(self.get(key), Some(Desc::Bool(true)))
    }
    /// psd.ts's `rgb()`: {r,g,b} floats → rounded u8 triple.
    pub fn rgb(&self, key: &str) -> Option<[u8; 3]> {
        let c = self.obj(key)?;
        let round = |k: &str| c.num(k).map(|v| v.round().clamp(0.0, 255.0) as u8);
        Some([round("Rd  ")?, round("Grn ")?, round("Bl  ")?])
    }
}

fn units_of(sig: &str) -> Option<&'static str> {
    Some(match sig {
        "#Ang" => "angle",
        "#Rsl" => "density",
        "#Rlt" => "distance",
        "#Nne" => "none",
        "#Prc" => "percent",
        "#Pxl" => "pixels",
        "#Mlm" => "millimeters",
        "#Pts " => "points",
        _ => return None,
    })
}

fn class_structure(r: &mut Reader) -> (String, String) {
    let _name = r.unicode();
    let class_id = ascii_or_class(r);
    (String::new(), class_id)
}

/// writeAsciiStringOrClassId's read side: int32 length; 4 = signature,
/// otherwise an ASCII string of that length.
fn ascii_or_class(r: &mut Reader) -> String {
    let len = r.i32();
    if len == 0 {
        r.sig()
    } else {
        r.bytes(len as usize).iter().map(|&b| b as char).collect()
    }
}

pub fn read_descriptor(r: &mut Reader) -> DescObj {
    let (name, class_id) = class_structure(r);
    let count = r.u32();
    let mut fields = Vec::new();
    for _ in 0..count {
        let key = ascii_or_class(r);
        let ty = r.sig();
        let val = read_ostype(r, &ty);
        fields.push((key, val));
    }
    DescObj { name, class_id, fields }
}

fn read_reference(r: &mut Reader) -> Desc {
    let count = r.u32();
    for _ in 0..count {
        let ty = r.sig();
        match ty.as_str() {
            "prop" => {
                let _ = class_structure(r);
                let _key = ascii_or_class(r);
            }
            "Clss" => {
                let _ = class_structure(r);
            }
            "Clzs" => {
                let _ = class_structure(r);
                let _value = ascii_or_class(r);
            }
            "Enmr" => {
                let _ = class_structure(r);
                let _t1 = ascii_or_class(r);
                let _t2 = ascii_or_class(r);
            }
            "Indt" | "lvl " => {
                let _ = class_structure(r);
                let _ = r.i32();
            }
            "rele" | "Qumu" => {
                let _ = class_structure(r);
                let _ = r.u32();
            }
            "UsrM" => {
                let _ = class_structure(r);
                let _ = r.u32();
            }
            _ => {}
        }
    }
    Desc::Ref
}

fn read_ostype(r: &mut Reader, ty: &str) -> Desc {
    match ty {
        "obj " => read_reference(r),
        "Objc" | "GlbO" => Desc::Desc(read_descriptor(r)),
        "VlLs" => {
            let n = r.i32();
            let mut items = Vec::new();
            for _ in 0..n {
                let it = r.sig();
                items.push(read_ostype(r, &it));
            }
            Desc::List(items)
        }
        "doub" => Desc::Float(r.f64()),
        "UntF" => {
            let units = r.sig();
            let v = r.f64();
            Desc::UnitFloat(units_of(&units).unwrap_or("none"), v)
        }
        "UnFl" => {
            let units = r.sig();
            let v = r.f32() as f64;
            Desc::UnitFloat(units_of(&units).unwrap_or("none"), v)
        }
        "TEXT" => Desc::Text(r.unicode()),
        "enum" => {
            let t = ascii_or_class(r);
            let v = ascii_or_class(r);
            Desc::Enum(format!("{t}.{v}"))
        }
        "long" => Desc::Int(r.i32()),
        "comp" => {
            let _low = r.u32();
            let _high = r.u32();
            Desc::Int(0) // consumed; the conversion never reads 'comp'
        }
        "bool" => Desc::Bool(r.u8() != 0),
        "type" | "GlbC" => {
            let (n, c) = class_structure(r);
            Desc::Class(n, c)
        }
        "alis" => {
            let n = r.i32();
            Desc::Text(r.bytes(n as usize).iter().map(|&b| b as char).collect())
        }
        "tdta" => {
            let n = r.i32();
            Desc::Raw(r.bytes(n as usize).to_vec())
        }
        "ObAr" => {
            // version + name + 'rationalPoint' + typed f64 lists — parsed
            // and dropped (the conversion reads no ObAr field)
            let _ = r.i32();
            let _ = r.unicode();
            let _ = ascii_or_class(r);
            let n = r.i32();
            for _ in 0..n {
                let _ = ascii_or_class(r);
                let _ = r.sig();
                let _ = r.sig();
                let cnt = r.i32();
                for _ in 0..cnt {
                    let _ = r.f64();
                }
            }
            Desc::List(vec![])
        }
        "Pth " => {
            let _ = r.i32();
            let sig = r.sig();
            let _ = r.i32();
            let chars = r.i32();
            let mut units = Vec::with_capacity(chars as usize);
            for _ in 0..chars {
                units.push(r.u16());
            }
            Desc::Path(sig, String::from_utf16_lossy(&units))
        }
        other => fail(&format!("PSD: invalid descriptor OSType '{other}'")),
    }
}

