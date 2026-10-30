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

## Verify
```
compo validate <dir>
```
