---
name: eraser
description: Erase pixels or mask.
---

# Eraser

**Op:** `strokePath`
**UI:** 工具栏「橡皮」(E)；选项栏调大小/硬度
**Photoshop:** Same as Photoshop’s eraser; the difference: no “erase to history” option.

## When
Erase pixels or mask. On a pixel layer it erases to transparency; on a mask it paints black.

## Steps
1. Pick the eraser
2. Drag over what should go
3. Soft edge for transitions, hard edge for cuts

## Traps
- The eraser is destructive — duplicate first
- Erasing a mask is safer than erasing pixels: it can be painted back

## Verify
```
compo probe <dir> --region 200,150,120,120
```
