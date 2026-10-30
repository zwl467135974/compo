---
name: curves-levels
description: Overall contrast, black/white points, per-channel casts.
---

# Curves and levels

**Op:** `updateLayer`
**UI:** 图层面板「＋调」→ 曲线 / 色阶；双击调整层改参数
**Photoshop:** Same as Photoshop’s curves and levels; the difference: per-channel plus composite curves, applied in Photoshop’s order.

## When
Overall contrast, black/white points, per-channel casts. Curves is freer, levels is faster.

## Steps
1. Add a Curves or Levels adjustment
2. Set the black and white points first, then the midtones
3. Fix casts with per-channel curves, not the composite curve

## Traps
- More than 32 curve points is rejected
- An output black above output white inverts the image

## Verify
```
compo probe <dir> --at 320,240
```
