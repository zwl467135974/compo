---
id: align-distribute
kind: capability
status: done
family: layers-blend
ops: updateLayer
ui: 图层 › 对齐 — 左/水平居中/右/顶/垂直居中/底；分布 — 水平/垂直中心/等间距
verify: compo validate <dir>
ps: Same as Photoshop’s align/distribute; the difference: no “align to selection/canvas” switch.
---
# Align and distribute

## When to use it

When several layers must line up: button rows, card grids, callouts.

## Three steps

1. Select the layers
2. Pick an edge to align to
3. Distribute needs at least three objects, by centre or spacing

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The align menu is greyed out with one layer
- Alignment uses layer bounds, not pixel content

## Difference from Photoshop

Same as Photoshop’s align/distribute; the difference: no “align to selection/canvas” switch.

## Verify

```
compo validate <dir>
```
