---
id: selective-color
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 可选颜色
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Selective Colour; the difference: no CMYK curve view, percentages only.
---
# Selective colour

## When to use it

Adjust CMYK within one colour family: deepen reds, cool the neutrals. The print-correction workhorse.

## Three steps

1. Add Selective Colour
2. Pick a range (reds/yellows/…/whites/neutrals/blacks)
3. Relative scales by existing ink; Absolute adds directly

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Relative barely moves a pure colour (no ink to scale)
- The nine ranges interact — move one at a time

## Difference from Photoshop

Same as Photoshop’s Selective Colour; the difference: no CMYK curve view, percentages only.

## Verify

```
compo probe <dir> --at 320,240
```
