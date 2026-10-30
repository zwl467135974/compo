---
id: marquee
kind: capability
status: done
family: selection-mask
ui: 工具栏「矩形选框」拖动；Shift+M 切椭圆；Shift 加选 / Alt 减选
verify: compo probe <dir> --region 100,100,200,200
ps: Same as Photoshop’s marquee tools; the difference is that feather is a command, not a tool option.
---
# Marquee and elliptical marquee

## When to use it

When you need a regular region: grading a block, blurring an area, cutting a chunk.

## Three steps

1. Drag out the selection
2. Shift adds, Alt subtracts
3. Hold Shift while dragging for a square or circle

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Feather is a command: build the selection, then Select › Feather…
- Selections do not follow a layer — deselect before moving it

## Difference from Photoshop

Same as Photoshop’s marquee tools; the difference is that feather is a command, not a tool option.

## Verify

```
compo probe <dir> --region 100,100,200,200
```
