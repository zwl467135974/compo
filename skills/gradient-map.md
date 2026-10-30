---
name: gradient-map
description: Recolour luminance (duotones, split tones) or convert to black and white with control.
---

# Gradient map and black & white

**Op:** `updateLayer`
**UI:** 图层面板「＋调」→ 渐变映射 / 黑白
**Photoshop:** Same as Photoshop’s Gradient Map and Black & White; the difference: only a few built-in gradient presets.

## When
Recolour luminance (duotones, split tones) or convert to black and white with control.

## Steps
1. Add Gradient Map and pick the two ends
2. Add midpoints to separate the tonal ranges
3. For B&W, weight the channels to control how colours map

## Traps
- Gradient Map discards hue entirely — only luminance survives
- Black & White is not desaturation; it recomputes from channel weights

## Verify
```
compo probe <dir> --at 320,240
```
