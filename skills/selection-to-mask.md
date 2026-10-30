---
name: selection-to-mask
description: When a one-off selection should become a mask you can keep editing.
---

# Selection to layer mask

**Op:** `setMask`, ` clearMask`
**UI:** 选择 › 选区 → 图层蒙版；或右键菜单同一项
**Photoshop:** Same as Photoshop’s “Add Layer Mask”; the difference: only “reveal selection” exists, not “hide selection”.

## When
When a one-off selection should become a mask you can keep editing. This is the entry point to non-destructive work.

## Steps
1. Build the selection
2. Select › Selection to Layer Mask
3. Click the mask thumbnail and keep refining with black/white

## Traps
- The menu is greyed out without a selection
- Colour in the selection is lost — a mask stores luminance only

## Verify
```
compo probe <dir> --subject --region 0,0,160,160
```
