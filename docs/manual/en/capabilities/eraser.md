---
id: eraser
kind: capability
status: done
family: draw-type
op: strokePath
ui: 工具栏「橡皮」(E)；选项栏调大小/硬度
verify: compo probe <dir> --region 200,150,120,120
ps: Same as Photoshop’s eraser; the difference: no “erase to history” option.
---
# Eraser

## When to use it

Erase pixels or mask. On a pixel layer it erases to transparency; on a mask it paints black.

## Three steps

1. Pick the eraser
2. Drag over what should go
3. Soft edge for transitions, hard edge for cuts

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The eraser is destructive — duplicate first
- Erasing a mask is safer than erasing pixels: it can be painted back

## Difference from Photoshop

Same as Photoshop’s eraser; the difference: no “erase to history” option.

## Verify

```
compo probe <dir> --region 200,150,120,120
```
