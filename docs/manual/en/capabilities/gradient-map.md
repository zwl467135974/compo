---
id: gradient-map
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 渐变映射 / 黑白
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Gradient Map and Black & White; the difference: only a few built-in gradient presets.
---
# Gradient map and black & white

## When to use it

Recolour luminance (duotones, split tones) or convert to black and white with control.

## Three steps

1. Add Gradient Map and pick the two ends
2. Add midpoints to separate the tonal ranges
3. For B&W, weight the channels to control how colours map

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Gradient Map discards hue entirely — only luminance survives
- Black & White is not desaturation; it recomputes from channel weights

## Difference from Photoshop

Same as Photoshop’s Gradient Map and Black & White; the difference: only a few built-in gradient presets.

## Verify

```
compo probe <dir> --at 320,240
```
