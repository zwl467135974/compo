---
id: curves-levels
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 曲线 / 色阶；双击调整层改参数
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s curves and levels; the difference: per-channel plus composite curves, applied in Photoshop’s order.
---
# Curves and levels

## When to use it

Overall contrast, black/white points, per-channel casts. Curves is freer, levels is faster.

## Three steps

1. Add a Curves or Levels adjustment
2. Set the black and white points first, then the midtones
3. Fix casts with per-channel curves, not the composite curve

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- More than 32 curve points is rejected
- An output black above output white inverts the image

## Difference from Photoshop

Same as Photoshop’s curves and levels; the difference: per-channel plus composite curves, applied in Photoshop’s order.

## Verify

```
compo probe <dir> --at 320,240
```
