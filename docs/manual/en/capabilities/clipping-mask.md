---
id: clipping-mask
kind: capability
status: done
family: layers-blend
ops: updateLayer, reorderLayer, removeLayer
ui: 图层 › 剪贴到下层；面板底部剪贴按钮；Alt+点击图层行；拖动时栈顶之上缩进的那段放置线
verify: compo validate <dir>
ps: Same as Photoshop’s clipping mask. A layer taken or moved keeps the stack as Photoshop reads it; at rest the relation lives in clipTo, which updateLayer may point anywhere.
---
# Clipping mask

## When to use it

Confine the upper layer to the shape below: texture on type, colour on a product.

## Three steps

1. Put the artwork above its base
2. Layer › Clip to Layer Below, or Alt+click the row
3. Move the base and the clipped content follows

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## In the panel

- A clipped layer carries ↖; hovering it names what the layer is clipped to.
- Alt+click a row, or use “Clip to Layer Below”: a clipped layer is released; otherwise the layer is clipped to the layer directly below it at the same level — that layer when it is a pixel or a solid layer, and the base it is clipped to when it is clipped already. With an adjustment or a folder directly below there is nothing to clip to, and the status bar says so.
- Where a drop lands: the gap over the top of a stack has two sides, and the stepped-in half of the line joins the stack; a gap inside a stack only joins.

## What keeps a stack whole

`removeLayer` and `reorderLayer` settle what they change, and nothing else:

- the base of a stack removed — every layer clipped to it is released
- a layer reordered out of its stack — its clip is released; a base reordered out from under its stack releases that stack
- a layer reordered into a stack — right above its base, or between two of its layers — it joins, clipped to that base
- a clip that was already off its base before the op is left as written
- a clip out of its folder holds nothing; once its base is gone it is released, so the batch still lands

A chain inside one stack (`c` clipped to `b`, `b` clipped to `a`) survives, and the layers clipped to a layer just released are held by it. The panel's delete and drag run the same rule.

## Traps

- In the panel a base is a pixel layer or a solid layer — an adjustment or a folder cannot be one
- A clip holds inside one level only: a clip to a layer in another folder does not hold, the panel still shows ↖, and it is released once its base is gone
- `updateLayer { clipTo }` is not settled — a clip written to point anywhere stays as written; a later remove or a reorder releases only what it breaks

## Difference from Photoshop

Same as Photoshop’s clipping mask. A layer taken or moved keeps the stack as Photoshop reads it; at rest the relation lives in clipTo, which `updateLayer` may point anywhere.

## Verify

```
compo validate <dir>
```
