---
id: eyedropper-color
kind: capability
status: done
family: basics
ui: 工具栏「吸管」(I)，Alt+点击取背景色；D 复位 / X 互换
verify: compo validate <dir>
ps: Same as Photoshop’s eyedropper; the difference: no sample-size option (point/3×3/5×5) — always a single point.
---
# Eyedropper and foreground/background colour

## When to use it

Pick an exact colour from the canvas for painting, filling or as a reference.

## Three steps

1. Pick the eyedropper and click
2. Alt-click sets the background colour directly
3. D resets to black/white, X swaps foreground and background

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The eyedropper samples the **composite**, not the active layer’s pixels
- With a mask targeted it still samples the image colour, not luminance

## Difference from Photoshop

Same as Photoshop’s eyedropper; the difference: no sample-size option (point/3×3/5×5) — always a single point.

## Verify

```
compo validate <dir>
```
