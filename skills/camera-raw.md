---
name: camera-raw
description: When you want a camera-like grade in one pass: exposure, contrast, highlights/shadows, clarity, dehaze.
---

# Camera Raw adjustments

**UI:** 滤镜 › Camera Raw 调整…（对活动图层）
**Photoshop:** Same as Photoshop’s Camera Raw filter; the difference: a subset of controls, without AI denoise or super-resolution.

## When
When you want a camera-like grade in one pass: exposure, contrast, highlights/shadows, clarity, dehaze.

## Steps
1. Select the pixel layer
2. Filter › Camera Raw…
3. Confirm — the values bake into pixels (it is not an adjustment layer)

## Traps
- It is destructive — duplicate the layer first
- Dehaze moves the black point hard; do not stack it with an aggressive curve

## Verify
```
compo probe <dir> --at 320,240
```
