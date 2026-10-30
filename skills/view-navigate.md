---
name: view-navigate
description: Find your way around a large canvas: zoom in for detail, out for the whole, rotate temporarily to draw a diagonal.
---

# Zoom, hand and rotate view

**UI:** 工具栏「缩放」(Z) / 「抓手」(H，空格同效) / 「旋转视图」(R 拖动，Esc 复位)
**Photoshop:** Same as Photoshop’s zoom, hand and rotate view; the difference: no bird’s-eye thumbnail — use Fit (Ctrl+0) to get back.

## When
Find your way around a large canvas: zoom in for detail, out for the whole, rotate temporarily to draw a diagonal.

## Steps
1. Z-click zooms in, Alt-click zooms out
2. Hold Space for the hand and drag
3. R drags to rotate the canvas; Esc resets

## Traps
- Rotate view changes the display only — the document and exports are untouched
- Zoom is view state; saving the project does not store the current magnification

## Verify
```
compo validate <dir>
```
