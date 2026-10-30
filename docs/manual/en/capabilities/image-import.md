---
id: image-import
kind: capability
status: done
family: files
ops: importImage, replaceImage
ui: 文件 › 导入图像…（PNG/JPEG/WebP/GIF/BMP/SVG/RAW/HEIF）；替换像素用 agent 的 `replaceImage`
verify: compo validate <dir>
ps: Same as Photoshop’s Place and Replace Contents; the difference: replacement is pixel-level, without smart-object non-destructive scaling.
---
# Import images and replace pixels

## When to use it

Bring an external image in, or swap a layer’s pixels while keeping its id, mask and effects.

## Three steps

1. Import Image… and the file lands as a new layer
2. To swap pixels: right-click the layer › Replace Image
3. Check that the mask still lines up

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Import copies the file into the project — no external path
- Replacing with a different size shifts the mask and effects

## Difference from Photoshop

Same as Photoshop’s Place and Replace Contents; the difference: replacement is pixel-level, without smart-object non-destructive scaling.

## Verify

```
compo validate <dir>
```
