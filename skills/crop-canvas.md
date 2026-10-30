---
name: crop-canvas
description: Change the frame: cut what is extra, leave room around a subject, trim transparent edges.
---

# Crop and canvas size

**UI:** 工具栏「裁剪」(C)；图像 › 画布大小… / 图像大小… / 裁掉透明边
**Photoshop:** Same as Photoshop’s crop and canvas size; the difference: no “delete cropped pixels” toggle — cropping deletes by default.

## When
Change the frame: cut what is extra, leave room around a subject, trim transparent edges.

## Steps
1. C drags the keep area; Enter applies
2. Canvas Size changes the frame without scaling content
3. Image Size changes pixel dimensions and resamples

## Traps
- Cropping is destructive (undoable) — duplicate the project or layer first
- Shrinking the canvas cuts content outside it; it does not scale it down

## Verify
```
compo validate <dir>
```
