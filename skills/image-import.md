---
name: image-import
description: Bring an external image in, or swap a layer’s pixels while keeping its id, mask and effects.
---

# Import images and replace pixels

**Op:** `importImage`, ` replaceImage`
**UI:** 文件 › 导入图像…（PNG/JPEG/WebP/GIF/BMP/SVG/RAW/HEIF）；替换像素用 agent 的 `replaceImage`
**Photoshop:** Same as Photoshop’s Place and Replace Contents; the difference: replacement is pixel-level, without smart-object non-destructive scaling.

## When
Bring an external image in, or swap a layer’s pixels while keeping its id, mask and effects.

## Steps
1. Import Image… and the file lands as a new layer
2. To swap pixels: right-click the layer › Replace Image
3. Check that the mask still lines up

## Traps
- Import copies the file into the project — no external path
- Replacing with a different size shifts the mask and effects

## Verify
```
compo validate <dir>
```
