---
id: mask-unlink
kind: capability
status: done
family: selection-mask
op: setMask
ui: 图层面板蒙版缩略图旁的链图标，点击切换
verify: compo validate <dir>
ps: Same as Photoshop’s mask link; the difference: the unlinked state stays visible, where PS only shows it on hover.
---
# Unlink and relink a mask

## When to use it

When the mask should stay put while the layer content moves (offsets, frames).

## Three steps

1. Click the chain to unlink
2. Move the layer content with the move tool
3. Click again to relink

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Easy to forget, and later transforms stop matching
- The mask’s own placement lives in maskPlacement and survives a save

## Difference from Photoshop

Same as Photoshop’s mask link; the difference: the unlinked state stays visible, where PS only shows it on hover.

## Verify

```
compo validate <dir>
```
