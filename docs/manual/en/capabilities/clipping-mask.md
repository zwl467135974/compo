---
id: clipping-mask
kind: capability
status: done
family: layers-blend
ops: updateLayer, reorderLayer, removeLayer
ui: 图层 › 剪贴到下层；面板底部剪贴按钮
verify: compo validate <dir>
ps: Same as Photoshop’s clipping mask. A layer taken or moved keeps the stack as Photoshop reads it; at rest the relation lives in clipTo, which updateLayer may point anywhere.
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

## What keeps a stack whole

`removeLayer` and `reorderLayer` settle what they change, and nothing else:

- the base of a stack removed — every layer clipped to it is released
- a layer reordered out of its stack — its clip is released; a base reordered out from under its stack releases that stack
- a layer reordered into a stack — right above its base, or between two of its layers — it joins, clipped to that base
- a clip that was already off its base before the op is left as written
- a clip out of its folder holds nothing; once its base is gone it is released, so the batch still lands

A chain inside one stack (`c` clipped to `b`, `b` clipped to `a`) survives, and the layers clipped to a layer just released are held by it.

## Traps

- The base must be a pixel layer — an adjustment cannot be a base
- Clipping chains cross group boundaries, which hides the real base
- `updateLayer { clipTo }` is not settled — a clip written to point anywhere stays as written; a later remove or a reorder releases only what it breaks

## Difference from Photoshop

Same as Photoshop’s clipping mask. A layer taken or moved keeps the stack as Photoshop reads it; at rest the relation lives in clipTo, which `updateLayer` may point anywhere.

## Verify

```
compo validate <dir>
```
