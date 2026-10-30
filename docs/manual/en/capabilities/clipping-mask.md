---
id: clipping-mask
kind: capability
status: done
family: layers-blend
ops: updateLayer
ui: 图层 › 剪贴到下层；面板底部剪贴按钮
verify: compo validate <dir>
ps: Same as Photoshop’s clipping mask; the difference: the relation lives in clipTo and can point elsewhere after a reorder.
---
# Clipping mask

## When to use it

Confine the upper layer to the shape below: texture on type, colour on a product.

## Three steps

1. Put the artwork above its base
2. Layer › Clip to Layer Below
3. Move the base and the clipped content follows

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The base must be a pixel layer — an adjustment cannot be a base
- Clipping chains cross group boundaries, which hides the real base

## Difference from Photoshop

Same as Photoshop’s clipping mask; the difference: the relation lives in clipTo and can point elsewhere after a reorder.

## Verify

```
compo validate <dir>
```
