---
name: align-distribute
description: When several layers must line up: button rows, card grids, callouts.
---

# Align and distribute

**Op:** `updateLayer`
**UI:** 图层 › 对齐 — 左/水平居中/右/顶/垂直居中/底；分布 — 水平/垂直中心/等间距
**Photoshop:** Same as Photoshop’s align/distribute; the difference: no “align to selection/canvas” switch.

## When
When several layers must line up: button rows, card grids, callouts.

## Steps
1. Select the layers
2. Pick an edge to align to
3. Distribute needs at least three objects, by centre or spacing

## Traps
- The align menu is greyed out with one layer
- Alignment uses layer bounds, not pixel content

## Verify
```
compo validate <dir>
```
