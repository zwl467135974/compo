---
name: layer-stack
description: The starting point of any multi-layer job.
---

# Layer stack: add, duplicate, delete, reorder

**Op:** `addLayer`, ` removeLayer`, ` reorderLayer`
**UI:** 图层 › 新建图层 / 复制图层 / 删除图层；图层面板（拖动放置、眼睛、右键菜单）
**Photoshop:** Same as Photoshop’s layer stack. A drag shows the line it lands on, Alt makes the drop a copy, an eye can be dragged, and selected rows drag and delete together; the difference: no layer search, no dropping a layer into a folder (Ctrl+G groups), and Shift+Delete deletes the layers, a folder with everything in it — Photoshop gives Delete no such second meaning.

## When
The starting point of any multi-layer job. Stack order decides what covers what.

## Steps
1. Ctrl+N adds an empty layer, Ctrl+J duplicates (with layers selected, each gets a copy, and the copies become the selection)
2. Drag a row in the panel — the line shows the gap, and the layer lands in that gap
3. Hold Alt as you drop to copy; press an eye and drag along the column, and every eye you pass takes the first state

## Traps
- Delete is undo-only, there is no trash
- A delete and a reorder both settle the clipping stack: a clipped layer moved out of its stack is released, and so is everything clipped to a base that was deleted; a layer moved into a stack joins it. A clip written elsewhere with `updateLayer { clipTo }` is not settled
- A layer cannot be dropped into a folder — group with Ctrl+G
- Shift+Delete deletes the selected layers; Delete alone only clears inside a selection, as in Photoshop. A locked layer refuses and says so

## Verify
```
compo validate <dir>
```
