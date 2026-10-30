---
name: marquee
description: When you need a regular region: grading a block, blurring an area, cutting a chunk.
---

# Marquee and elliptical marquee

**UI:** 工具栏「矩形选框」拖动；Shift+M 切椭圆；Shift 加选 / Alt 减选
**Photoshop:** Same as Photoshop’s marquee tools; the difference is that feather is a command, not a tool option.

## When
When you need a regular region: grading a block, blurring an area, cutting a chunk.

## Steps
1. Drag out the selection
2. Shift adds, Alt subtracts
3. Hold Shift while dragging for a square or circle

## Traps
- Feather is a command: build the selection, then Select › Feather…
- Selections do not follow a layer — deselect before moving it

## Verify
```
compo probe <dir> --region 100,100,200,200
```
