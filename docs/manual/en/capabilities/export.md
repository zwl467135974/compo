---
id: export
kind: capability
status: done
family: files
tool: compo_render
ui: 文件 › 导出…，选格式（PNG/JPEG/PDF/GIF/PSD/CMYK/16-bit/EXR/HDR）
verify: compo render <dir> -o /tmp/manual-export.png
ps: Same as Photoshop’s Export As / Save As; the difference: an explicit format list with no live preview.
---
# Export an image

## When to use it

Deliver the result: web images, print files, animation, HDR, layered PSD.

## Three steps

1. File › Export…
2. Pick format, quality, scale, DPI
3. Confirm — the file lands in the project or where you choose

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- CMYK needs an installed ICC profile or the list is empty
- 16-bit/EXR/HDR only appear for deep documents

## Difference from Photoshop

Same as Photoshop’s Export As / Save As; the difference: an explicit format list with no live preview.

## Verify

```
compo render <dir> -o /tmp/manual-export.png
```
