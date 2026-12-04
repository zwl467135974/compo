---
name: clipping-mask
description: Confine the upper layer to the shape below: texture on type, colour on a product.
---

# Clipping mask

**Op:** `updateLayer`, ` reorderLayer`, ` removeLayer`
**UI:** 图层 › 剪贴到下层；面板底部剪贴按钮；Alt+点击图层行；拖动时栈顶之上缩进的那段放置线
**Photoshop:** Same as Photoshop’s clipping mask. A layer taken or moved keeps the stack as Photoshop reads it; at rest the relation lives in clipTo, which updateLayer may point anywhere.

## When
Confine the upper layer to the shape below: texture on type, colour on a product.

## Steps
1. Put the artwork above its base
2. Layer › Clip to Layer Below, or Alt+click the row
3. Move the base and the clipped content follows

## Traps
- In the panel a base is a pixel layer or a solid layer — an adjustment or a folder cannot be one
- A clip holds inside one level only: a clip to a layer in another folder does not hold, the panel still shows ↖, and it is released once its base is gone
- `updateLayer { clipTo }` is not settled — a clip written to point anywhere stays as written; a later remove or a reorder releases only what it breaks

## Verify
```
compo validate <dir>
```
