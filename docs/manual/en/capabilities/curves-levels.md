---
id: curves-levels
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 曲线 / 色阶；双击调整层改参数，曲线对话框里切 RGB / 红 / 绿 / 蓝
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s curves and levels; the difference: per-channel plus composite curves, applied in Photoshop’s order.
---
# Curves and levels

## When to use it

Overall contrast, black/white points, per-channel casts. Curves is freer, levels is faster.

## Three steps

1. Add a Curves or Levels adjustment
2. Set the black and white points first, then the midtones
3. Fix a cast on the 红 / 绿 / 蓝 tab, bending that channel’s curve — not the RGB one

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- More than 32 curve points is rejected
- An output black above output white inverts the image
- The colour curves run first, the RGB curve on top of them
- On the RGB tab each colour curve you have touched is drawn behind, dashed, in its colour; 全部重置 clears them too, and 重置曲线 on a colour tab clears that channel only

## Difference from Photoshop

Same as Photoshop’s curves and levels; the difference: per-channel plus composite curves, applied in Photoshop’s order.

## Verify

```
compo probe <dir> --at 320,240
```
