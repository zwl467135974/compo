//! pdf — a verbatim port of src/pdf.ts's single-page/multi-page PDF writer:
//! one image per page, FlateDecode RGB, pixels map to points 1:1 (72 dpi,
//! PS's default export behavior). The TS injects its deflate; node's zlib
//! and flate2 are level-6 equivalents whose streams may differ byte-wise —
//! the pixel payload they carry may not (the gate decodes and compares).

use crate::fail;
use std::io::Write;

/// Packs straight RGBA into bottom-up RGB rows (PDF image space origin).
fn rgb_rows(rgba: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut out = vec![0u8; w * h * 3];
    for y in 0..h {
        let src = (h - 1 - y) * w * 4; // flip: PDF rows start at the bottom
        let dst = y * w * 3;
        for x in 0..w {
            out[dst + x * 3] = rgba[src + x * 4];
            out[dst + x * 3 + 1] = rgba[src + x * 4 + 1];
            out[dst + x * 3 + 2] = rgba[src + x * 4 + 2];
        }
    }
    out
}

fn deflate(data: &[u8]) -> Vec<u8> {
    let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(data).unwrap_or_else(|e| fail(&format!("pdf deflate: {e}")));
    enc.finish().unwrap_or_else(|e| fail(&format!("pdf deflate: {e}")))
}

/// Assembles the PDF from already-numbered object payloads.
fn assemble(objects: &[(&str, Option<&[u8]>)]) -> Vec<u8> {
    let mut parts: Vec<Vec<u8>> = vec![b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec()];
    let mut offsets: Vec<usize> = Vec::new();
    let mut pos = parts[0].len();
    for (i, (head, stream)) in objects.iter().enumerate() {
        offsets.push(pos);
        let mut chunks: Vec<Vec<u8>> = vec![format!("{n} 0 obj\n{head}\n", n = i + 1).into_bytes()];
        if let Some(s) = stream {
            chunks.push(b"stream\n".to_vec());
            chunks.push(s.to_vec());
            chunks.push(b"\nendstream\n".to_vec());
        }
        chunks.push(b"endobj\n".to_vec());
        for c in chunks {
            pos += c.len();
            parts.push(c);
        }
    }
    let xref_pos = pos;
    let mut xref = format!("xref\n0 {n}\n0000000000 65535 f \n", n = objects.len() + 1);
    for off in &offsets {
        xref += &format!("{off:010} 00000 n \n");
    }
    xref += &format!("trailer\n<</Size {n}/Root 1 0 R>>\nstartxref\n{xref_pos}\n%%EOF\n", n = objects.len() + 1);
    parts.push(xref.into_bytes());
    let mut out = Vec::new();
    for p in parts {
        out.extend_from_slice(&p);
    }
    out
}

/// Encodes N pages in one PDF — one image per page, page N above page N+1
/// in the object order (PDF draws kids in array order, first on the
/// bottom). Shared by the single-page export and multi-page fixtures.
pub fn encode_pdf_pages(pages: &[(&[u8], usize, usize)]) -> Vec<u8> {
    if pages.is_empty() {
        fail("encodePdfPages: at least one page required");
    }
    // object layout: 1 catalog, 2 pages-tree, then per page: page, image, content
    let mut kids: Vec<String> = Vec::new();
    let mut objects: Vec<(String, Option<Vec<u8>>)> = vec![
        ("<</Type/Catalog/Pages 2 0 R>>".into(), None),
        (String::new(), None),
    ];
    for (i, (rgba, w, h)) in pages.iter().enumerate() {
        let base = 3 + i * 3; // page object number
        kids.push(format!("{base} 0 R"));
        let compressed = deflate(&rgb_rows(rgba, *w, *h));
        let content = format!("q {w} 0 0 {h} 0 0 cm /Im0 Do Q");
        objects.push((
            format!("<</Type/Page/Parent 2 0 R/MediaBox[0 0 {w} {h}]/Resources<</XObject<</Im0 {im} 0 R>>>>/Contents {ct} 0 R>>", im = base + 1, ct = base + 2),
            None,
        ));
        objects.push((
            format!("<</Type/XObject/Subtype/Image/Width {w}/Height {h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/Length {len}>>", len = compressed.len()),
            Some(compressed),
        ));
        objects.push((
            format!("<</Length {len}>>", len = content.len()),
            Some(content.into_bytes()),
        ));
    }
    objects[1] = (format!("<</Type/Pages/Kids[{}]/Count {n}>>", kids.join(" "), n = pages.len()), None);
    let objs: Vec<(&str, Option<&[u8]>)> = objects.iter().map(|(h, s)| (h.as_str(), s.as_deref())).collect();
    assemble(&objs)
}

/// Encodes an RGBA buffer as a one-page PDF (image fills the page).
pub fn encode_pdf(rgba: &[u8], w: usize, h: usize) -> Vec<u8> {
    encode_pdf_pages(&[(rgba, w, h)])
}

/// Encodes an already-made JPEG as a one-page PDF (image fills the page).
/// CMYK JPEGs go in as DCTDecode DeviceCMYK — the print PDF; RGB JPEGs as
/// DeviceRGB, a much smaller lossy sibling of the Flate page. JPEG data
/// carries its own orientation, so no row flip happens here.
pub fn encode_pdf_dct(jpeg: &[u8], w: usize, h: usize, cmyk: bool) -> Vec<u8> {
    let content = format!("q {w} 0 0 {h} 0 0 cm /Im0 Do Q");
    let objects: Vec<(String, Option<Vec<u8>>)> = vec![
        ("<</Type/Catalog/Pages 2 0 R>>".into(), None),
        ("<</Type/Pages/Kids[3 0 R]/Count 1>>".into(), None),
        (
            format!("<</Type/Page/Parent 2 0 R/MediaBox[0 0 {w} {h}]/Resources<</XObject<</Im0 4 0 R>>>>/Contents 5 0 R>>"),
            None,
        ),
        (
            format!("<</Type/XObject/Subtype/Image/Width {w}/Height {h}/ColorSpace/{}/BitsPerComponent 8/Filter/DCTDecode/Length {len}>>", if cmyk { "DeviceCMYK" } else { "DeviceRGB" }, len = jpeg.len()),
            Some(jpeg.to_vec()),
        ),
        (format!("<</Length {len}>>", len = content.len()), Some(content.into_bytes())),
    ];
    let objs: Vec<(&str, Option<&[u8]>)> = objects.iter().map(|(h, s)| (h.as_str(), s.as_deref())).collect();
    assemble(&objs)
}
