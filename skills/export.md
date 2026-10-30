---
name: export
description: Deliver the result: web images, print files, animation, HDR, layered PSD.
---

# Export an image

**Tool:** `compo_render`
**UI:** 文件 › 导出…，选格式（PNG/JPEG/PDF/GIF/PSD/CMYK/16-bit/EXR/HDR）
**Photoshop:** Same as Photoshop’s Export As / Save As; the difference: an explicit format list with no live preview.

## When
Deliver the result: web images, print files, animation, HDR, layered PSD.

## Steps
1. File › Export…
2. Pick format, quality, scale, DPI
3. Confirm — the file lands in the project or where you choose

## Traps
- CMYK needs an installed ICC profile or the list is empty
- 16-bit/EXR/HDR only appear for deep documents

## Verify
```
compo render <dir> -o /tmp/manual-export.png
```
