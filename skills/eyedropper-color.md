---
name: eyedropper-color
description: Pick an exact colour from the canvas for painting, filling or as a reference.
---

# Eyedropper and foreground/background colour

**UI:** 工具栏「吸管」(I)，Alt+点击取背景色；D 复位 / X 互换
**Photoshop:** Same as Photoshop’s eyedropper; the difference: no sample-size option (point/3×3/5×5) — always a single point.

## When
Pick an exact colour from the canvas for painting, filling or as a reference.

## Steps
1. Pick the eyedropper and click
2. Alt-click sets the background colour directly
3. D resets to black/white, X swaps foreground and background

## Traps
- The eyedropper samples the **composite**, not the active layer’s pixels
- With a mask targeted it still samples the image colour, not luminance

## Verify
```
compo validate <dir>
```
