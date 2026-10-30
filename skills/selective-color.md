---
name: selective-color
description: Adjust CMYK within one colour family: deepen reds, cool the neutrals.
---

# Selective colour

**Op:** `updateLayer`
**UI:** 图层面板「＋调」→ 可选颜色
**Photoshop:** Same as Photoshop’s Selective Colour; the difference: no CMYK curve view, percentages only.

## When
Adjust CMYK within one colour family: deepen reds, cool the neutrals. The print-correction workhorse.

## Steps
1. Add Selective Colour
2. Pick a range (reds/yellows/…/whites/neutrals/blacks)
3. Relative scales by existing ink; Absolute adds directly

## Traps
- Relative barely moves a pure colour (no ink to scale)
- The nine ranges interact — move one at a time

## Verify
```
compo probe <dir> --at 320,240
```
