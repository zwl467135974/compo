---
id: icon-shape
kind: task
status: done
family: draw-type
op: addLayer
ui: 形状工具 (U) → 圆角矩形/椭圆 → 选项栏调圆角与颜色
verify: compo validate <dir>
ps: Same as Photoshop’s shape tools; the difference: no boolean panel — combining goes through paths.
---
# Draw an icon shape

## When to use it

The base geometry of a UI icon: plate, ring, dot. Shape layers stay editable.

## Steps

1. Drag a rounded rectangle for the plate
2. Drag a circle for the inner ring
3. Centre both with align
4. Combine them through the pen’s path operations

## Common failures

- A radius beyond half the short side is clamped
- Wrong stack order hides the shape below

## Difference from Photoshop

Same as Photoshop’s shape tools; the difference: no boolean panel — combining goes through paths.

## Verify

```
compo validate <dir>
```
