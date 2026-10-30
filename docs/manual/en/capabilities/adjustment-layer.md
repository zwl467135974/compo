---
id: adjustment-layer
kind: capability
status: done
family: tone-color
ops: addLayer, updateLayer
ui: 图层面板「＋调」下拉 → 选类型；双击调整层重新打开参数
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s adjustment layers; the difference: no preset library beyond Black & White and Invert, and the panels are custom-drawn.
---
# Adjustment layers

## When to use it

The first thing to reach for when grading: non-destructive, revisitable, and maskable.

## Three steps

1. Select the layer it should affect (the new adjustment goes above it)
2. Pick a type from “＋调” and tune it
3. Click the mask thumbnail and limit it with black/white

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- An adjustment affects everything below it unless clipped to one layer
- Opacity is strength — no need to delete and start over

## Difference from Photoshop

Same as Photoshop’s adjustment layers; the difference: no preset library beyond Black & White and Invert, and the panels are custom-drawn.

## Verify

```
compo probe <dir> --at 320,240
```
