---
id: gradient
kind: capability
status: done
family: draw-type
op: paintGradient
ui: 工具栏「渐变」(G)，拖出方向；选项栏选线性/径向与颜色
verify: compo probe <dir> --region 100,100,200,200
ps: Same as Photoshop’s gradient; the difference: no noise or transparency gradient types, and only a few built-in presets.
---
# Gradient

## When to use it

Background transitions, mask ramps, light on a flat surface. A black-to-white gradient on a mask is the workhorse soft transition.

## Three steps

1. Pick the gradient and set both ends
2. Drag from start to end
3. Use a black/white ramp on a mask for a fade

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The drag sets the direction; hold Shift to lock the angle before releasing
- A gradient on pixels is destructive — on a mask it stays reversible

## Difference from Photoshop

Same as Photoshop’s gradient; the difference: no noise or transparency gradient types, and only a few built-in presets.

## Verify

```
compo probe <dir> --region 100,100,200,200
```
