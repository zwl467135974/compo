---
name: clipping-mask
description: Confine the upper layer to the shape below: texture on type, colour on a product.
---

# Clipping mask

**Op:** `updateLayer`, ` reorderLayer`, ` removeLayer`
**UI:** 图层 › 剪贴到下层；面板底部剪贴按钮
**Photoshop:** Same as Photoshop’s clipping mask. A layer taken or moved keeps the stack as Photoshop reads it; at rest the relation lives in clipTo, which updateLayer may point anywhere.

## When
Confine the upper layer to the shape below: texture on type, colour on a product.

## Steps
1. Put the artwork above its base
2. Layer › Clip to Layer Below
3. Move the base and the clipped content follows

## Traps
- The base must be a pixel layer — an adjustment cannot be a base
- Clipping chains cross group boundaries, which hides the real base
- `updateLayer { clipTo }` is not settled — a clip written to point anywhere stays as written; a later remove or a reorder releases only what it breaks

## Verify
```
compo validate <dir>
```
