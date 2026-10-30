---
name: icon-shape
description: The base geometry of a UI icon: plate, ring, dot.
---

# Draw an icon shape

**Op:** `addLayer`
**UI:** 形状工具 (U) → 圆角矩形/椭圆 → 选项栏调圆角与颜色
**Photoshop:** Same as Photoshop’s shape tools; the difference: no boolean panel — combining goes through paths.

## When
The base geometry of a UI icon: plate, ring, dot. Shape layers stay editable.

## Steps
1. Drag a rounded rectangle for the plate
2. Drag a circle for the inner ring
3. Centre both with align
4. Combine them through the pen’s path operations

## Traps
- A radius beyond half the short side is clamped
- Wrong stack order hides the shape below

## Verify
```
compo validate <dir>
```
