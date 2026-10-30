---
name: layer-effects
description: Drop shadow, outer glow, stroke, bevel and emboss, colour/gradient overlay — the workhorse for UI assets and titles.
---

# Layer effects

**UI:** 图层面板 fx 按钮 / 图层 › 图层效果
**Photoshop:** Same as Photoshop’s layer styles; the difference: some pattern-overlay and gradient-stroke combinations are unsupported and reported on import.

## When
Drop shadow, outer glow, stroke, bevel and emboss, colour/gradient overlay — the workhorse for UI assets and titles.

## Steps
1. Select the layer and click fx
2. Tick the effects and tune each one
3. Effects ignore fill opacity — use layer opacity for overall strength

## Traps
- Effects paint outside the layer rect — watch the canvas edge on export
- A bevel contour Range other than 0.5 must be set explicitly

## Verify
```
compo probe <dir> --at 320,240
```
