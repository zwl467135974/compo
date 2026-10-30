---
id: brush
kind: capability
status: done
family: draw-type
op: strokePath
ui: 工具栏「画笔」(B)；选项栏调大小/硬度/不透明度/流量
verify: compo probe <dir> --at 100,20
scenario: stroke
expect: point[0].r>200;point[0].g>200;point[0].b>200
ps: Same as Photoshop’s brush; the difference: no preset library or pressure curve — size, hardness and opacity only.
---
# Brush

## When to use it

Add pixels, paint masks, draw freehand. On a mask it changes luminance, not colour.

## Three steps

1. Pick the brush and set size and hardness
2. Drag on the canvas
3. 0 hardness for transitions, 100 for hard edges

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Low flow builds up with every pass — count your strokes
- Colour is meaningless on a mask — only luminance counts

## Difference from Photoshop

Same as Photoshop’s brush; the difference: no preset library or pressure curve — size, hardness and opacity only.

## Verify

```
compo probe <dir> --at 100,20
```
