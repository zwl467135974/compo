---
name: adjustment-layer
description: The first thing to reach for when grading: non-destructive, revisitable, and maskable.
---

# Adjustment layers

**Op:** `addLayer`, ` updateLayer`
**UI:** 图层面板「＋调」下拉 → 选类型；双击调整层重新打开参数
**Photoshop:** Same as Photoshop’s adjustment layers; the difference: no preset library beyond Black & White and Invert, and the panels are custom-drawn.

## When
The first thing to reach for when grading: non-destructive, revisitable, and maskable.

## Steps
1. Select the layer it should affect (the new adjustment goes above it)
2. Pick a type from “＋调” and tune it
3. Click the mask thumbnail and limit it with black/white

## Traps
- An adjustment affects everything below it unless clipped to one layer
- Opacity is strength — no need to delete and start over

## Verify
```
compo probe <dir> --at 320,240
```
