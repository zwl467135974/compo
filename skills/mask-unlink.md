---
name: mask-unlink
description: When the mask should stay put while the layer content moves (offsets, frames).
---

# Unlink and relink a mask

**Op:** `setMask`
**UI:** 图层面板蒙版缩略图旁的链图标，点击切换
**Photoshop:** Same as Photoshop’s mask link; the difference: the unlinked state stays visible, where PS only shows it on hover.

## When
When the mask should stay put while the layer content moves (offsets, frames).

## Steps
1. Click the chain to unlink
2. Move the layer content with the move tool
3. Click again to relink

## Traps
- Easy to forget, and later transforms stop matching
- The mask’s own placement lives in maskPlacement and survives a save
- Free Transform (Ctrl+T) edits the mask alone while its thumbnail is the paint target and the mask is unlinked: the handles sit on the mask’s own rect, it moves and scales by its corners (Shift keeps the ratio, Alt scales from the centre), and the angle field is off because the placement is an upright rectangle. Esc puts it back; a drag that is kept is its own undo step (「变换蒙版」)
- With a linked mask selected, Ctrl+T transforms the layer and the mask goes with it

## Verify
```
compo validate <dir>
```
